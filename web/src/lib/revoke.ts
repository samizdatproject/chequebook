"use client";

import { chequebookAbi, revokeTypedData } from "@aevum-kit/aevum";
import type { Address, Hash, Hex } from "viem";
import type { Config } from "wagmi";
import { signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import type { Network } from "./env";

/**
 * Stops every not-yet-cashed cheque in a book. Gasless when the relayer is on (the payer signs
 * RevokeBook, the relayer submits); otherwise the payer's wallet sends revokeBook() and pays gas.
 * Returns the transaction hash, or null if the book was already revoked.
 */
export async function revokeBook(config: Config, net: Network, payer: Address, bookId: Hex, gasless: boolean): Promise<Hash | null> {
  const book = net.chequebook!;
  if (gasless) {
    const sig = await signTypedData(config, { account: payer, ...revokeTypedData(net.chain.id, book, payer, bookId) });
    const res = await fetch("/api/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chainId: net.chain.id, payer, bookId, sig }),
    });
    const data = (await res.json()) as { hash?: Hash; already?: boolean; error?: string };
    if (data.already) return null;
    if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the cancellation.");
    await waitForTransactionReceipt(config, { hash: data.hash, chainId: net.chain.id });
    return data.hash;
  }
  const { request } = await simulateContract(config, {
    account: payer,
    address: book,
    abi: chequebookAbi,
    functionName: "revokeBook",
    args: [bookId],
    chainId: net.chain.id,
  });
  const hash = await writeContract(config, request);
  await waitForTransactionReceipt(config, { hash, chainId: net.chain.id });
  return hash;
}
