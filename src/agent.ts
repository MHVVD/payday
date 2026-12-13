import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { Coingecko, type Sourced } from "./coingecko.js";
import { Payroll, Policy, PriceMap, readJson, type Config, type TokenSpec } from "./config.js";
import { planRun, totals, type Run, type RunLine } from "./payroll.js";
import { assess, vwap, move1h, type Evidence } from "./pricing.js";
import { readVaultBalances } from "./solana.js";
import { chunk, limitFor, payWithLimit, proposePayouts, readSpendingLimits, toRaw, vaultOf, type LimitInfo, type Transfer } from "./squads.js";
import type { Store } from "./store.js";

export interface ReplayResult {
  run: Run;
  comparison: {
    symbol: string;
    at: string;
    pool: string;
    spotUsd: number;
    fairUsd: number;
    usd: number;
    naiveTokens: number;
    fairTokens: number;
    /** Value of the naive payout at the fair price, as a share of what was promised. */
    naiveValuePct: number;
    later: { hours: number; priceUsd: number } | null;
    source: string;
  };
}

export class PaydayAgent {
  readonly connection: Connection;
  readonly cg: Coingecko;
  readonly tokens: TokenSpec[];
  readonly multisigPda: PublicKey;
  readonly limitAddresses: string[];
  private agentKey: Keypair | null;

  constructor(
    private cfg: Config,
    private store: Store,
    deps: { cg?: Coingecko; connection?: Connection } = {},
  ) {
    this.connection = deps.connection ?? new Connection(cfg.SOLANA_RPC_URL, "confirmed");
    this.cg = deps.cg ?? new Coingecko(cfg.COINGECKO_API_KEY, cfg.COINGECKO_PLAN);
    this.tokens = readJson(join(cfg.CONFIG_DIR, "price-map.json"), PriceMap, join(cfg.CONFIG_DIR, "price-map.example.json")).tokens;
    const devnet = this.readData<{ multisig: string; spendingLimits?: string[] }>("devnet.json");
    const ms = cfg.MULTISIG_ADDRESS || devnet?.multisig;
    if (!ms) throw new Error("No multisig: set MULTISIG_ADDRESS or run `npm run setup:devnet`.");
    this.multisigPda = new PublicKey(ms);
    const fromEnv = cfg.SPENDING_LIMITS.split(",").map((s) => s.trim()).filter(Boolean);
    this.limitAddresses = fromEnv.length ? fromEnv : (devnet?.spendingLimits ?? []);
    const key = this.readData<number[]>("agent.json");
    this.agentKey = key ? Keypair.fromSecretKey(Uint8Array.from(key)) : null;
  }

  private readData<T>(name: string): T | null {
    const p = join(this.cfg.DATA_DIR, name);
    return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : null;
  }

  get vault() {
    return vaultOf(this.multisigPda);
  }
  get agentAddress(): string | null {
    return this.agentKey?.publicKey.toBase58() ?? null;
  }

  payroll(): Payroll {
    return readJson(join(this.cfg.CONFIG_DIR, "payroll.json"), Payroll, join(this.cfg.CONFIG_DIR, "payroll.example.json"));
  }
  policy(): Policy {
    return readJson(join(this.cfg.CONFIG_DIR, "policy.json"), Policy, join(this.cfg.CONFIG_DIR, "policy.example.json"));
  }
  spec(symbol: string): TokenSpec | undefined {
    return this.tokens.find((t) => t.symbol.toUpperCase() === symbol.toUpperCase());
  }

  /** Coingecko evidence for each token: price, biggest pool, hourly candles and the last day's trades. */
  async gather(symbols: string[]): Promise<{ evidence: Map<string, Evidence>; stablePrices: Map<string, Sourced<number>> }> {
    const specs = [...new Set(symbols.map((s) => s.toUpperCase()))].map((s) => this.spec(s)).filter((s): s is TokenSpec => !!s);
    const usdc = this.tokens.find((t) => t.stable);
    if (usdc && !specs.includes(usdc)) specs.push(usdc); // always know the fallback price
    const market = await this.cg.tokensMarket(specs.map((s) => s.mainnetMint));
    const policy = this.policy();
    const evidence = new Map<string, Evidence>();
    const stablePrices = new Map<string, Sourced<number>>();
    const now = Math.floor(Date.now() / 1000);
    for (const s of specs) {
      const m = market.get(s.mainnetMint);
      if (!m) continue;
      if (s.stable) {
        stablePrices.set(s.symbol, m.priceUsd);
        continue;
      }
      let candles = null;
      let trades = null;
      if (m.topPool) {
        candles = await this.cg.poolCandles(m.topPool.address, "hour", { limit: policy.vwap_hours + 2, token: s.mainnetMint });
        try {
          trades = await this.cg.poolTrades(m.topPool.address, s.mainnetMint);
        } catch {
          trades = null; // trades are a cross-check; the run can go on without them
        }
      }
      evidence.set(s.symbol, { symbol: s.symbol, mint: s.mainnetMint, at: now, spotUsd: m.priceUsd, pool: m.topPool, candles, trades });
    }
    return { evidence, stablePrices };
  }

