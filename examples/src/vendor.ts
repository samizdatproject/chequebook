/**
 * A tiny seller that takes Chequebook cheques as payment (HTTP 402 style).
 *
 *   GET  /quote  -> 402 { price, payTo, chequebook, chainId, ... }   (no payment yet)
 *   POST /quote  { cashBundle } -> 200 { quote, txHash }               (pays, then delivers)
 *
 * The buyer (an agent) signs a cash bundle for exactly `price` to `payTo`. The vendor checks it,
 * submits it (through the app's gasless relayer, or with its own key if VENDOR_PRIVATE_KEY is set),
 * waits for the receipt, and delivers only if that receipt's Cashed event pays it the price.
 * A replayed or already-cashed bundle never delivers twice.
 *
 *   pnpm example vendor
 * Env: RPC_URL, CHEQUEBOOK_ADDRESS, and VENDOR_ADDRESS (where money goes) or VENDOR_PRIVATE_KEY.
 * Optional: PORT (8787), PRICE (0.25), RELAYER_URL (http://localhost:3000).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createWalletClient, getAddress, http, parseEventLogs, parseUnits, type Address, type Hash } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  aevumTestnet, chequebookAbi, chequeFromWire, CHEQUE_STATUS, isWireSig, nonceOf, TUSD8_ADDRESS, TUSD8_DECIMALS, txUrl,
} from "@aevum-kit/aevum";
import { connect, requiredAddress, requiredKey } from "./env";

const { client, chain, rpcUrl } = await connect();
const book = requiredAddress("CHEQUEBOOK_ADDRESS");
const ownKey = process.env.VENDOR_PRIVATE_KEY?.trim() ? requiredKey("VENDOR_PRIVATE_KEY") : undefined;
const wallet = ownKey ? createWalletClient({ account: privateKeyToAccount(ownKey), chain, transport: http(rpcUrl) }) : undefined;
const payTo: Address = wallet ? wallet.account.address : requiredAddress("VENDOR_ADDRESS");
const price = parseUnits(process.env.PRICE?.trim() || "0.25", TUSD8_DECIMALS);
const relayerUrl = (process.env.RELAYER_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
const port = Number(process.env.PORT || 8787);

const delivered = new Set<string>(); // cheque nonces we already delivered for
const inFlight = new Set<string>();

const terms = {
  price: price.toString(),
  priceText: `${Number(price) / 10 ** TUSD8_DECIMALS} tUSD8`,
  token: TUSD8_ADDRESS,
  payTo,
  chequebook: book,
  chainId: chain.id,
  accepts: "chequebook-cash-bundle/1",
  how: "POST /quote with { cashBundle } signed for exactly `price` to `payTo`",
};

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 16_384) throw new Error("body too large");
  }
  return JSON.parse(text);
}

/** Submits the bundle and returns the transaction hash. Throws with the relayer's / chain's reason. */
async function submit(bundle: Record<string, unknown>, args: Parameters<typeof cashArgs>[0]): Promise<Hash> {
  if (wallet) {
    const call = { address: book, abi: chequebookAbi, functionName: "cash", args: cashArgs(args), account: wallet.account } as const;
    await client.simulateContract(call);
    return wallet.writeContract({ ...call, type: "legacy" });
  }
  const res = await fetch(`${relayerUrl}/api/cash`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chainId: chain.id, ...bundle }),
  });
  const data = (await res.json()) as { hash?: Hash; already?: boolean; error?: string };
  if (data.already) throw new Error("this cheque was already cashed");
  if (!res.ok || !data.hash) throw new Error(data.error ?? `relayer answered ${res.status}`);
  return data.hash;
}

function cashArgs(a: { cheque: NonNullable<ReturnType<typeof chequeFromWire>>; payerSig: `0x${string}`; amount: bigint; deadline: bigint; claimSig: `0x${string}` }) {
  return [a.cheque, a.payerSig, payTo, a.amount, a.deadline, a.claimSig] as const;
}

