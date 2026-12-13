/**
 * Turns the payroll (who is owed how many USD, in which token) into a pay run:
 * how many tokens each person gets, which lines wait, and which go to USDC instead.
 * Pure: the agent fetches the evidence, this decides.
 */
import type { Payroll, Policy, TokenSpec } from "./config.js";
import type { Sourced } from "./coingecko.js";
import { assess, type Assessment, type Evidence } from "./pricing.js";

export type Route = "autopay" | "proposal" | "none";

export interface RunLine {
  i: number;
  name: string;
  role: string;
  wallet: string;
  usd: number;
  /** Token asked for in the payroll. */
  token: string;
  /** Token actually paid (USDC when the asked-for token was too thin). */
  paidIn: string;
  status: "planned" | "held" | "paid" | "proposed" | "failed";
  amount: number | null; // whole tokens of paidIn
  priceUsd: number | null; // price used for paidIn
  /** What a bot using the spot price would have paid, for comparison. */
  naiveAmount: number | null;
  route: Route;
  reason: string;
  heldSince?: string;
  signature?: string; // autopay transaction
  proposal?: { index: string; address: string };
  error?: string;
}

export interface Run {
  id: string;
  at: string; // ISO
  team: string;
  replay: string | null; // label when this is a replay of past prices
  dryRun: boolean;
  lines: RunLine[];
  assessments: Record<string, Assessment>;
  fx: { currency: string; perUsd: number; source: string } | null;
  totals: { usd: number; paidUsd: number; heldUsd: number; proposedUsd: number };
  /** Fair price per paid token when proposals were drafted, for the drift check at execute time. */
  draftPrices: Record<string, number>;
}

export function runId(at: Date): string {
  return at.toISOString().replace(/[-:T]/g, "").slice(0, 12); // yyyymmddhhmm
}

/**
 * Plans a run. `evidence` holds Coingecko evidence per non-stable token symbol;
 * `stablePrices` holds Coingecko prices for stable tokens (USDC).
 * `heldSince` lets a retry know how long each token has been waiting.
 */
export function planRun(params: {
  payroll: Payroll;
  policy: Policy;
  tokens: TokenSpec[];
  evidence: Map<string, Evidence>;
  stablePrices: Map<string, Sourced<number>>;
  at: Date;
  fx: Run["fx"];
  replay?: string | null;
  dryRun?: boolean;
  heldSince?: Record<string, string>; // token symbol -> ISO time first held
  onlyLines?: number[];
}): Run {
  const { payroll, policy, tokens, evidence, stablePrices, at } = params;
  const spec = (sym: string) => tokens.find((t) => t.symbol.toUpperCase() === sym.toUpperCase());
  const usdc = tokens.find((t) => t.stable);
  const wanted = params.onlyLines ? new Set(params.onlyLines) : null;

  // One assessment per token, sized by the total the team pays in it.
  const totalByToken = new Map<string, number>();
  payroll.lines.forEach((l, i) => {
    if (wanted && !wanted.has(i)) return;
    totalByToken.set(l.token.toUpperCase(), (totalByToken.get(l.token.toUpperCase()) ?? 0) + l.usd);
  });
  const assessments: Record<string, Assessment> = {};
  for (const [sym, usd] of totalByToken) {
    const s = spec(sym);
    if (!s || s.stable) continue;
    const e = evidence.get(s.symbol);
    if (e) assessments[s.symbol] = assess(e, usd, params.policy);
  }

  const lines: RunLine[] = [];
  payroll.lines.forEach((l, i) => {
    if (wanted && !wanted.has(i)) return;
    const s = spec(l.token);
    const base: RunLine = {
      i,
      name: l.name,
      role: l.role,
      wallet: l.wallet,
      usd: l.usd,
      token: s?.symbol ?? l.token,
      paidIn: s?.symbol ?? l.token,
      status: "planned",
      amount: null,
      priceUsd: null,
      naiveAmount: null,
      route: "none",
      reason: "",
    };
    if (!s) return lines.push({ ...base, status: "failed", reason: `${l.token} is not in the price map.` });

    const payStable = (why: string) => {
      const st = s.stable ? s : usdc;
      const price = st ? stablePrices.get(st.symbol)?.value : undefined;
      if (!st || !price) return lines.push({ ...base, status: "held", reason: `${why} No USDC price to fall back on.` });
      lines.push({
        ...base,
        paidIn: st.symbol,
        amount: l.usd / price,
        priceUsd: price,
        naiveAmount: l.usd / price,
        route: l.usd <= policy.autopay_max_usd ? "autopay" : "proposal",
        reason: why,
      });
    };

    if (s.stable) return payStable("Paid in a stablecoin at its Coingecko price.");
    const a = assessments[s.symbol];
    if (!a) return lines.push({ ...base, status: "held", reason: `No Coingecko data for ${s.symbol} yet.` });

    const naive = a.spotUsd > 0 ? l.usd / a.spotUsd : null;
    if (a.verdict === "usdc") return payStable(`${a.reason} Paid in USDC instead.`);
    if (a.verdict === "hold") {
      const since = params.heldSince?.[s.symbol] ?? at.toISOString();
      const hours = (at.getTime() - Date.parse(since)) / 3600_000;
      if (hours >= policy.max_hold_hours && policy.thin_fallback === "usdc")
        return payStable(`${a.reason} It has waited ${Math.floor(hours)} hours, so it is paid in USDC instead.`);
      return lines.push({ ...base, status: "held", naiveAmount: naive, heldSince: since, reason: a.reason });
    }
    lines.push({
      ...base,
      amount: l.usd / a.fairPriceUsd!,
      priceUsd: a.fairPriceUsd,
      naiveAmount: naive,
      route: l.usd <= policy.autopay_max_usd ? "autopay" : "proposal",
      reason: `Priced at the ${a.basis}.`,
    });
  });

  return {
    id: runId(at) + (params.replay ? "r" : params.dryRun ? "d" : ""),
    at: at.toISOString(),
    team: payroll.team,
    replay: params.replay ?? null,
    dryRun: params.dryRun ?? false,
    lines,
    assessments,
    fx: params.fx,
    totals: totals(lines),
    draftPrices: {},
  };
}

export function totals(lines: RunLine[]): Run["totals"] {
  const sum = (f: (l: RunLine) => boolean) => lines.filter(f).reduce((s, l) => s + l.usd, 0);
  return {
    usd: sum(() => true),
    paidUsd: sum((l) => l.status === "paid"),
    heldUsd: sum((l) => l.status === "held"),
    proposedUsd: sum((l) => l.status === "proposed"),
  };
}

/** Is payday due? True once the scheduled hour has passed this week and no live run exists for this week yet. */
export function paydayDue(schedule: Payroll["schedule"], now: Date, lastLiveRunAt: string | null): boolean {
  const due = new Date(now);
  due.setUTCHours(schedule.hour_utc, 0, 0, 0);
  due.setUTCDate(due.getUTCDate() - ((due.getUTCDay() - schedule.weekday + 7) % 7));
  if (due > now) due.setUTCDate(due.getUTCDate() - 7);
  return !lastLiveRunAt || Date.parse(lastLiveRunAt) < due.getTime();
}