  async fx(): Promise<Run["fx"]> {
    try {
      const r = await this.cg.usdTo(this.cfg.LOCAL_CURRENCY);
      return { currency: this.cfg.LOCAL_CURRENCY.toUpperCase(), perUsd: r.value, source: r.source };
    } catch {
      return null;
    }
  }

  /** Works out the run from live Coingecko data. Moves no money. */
  async plan(opts: { dryRun?: boolean; onlyLines?: number[]; heldSince?: Record<string, string> } = {}): Promise<Run> {
    const payroll = this.payroll();
    const lines = opts.onlyLines ? payroll.lines.filter((_, i) => opts.onlyLines!.includes(i)) : payroll.lines;
    const { evidence, stablePrices } = await this.gather(lines.map((l) => l.token));
    return planRun({
      payroll,
      policy: this.policy(),
      tokens: this.tokens,
      evidence,
      stablePrices,
      at: new Date(),
      fx: await this.fx(),
      dryRun: opts.dryRun,
      onlyLines: opts.onlyLines,
      heldSince: opts.heldSince,
    });
  }

  /**
   * Pays what it may on its own (lines under the autopay cap, through the on-chain spending limit),
   * and drafts one Squads proposal per few lines for the rest. Held lines are left for a retry.
   */
  async execute(run: Run): Promise<Run> {
    const todo = run.lines.filter((l) => l.status === "planned" && l.amount);
    if (todo.length === 0) return run;
    if (!this.agentKey) {
      for (const l of todo) l.error = "The agent has no key (data/agent.json), so nothing was paid.";
      return run;
    }
    const agent = this.agentKey;
    const limits: LimitInfo[] = await readSpendingLimits(this.connection, this.limitAddresses);
    const toProposal: { line: RunLine; transfer: Transfer }[] = [];

    for (const l of todo) {
      const spec = this.spec(l.paidIn)!;
      const mintStr = spec.devnetMint && spec.devnetMint !== "native" ? spec.devnetMint : spec.mainnetMint;
      const transfer: Transfer = { mint: new PublicKey(mintStr), decimals: spec.decimals, raw: toRaw(l.amount!, spec.decimals), to: new PublicKey(l.wallet) };
      const limit = l.route === "autopay" ? limitFor(limits, agent.publicKey.toBase58(), mintStr, l.wallet, transfer.raw) : null;
      if (!limit) {
        if (l.route === "autopay") l.reason += " No spending limit covers it, so members approve it.";
        l.route = "proposal";
        toProposal.push({ line: l, transfer });
        continue;
      }
      try {
        l.signature = await payWithLimit({
          connection: this.connection,
          agent,
          multisigPda: this.multisigPda,
          limit: new PublicKey(limit.address),
          transfer,
          memo: `Payday ${run.id} #${l.i} ${l.name}: $${l.usd} as ${l.paidIn} at $${l.priceUsd?.toPrecision(6)}`,
        });
        l.status = "paid";
        limit.remainingRaw -= transfer.raw;
      } catch (e) {
        l.status = "failed";
        l.error = String((e as Error).message).slice(0, 200);
      }
    }

    for (const group of chunk(toProposal, 4)) {
      try {
        const p = await proposePayouts({
          connection: this.connection,
          agent,
          multisigPda: this.multisigPda,
          transfers: group.map((g) => g.transfer),
          memo: `Payday ${run.id}: ${group.map((g) => g.line.name).join(", ")}`,
        });
        for (const g of group) {
          g.line.status = "proposed";
          g.line.proposal = { index: p.transactionIndex.toString(), address: p.proposalPda.toBase58() };
          run.draftPrices[g.line.paidIn] = g.line.priceUsd!;
        }
      } catch (e) {
        for (const g of group) {
          g.line.status = "failed";
          g.line.error = String((e as Error).message).slice(0, 200);
        }
      }
    }
    run.totals = totals(run.lines);
    return run;
  }

