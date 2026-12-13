import { ATTRIBUTION } from "./coingecko.js";
import type { Config } from "./config.js";
import { chat } from "./llm.js";
import type { Run, RunLine } from "./payroll.js";
import type { ReplayResult } from "./agent.js";

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function usd(n: number): string {
  if (n >= 1) return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  return `$${n.toPrecision(4)}`;
}
export function tokens(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : 4 });
}

const ICON: Record<RunLine["status"], string> = { paid: "✅", proposed: "📝", held: "⏸", planned: "•", failed: "⚠️" };

export function lineText(l: RunLine): string {
  const amt = l.amount != null ? `${tokens(l.amount)} ${l.paidIn}` : `${l.token}`;
  const what =
    l.status === "paid"
      ? "paid by the agent"
      : l.status === "proposed"
        ? `waiting for members (proposal #${l.proposal?.index})`
        : l.status === "held"
          ? "held"
          : l.status === "failed"
            ? `failed: ${l.error ?? l.reason}`
            : l.route === "autopay"
              ? "agent would pay"
              : l.route === "proposal"
                ? "members would approve"
                : "";
  const swap = l.paidIn !== l.token ? ` (asked for ${l.token})` : "";
  return `${ICON[l.status]} ${esc(l.name)}: ${usd(l.usd)} → ${amt}${swap}, ${what}`;
}

/** The run as one Telegram message (HTML). Always correct: built from the run, no AI involved. */
export function runText(run: Run, publicUrl: string): string {
  const head = run.replay
    ? `⏪ <b>${esc(run.replay)}</b>`
    : run.dryRun
      ? `<b>Payday preview for ${esc(run.team)}</b> (no money moved)`
      : `<b>Payday for ${esc(run.team)}</b>`;
  const t = run.totals;
  const sum = run.dryRun || run.replay ? "" : `\nPaid ${usd(t.paidUsd)} · waiting for members ${usd(t.proposedUsd)} · held ${usd(t.heldUsd)}`;
  const tokenNotes = Object.values(run.assessments).map((a) => {
    const fair = a.fairPriceUsd != null ? ` Fair price ${usd(a.fairPriceUsd)} (${esc(a.basis)}), price now ${usd(a.spotUsd)}.` : "";
    return `<b>${a.symbol}</b>: ${esc(a.reason)}${fair}`;
  });
  const lines = run.lines.map(lineText);
  const link = run.replay ? "" : `\nPayslips: ${publicUrl}/run/${run.id}`;
  return `${head}${sum}\n\n${lines.join("\n")}\n\n${tokenNotes.join("\n")}${link}\n<i>${ATTRIBUTION}</i>`;
}

export function replayText(r: ReplayResult): string {
  const c = r.comparison;
  const short = 100 - c.naiveValuePct;
  const verdict = r.run.assessments[c.symbol];
  const later = c.later ? `\n${c.later.hours} hours later the price was ${usd(c.later.priceUsd)}.` : "";
  const effect =
    Math.abs(short) < 0.5
      ? "Both would have paid about the same."
      : short > 0
        ? `A bot paying at the price of that moment would have sent ${tokens(c.naiveTokens)} ${c.symbol}, worth only ${c.naiveValuePct.toFixed(1)}% of the promised ${usd(c.usd)} at the fair price.`
        : `A bot paying at the price of that moment would have sent ${tokens(c.naiveTokens)} ${c.symbol}, so the treasury would have overpaid by ${(-short).toFixed(1)}%.`;
  return (
    `⏪ <b>${esc(r.run.replay!)}</b>\n\n` +
    `Price then: ${usd(c.spotUsd)}. ${esc(verdict?.basis ?? "Fair price")}: ${usd(c.fairUsd)}.\n` +
    `${effect}\nPayday's decision: <b>${verdict?.verdict.toUpperCase()}</b>. ${esc(verdict?.reason ?? "")}${later}\n` +
    `<i>Source: ${esc(c.source)}. ${ATTRIBUTION}</i>`
  );
}

/** Every number in `text` must match a number we were given (within 1%), or be a small count. */
export function numbersAreGrounded(text: string, known: number[]): boolean {
  const found = text.match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  return found.every((raw) => {
    const n = Number(raw.replace(/,/g, ""));
    if (Number.isInteger(n) && n <= 12) return true;
    return known.some((k) => (k === 0 ? n === 0 : Math.abs(n - Math.abs(k)) / Math.abs(k) <= 0.01));
  });
}

/** Numbers the AI summary may use: everything in the run. */
export function runNumbers(run: Run): number[] {
  const out: number[] = [run.totals.usd, run.totals.paidUsd, run.totals.heldUsd, run.totals.proposedUsd];
  for (const l of run.lines) out.push(l.usd, l.amount ?? 0, l.priceUsd ?? 0, l.naiveAmount ?? 0);
  for (const a of Object.values(run.assessments)) {
    out.push(a.spotUsd, a.fairPriceUsd ?? 0);
    for (const f of a.figures) out.push(f.value);
  }
  return out;
}

/**
 * Optional one-paragraph summary written by an AI model, for the top of the report.
 * It is only used if every number in it appears in the run; otherwise there is no summary.
 */
export async function aiSummary(cfg: Config, run: Run): Promise<string | null> {
  try {
    const out = await chat(
      cfg,
      "You summarise a team's crypto payroll run for its members in 2 short sentences. Use only numbers in the data. " +
        "Say what was paid, what waits for members, what was held and why. No predictions, no advice.",
      JSON.stringify({
        lines: run.lines.map((l) => ({ name: l.name, usd: l.usd, token: l.token, paidIn: l.paidIn, status: l.status, reason: l.reason })),
        tokens: Object.values(run.assessments).map((a) => ({ symbol: a.symbol, verdict: a.verdict, reason: a.reason, figures: a.figures.map((f) => ({ label: f.label, value: f.value, unit: f.unit })) })),
      }),
    );
    if (out && numbersAreGrounded(out, runNumbers(run))) return out.trim();
  } catch {
    /* no summary */
  }
  return null;
}
