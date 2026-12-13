/**
 * The fair-price check. Pure functions, no network: given Coingecko evidence for one token,
 * decide whether it is safe to pay people in it right now, and at what price.
 *
 * Why: teams promise contributors "$500 in TOKEN". If the payout is priced off one pool's spot
 * price, anyone can pump or dump that pool before payday and the recipient gets shortchanged
 * (or the treasury overpays). And if the pool is thin, the recipient can't sell what they got
 * for anything near the promised value.
 */
import type { Candle, Sourced, Trade } from "./coingecko.js";
import type { Policy } from "./config.js";

export interface Evidence {
  symbol: string;
  mint: string; // mainnet mint the price comes from
  /** "Now" for this check: the live time, or a past hour in a replay. Unix seconds. */
  at: number;
  spotUsd: Sourced<number>; // Coingecko's token price
  pool: { address: string; name: string; reserveUsd: Sourced<number> } | null;
  candles: Sourced<Candle[]> | null; // hourly, newest last, priced in this token
  trades: Sourced<Trade[]> | null; // last day of pool trades
}

export interface Figure {
  id: string;
  label: string;
  value: number;
  unit: "usd" | "pct" | "count";
  source: string;
}

export interface Check {
  id: string;
  ok: boolean;
  text: string; // plain words, with the figure in it
}

export type Verdict = "pay" | "hold" | "usdc";

export interface Assessment {
  symbol: string;
  at: number;
  verdict: Verdict;
  reason: string;
  fairPriceUsd: number | null;
  basis: string; // how the fair price was worked out
  spotUsd: number;
  figures: Figure[];
  checks: Check[];
}

const pct = (n: number) => Math.round(n * 10) / 10;

/** Volume-weighted typical price over the last `hours` candles up to `at`. Null if there was no volume. */
export function vwap(candles: Candle[], at: number, hours: number): number | null {
  const from = at - hours * 3600;
  let pv = 0;
  let v = 0;
  for (const c of candles) {
    if (c.t < from || c.t > at) continue;
    const typical = (c.high + c.low + c.close) / 3;
    pv += typical * c.volume;
    v += c.volume;
  }
  return v > 0 ? pv / v : null;
}

/** Percent change from the close one hour before the latest candle to the latest close. */
export function move1h(candles: Candle[], at: number): number | null {
  const upTo = candles.filter((c) => c.t <= at);
  if (upTo.length < 2) return null;
  const a = upTo[upTo.length - 2].close;
  const b = upTo[upTo.length - 1].close;
  return a > 0 ? ((b - a) / a) * 100 : null;
}

/** The single wallet with the largest share of buy volume in the hour before `at`. */
export function topBuyer(trades: Trade[], at: number): { wallet: string; sharePct: number; buyUsd: number; count: number } | null {
  const byWallet = new Map<string, number>();
  let total = 0;
  let count = 0;
  for (const t of trades) {
    if (t.kind !== "buy" || t.at > at || t.at < at - 3600) continue;
    byWallet.set(t.wallet, (byWallet.get(t.wallet) ?? 0) + t.volumeUsd);
    total += t.volumeUsd;
    count++;
  }
  if (total <= 0) return null;
  const [wallet, usd] = [...byWallet.entries()].sort((a, b) => b[1] - a[1])[0];
  return { wallet, sharePct: (usd / total) * 100, buyUsd: total, count };
}

/**
 * Price impact if recipients sold `sellUsd` of the token into a constant-product pool holding
 * `reserveUsd` in total (half on each side): impact = x / (X + x).
 */
export function sellImpactPct(sellUsd: number, reserveUsd: number): number {
  const side = reserveUsd / 2;
  return side > 0 ? (sellUsd / (side + sellUsd)) * 100 : 100;
}

/**
 * Decides pay / hold / usdc for one token. `payoutUsd` is the total the team is about to pay in it.
 * Every figure keeps the Coingecko endpoint it came from, so a payslip can show its working.
 */
