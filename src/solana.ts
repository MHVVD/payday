import { Connection, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import type { TokenSpec } from "./config.js";

export interface Balance {
  spec: TokenSpec;
  amount: number; // in whole tokens
  source: string; // where the balance was read
}

/** Reads the vault's SOL and SPL balances straight from the chain. */
export async function readVaultBalances(
  connection: Connection,
  vault: PublicKey,
  specs: TokenSpec[],
): Promise<Balance[]> {
  const out: Balance[] = [];
  const at = `Solana RPC, vault ${vault.toBase58()}`;
  const sol = specs.find((s) => s.devnetMint === "native");
  if (sol) {
    const lamports = await connection.getBalance(vault, "confirmed");
    out.push({ spec: sol, amount: lamports / LAMPORTS_PER_SOL, source: `${at} (getBalance)` });
  }
  const byMint = new Map(specs.filter((s) => s.devnetMint && s.devnetMint !== "native").map((s) => [s.devnetMint, s]));
  for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const res = await connection.getParsedTokenAccountsByOwner(vault, { programId }, "confirmed");
    for (const { account } of res.value) {
      const info = (account.data as any).parsed?.info;
      const spec = info && byMint.get(info.mint);
      if (!spec) continue;
      const amount = Number(info.tokenAmount.uiAmountString ?? 0);
      const prev = out.find((b) => b.spec.symbol === spec.symbol);
      if (prev) prev.amount += amount;
      else out.push({ spec, amount, source: `${at} (getParsedTokenAccountsByOwner)` });
    }
  }
  return out;
}

export function explorerUrl(address: string, cluster: "devnet" | "mainnet-beta" = "devnet"): string {
  const c = cluster === "devnet" ? "?cluster=devnet" : "";
  return `https://explorer.solana.com/address/${address}${c}`;
}

export function clusterOf(rpcUrl: string): "devnet" | "mainnet-beta" {
  return rpcUrl.includes("devnet") ? "devnet" : "mainnet-beta";
}

export function txUrl(signature: string, cluster: "devnet" | "mainnet-beta" = "devnet"): string {
  const c = cluster === "devnet" ? "?cluster=devnet" : "";
  return `https://explorer.solana.com/tx/${signature}${c}`;
}
