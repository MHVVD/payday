import { describe, expect, it } from "vitest";
import { assess, move1h, sellImpactPct, topBuyer, vwap } from "../src/pricing.js";
import { NOW, evidence, flatCandles, policy, pumpedCandles } from "./fixtures.js";

describe("fair price", () => {
  it("averages typical prices by volume over the window", () => {
    const c = flatCandles(2);
    expect(vwap(c, NOW, 24)).toBeCloseTo(2, 6);
    c[c.length - 1] = { ...c[c.length - 1], high: 4, low: 4, close: 4, volume: 240_000 }; // as much volume as the other 24 hours
    expect(vwap(c, NOW, 24)).toBeCloseTo(3, 2);
  });

  it("measures the last hour's move and sell impact", () => {
    expect(move1h(pumpedCandles(1, 40), NOW)).toBeCloseTo(40);
    expect(sellImpactPct(10_000, 2_000_000)).toBeCloseTo(0.995, 2); // $10k into a $1M side
    expect(sellImpactPct(10_000, 0)).toBe(100);
  });

  it("finds the wallet behind most of the last hour's buys", () => {
    const tb = topBuyer(
      [
        { at: NOW - 60, kind: "buy", wallet: "whale", volumeUsd: 9000 },
        { at: NOW - 120, kind: "buy", wallet: "a", volumeUsd: 1000 },
        { at: NOW - 30, kind: "sell", wallet: "b", volumeUsd: 50_000 },
        { at: NOW - 7200, kind: "buy", wallet: "old", volumeUsd: 1e6 },
      ],
      NOW,
    );
    expect(tb?.wallet).toBe("whale");
    expect(tb?.sharePct).toBeCloseTo(90);
  });
});

describe("assess", () => {
  it("pays at the fair price when liquidity is deep and the price is steady", () => {
    const a = assess(evidence({ symbol: "BONK", price: 0.00002 }), 500, policy);
    expect(a.verdict).toBe("pay");
    expect(a.fairPriceUsd).toBeCloseTo(0.00002, 9);
    expect(a.checks.every((c) => c.ok)).toBe(true);
    expect(a.figures.every((f) => f.source.startsWith("GET /"))).toBe(true); // every figure has its Coingecko source
  });

  it("holds a token that was just pumped, and says why with the figure", () => {
    const a = assess(evidence({ symbol: "BONK", price: 1.4, candles: pumpedCandles(1, 40) }), 500, policy);
    expect(a.verdict).toBe("hold");
    expect(a.reason).toMatch(/above its 24-hour average/);
    expect(a.fairPriceUsd!).toBeLessThan(1.1); // the pump barely moves the 24h fair price
  });

  it("holds when one wallet is driving a move, even inside the price limits", () => {
    const trades = [
      { at: NOW - 100, kind: "buy" as const, wallet: "whale", volumeUsd: 8000 },
      { at: NOW - 200, kind: "buy" as const, wallet: "x", volumeUsd: 2000 },
    ];
    const a = assess(evidence({ symbol: "BONK", price: 1.08, candles: pumpedCandles(1, 8), trades }), 500, policy);
    expect(a.verdict).toBe("hold");
    expect(a.reason).toMatch(/One wallet made 80% of the last hour's buys/);
  });

  it("switches to USDC when recipients could not sell the payout", () => {
    const thin = assess(evidence({ symbol: "THIN", price: 1, reserve: 10_000 }), 200, policy);
    expect(thin.verdict).toBe("usdc");
    const deepButBig = assess(evidence({ symbol: "THIN", price: 1, reserve: 100_000 }), 5_000, policy);
    expect(deepButBig.verdict).toBe("usdc"); // $5k into a $50k side moves the price ~9%
    expect(assess(evidence({ symbol: "THIN", price: 1, reserve: 10_000 }), 200, { ...policy, thin_fallback: "hold" }).verdict).toBe("hold");
  });
});
