import { NextResponse } from "next/server";
import { BaseError, getAddress, isAddress, zeroAddress } from "viem";
import { chequebookAbi, chequeFromWire, CHEQUE_STATUS, isWireSig, MAX_CHEQUE_SECONDS, nonceOf } from "@aevum-kit/aevum";
import { explain } from "@/lib/errors";
import { formatAmount } from "@/lib/format";
import {
  claimInFlight, clientIp, clientsFor, countTx, fail, gaslessOff, limited, MAX_GAS, MIN_VALUE, networkFor,
  overDailyLimit, PER_IP_PER_MINUTE, PER_PAYER_PER_MINUTE, readJson, relayerFor, releaseInFlight,
} from "@/lib/relayer";

/**
 * POST /api/cash: submits Chequebook.cash() and pays the gas. The caller has already signed the claim
 * (with the link key or the named payee's wallet); the link key itself never reaches this server.
 *
 * Body: { chainId, cheque: WireCheque, payerSig, recipient, amount, deadline, claimSig }
 * Returns { hash } or { already: true, recipient } if this cheque was already cashed to that recipient.
 */
export const runtime = "nodejs";

const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);
/** A claim signature may not be valid for longer than this (the app uses 15 minutes). */
const MAX_DEADLINE_SECONDS = 3600n;

const STATUS_ERRORS: Partial<Record<(typeof CHEQUE_STATUS)[number], string>> = {
  Invalid: "This cheque is invalid and can never be cashed.",
  Revoked: "The payer cancelled this cheque. It can't be cashed.",
  Cancelled: "The payer cancelled this cheque on the token. It can't be cashed.",
  Expired: "This cheque has expired.",
  NotYetValid: "This cheque isn't valid yet.",
};

export async function POST(req: Request) {
  if (limited(`ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute and try again.", 429);
  const body = await readJson(req);
  if (!body) return fail("Malformed request.");

  const net = networkFor(body.chainId);
  if (!net) return fail("This cheque is for a network this site doesn't support.");
  const account = relayerFor(net);
  const book = net.chequebook;
  if (!account || !book) return gaslessOff(net);

  const cheque = chequeFromWire(body.cheque);
  const { payerSig, recipient, amount, deadline, claimSig } = body;
  if (!cheque || !isWireSig(payerSig) || !isWireSig(claimSig) || !(typeof recipient === "string" && isAddress(recipient, { strict: false })) || !isUint(amount) || !isUint(deadline)) {
    return fail("Malformed cash request.");
  }
  const to = getAddress(recipient);
  const amt = BigInt(amount);
  const dl = BigInt(deadline);
  const now = BigInt(Math.floor(Date.now() / 1000));

  if (to === zeroAddress || to === book) return fail("That recipient address can't receive this cheque. Use a normal wallet address.");
  if (cheque.value < MIN_VALUE) return fail(`The relayer only cashes cheques of at least ${formatAmount(MIN_VALUE)} tUSD8.`);
  if (amt === 0n || amt > cheque.value) return fail("The amount must be more than zero and no more than the cheque's value.");
  if (cheque.validBefore <= now) return fail("This cheque has expired.");
  if (cheque.validBefore > now + BigInt(MAX_CHEQUE_SECONDS)) return fail("This cheque lasts longer than 31 days. The relayer won't cash it.");
  if (dl < now) return fail("Your cashing signature timed out. Nothing was paid. Try again.");
  if (dl > now + MAX_DEADLINE_SECONDS) return fail("The cashing signature is valid for too long (max 1 hour). Sign again.");

  const nonce = nonceOf(cheque);
  const { client, wallet } = clientsFor(net, account);
  const base = { address: book, abi: chequebookAbi } as const;

  try {
    const [cashedTo, [statusIndex, covered], sigOk] = await Promise.all([
      client.readContract({ ...base, functionName: "cashedTo", args: [cheque.from, nonce] }),
      client.readContract({ ...base, functionName: "status", args: [cheque] }),
      client.readContract({ ...base, functionName: "payerSigValid", args: [cheque, payerSig] }),
    ]);
    if (cashedTo !== zeroAddress) {
      if (getAddress(cashedTo) === to) return NextResponse.json({ already: true, recipient: cashedTo });
      return fail("This cheque was already cashed to another address.", 409);
    }
    if (!sigOk) return fail("This cheque's signature is invalid. The link may have been altered or forged.");
    // Charged only for genuine cheques, so forged requests naming a payer can't use up that payer's budget.
    if (limited(`cash:${cheque.from.toLowerCase()}`, PER_PAYER_PER_MINUTE)) return fail("Too many cheques from this payer right now. Wait a minute.", 429);
    const status = CHEQUE_STATUS[statusIndex];
    const statusError = status && STATUS_ERRORS[status];
    if (statusError) return fail(statusError, 409);
    if (!covered) return fail("Not covered: the payer's balance is too low right now. Try again later or ask the payer.", 409);
  } catch (e) {
    return fail(`Couldn't read the cheque from the chain: ${explain(e)}`, 502);
  }

  const flightKey = `cash:${net.chain.id}:${cheque.from.toLowerCase()}:${nonce}`;
  if (!claimInFlight(flightKey)) return fail("This cheque is already being cashed. Wait a few seconds.", 409);
  try {
    if (overDailyLimit()) {
      releaseInFlight(flightKey);
      return fail("The relayer reached its daily limit. Try again tomorrow.", 503);
    }
    const call = {
      ...base,
      account,
      functionName: "cash",
      args: [cheque, payerSig, to, amt, dl, claimSig],
    } as const;
    // Simulate with a gas cap first: a claim that would revert is never published.
    await client.simulateContract({ ...call, gas: MAX_GAS });
    const estimate = await client.estimateContractGas(call);
    if (estimate > MAX_GAS) {
      releaseInFlight(flightKey);
      return fail("Cashing this cheque would cost more gas than the relayer allows.", 422);
    }
    const gas = (estimate * 12n) / 10n > MAX_GAS ? MAX_GAS : (estimate * 12n) / 10n;
    const hash = await wallet.writeContract({ ...call, gas, type: "legacy" });
    countTx();
    // The in-flight lock stays until it times out, so a second click can't submit again while this is pending.
    return NextResponse.json({ hash });
  } catch (e) {
    releaseInFlight(flightKey);
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
      console.error("[cash] relayer is out of gas", account.address);
      return fail("The relayer is out of gas right now. Try again later.", 503);
    }
    return fail(explain(e));
  }
}
