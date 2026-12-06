/**
 * Makes a chequebook file without a browser wallet, for local / fork testing: signs COUNT bearer
 * cheques with a TEST payer key. In the app, the /agents page does the same with your wallet.
 *
 *   PAYER_KEY=0x… pnpm example owner-make-book
 *
 * Env: RPC_URL, CHEQUEBOOK_ADDRESS, PAYER_KEY (test key only), COUNT (3, max 10), PER_CHEQUE (1.00),
 *      EXPIRY_HOURS (24, max 720), APP_URL (http://localhost:3000, the host in the links), OUT (chequebook.json).
 */
import { writeFileSync } from "node:fs";
import { parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  encodeChequeLink, memoHashOf, newBearerKey, payerTypedData, randomBookId, randomSalt, TUSD8_DECIMALS,
  type Cheque, type ChequebookFile,
} from "@aevum-kit/aevum";
import { connect, requiredAddress, requiredKey } from "./env";

const { chain } = await connect();
const book = requiredAddress("CHEQUEBOOK_ADDRESS");
const payer = privateKeyToAccount(requiredKey("PAYER_KEY"));
const count = Math.min(10, Math.max(1, Number(process.env.COUNT || 3)));
const perCheque = parseUnits(process.env.PER_CHEQUE?.trim() || "1", TUSD8_DECIMALS);
const hours = Math.min(720, Math.max(1, Number(process.env.EXPIRY_HOURS || 24)));
const appUrl = process.env.APP_URL?.trim() || "http://localhost:3000";
const out = process.env.OUT?.trim() || "chequebook.json";

const bookId = randomBookId();
const validBefore = BigInt(Math.floor(Date.now() / 1000) + hours * 3600);
const links: string[] = [];
for (let i = 0; i < count; i++) {
  // Fresh claim key and salt per cheque; the shared bookId lets one revocation stop them all.
  const { key, claimer } = newBearerKey();
  const memo = `Agent book #${i + 1}`;
  const cheque: Cheque = { from: payer.address, value: perCheque, validAfter: 0n, validBefore, claimer, bookId, memoHash: memoHashOf(memo), salt: randomSalt() };
  const payerSig = await payer.signTypedData(payerTypedData(chain.id, book, cheque));
  links.push(encodeChequeLink(appUrl, { chainId: chain.id, book, cheque, memo, payerSig, key }));
}

const file: ChequebookFile = {
  kind: "chequebook",
  v: 1,
  chainId: chain.id,
  chequebook: book,
  payer: payer.address,
  bookId,
  perCheque: perCheque.toString(),
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Number(validBefore) * 1000).toISOString(),
  cheques: links.map((link) => ({ link })),
};
writeFileSync(out, JSON.stringify(file, null, 2));
console.log(`[owner] wrote ${count} cheques of ${process.env.PER_CHEQUE?.trim() || "1"} tUSD8 from ${payer.address} to ${out} (book ${bookId})`);
