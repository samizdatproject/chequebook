/**
 * An AI-agent-style buyer that pays with a chequebook instead of a wallet key.
 *
 *   pnpm example agent path/to/chequebook.json
 *
 * For each purchase it: asks the vendor (gets HTTP 402 + terms), checks the price against its own
 * per-call limit, picks an unspent cheque that is Open, covered and genuine on chain, signs a cash
 * bundle for EXACTLY the price to the vendor (the rest of the cheque goes back to the owner), and
 * retries with it. It stops when it has bought CALLS times or runs out of cheques.
 *
 * Env: RPC_URL, VENDOR_URL (http://localhost:8787), MAX_PER_CALL (1.00 tUSD8), CALLS (1).
 * Spent cheques are remembered in <file>.spent.json next to the chequebook file.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { formatUnits, getAddress, parseUnits, type Address } from "viem";
import {
  aevumTestnet, chequebookAbi, CHEQUE_STATUS, makeCashBundle, nonceOf, parseChequebookFile, TUSD8_DECIMALS, txUrl, type ChequeLink,
} from "@aevum-kit/aevum";
import { connect } from "./env";

const path = process.argv[2] || process.env.CHEQUEBOOK_FILE;
if (!path) {
  console.error("Usage: pnpm example agent <chequebook.json>");
  process.exit(1);
}
const vendorUrl = (process.env.VENDOR_URL?.trim() || "http://localhost:8787").replace(/\/+$/, "");
const maxPerCall = parseUnits(process.env.MAX_PER_CALL?.trim() || "1", TUSD8_DECIMALS);
const calls = Math.max(1, Number(process.env.CALLS || 1));
const fmt = (v: bigint) => `${formatUnits(v, TUSD8_DECIMALS)} tUSD8`;
const log = (msg: string) => console.log(`[agent] ${msg}`);

const { file, cheques } = parseChequebookFile(JSON.parse(readFileSync(path, "utf8")));
const { client, chain } = await connect();
if (chain.id !== file.chainId) {
  console.error(`The chequebook is for chain ${file.chainId}, but RPC_URL is chain ${chain.id}.`);
  process.exit(1);
}
const spentPath = `${path}.spent.json`;
const spent = new Set<string>(existsSync(spentPath) ? (JSON.parse(readFileSync(spentPath, "utf8")) as string[]) : []);
const markSpent = (c: ChequeLink) => {
  spent.add(nonceOf(c.cheque));
  writeFileSync(spentPath, JSON.stringify([...spent], null, 2));
};
log(`loaded ${cheques.length} cheques of up to ${fmt(BigInt(file.perCheque))} from ${file.payer}; ${spent.size} already spent`);

/** The first cheque the chain says is usable for this price. Local bookkeeping alone isn't trusted. */
async function pickCheque(price: bigint): Promise<ChequeLink | undefined> {
  for (const c of cheques) {
    if (spent.has(nonceOf(c.cheque)) || c.cheque.value < price) continue;
    const base = { address: c.book, abi: chequebookAbi } as const;
    const [[s, covered], sigOk] = await Promise.all([
      client.readContract({ ...base, functionName: "status", args: [c.cheque] }),
      client.readContract({ ...base, functionName: "payerSigValid", args: [c.cheque, c.payerSig] }),
    ]);
    const status = CHEQUE_STATUS[s];
    if (status === "Open" && covered && sigOk) return c;
    if (status !== "Open" || !sigOk) markSpent(c); // cashed, revoked, expired or bogus: never try it again
    else log(`cheque ${nonceOf(c.cheque).slice(0, 10)} is not covered right now; skipping`);
  }
  return undefined;
}

let bought = 0;
for (let i = 1; i <= calls; i++) {
  log(`call ${i}/${calls}: GET ${vendorUrl}/quote`);
  const first = await fetch(`${vendorUrl}/quote`);
  if (first.status !== 402) {
    log(`vendor answered ${first.status} without asking for payment; stopping`);
    break;
  }
  const terms = (await first.json()) as { price: string; payTo: string; chequebook: string; chainId: number };
  const price = BigInt(terms.price);
  const payTo: Address = getAddress(terms.payTo);
  log(`402 Payment Required: ${fmt(price)} to ${payTo}`);
  if (terms.chainId !== file.chainId || getAddress(terms.chequebook) !== getAddress(file.chequebook)) {
    log("vendor wants a different network or Chequebook; stopping");
    break;
  }
  if (price > maxPerCall) {
    log(`price ${fmt(price)} is above my per-call limit of ${fmt(maxPerCall)}; stopping`);
    break;
  }
  const cheque = await pickCheque(price);
  if (!cheque) {
    log("out of usable cheques; stopping");
    break;
  }
  log(`paying with cheque ${nonceOf(cheque.cheque).slice(0, 10)}… (face value ${fmt(cheque.cheque.value)}, refund to owner ${fmt(cheque.cheque.value - price)})`);
  const cashBundle = await makeCashBundle(cheque, payTo, price);
  const res = await fetch(`${vendorUrl}/quote`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cashBundle }) });
  const out = (await res.json()) as { quote?: unknown; txHash?: string; error?: string };
  if (res.ok && out.txHash) {
    markSpent(cheque);
    bought++;
    log(`got ${JSON.stringify(out.quote)}`);
    log(`paid in tx ${out.txHash}${chain.id === aevumTestnet.id ? ` ${txUrl(out.txHash)}` : ""}`);
  } else {
    log(`vendor refused (${res.status}): ${out.error ?? "unknown error"}`);
    // A partial cash consumes the whole cheque, so only an on-chain check tells whether it's still usable.
  }
}
log(`done: ${bought} purchase${bought === 1 ? "" : "s"}`);
