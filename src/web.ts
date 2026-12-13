import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { join, normalize, extname } from "node:path";
import { createRequire } from "node:module";
import { PublicKey, TransactionMessage, VersionedTransaction, type AddressLookupTableAccount } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import type { Config } from "./config.js";
import type { PaydayAgent } from "./agent.js";
import type { Store } from "./store.js";
import type { Run } from "./payroll.js";
import { ATTRIBUTION } from "./coingecko.js";
import { clusterOf, explorerUrl, txUrl } from "./solana.js";

const require = createRequire(import.meta.url);
const WEB_DIR = join(process.cwd(), "web");
const WEB3_IIFE = require.resolve("@solana/web3.js/lib/index.iife.min.js");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

/** A short view of a run for lists. */
export function runSummary(r: Run) {
  return { id: r.id, at: r.at, team: r.team, dryRun: r.dryRun, replay: r.replay, totals: r.totals, lines: r.lines.length };
}

/** One contributor's payslip: what they were owed, what they got, and the evidence for the price. Pure. */
export function payslip(run: Run, i: number, cluster: "devnet" | "mainnet-beta") {
  const line = run.lines.find((l) => l.i === i);
  if (!line) return null;
  const a = run.assessments[line.token] ?? null;
  const local = run.fx && line.status !== "held" ? { currency: run.fx.currency, value: line.usd * run.fx.perUsd, source: run.fx.source } : null;
  return {
    team: run.team,
    runId: run.id,
    at: run.at,
    replay: run.replay,
    dryRun: run.dryRun,
    line,
    local,
    assessment: a,
    links: {
      tx: line.signature ? txUrl(line.signature, cluster) : null,
      proposal: line.proposal ? explorerUrl(line.proposal.address, cluster) : null,
      wallet: explorerUrl(line.wallet, cluster),
    },
    attribution: ATTRIBUTION,
  };
}

/**
 * Serves the installable web app (web/) and a small JSON API over the same agent the Telegram bot uses.
 * Nothing here holds a member key, and nothing here moves money: approvals are built unsigned and
 * signed in the member's own wallet.
 */
