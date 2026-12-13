import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { payslip, startWeb } from "../src/web.js";
import { loadConfig } from "../src/config.js";
import { planRun } from "../src/payroll.js";
import { NOW, evidence, payroll, policy, tokens } from "./fixtures.js";

const run = planRun({
  payroll,
  policy,
  tokens,
  evidence: new Map([
    ["BONK", evidence({ symbol: "BONK", price: 0.00002 })],
    ["JUP", evidence({ symbol: "JUP", price: 0.5 })],
    ["THIN", evidence({ symbol: "THIN", price: 1 })],
  ]),
  stablePrices: new Map([["USDC", { value: 1, source: "GET x", fetchedAt: "" }]]),
  at: new Date(NOW * 1000),
  fx: { currency: "NGN", perUsd: 1500, source: "GET /simple/price" },
});
run.lines[0].status = "paid";
run.lines[0].signature = "5igSig";
run.lines[1].status = "proposed";
run.lines[1].proposal = { index: "3", address: Keypair.generate().publicKey.toBase58() };
run.draftPrices.JUP = 0.5;

describe("payslip", () => {
  it("shows what was owed, what was paid, the local value and the evidence", () => {
    const s = payslip(run, 0, "devnet")!;
    expect(s.line.name).toBe("Ada");
    expect(s.local?.value).toBe(180_000); // $120 at 1,500 NGN per dollar
    expect(s.links.tx).toContain("/tx/5igSig?cluster=devnet");
    expect(s.assessment?.figures.length).toBeGreaterThan(3);
    expect(s.attribution).toBe("Data by Coingecko API");
    expect(payslip(run, 99, "devnet")).toBeNull();
  });
});

describe("web app", () => {
  it("serves the app, payslips, and unsigned member transactions; blocks execute after a price drift", async () => {
    const multisigPda = Keypair.generate().publicKey;
    const member = Keypair.generate().publicKey;
    let drift = { ok: true, details: [] as { symbol: string; draftUsd: number; nowUsd: number; driftPct: number }[] };
    const agent = {
      multisigPda,
      vault: multisig.getVaultPda({ multisigPda, index: 0 })[0],
      connection: { getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }) },
      payroll: () => payroll,
      policy: () => policy,
      driftCheck: async () => drift,
      replay: async (symbol: string) => ({ run, comparison: { symbol } }),
    };
    const store = { state: { runs: [run] }, run: (id: string) => (id === run.id ? run : undefined), lastLiveRun: () => run };
    const server = startWeb({ ...loadConfig({}), WEB_PORT: 0 }, agent as never, store as never);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      expect(await (await fetch(`${base}/`)).text()).toContain("Payday");
      expect(await (await fetch(`${base}/slip/${run.id}/0`)).text()).toContain("Payday"); // app route
      expect((await fetch(`${base}/vendor/web3.js`)).status).toBe(200);
      expect((await fetch(`${base}/manifest.webmanifest`)).headers.get("content-type")).toContain("manifest");
      const ov = await (await fetch(`${base}/api/overview`)).json();
      expect(ov.team).toBe("Test DAO");
      expect((await (await fetch(`${base}/api/slip/${run.id}/1`)).json()).line.name).toBe("Tunde");
      expect((await (await fetch(`${base}/api/replay?symbol=bonk`)).json()).comparison.symbol).toBe("BONK");
      expect((await fetch(`${base}/api/replay?symbol=../x`)).status).toBe(400);

      const { transaction } = await (await fetch(`${base}/api/proposals/3/approve?member=${member.toBase58()}`)).json();
      const tx = VersionedTransaction.deserialize(Buffer.from(transaction, "base64"));
      const keys = tx.message.staticAccountKeys.map((k: PublicKey) => k.toBase58());
      expect(keys[0]).toBe(member.toBase58()); // the member pays and signs
      expect(keys).toContain(multisig.PROGRAM_ID.toBase58());
      expect(tx.signatures.every((s) => s.every((b) => b === 0))).toBe(true); // unsigned

      drift = { ok: false, details: [{ symbol: "JUP", draftUsd: 0.5, nowUsd: 0.56, driftPct: 12 }] };
      const blocked = await fetch(`${base}/api/proposals/3/execute?member=${member.toBase58()}`);
      expect(blocked.status).toBe(409);
      expect((await blocked.json()).error).toMatch(/JUP's fair price moved 12.0%/);

      expect(await (await fetch(`${base}/..%2fpackage.json`)).text()).not.toContain('"name"'); // never a repo file
    } finally {
      server.close();
    }
  });
});
