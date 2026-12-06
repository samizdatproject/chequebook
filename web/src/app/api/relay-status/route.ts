import { NextResponse } from "next/server";
import { clientsFor, MIN_VALUE, networkFor, relayerFor } from "@/lib/relayer";

/** GET /api/relay-status?chainId=…: is gasless on for that network, which address pays, and how much gas it has left. */
export const runtime = "nodejs";

export async function GET(req: Request) {
  const net = networkFor(new URL(req.url).searchParams.get("chainId"));
  const account = net ? relayerFor(net) : undefined;
  if (!net || !account) return NextResponse.json({ enabled: false, relayer: null, balance: null, minValue: MIN_VALUE.toString() });
  let balance: string | null = null;
  try {
    balance = (await clientsFor(net, account).client.getBalance({ address: account.address })).toString();
  } catch {
    // RPC hiccup: report gasless as on, balance unknown.
  }
  return NextResponse.json({ enabled: true, relayer: account.address, balance, minValue: MIN_VALUE.toString() });
}