export function assess(e: Evidence, payoutUsd: number, policy: Policy): Assessment {
  const figures: Figure[] = [];
  const checks: Check[] = [];
  const spot = e.spotUsd.value;
  figures.push({ id: "spot", label: "Coingecko price now", value: spot, unit: "usd", source: e.spotUsd.source });

  const out = (verdict: Verdict, reason: string, fair: number | null, basis: string): Assessment => ({
    symbol: e.symbol,
    at: e.at,
    verdict,
    reason,
    fairPriceUsd: fair,
    basis,
    spotUsd: spot,
    figures,
    checks,
  });

  // 1. Liquidity: can recipients actually sell what they're paid?
  if (!e.pool) {
    checks.push({ id: "pool", ok: false, text: "Coingecko lists no Solana pool for this token." });
    return out(policy.thin_fallback, "No pool to sell into, so the payout would not be worth what was promised.", null, "none");
  }
  const reserve = e.pool.reserveUsd.value;
  figures.push({ id: "reserve", label: `Liquidity in ${e.pool.name}`, value: reserve, unit: "usd", source: e.pool.reserveUsd.source });
  const impact = sellImpactPct(payoutUsd, reserve);
  figures.push({ id: "impact", label: `Price impact if this payout were sold at once`, value: pct(impact), unit: "pct", source: e.pool.reserveUsd.source });
  const deepEnough = reserve >= policy.min_pool_reserve_usd;
  checks.push({
    id: "reserve",
    ok: deepEnough,
    text: `Biggest pool holds $${Math.round(reserve).toLocaleString("en-US")} (policy minimum $${policy.min_pool_reserve_usd.toLocaleString("en-US")}).`,
  });
  const sellable = impact <= policy.max_sell_impact_pct;
  checks.push({
    id: "impact",
    ok: sellable,
    text: `Selling the whole $${Math.round(payoutUsd).toLocaleString("en-US")} payout would move the price ${pct(impact)}% (policy maximum ${policy.max_sell_impact_pct}%).`,
  });

  // 2. Fair price: volume-weighted over the policy window, not one pool's spot.
  const candles = e.candles?.value ?? [];
  const fair = vwap(candles, e.at, policy.vwap_hours);
  const basis = fair ? `${policy.vwap_hours}-hour volume-weighted price in ${e.pool.name}` : "Coingecko price (no recent volume to average)";
  if (fair) figures.push({ id: "vwap", label: `${policy.vwap_hours}h volume-weighted price`, value: fair, unit: "usd", source: e.candles!.source });
  const fairPrice = fair ?? spot;

  if (!deepEnough || !sellable) {
    return out(
      policy.thin_fallback,
      !deepEnough ? "The token's pool is too thin to pay in." : "Recipients could not sell this payout without a big loss.",
      fairPrice,
      basis,
    );
  }

  // 3. Is someone moving the price right now?
  let disturbed: string | null = null;
  if (fair) {
    const div = ((spot - fair) / fair) * 100;
    figures.push({ id: "divergence", label: "Price now vs fair price", value: pct(div), unit: "pct", source: e.candles!.source });
    const ok = Math.abs(div) <= policy.max_divergence_pct;
    checks.push({ id: "divergence", ok, text: `Price now is ${pct(div)}% from the ${policy.vwap_hours}h fair price (policy maximum ±${policy.max_divergence_pct}%).` });
    if (!ok) disturbed = `The price is ${pct(Math.abs(div))}% ${div > 0 ? "above" : "below"} its ${policy.vwap_hours}-hour average.`;
  }
  const m = move1h(candles, e.at);
  if (m != null) {
    figures.push({ id: "move1h", label: "Move in the last hour", value: pct(m), unit: "pct", source: e.candles!.source });
    const ok = Math.abs(m) <= policy.max_move_1h_pct;
    checks.push({ id: "move1h", ok, text: `Price moved ${pct(m)}% in the last hour (policy maximum ±${policy.max_move_1h_pct}%).` });
    if (!ok && !disturbed) disturbed = `The price moved ${pct(m)}% in the last hour.`;
  }
  const tb = e.trades ? topBuyer(e.trades.value, e.at) : null;
  if (tb && e.trades) {
    figures.push({ id: "topbuyer", label: "Top wallet's share of last hour's buys", value: pct(tb.sharePct), unit: "pct", source: e.trades.source });
    const moving = m != null && Math.abs(m) > 5;
    const ok = !(moving && tb.sharePct > policy.max_buyer_share_pct);
    checks.push({
      id: "topbuyer",
      ok,
      text: `One wallet made ${pct(tb.sharePct)}% of the last hour's $${Math.round(tb.buyUsd).toLocaleString("en-US")} in buys${moving ? " while the price moved" : ""} (policy maximum ${policy.max_buyer_share_pct}% during a move).`,
    });
    if (!ok && !disturbed) disturbed = `One wallet made ${pct(tb.sharePct)}% of the last hour's buys while the price moved.`;
  }
  if (disturbed) return out("hold", `${disturbed} Paying now would not be fair, so the agent waits.`, fairPrice, basis);

  return out("pay", "Liquidity is deep enough and the price is steady.", fairPrice, basis);
}