  /** The full payday: plan from live data, then pay. With dryRun, only plans. */
  async payday(opts: { dryRun?: boolean } = {}): Promise<Run> {
    const run = await this.plan({ dryRun: opts.dryRun });
    if (!opts.dryRun) await this.execute(run);
    this.store.saveRun(run);
    return run;
  }

  /** Re-checks held lines of the latest live run and pays the ones whose token has calmed down. */
  async retryHeld(): Promise<{ run: Run; changed: RunLine[] } | null> {
    const run = this.store.lastLiveRun();
    if (!run) return null;
    const held = run.lines.filter((l) => l.status === "held");
    if (held.length === 0) return null;
    const heldSince: Record<string, string> = {};
    for (const l of held) if (l.heldSince) heldSince[l.token] = heldSince[l.token] ?? l.heldSince;
    const retry = await this.plan({ onlyLines: held.map((l) => l.i), heldSince });
    retry.id = run.id;
    await this.execute(retry);
    const changed: RunLine[] = [];
    for (const nl of retry.lines) {
      const idx = run.lines.findIndex((l) => l.i === nl.i);
      if (nl.status !== "held") changed.push(nl);
      run.lines[idx] = nl;
    }
    Object.assign(run.assessments, retry.assessments);
    Object.assign(run.draftPrices, retry.draftPrices);
    run.totals = totals(run.lines);
    this.store.saveRun(run);
    return { run, changed };
  }

  /** Vault balances valued at Coingecko prices, and what the agent may still pay on its own. */
  async treasury() {
    const balances = (await readVaultBalances(this.connection, this.vault, this.tokens)).filter((b) => b.amount > 0);
    const market = await this.cg.tokensMarket(balances.map((b) => b.spec.mainnetMint));
    const positions = balances.map((b) => {
      const m = market.get(b.spec.mainnetMint);
      const price = m?.priceUsd.value ?? 0;
      return { symbol: b.spec.symbol, amount: b.amount, priceUsd: price, valueUsd: b.amount * price, source: m?.priceUsd.source ?? null };
    });
    const limits = (await readSpendingLimits(this.connection, this.limitAddresses)).map((l) => {
      const spec = this.tokens.find((t) => t.devnetMint === l.mint || t.mainnetMint === l.mint);
      const d = 10 ** (spec?.decimals ?? 0);
      return { ...l, symbol: spec?.symbol ?? l.mint.slice(0, 4), remaining: Number(l.remainingRaw) / d, amount: Number(l.amountRaw) / d };
    });
    return {
      at: new Date().toISOString(),
      vault: this.vault.toBase58(),
      multisig: this.multisigPda.toBase58(),
      agent: this.agentAddress,
      totalUsd: positions.reduce((s, p) => s + p.valueUsd, 0),
      positions: positions.sort((a, b) => b.valueUsd - a.valueUsd),
      limits,
    };
  }

