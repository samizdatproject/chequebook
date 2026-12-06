/**
 * Server-only rails shared by the relayer routes (/api/cash, /api/revoke, /api/relay-status).
 * Never import this from a client component: it reads RELAYER_PRIVATE_KEY.
 *
 * Anyone on the internet can call the relayer, and every transaction it sends costs the relayer's gas.
 * The rails:
 *  1. Only the configured Chequebook on a configured network, only cash() and revokeBookFor().
 *  2. Strict input checks, a minimum cheque value and a maximum cheque lifetime.
 *  3. Not already cashed / revoked, and not already being submitted (in-flight lock).
 *  4. Simulated first with a gas cap, so a bad, expired or revoked cheque costs nothing.
 *  5. Rate limits per IP and per payer, and a daily cap on transactions.
 *
 * The limits live in this process's memory. That's fine for `next start` on one server. On serverless
 * every instance has its own copy: move them to a shared store before relying on them there.
 */
import { NextResponse } from "next/server";
import { createPublicClient, createWalletClient, http, isHex, type Hex } from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { aevumFork, isAnvilAccount } from "@aevum-kit/aevum";
import { defaultNetwork, networkByChainId, type Network } from "./env";

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export const PER_IP_PER_MINUTE = num("RELAYER_PER_IP_PER_MINUTE", 20);
export const PER_PAYER_PER_MINUTE = num("RELAYER_PER_PAYER_PER_MINUTE", 12);
export const DAILY_TX_LIMIT = num("RELAYER_DAILY_TX_LIMIT", 500);
/** Smallest cheque the relayer will cash, in token units. Default 0.01 tUSD8. */
export const MIN_VALUE = BigInt(Math.floor(num("RELAYER_MIN_VALUE", 10_000)));
/** Gas cap for one relayed call (ERC-1271 payers can cost more than an EOA). */
export const MAX_GAS = BigInt(Math.floor(num("RELAYER_MAX_GAS", 500_000)));
const IN_FLIGHT_MS = 120_000;
const LOCAL_CHAINS = new Set<number>([aevumFork.id]);
export const isDev = process.env.NODE_ENV !== "production";

// One account for the whole process, so viem's nonce manager can hand out nonces to concurrent requests.
let cachedAccount: PrivateKeyAccount | null | undefined;
function relayerAccount(): PrivateKeyAccount | undefined {
  if (cachedAccount !== undefined) return cachedAccount ?? undefined;
  const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cachedAccount = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  return cachedAccount ?? undefined;
}

/** The relayer for a network, or undefined if gasless is off there. anvil's public keys only work on the local fork. */
export function relayerFor(net: Network): PrivateKeyAccount | undefined {
  const account = relayerAccount();
  if (!account || !net.chequebook) return undefined;
  if (isAnvilAccount(account.address) && !LOCAL_CHAINS.has(net.chain.id)) return undefined;
  return account;
}

export function clientsFor(net: Network, account: PrivateKeyAccount) {
  const transport = http();
  return {
    client: createPublicClient({ chain: net.chain, transport }),
    wallet: createWalletClient({ account, chain: net.chain, transport }),
  };
}

/** The configured network a request names. No chainId means the default network. */
export function networkFor(chainId: unknown): Network | undefined {
  if (chainId === undefined || chainId === null || chainId === "") return defaultNetwork;
  return networkByChainId(Number(chainId));
}

// ---- in-memory limits ----
const hits = new Map<string, number[]>();
export function limited(bucket: string, max: number): boolean {
  const now = Date.now();
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(bucket, recent);
  if (hits.size > 10_000) {
    for (const [k, times] of hits) if (times.every((t) => now - t >= 60_000)) hits.delete(k);
  }
  return recent.length > max;
}

let day = "";
let sentToday = 0;
export function overDailyLimit(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    sentToday = 0;
  }
  return sentToday >= DAILY_TX_LIMIT;
}
export function countTx() {
  sentToday++;
}

const inFlight = new Map<string, number>();
export function claimInFlight(key: string): boolean {
  const now = Date.now();
  for (const [k, t] of inFlight) if (now - t > IN_FLIGHT_MS) inFlight.delete(k);
  if (inFlight.has(key)) return false;
  inFlight.set(key, now);
  return true;
}
export function releaseInFlight(key: string) {
  inFlight.delete(key);
}

/**
 * The caller's IP. Clients can write any X-Forwarded-For they like, so never trust its first entry.
 * Set TRUSTED_IP_HEADER to the header your host sets itself (Vercel: x-vercel-forwarded-for,
 * Cloudflare: cf-connecting-ip). Otherwise this takes the entry your own proxy appended last.
 */
export function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",").at(-1)?.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

export const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** Why gasless is off, in words that suit dev (which setting) or production (nobody else's business). */
export function gaslessOff(net: Network) {
  return fail(
    isDev
      ? `Gasless mode is off on ${net.label}. Set RELAYER_PRIVATE_KEY (not an anvil key, except on the local fork) and NEXT_PUBLIC_CHEQUEBOOK_${net.key.toUpperCase()} in web/.env.local.`
      : "The relayer isn't available right now. Try again later.",
    503,
  );
}

/** Bodies above this are refused before parsing. */
const MAX_BODY_BYTES = 16_384;
export async function readJson(req: Request): Promise<Record<string, unknown> | undefined> {
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return undefined;
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
