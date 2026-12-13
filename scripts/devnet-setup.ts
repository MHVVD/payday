/**
 * One-time devnet setup:
 *  - creates keypairs for the agent, two demo members and three demo contributors (in data/)
 *  - creates a 2-of-N Squads v4 multisig: human members can do everything, the agent can only propose.
 *    Wallets in HUMAN_WALLETS (e.g. your Phantom accounts) become members, so you can approve in the web app;
 *    demo keypairs fill in so there are always at least two. The first HUMAN_WALLETS address is also on the payroll.
 *  - creates devnet mock tokens that stand for mainnet USDC, BONK, JUP and WIF, and funds the vault
 *  - gives the agent weekly Squads spending limits for USDC, BONK and WIF, paid only to the contributors' wallets
 *  - writes config/payroll.json and data/devnet.json
 *
 * Usage: npm run setup:devnet   (needs SOLANA_RPC_URL pointing at devnet and COINGECKO_API_KEY)
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import * as multisig from "@sqds/multisig";
import { loadConfig, PriceMap, readJson, type Payroll } from "../src/config.js";
import { Coingecko } from "../src/coingecko.js";

const cfg = loadConfig();
const DATA = cfg.DATA_DIR;
mkdirSync(DATA, { recursive: true });

/** What the vault starts with, in USD. */
const ALLOCATION_USD: Record<string, number> = { USDC: 5000, BONK: 3000, JUP: 3000, WIF: 2000 };
/** Weekly amount, in USD at setup prices, the agent may pay on its own in each token. JUP has none, so JUP pay always goes to members. */
const WEEKLY_LIMIT_USD: Record<string, number> = { USDC: 600, BONK: 600, WIF: 600 };

function keypair(name: string): Keypair {
  const p = join(DATA, `${name}.json`);
  if (existsSync(p)) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, "utf8"))));
  const k = Keypair.generate();
  writeFileSync(p, JSON.stringify(Array.from(k.secretKey)));
  return k;
}

