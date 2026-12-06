"use client";

import {
  encodeChequeLink, memoHashOf, newBearerKey, payerTypedData, randomSalt, type Cheque, type ChequeLink,
} from "@aevum-kit/aevum";
import type { Address, Hex } from "viem";
import type { Config } from "wagmi";
import { signTypedData } from "wagmi/actions";

export interface WriteInput {
  chainId: number;
  book: Address;
  from: Address;
  value: bigint;
  seconds: number;
  bookId: Hex;
  memo: string;
  /** Named cheque: the payee. Bearer when omitted (a fresh one-time key goes in the link). */
  payee?: Address;
}

/** Builds one cheque, asks the wallet for the payer signature, and returns the link. */
export async function writeCheque(config: Config, input: WriteInput): Promise<{ link: ChequeLink; url: string }> {
  const bearer = input.payee ? undefined : newBearerKey();
  const cheque: Cheque = {
    from: input.from,
    value: input.value,
    validAfter: 0n,
    validBefore: BigInt(Math.floor(Date.now() / 1000) + input.seconds),
    claimer: input.payee ?? bearer!.claimer,
    bookId: input.bookId,
    memoHash: memoHashOf(input.memo),
    salt: randomSalt(),
  };
  const payerSig = await signTypedData(config, { account: input.from, ...payerTypedData(input.chainId, input.book, cheque) });
  const link: ChequeLink = { chainId: input.chainId, book: input.book, cheque, memo: input.memo, payerSig, key: bearer?.key };
  return { link, url: encodeChequeLink(window.location.origin, link) };
}

export function telegramShareUrl(url: string, text: string): string {
  return `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
}
