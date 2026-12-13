import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { Coingecko } from "../src/coingecko.js";
import { loadConfig } from "../src/config.js";
import { PaydayAgent } from "../src/agent.js";
import { Store } from "../src/store.js";

const MINTS: Record<string, { symbol: string; price: number; pool: string; reserve: number }> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: "USDC", price: 1, pool: "PUSDC", reserve: 9e7 },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: { symbol: "BONK", price: 0.00002, pool: "PBONK", reserve: 4e6 },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: { symbol: "JUP", price: 0.5, pool: "PJUP", reserve: 6e6 },
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: { symbol: "WIF", price: 1.2, pool: "PWIF", reserve: 3e6 },
};

/** Answers like the Coingecko API, so the agent's parsing is tested end to end without the network. */
function fakeCoingecko(calls: string[]) {
  const now = Math.floor(Date.now() / 1000);
  const fetcher = async (url: string) => {
    calls.push(url);
    const u = new URL(url);
    const body = (() => {
      let m = u.pathname.match(/tokens\/multi\/(.+)$/);
      if (m) {
        const mints = m[1].split(",");
        return {
          data: mints.map((a) => ({
            id: `solana_${a}`,
            attributes: { address: a, symbol: MINTS[a].symbol, price_usd: String(MINTS[a].price), volume_usd: { h24: "123456" } },
            relationships: { top_pools: { data: [{ id: `solana_${MINTS[a].pool}`, type: "pool" }] } },
          })),
          included: mints.map((a) => ({ id: `solana_${MINTS[a].pool}`, type: "pool", attributes: { address: MINTS[a].pool, name: `${MINTS[a].symbol} / SOL`, reserve_in_usd: String(MINTS[a].reserve) } })),
        };
      }
      m = u.pathname.match(/pools\/(\w+)\/ohlcv\/hour$/);
      if (m) {
        const entry = Object.values(MINTS).find((x) => x.pool === m![1])!;
        const p = entry.price;
        // newest first, as Coingecko sends it; the last hour of WIF is a 40% pump
        const list = Array.from({ length: 26 }, (_, k) => {
          const t = now - k * 3600;
          const close = entry.symbol === "WIF" && k === 0 ? p * 1.4 : p;
          return [t, p, close * 1.01, p * 0.99, close, 5000];
        });
        return { data: { attributes: { ohlcv_list: list } } };
      }
      if (u.pathname.endsWith("/trades")) return { data: [{ attributes: { block_timestamp: new Date().toISOString(), kind: "buy", tx_from_address: "w", volume_in_usd: "10" } }] };
      if (u.pathname.endsWith("/simple/price")) return { "usd-coin": { usd: 1, ngn: 1480 } };
      throw new Error(`unexpected ${url}`);
    })();
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return new Coingecko("test-key", "pro", fetcher as never);
}

describe("agent with Coingecko responses", () => {
  it("plans a run from real-shaped API data: pays BONK and JUP at the fair price, holds pumped WIF", async () => {
    const dir = mkdtempSync(join(tmpdir(), "payday-"));
    const cfg = { ...loadConfig({}), MULTISIG_ADDRESS: Keypair.generate().publicKey.toBase58(), DATA_DIR: dir, CONFIG_DIR: "config" };
    const calls: string[] = [];
    const agent = new PaydayAgent(cfg, new Store(dir), { cg: fakeCoingecko(calls) });
    // The example payroll pays Ada in BONK, Chioma in WIF and Tunde in JUP.
    const run = await agent.payday({ dryRun: true });
    const by = Object.fromEntries(run.lines.map((l) => [l.name, l]));
    expect(by.Ada.status).toBe("planned");
    expect(by.Ada.route).toBe("autopay");
    expect(by.Ada.amount).toBeGreaterThan(5_000_000);
    expect(by.Tunde.route).toBe("proposal");
    expect(by.Chioma.status).toBe("held");
    expect(run.assessments.WIF.reason).toMatch(/moved 40% in the last hour/);
    expect(run.fx?.perUsd).toBe(1480);
    // candles and trades are asked for in the paid token, with the pro key header
    expect(calls.some((c) => c.includes("/ohlcv/hour") && c.includes("token=DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"))).toBe(true);
    expect(calls.some((c) => c.includes("/trades?token="))).toBe(true);
    expect(calls.every((c) => c.startsWith("https://pro-api.coingecko.com/api/v3"))).toBe(true);
  });
});