async function main() {
  if (!cfg.SOLANA_RPC_URL.includes("devnet")) throw new Error("This script only runs against devnet.");
  const connection = new Connection(cfg.SOLANA_RPC_URL, "confirmed");
  const agent = keypair("agent");
  const humans = cfg.HUMAN_WALLETS.split(",").map((s) => s.trim()).filter(Boolean).map((s) => new PublicKey(s));
  const demoMembers = [keypair("member1"), keypair("member2")].slice(0, Math.max(0, 2 - humans.length));
  const memberKeys = [...humans, ...demoMembers.map((m) => m.publicKey)];
  const contributors = [
    { name: "Ada", role: "Designer", usd: 120, token: "BONK", key: keypair("contributor-ada").publicKey },
    { name: "Chioma", role: "Writer", usd: 180, token: "WIF", key: keypair("contributor-chioma").publicKey },
    { name: "Tunde", role: "Developer", usd: 900, token: "JUP", key: keypair("contributor-tunde").publicKey },
    ...(humans[0] ? [{ name: "You", role: "Community", usd: 60, token: "BONK", key: humans[0] }] : []),
  ];

  console.log(`Agent: ${agent.publicKey.toBase58()}`);
  let bal = await connection.getBalance(agent.publicKey);
  if (bal < 1.5 * LAMPORTS_PER_SOL) {
    try {
      const sig = await connection.requestAirdrop(agent.publicKey, 2 * LAMPORTS_PER_SOL);
      await connection.confirmTransaction(sig, "confirmed");
      bal = await connection.getBalance(agent.publicKey);
    } catch {
      console.error(
        `Airdrop failed (devnet faucet limits). Send 2 devnet SOL to ${agent.publicKey.toBase58()} from https://faucet.solana.com and run this again.`,
      );
      process.exit(1);
    }
  }

  const createKey = Keypair.generate();
  const [multisigPda] = multisig.getMultisigPda({ createKey: createKey.publicKey });
  const [vault] = multisig.getVaultPda({ multisigPda, index: 0 });

  // Members get a little SOL for fees; the vault gets some for recipients' token-account rent.
  const fund = new Transaction();
  for (const k of memberKeys) fund.add(SystemProgram.transfer({ fromPubkey: agent.publicKey, toPubkey: k, lamports: 0.05 * LAMPORTS_PER_SOL }));
  fund.add(SystemProgram.transfer({ fromPubkey: agent.publicKey, toPubkey: vault, lamports: 0.1 * LAMPORTS_PER_SOL }));
  await sendAndConfirmTransaction(connection, fund, [agent]);

  // The setup key is the config authority only long enough to add spending limits, then hands it back to the members.
  const [programConfigPda] = multisig.getProgramConfigPda({});
  const programConfig = await multisig.accounts.ProgramConfig.fromAccountAddress(connection, programConfigPda);
  const { Permission, Permissions } = multisig.types;
  const createSig = await multisig.rpc.multisigCreateV2({
    connection,
    treasury: programConfig.treasury,
    createKey,
    creator: agent,
    multisigPda,
    configAuthority: agent.publicKey,
    threshold: 2,
    members: [
      ...memberKeys.map((key) => ({ key, permissions: Permissions.all() })),
      { key: agent.publicKey, permissions: Permissions.fromPermissions([Permission.Initiate]) },
    ],
    timeLock: 0,
    rentCollector: null,
  });
  await connection.confirmTransaction(createSig, "confirmed");
  console.log(`Multisig: ${multisigPda.toBase58()}\nVault:    ${vault.toBase58()}`);

  // Mock tokens, priced as their mainnet twins.
  const map = readJson(join(cfg.CONFIG_DIR, "price-map.json"), PriceMap, join(cfg.CONFIG_DIR, "price-map.example.json"));
  const cg = new Coingecko(cfg.COINGECKO_API_KEY, cfg.COINGECKO_PLAN);
  const market = await cg.tokensMarket(map.tokens.filter((t) => ALLOCATION_USD[t.symbol]).map((t) => t.mainnetMint));
  const spendingLimits: string[] = [];
  for (const t of map.tokens) {
    const usd = ALLOCATION_USD[t.symbol];
    if (!usd || t.devnetMint === "native") continue;
    const price = market.get(t.mainnetMint)?.priceUsd.value;
    if (!price) throw new Error(`No Coingecko price for ${t.symbol}`);
    const mint = await createMint(connection, agent, agent.publicKey, null, t.decimals);
    const ata = await getOrCreateAssociatedTokenAccount(connection, agent, mint, vault, true);
    const amount = usd / price;
    await mintTo(connection, agent, mint, ata.address, agent, BigInt(Math.floor(amount * 10 ** t.decimals)));
    t.devnetMint = mint.toBase58();
    console.log(`${t.symbol.padEnd(5)} mock mint ${t.devnetMint}: ${amount.toFixed(2)} tokens ≈ $${usd} at $${price}`);

    const limitUsd = WEEKLY_LIMIT_USD[t.symbol];
    if (!limitUsd) continue;
    const limitKey = Keypair.generate().publicKey;
    const [spendingLimit] = multisig.getSpendingLimitPda({ multisigPda, createKey: limitKey });
    const sig = await multisig.rpc.multisigAddSpendingLimit({
      connection,
      feePayer: agent,
      multisigPda,
      configAuthority: agent.publicKey,
      spendingLimit,
      rentPayer: agent,
      createKey: limitKey,
      vaultIndex: 0,
      mint,
      amount: BigInt(Math.floor((limitUsd / price) * 10 ** t.decimals)),
      period: multisig.types.Period.Week,
      members: [agent.publicKey],
      destinations: contributors.map((c) => c.key),
      memo: `Payday agent weekly limit for ${t.symbol}`,
    });
    await connection.confirmTransaction(sig, "confirmed");
    spendingLimits.push(spendingLimit.toBase58());
    console.log(`      agent may pay up to ≈$${limitUsd} of ${t.symbol} a week, only to the ${contributors.length} contributors`);
  }

  // From now on only the members (by vote) can change the multisig.
  const handBack = await multisig.rpc.multisigSetConfigAuthority({
    connection,
    feePayer: agent,
    multisigPda,
    configAuthority: agent.publicKey,
    newConfigAuthority: PublicKey.default,
  });
  await connection.confirmTransaction(handBack, "confirmed");

  const payroll: Payroll = {
    team: "Demo DAO",
    schedule: { weekday: 5, hour_utc: 11 },
    lines: contributors.map((c) => ({ name: c.name, role: c.role, wallet: c.key.toBase58(), usd: c.usd, token: c.token })),
  };
  writeFileSync(join(cfg.CONFIG_DIR, "price-map.json"), JSON.stringify(map, null, 2));
  writeFileSync(join(cfg.CONFIG_DIR, "payroll.json"), JSON.stringify(payroll, null, 2));
  writeFileSync(
    join(DATA, "devnet.json"),
    JSON.stringify(
      {
        multisig: multisigPda.toBase58(),
        vault: vault.toBase58(),
        agent: agent.publicKey.toBase58(),
        members: memberKeys.map((k) => k.toBase58()),
        demoMembers: demoMembers.map((m) => m.publicKey.toBase58()),
        spendingLimits,
        note: "Devnet only. Mock tokens are priced as their mainnet twins via Coingecko.",
      },
      null,
      2,
    ),
  );
  console.log("Done. Wrote config/price-map.json, config/payroll.json and data/devnet.json.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