async function handlePay(req: IncomingMessage, res: ServerResponse) {
  let body: Record<string, unknown>;
  try {
    body = (await readBody(req)) as Record<string, unknown>;
  } catch {
    return send(res, 400, { error: "Send JSON: { cashBundle }" });
  }
  const b = (body?.cashBundle ?? {}) as Record<string, unknown>;
  const cheque = chequeFromWire(b.cheque);
  if (!cheque || !isWireSig(b.payerSig) || !isWireSig(b.claimSig) || typeof b.recipient !== "string" || typeof b.amount !== "string" || typeof b.deadline !== "string") {
    return send(res, 400, { error: "Malformed cash bundle." });
  }
  let recipient: Address;
  let amount: bigint;
  let deadline: bigint;
  try {
    recipient = getAddress(b.recipient);
    amount = BigInt(b.amount);
    deadline = BigInt(b.deadline);
  } catch {
    return send(res, 400, { error: "Malformed cash bundle." });
  }
  // The vendor's own rule: exactly the price, to us. Anything else is refused before touching the chain.
  if (recipient !== payTo) return send(res, 400, { error: `Recipient must be ${payTo}.` });
  if (amount !== price) return send(res, 400, { error: `Amount must be exactly ${terms.priceText} (${price} units).` });

  const nonce = nonceOf(cheque);
  const id = `${cheque.from.toLowerCase()}:${nonce}`;
  if (delivered.has(id)) return send(res, 409, { error: "This cheque was already used to pay us." });
  if (inFlight.has(id)) return send(res, 409, { error: "This cheque is already being processed." });
  inFlight.add(id);
  try {
    const base = { address: book, abi: chequebookAbi } as const;
    const [[s, covered], sigOk] = await Promise.all([
      client.readContract({ ...base, functionName: "status", args: [cheque] }),
      client.readContract({ ...base, functionName: "payerSigValid", args: [cheque, b.payerSig] }),
    ]);
    const status = CHEQUE_STATUS[s];
    if (!sigOk) return send(res, 402, { error: "The cheque's payer signature is invalid.", ...terms });
    if (status !== "Open") return send(res, 402, { error: `The cheque is ${status}.`, ...terms });
    if (!covered) return send(res, 402, { error: "The cheque isn't covered by the payer's balance right now.", ...terms });

    const hash = await submit(b, { cheque, payerSig: b.payerSig, amount, deadline, claimSig: b.claimSig });
    const receipt = await client.waitForTransactionReceipt({ hash });
    const paid = parseEventLogs({ abi: chequebookAbi, eventName: "Cashed", logs: receipt.logs }).find(
      (l) => l.address.toLowerCase() === book.toLowerCase() && l.args.nonce === nonce && getAddress(l.args.recipient) === payTo && l.args.amount === price,
    );
    if (receipt.status !== "success" || !paid) return send(res, 402, { error: "Payment didn't settle.", txHash: hash });
    delivered.add(id);
    const quote = { pair: "QDAY/USD", bid: (0.4 + Math.random() * 0.02).toFixed(4), at: new Date().toISOString(), source: "demo vendor" };
    console.log(`[vendor] paid ${terms.priceText} by ${cheque.from} in ${hash} (refund to payer: ${paid.args.refund})`);
    return send(res, 200, { quote, txHash: hash, explorer: chain.id === aevumTestnet.id ? txUrl(hash) : null, refund: paid.args.refund.toString() });
  } catch (e) {
    return send(res, 402, { error: e instanceof Error ? e.message.split("\n")[0] : "Payment failed.", ...terms });
  } finally {
    inFlight.delete(id);
  }
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/quote" && req.method === "GET") return send(res, 402, { error: "Payment required.", ...terms });
  if (url.pathname === "/quote" && req.method === "POST") return void handlePay(req, res);
  if (url.pathname === "/health") return send(res, 200, { ok: true, payTo });
  send(res, 404, { error: "Not found. Try GET /quote." });
});
server.listen(port, () => {
  console.log(`[vendor] selling quotes for ${terms.priceText} on ${chain.name} at http://localhost:${port}/quote`);
  console.log(`[vendor] paid to ${payTo} via ${wallet ? "its own key" : `the relayer at ${relayerUrl}`}`);
});
