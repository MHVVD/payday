import type { Candle, Trade } from "../src/coingecko.js";
import { Policy, type Payroll, type TokenSpec } from "../src/config.js";
import type { Evidence } from "../src/pricing.js";

export const policy = Policy.parse({});
export const NOW = 1_765_000_000; // a fixed "now", unix seconds

/** 26 hourly candles ending at NOW, flat at `price` with steady volume. */
export function flatCandles(price: number, volume = 10_000): Candle[] {
  return Array.from({ length: 26 }, (_, k) => {
    const t = NOW - (25 - k) * 3600;
    return { t, open: price, high: price * 1.01, low: price * 0.99, close: price, volume };
  });
}

/** Flat, then the last candle jumps by `jumpPct` on heavy volume. */
export function pumpedCandles(price: number, jumpPct: number): Candle[] {
  const c = flatCandles(price);
  const p = price * (1 + jumpPct / 100);
  c[c.length - 1] = { t: NOW, open: price, high: p, low: price, close: p, volume: 15_000 };
  return c;
}

export function evidence(e: Partial<Evidence> & { symbol: string; price: number; candles?: Candle[]; trades?: Trade[]; reserve?: number }): Evidence {
  const src = (s: string) => ({ source: s, fetchedAt: "2026-12-12T20:00:00Z" });
  return {
    symbol: e.symbol,
    mint: e.symbol + "Mint",
    at: NOW,
    spotUsd: { value: e.price, ...src("GET /onchain/networks/solana/tokens/multi/x") },
    pool: { address: "Pool" + e.symbol, name: `${e.symbol} / SOL`, reserveUsd: { value: e.reserve ?? 2_000_000, ...src("GET /onchain/networks/solana/tokens/multi/x") } },
    candles: { value: e.candles ?? flatCandles(e.price), ...src("GET /onchain/networks/solana/pools/P/ohlcv/hour") },
    trades: e.trades ? { value: e.trades, ...src("GET /onchain/networks/solana/pools/P/trades") } : null,
  };
}

export const tokens: TokenSpec[] = [
  { symbol: "USDC", devnetMint: "", mainnetMint: "USDCmint", decimals: 6, stable: true },
  { symbol: "BONK", devnetMint: "", mainnetMint: "BONKmint", decimals: 5, stable: false },
  { symbol: "JUP", devnetMint: "", mainnetMint: "JUPmint", decimals: 6, stable: false },
  { symbol: "THIN", devnetMint: "", mainnetMint: "THINmint", decimals: 6, stable: false },
];

export const payroll: Payroll = {
  team: "Test DAO",
  schedule: { weekday: 5, hour_utc: 11 },
  lines: [
    { name: "Ada", role: "Designer", wallet: "W1", usd: 120, token: "BONK" },
    { name: "Tunde", role: "Developer", wallet: "W2", usd: 900, token: "JUP" },
    { name: "Bola", role: "Writer", wallet: "W3", usd: 200, token: "THIN" },
  ],
};
