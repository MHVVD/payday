import { describe, expect, it } from "vitest";
import { paydayDue, planRun } from "../src/payroll.js";
import { limitFor, chunk, toRaw, type LimitInfo } from "../src/squads.js";
import { numbersAreGrounded, runNumbers, runText } from "../src/explain.js";
import { payroll, policy, tokens, evidence, pumpedCandles, NOW } from "./fixtures.js";

const usdc = new Map([["USDC", { value: 1, source: "GET /onchain/networks/solana/tokens/multi/x", fetchedAt: "" }]]);
const fx = { currency: "NGN", perUsd: 1500, source: "GET /simple/price" };

function plan(ev: Parameters<typeof evidence>[0][], extra: Partial<Parameters<typeof planRun>[0]> = {}) {
  return planRun({
    payroll,
    policy,
    tokens,
    evidence: new Map(ev.map((e) => [e.symbol, evidence(e)])),
    stablePrices: usdc,
    at: new Date(NOW * 1000),
    fx,
    ...extra,
  });
}

describe("pay run", () => {
  it("prices each line at the fair price, routes small lines to the agent and big ones to members", () => {
    const run = plan([
      { symbol: "BONK", price: 0.00002 },
      { symbol: "JUP", price: 0.5 },
      { symbol: "THIN", price: 1, reserve: 8_000 },
    ]);
    const [ada, tunde, bola] = run.lines;
    expect(ada.amount).toBeCloseTo(120 / 0.00002, 0);
    expect(ada.route).toBe("autopay");
    expect(tunde.amount).toBeCloseTo(1800, 3);
    expect(tunde.route).toBe("proposal");
    expect(bola.paidIn).toBe("USDC"); // THIN is too thin to pay in
    expect(bola.amount).toBe(200);
    expect(run.totals.usd).toBe(1220);
  });

  it("holds lines in a pumped token, then pays them in USDC once the hold limit passes", () => {
    const ev = [
      { symbol: "BONK", price: 1.4, candles: pumpedCandles(1, 40) },
      { symbol: "JUP", price: 0.5 },
      { symbol: "THIN", price: 1 },
    ];
    const held = plan(ev);
    expect(held.lines[0].status).toBe("held");
    expect(held.lines[0].naiveAmount).toBeCloseTo(120 / 1.4); // what a spot-price bot would have sent
    const later = plan(ev, { heldSince: { BONK: new Date((NOW - 25 * 3600) * 1000).toISOString() } });
    expect(later.lines[0].paidIn).toBe("USDC");
    expect(later.lines[0].reason).toMatch(/waited 25 hours/);
  });

  it("writes a report whose numbers all come from the run", () => {
    const run = plan([{ symbol: "BONK", price: 0.00002 }, { symbol: "JUP", price: 0.5 }, { symbol: "THIN", price: 1 }], { dryRun: true });
    const text = runText(run, "https://payday.example");
    expect(text).toContain("Data by Coingecko API");
    expect(text).toContain("no money moved");
    expect(numbersAreGrounded("Ada gets $120 and Tunde $900.", runNumbers(run))).toBe(true);
    expect(numbersAreGrounded("Ada gets $150.", runNumbers(run))).toBe(false); // an invented figure is rejected
  });
});

describe("spending limits", () => {
  const lim: LimitInfo = { address: "L", mint: "M", remainingRaw: 1000n, amountRaw: 1000n, period: "week", members: ["agent"], destinations: ["W1"] };
  it("only uses a limit the chain would accept", () => {
    expect(limitFor([lim], "agent", "M", "W1", 500n)).toBe(lim);
    expect(limitFor([lim], "agent", "M", "W2", 500n)).toBeNull(); // not an allowed destination
    expect(limitFor([lim], "agent", "M", "W1", 1500n)).toBeNull(); // over what is left this week
    expect(limitFor([lim], "stranger", "M", "W1", 1n)).toBeNull();
    expect(limitFor([{ ...lim, destinations: [] }], "agent", "M", "W9", 1n)).not.toBeNull(); // no list = any destination
  });
  it("rounds payouts down and splits proposals", () => {
    expect(toRaw(1.23456789, 6)).toBe(1234567n);
    expect(chunk([1, 2, 3, 4, 5], 4)).toEqual([[1, 2, 3, 4], [5]]);
  });
});

describe("schedule", () => {
  it("knows when payday is due", () => {
    const fri = new Date("2026-12-11T12:00:00Z"); // a Friday, after 11:00 UTC
    expect(paydayDue({ weekday: 5, hour_utc: 11 }, fri, null)).toBe(true);
    expect(paydayDue({ weekday: 5, hour_utc: 11 }, fri, "2026-12-11T11:05:00Z")).toBe(false);
    expect(paydayDue({ weekday: 5, hour_utc: 11 }, new Date("2026-12-12T09:00:00Z"), "2026-12-04T11:05:00Z")).toBe(true);
    expect(paydayDue({ weekday: 5, hour_utc: 11 }, new Date("2026-12-11T10:00:00Z"), "2026-12-04T11:05:00Z")).toBe(false);
  });
});
