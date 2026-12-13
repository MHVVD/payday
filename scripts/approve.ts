/**
 * Demo helper: the demo member keypairs approve a payroll proposal, and one executes it once it has enough approvals.
 * If you added your own wallets with HUMAN_WALLETS, approve and execute in the web app instead (or after this).
 *
 * Usage: npm run approve -- <transactionIndex>
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { loadConfig } from "../src/config.js";

const cfg = loadConfig();
const load = (name: string) =>
  Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(cfg.DATA_DIR, `${name}.json`), "utf8"))));

async function main() {
  const index = BigInt(process.argv[2] ?? "0");
  if (index <= 0n) throw new Error("Usage: npm run approve -- <transactionIndex>");
  const devnetPath = join(cfg.DATA_DIR, "devnet.json");
  const devnet = existsSync(devnetPath) ? JSON.parse(readFileSync(devnetPath, "utf8")) : {};
  const multisigPda = new PublicKey(cfg.MULTISIG_ADDRESS || devnet.multisig);
  const connection = new Connection(cfg.SOLANA_RPC_URL, "confirmed");
  const demo: string[] = devnet.demoMembers ?? devnet.members ?? [];
  const members = ["member1", "member2"].map(load).filter((k) => demo.includes(k.publicKey.toBase58()));
  if (members.length === 0) throw new Error("No demo member keys in data/. Approve in the web app with your wallet.");

  for (const m of members) {
    const sig = await multisig.rpc.proposalApprove({ connection, feePayer: m, member: m, multisigPda, transactionIndex: index });
    await connection.confirmTransaction(sig, "confirmed");
    console.log(`${m.publicKey.toBase58().slice(0, 6)}… approved proposal #${index}: ${sig}`);
  }
  const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex: index });
  const proposal = await multisig.accounts.Proposal.fromAccountAddress(connection, proposalPda);
  if (proposal.status.__kind !== "Approved") {
    console.log(`Proposal #${index} is ${proposal.status.__kind}. Add the remaining approval in the web app with your wallet, then execute it there.`);
    return;
  }
  const sig = await multisig.rpc.vaultTransactionExecute({
    connection,
    feePayer: members[0],
    multisigPda,
    transactionIndex: index,
    member: members[0].publicKey,
  });
  await connection.confirmTransaction(sig, "confirmed");
  console.log(`Executed proposal #${index}: https://explorer.solana.com/tx/${sig}?cluster=devnet`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