export function startWeb(cfg: Config, agent: PaydayAgent, store: Store) {
  const cluster = clusterOf(cfg.SOLANA_RPC_URL);
  const cache = new Map<string, { at: number; value: unknown }>();
  // Coingecko calls are rate-limited, so the web views reuse results for 60 seconds.
  async function cached<T>(key: string, f: () => Promise<T>): Promise<T> {
    const c = cache.get(key);
    if (c && Date.now() - c.at < 60_000) return c.value as T;
    const value = await f();
    cache.set(key, { at: Date.now(), value });
    return value;
  }

  async function members() {
    const ms = await multisig.accounts.Multisig.fromAccountAddress(agent.connection, agent.multisigPda);
    const { Permission, Permissions } = multisig.types;
    return {
      multisig: agent.multisigPda.toBase58(),
      vault: agent.vault.toBase58(),
      threshold: ms.threshold,
      cluster,
      members: ms.members.map((m) => ({
        key: m.key.toBase58(),
        canPropose: Permissions.has(m.permissions, Permission.Initiate),
        canApprove: Permissions.has(m.permissions, Permission.Vote),
        canExecute: Permissions.has(m.permissions, Permission.Execute),
      })),
      links: { multisig: explorerUrl(agent.multisigPda.toBase58(), cluster), vault: explorerUrl(agent.vault.toBase58(), cluster) },
    };
  }

  async function proposals(limit = 10) {
    const ms = await multisig.accounts.Multisig.fromAccountAddress(agent.connection, agent.multisigPda);
    const last = BigInt(ms.transactionIndex.toString());
    const out = [];
    for (let i = last; i >= 1n && out.length < limit; i--) {
      const [pda] = multisig.getProposalPda({ multisigPda: agent.multisigPda, transactionIndex: i });
      try {
        const p = await multisig.accounts.Proposal.fromAccountAddress(agent.connection, pda);
        const run = store.runForProposal(i.toString());
        const lines = run?.lines.filter((l) => l.proposal?.index === i.toString()) ?? [];
        out.push({
          index: i.toString(),
          address: pda.toBase58(),
          status: p.status.__kind,
          approved: p.approved.map((k) => k.toBase58()),
          rejected: p.rejected.map((k) => k.toBase58()),
          threshold: ms.threshold,
          runId: run?.id ?? null,
          lines: lines.map((l) => ({ i: l.i, name: l.name, usd: l.usd, amount: l.amount, paidIn: l.paidIn })),
          link: explorerUrl(pda.toBase58(), cluster),
        });
      } catch {
        // No proposal account for this index: skip it.
      }
    }
    return out;
  }

  /** Builds an unsigned approve or execute transaction for `member` to sign in their wallet. */
  async function buildTx(action: "approve" | "execute", index: string, memberKey: string) {
    const member = new PublicKey(memberKey);
    const transactionIndex = BigInt(index);
    const { blockhash } = await agent.connection.getLatestBlockhash();
    let lookups: AddressLookupTableAccount[] = [];
    let ix;
    if (action === "approve") {
      ix = multisig.instructions.proposalApprove({ multisigPda: agent.multisigPda, transactionIndex, member });
    } else {
      const r = await multisig.instructions.vaultTransactionExecute({ connection: agent.connection, multisigPda: agent.multisigPda, transactionIndex, member });
      ix = r.instruction;
      lookups = r.lookupTableAccounts;
    }
    const message = new TransactionMessage({ payerKey: member, recentBlockhash: blockhash, instructions: [ix] });
    const tx = new VersionedTransaction(message.compileToV0Message(lookups));
    return { transaction: Buffer.from(tx.serialize()).toString("base64"), cluster };
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
    const p = url.pathname;
    if (req.method !== "GET") return json(res, { error: "not found" }, 404);
    if (p === "/api/overview") {
      const payroll = agent.payroll();
      const last = store.lastLiveRun() ?? null;
      return json(res, {
        team: payroll.team,
        schedule: payroll.schedule,
        lastRun: last,
        runs: store.state.runs.slice(0, 20).map(runSummary),
        cluster,
        attribution: ATTRIBUTION,
      });
    }
    if (p === "/api/preview") return json(res, await cached("preview", () => agent.payday({ dryRun: true })));
    if (p === "/api/replay") {
      const symbol = (url.searchParams.get("symbol") ?? "").toUpperCase();
      if (!/^[A-Z0-9]{1,12}$/.test(symbol)) return json(res, { error: "symbol needed" }, 400);
      return json(res, await cached(`replay-${symbol}`, () => agent.replay(symbol)));
    }
    if (p === "/api/treasury") return json(res, await cached("treasury", () => agent.treasury()));
    if (p === "/api/policy") return json(res, { policy: agent.policy(), payroll: agent.payroll() });
    if (p === "/api/members") return json(res, await members());
    if (p === "/api/proposals") return json(res, { proposals: await proposals() });
    let m = p.match(/^\/api\/runs\/([\w-]+)$/);
    if (m) {
      const run = store.run(m[1]);
      return run ? json(res, run) : json(res, { error: "no such run" }, 404);
    }
    m = p.match(/^\/api\/slip\/([\w-]+)\/(\d+)$/);
    if (m) {
      const run = store.run(m[1]);
      const slip = run && payslip(run, Number(m[2]), cluster);
      return slip ? json(res, slip) : json(res, { error: "no such payslip" }, 404);
    }
    m = p.match(/^\/api\/proposals\/(\d+)\/(approve|execute)$/);
    if (m) {
      const member = url.searchParams.get("member");
      if (!member) return json(res, { error: "member is required" }, 400);
      if (m[2] === "execute") {
        // The promised USD only holds if the price hasn't moved since the draft.
        const drift = await agent.driftCheck(m[1]);
        if (!drift.ok) {
          const d = drift.details.find((x) => Math.abs(x.driftPct) > agent.policy().max_drift_pct)!;
          return json(
            res,
            { error: `${d.symbol}'s fair price moved ${d.driftPct.toFixed(1)}% since this payout was drafted, so it would no longer match what people are owed. Reject it, and the agent drafts a new one at today's price.`, drift },
            409,
          );
        }
      }
      return json(res, await buildTx(m[2] as "approve" | "execute", m[1], member));
    }
    return json(res, { error: "not found" }, 404);
  }

  async function serveFile(res: ServerResponse, path: string) {
    if (path === "/vendor/web3.js") return send(res, 200, TYPES[".js"], await readFile(WEB3_IIFE));
    const rel = normalize(path === "/" ? "/index.html" : path).replace(/^(\.\.[/\\])+/, "");
    const file = join(WEB_DIR, rel);
    if (!file.startsWith(WEB_DIR)) return send(res, 403, "text/plain", "forbidden");
    try {
      return send(res, 200, TYPES[extname(file)] ?? "application/octet-stream", await readFile(file));
    } catch {
      // App routes like /slip/<run>/<line> are drawn by the single page.
      return send(res, 200, TYPES[".html"], await readFile(join(WEB_DIR, "index.html")));
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (url.pathname.startsWith("/api/")) return await api(req, res, url);
      return await serveFile(res, url.pathname);
    } catch (e) {
      json(res, { error: String((e as Error).message).slice(0, 300) }, 500);
    }
  });
  server.listen(cfg.WEB_PORT, () => console.log(`Web app on http://localhost:${cfg.WEB_PORT}`));
  return server;
}

function send(res: ServerResponse, code: number, type: string, body: string | Buffer) {
  res.writeHead(code, { "content-type": type, "cache-control": "no-cache" });
  res.end(body);
}

function json(res: ServerResponse, body: unknown, code = 200) {
  send(res, code, TYPES[".json"], JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}
