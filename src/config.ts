import { readFileSync, existsSync } from "node:fs";
import { z } from "zod";

/** Loads .env-style settings from process.env (docker compose passes .env through). */
const Env = z.object({
  COINGECKO_API_KEY: z.string().default(""),
  COINGECKO_PLAN: z.enum(["pro", "demo"]).default("pro"),
  SOLANA_RPC_URL: z.string().default("https://api.devnet.solana.com"),
  MULTISIG_ADDRESS: z.string().default(""),
  /** Comma-separated Squads spending-limit accounts the agent may use. setup:devnet fills this in data/devnet.json. */
  SPENDING_LIMITS: z.string().default(""),
  TELEGRAM_BOT_TOKEN: z.string().default(""),
  /** Local currency shown on payslips next to USD (any Coingecko vs_currency, e.g. ngn, kes, inr, eur). */
  LOCAL_CURRENCY: z.string().default("ngn"),
  /** Public address of the web app, used in payslip links sent to Telegram. */
  PUBLIC_URL: z.string().default("http://localhost:8080"),
  /** How often the agent checks whether payday is due or a held payment can go out. */
  CHECK_INTERVAL_MIN: z.coerce.number().default(15),
  /** Claude writes the run summary when this is set (takes priority over LLM_BASE_URL). */
  ANTHROPIC_API_KEY: z.string().default(""),
  ANTHROPIC_MODEL: z.string().default("claude-opus-5-5"),
  LLM_BASE_URL: z.string().default(""),
  LLM_API_KEY: z.string().default(""),
  LLM_MODEL: z.string().default(""),
  WEB_PORT: z.coerce.number().default(8080),
  /** Comma-separated wallet addresses (e.g. Phantom) that setup:devnet adds as members; the first is also paid. */
  HUMAN_WALLETS: z.string().default(""),
  DATA_DIR: z.string().default("data"),
  CONFIG_DIR: z.string().default("config"),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return Env.parse(env);
}

/** A token the treasury may pay in. Devnet mints are priced as their mainnet twin. */
export const TokenSpec = z.object({
  symbol: z.string(),
  devnetMint: z.string(),
  mainnetMint: z.string(),
  decimals: z.number().int(),
  stable: z.boolean(),
});
export type TokenSpec = z.infer<typeof TokenSpec>;

export const PriceMap = z.object({ tokens: z.array(TokenSpec) });
export type PriceMap = z.infer<typeof PriceMap>;

/** Who gets paid, how much in USD, and in which token. */
export const PayrollLine = z.object({
  name: z.string(),
  role: z.string().default(""),
  wallet: z.string(),
  usd: z.number().positive(),
  token: z.string(), // symbol from the price map
});
export type PayrollLine = z.infer<typeof PayrollLine>;

export const Payroll = z.object({
  team: z.string().default("Our team"),
  /** Payday: day of week (0 = Sunday) and hour in UTC. */
  schedule: z.object({ weekday: z.number().int().min(0).max(6), hour_utc: z.number().int().min(0).max(23) }),
  lines: z.array(PayrollLine).min(1),
});
export type Payroll = z.infer<typeof Payroll>;

/** The team's pay policy. Every threshold is checked against Coingecko data before money moves. */
export const Policy = z.object({
  /** Recipients are paid at the 24-hour volume-weighted price, not whatever one pool says this minute. */
  vwap_hours: z.number().int().min(1).max(168).default(24),
  /** Hold a token if its live price is this far from the fair price. */
  max_divergence_pct: z.number().default(12),
  /** Hold a token if its price moved this much in the last hour. */
  max_move_1h_pct: z.number().default(15),
  /** Hold if one wallet made this share of the last hour's buys while the price moved more than 5%. */
  max_buyer_share_pct: z.number().default(50),
  /** Pay in USDC instead if recipients selling their pay would move the price more than this. */
  max_sell_impact_pct: z.number().default(3),
  /** Pay in USDC instead if the token's biggest pool holds less than this. */
  min_pool_reserve_usd: z.number().default(25_000),
  /** What to do with a token that is too thin to pay in: switch to USDC, or wait. */
  thin_fallback: z.enum(["usdc", "hold"]).default("usdc"),
  /** After holding this long, a disturbed token is paid in USDC (if thin_fallback is usdc) or left to members. */
  max_hold_hours: z.number().default(24),
  /** The agent pays a line itself (through the on-chain spending limit) up to this many USD. Larger lines need members. */
  autopay_max_usd: z.number().default(250),
  /** Members can't execute a payout proposal if the token's fair price moved more than this since it was drafted. */
  max_drift_pct: z.number().default(5),
});
export type Policy = z.infer<typeof Policy>;

export function readJson<T>(path: string, schema: z.ZodType<T>, fallbackPath?: string): T {
  const p = existsSync(path) ? path : fallbackPath;
  if (!p || !existsSync(p)) throw new Error(`Missing ${path}`);
  return schema.parse(JSON.parse(readFileSync(p, "utf8")));
}
