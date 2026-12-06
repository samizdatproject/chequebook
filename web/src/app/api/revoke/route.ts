import { NextResponse } from "next/server";
import { BaseError, getAddress, isAddress, isHex } from "viem";
import { chequebookAbi, isWireSig } from "@aevum-kit/aevum";
import { explain } from "@/lib/errors";
import {
  claimInFlight, clientIp, clientsFor, countTx, fail, gaslessOff, limited, MAX_GAS, networkFor, overDailyLimit,
  PER_IP_PER_MINUTE, PER_PAYER_PER_MINUTE, readJson, relayerFor, releaseInFlight,
} from "@/lib/relayer";

/**
 * POST /api/revoke: submits Chequebook.revokeBookFor() with the payer's RevokeBook signature and pays the gas.
 * It stops every cheque in that book that hasn't been cashed yet.
 *
 * Body: { chainId, payer, bookId, sig }. Returns { hash } or { already: true }.
 */
export const runtime = "nodejs";

export async function POST(req: Request) {
  if (limited(`ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute and try again.", 429);
  const body = await readJson(req);
  if (!body) return fail("Malformed request.");

  const net = networkFor(body.chainId);
  if (!net) return fail("This network isn't supported here.");
  const account = relayerFor(net);
  const book = net.chequebook;
  if (!account || !book) return gaslessOff(net);

  const { payer, bookId, sig } = body;
  if (!(typeof payer === "string" && isAddress(payer, { strict: false })) || !(typeof bookId === "string" && isHex(bookId) && bookId.length === 66) || !isWireSig(sig)) {
    return fail("Malformed cancel request.");
  }
  const from = getAddress(payer);

  const { client, wallet } = clientsFor(net, account);
  const base = { address: book, abi: chequebookAbi } as const;
  try {
    if (await client.readContract({ ...base, functionName: "revoked", args: [from, bookId] })) return NextResponse.json({ already: true });
  } catch (e) {
    return fail(`Couldn't read the chain: ${explain(e)}`, 502);
  }

  const flightKey = `revoke:${net.chain.id}:${from.toLowerCase()}:${bookId.toLowerCase()}`;
  if (!claimInFlight(flightKey)) return fail("This cancellation is already being submitted. Wait a few seconds.", 409);
  try {
    if (overDailyLimit()) {
      releaseInFlight(flightKey);
      return fail("The relayer reached its daily limit. Cancel from your own wallet instead (you pay gas).", 503);
    }
    const call = { ...base, account, functionName: "revokeBookFor", args: [from, bookId, sig] } as const;
    await client.simulateContract({ ...call, gas: MAX_GAS });
    // Charged only once the payer's signature has proved valid (the simulate checks it), and in its own bucket,
    // so nobody can spend a payer's budget to block their cancellation.
    if (limited(`revoke:${from.toLowerCase()}`, PER_PAYER_PER_MINUTE)) {
      releaseInFlight(flightKey);
      return fail("Too many cancellations from this payer. Wait a minute.", 429);
    }
    const estimate = await client.estimateContractGas(call);
    if (estimate > MAX_GAS) {
      releaseInFlight(flightKey);
      return fail("This cancellation would cost more gas than the relayer allows.", 422);
    }
    const gas = (estimate * 12n) / 10n > MAX_GAS ? MAX_GAS : (estimate * 12n) / 10n;
    const hash = await wallet.writeContract({ ...call, gas, type: "legacy" });
    countTx();
    return NextResponse.json({ hash });
  } catch (e) {
    releaseInFlight(flightKey);
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
      console.error("[revoke] relayer is out of gas", account.address);
      return fail("The relayer is out of gas right now. Cancel from your own wallet instead.", 503);
    }
    return fail(explain(e));
  }
}