  /**
   * Replays a real past hour for one token: finds the hour in the window when its price was furthest
   * from its fair price, and shows what a spot-price bot would have paid against what Payday does.
   * Read-only, and labelled as a replay. `poolOverride` lets you replay any mainnet pool.
   */
  async replay(symbol: string, opts: { before?: Date; days?: number; usd?: number } = {}): Promise<ReplayResult> {
    const spec = this.spec(symbol);
    if (!spec || spec.stable) throw new Error(`${symbol} is not a non-stable token in the price map.`);
    const m = (await this.cg.tokensMarket([spec.mainnetMint])).get(spec.mainnetMint);
    if (!m?.topPool) throw new Error(`Coingecko lists no pool for ${symbol}.`);
    const policy = this.policy();
    const hours = Math.min((opts.days ?? 7) * 24 + policy.vwap_hours, 1000);
    const c = await this.cg.poolCandles(m.topPool.address, "hour", {
      limit: hours,
      token: spec.mainnetMint,
      beforeTimestamp: opts.before ? Math.floor(opts.before.getTime() / 1000) : undefined,
    });
    const candles = c.value;
    // The hour with the largest gap between price and its trailing fair price.
    let best = -1;
    let bestGap = 0;
    for (let k = policy.vwap_hours; k < candles.length; k++) {
      const fair = vwap(candles, candles[k].t, policy.vwap_hours);
      if (!fair) continue;
      const gap = Math.abs(candles[k].close - fair) / fair;
      if (gap > bestGap) {
        bestGap = gap;
        best = k;
      }
    }
    if (best < 0) throw new Error(`Not enough ${symbol} history to replay.`);
    const at = candles[best];
    const when = new Date(at.t * 1000);
    const whenText = when.toISOString().replace("T", " ").slice(0, 16) + " UTC";
    const label = `REPLAY: real ${spec.symbol} prices at ${whenText} (pool ${m.topPool.name}). Liquidity is today's. No money moved.`;
    const evidence: Evidence = {
      symbol: spec.symbol,
      mint: spec.mainnetMint,
      at: at.t,
      spotUsd: { value: at.close, source: c.source, fetchedAt: c.fetchedAt },
      pool: m.topPool,
      candles: { ...c, value: candles.slice(0, best + 1) },
      trades: null, // the trades endpoint only covers recent days, so the replay leaves this check out
    };

    const payroll = this.payroll();
    const ownLines = payroll.lines.filter((l) => l.token.toUpperCase() === spec.symbol);
    const replayPayroll: Payroll = {
      ...payroll,
      lines: ownLines.length ? ownLines : [{ name: "Example contributor", role: "", wallet: payroll.lines[0].wallet, usd: opts.usd ?? 500, token: spec.symbol }],
    };
    const usdcSpec = this.tokens.find((t) => t.stable);
    const stable = usdcSpec ? (await this.cg.tokensMarket([usdcSpec.mainnetMint])).get(usdcSpec.mainnetMint) : undefined;
    const run = planRun({
      payroll: replayPayroll,
      policy,
      tokens: this.tokens,
      evidence: new Map([[spec.symbol, evidence]]),
      stablePrices: new Map(stable && usdcSpec ? [[usdcSpec.symbol, stable.priceUsd]] : []),
      at: when,
      fx: await this.fx(),
      replay: label,
    });
    run.id = `${run.id}-${spec.symbol.toLowerCase()}`;
    this.store.saveRun(run);

    const a = run.assessments[spec.symbol];
    const fairUsd = a.fairPriceUsd ?? at.close;
    const usd = replayPayroll.lines.reduce((s, l) => s + l.usd, 0);
    const laterIdx = Math.min(best + 6, candles.length - 1);
    return {
      run,
      comparison: {
        symbol: spec.symbol,
        at: whenText,
        pool: m.topPool.name,
        spotUsd: at.close,
        fairUsd,
        usd,
        naiveTokens: usd / at.close,
        fairTokens: usd / fairUsd,
        naiveValuePct: (fairUsd / at.close) * 100,
        later: laterIdx > best ? { hours: Math.round((candles[laterIdx].t - at.t) / 3600), priceUsd: candles[laterIdx].close } : null,
        source: c.source,
      },
    };
  }

  /**
   * Before members execute a payout proposal: has any token's fair price moved too far since the draft?
   * If so the payout would no longer match the promised USD, and the agent redrafts instead.
   */
  async driftCheck(index: string): Promise<{ ok: boolean; details: { symbol: string; draftUsd: number; nowUsd: number; driftPct: number }[] }> {
    const run = this.store.runForProposal(index);
    if (!run) return { ok: true, details: [] };
    const symbols = [...new Set(run.lines.filter((l) => l.proposal?.index === index).map((l) => l.paidIn))].filter((s) => !this.spec(s)?.stable);
    if (symbols.length === 0) return { ok: true, details: [] };
    const policy = this.policy();
    const { evidence } = await this.gather(symbols);
    const details = symbols.flatMap((s) => {
      const e = evidence.get(s);
      const draft = run.draftPrices[s];
      if (!e || !draft) return [];
      const now = assess(e, 0, policy).fairPriceUsd ?? e.spotUsd.value;
      return [{ symbol: s, draftUsd: draft, nowUsd: now, driftPct: ((now - draft) / draft) * 100 }];
    });
    return { ok: details.every((d) => Math.abs(d.driftPct) <= policy.max_drift_pct), details };
  }
}

