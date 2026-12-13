import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, TransactionMessage, sendAndConfirmTransaction } from "@solana/web3.js";
import {
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";
import * as multisig from "@sqds/multisig";

export function vaultOf(multisigPda: PublicKey): PublicKey {
  return multisig.getVaultPda({ multisigPda, index: 0 })[0];
}

export interface Transfer {
  mint: PublicKey;
  decimals: number;
  raw: bigint; // base units
  to: PublicKey; // recipient wallet
}

export function toRaw(amount: number, decimals: number): bigint {
  // Round down so the treasury never pays more than the computed amount.
  return BigInt(Math.floor(amount * 10 ** decimals));
}

/** Instructions that pay each recipient from `from` (creating their token account if needed). */
export function transferInstructions(from: PublicKey, payer: PublicKey, transfers: Transfer[]): TransactionInstruction[] {
  const ixs: TransactionInstruction[] = [];
  for (const t of transfers) {
    const fromAta = getAssociatedTokenAddressSync(t.mint, from, true);
    const toAta = getAssociatedTokenAddressSync(t.mint, t.to, true);
    ixs.push(createAssociatedTokenAccountIdempotentInstruction(payer, toAta, t.to, t.mint));
    ixs.push(createTransferCheckedInstruction(fromAta, t.mint, toAta, from, t.raw, t.decimals));
  }
  return ixs;
}

/** Splits a list into chunks so each Squads vault transaction stays under Solana's size limit. */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Drafts one vault transaction paying several people, and opens a proposal for it.
 * The agent is a member with Initiate permission only: it can propose, but only
 * human members can approve and execute.
 */
export async function proposePayouts(params: {
  connection: Connection;
  agent: Keypair;
  multisigPda: PublicKey;
  transfers: Transfer[];
  memo: string;
}): Promise<{ transactionIndex: bigint; proposalPda: PublicKey }> {
  const { connection, agent, multisigPda, transfers, memo } = params;
  const vault = vaultOf(multisigPda);
  const message = new TransactionMessage({
    payerKey: vault,
    recentBlockhash: (await connection.getLatestBlockhash()).blockhash,
    instructions: transferInstructions(vault, vault, transfers),
  });

  const ms = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  const transactionIndex = BigInt(ms.transactionIndex.toString()) + 1n;

  const createSig = await multisig.rpc.vaultTransactionCreate({
    connection,
    feePayer: agent,
    multisigPda,
    transactionIndex,
    creator: agent.publicKey,
    vaultIndex: 0,
    ephemeralSigners: 0,
    transactionMessage: message,
    memo: memo.slice(0, 120),
  });
  await connection.confirmTransaction(createSig, "confirmed");
  const sig = await multisig.rpc.proposalCreate({ connection, feePayer: agent, creator: agent, multisigPda, transactionIndex });
  await connection.confirmTransaction(sig, "confirmed");
  const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex });
  return { transactionIndex, proposalPda };
}

export interface LimitInfo {
  address: string;
  mint: string;
  remainingRaw: bigint;
  amountRaw: bigint;
  period: string;
  members: string[];
  destinations: string[]; // empty = any destination
}

const PERIODS = ["one-time", "day", "week", "month"];

export async function readSpendingLimits(connection: Connection, addresses: string[]): Promise<LimitInfo[]> {
  const out: LimitInfo[] = [];
  for (const a of addresses) {
    try {
      const sl = await multisig.accounts.SpendingLimit.fromAccountAddress(connection, new PublicKey(a));
      out.push({
        address: a,
        mint: sl.mint.toBase58(),
        remainingRaw: BigInt(sl.remainingAmount.toString()),
        amountRaw: BigInt(sl.amount.toString()),
        period: PERIODS[sl.period] ?? String(sl.period),
        members: sl.members.map((m) => m.toBase58()),
        destinations: sl.destinations.map((d) => d.toBase58()),
      });
    } catch {
      // Not a spending limit (or closed): ignore it.
    }
  }
  return out;
}

/**
 * Which spending limit (if any) lets `agent` pay `raw` of `mint` to `to` right now.
 * Mirrors the checks the Squads program makes, so the agent only tries payments the chain will accept.
 * A period that has rolled over resets on-chain at use time, so `remaining` may undercount; that is the safe side.
 */
export function limitFor(limits: LimitInfo[], agent: string, mint: string, to: string, raw: bigint): LimitInfo | null {
  return (
    limits.find(
      (l) =>
        l.mint === mint &&
        l.members.includes(agent) &&
        (l.destinations.length === 0 || l.destinations.includes(to)) &&
        l.remainingRaw >= raw,
    ) ?? null
  );
}

/**
 * Pays one person through a Squads spending limit, signed by the agent alone.
 * The chain enforces the cap and the allowed destinations, whatever the agent's code does.
 */
export async function payWithLimit(params: {
  connection: Connection;
  agent: Keypair;
  multisigPda: PublicKey;
  limit: PublicKey;
  transfer: Transfer;
  memo: string;
}): Promise<string> {
  const { connection, agent, multisigPda, limit, transfer: t, memo } = params;
  const toAta = getAssociatedTokenAddressSync(t.mint, t.to, true);
  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(agent.publicKey, toAta, t.to, t.mint),
    multisig.instructions.spendingLimitUse({
      multisigPda,
      member: agent.publicKey,
      spendingLimit: limit,
      mint: t.mint,
      vaultIndex: 0,
      amount: Number(t.raw),
      decimals: t.decimals,
      destination: t.to,
      memo: memo.slice(0, 100),
    }),
  );
  return sendAndConfirmTransaction(connection, tx, [agent], { commitment: "confirmed" });
}
