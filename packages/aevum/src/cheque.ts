/**
 * Cheques: framework-free helpers shared by the web app and the examples.
 *
 * A cheque is the payer's EIP-3009 ReceiveWithAuthorization on tUSD8, made out to the Chequebook
 * contract, with nonce = Chequebook.nonceOf(cheque). It travels as a link whose secret part (the
 * payer signature and, for bearer cheques, the one-time claim key) lives only in the URL fragment.
 * Browsers never send fragments to servers, and link-preview bots don't see them either.
 */
import {
  bytesToHex,
  encodeAbiParameters,
  getAddress,
  isAddress,
  isHex,
  keccak256,
  stringToHex,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import { TUSD8_ADDRESS, tusd8Domain } from "./contracts";
import { receiveWithAuthorizationTypes } from "./eip3009";

/** Matches Chequebook.Cheque field for field. */
export interface Cheque {
  from: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  claimer: Address;
  bookId: Hex;
  memoHash: Hex;
  /** 32 random bytes per cheque, so no two cheques ever share an EIP-3009 nonce. */
  salt: Hex;
}

export const MEMO_MAX = 140;
/** The contract only checks validBefore; the app and the relayer refuse cheques that last longer than this. */
export const MAX_CHEQUE_SECONDS = 31 * 24 * 3600;
/** ERC-1271 signatures can be longer than 65 bytes. Anything past this is refused. */
export const MAX_SIG_BYTES = 2048;

/** keccak256 of the memo's UTF-8 bytes. The empty memo hashes the empty byte string. */
export function memoHashOf(memo: string): Hex {
  return keccak256(stringToHex(memo));
}

export const CHEQUE_TYPEHASH = keccak256(
  stringToHex("Cheque(address from,uint256 value,uint256 validAfter,uint256 validBefore,address claimer,bytes32 bookId,bytes32 memoHash,bytes32 salt)"),
);

/**
 * Same as Chequebook.nonceOf: keccak256(abi.encode(CHEQUE_TYPEHASH, ...every field)). It commits to the
 * whole cheque, so this is the EIP-3009 nonce the payer signs and the id the claim message names.
 */
export function nonceOf(c: Cheque): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "address" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes32" },
      ],
      [CHEQUE_TYPEHASH, c.from, c.value, c.validAfter, c.validBefore, c.claimer, c.bookId, c.memoHash, c.salt],
    ),
  );
}

/** 32 random bytes from the platform CSPRNG (browser and Node both have crypto.getRandomValues). */
export function random32(): Hex {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** A fresh random bookId. A lone cheque gets its own; an agent's chequebook shares one. */
export const randomBookId = random32;
/** A fresh per-cheque salt. */
export const randomSalt = random32;

/** How long a claim signature stays valid. The relayer must get it on chain before then. */
export const CLAIM_DEADLINE_SECONDS = 15 * 60;

export function claimDeadline(nowMs = Date.now()): bigint {
  return BigInt(Math.floor(nowMs / 1000) + CLAIM_DEADLINE_SECONDS);
}

/** A fresh one-time claim key for a bearer cheque (each cheque gets its own). */
export function newBearerKey(): { key: Hex; claimer: Address } {
  const key = generatePrivateKey();
  return { key, claimer: privateKeyToAddress(key) };
}

/** What the payer signs: tUSD8 ReceiveWithAuthorization, to = the Chequebook, nonce = nonceOf(cheque). */
export function payerTypedData(chainId: number, book: Address, c: Cheque, token: Address = TUSD8_ADDRESS) {
  return {
    domain: tusd8Domain(chainId, token),
    types: receiveWithAuthorizationTypes,
    primaryType: "ReceiveWithAuthorization" as const,
    message: { from: c.from, to: book, value: c.value, validAfter: c.validAfter, validBefore: c.validBefore, nonce: nonceOf(c) },
  };
}

export function chequebookDomain(chainId: number, book: Address) {
  return { name: "Chequebook", version: "1", chainId, verifyingContract: book } as const;
}

export const cashTypes = {
  Cash: [
    { name: "cheque", type: "bytes32" },
    { name: "recipient", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

export const revokeTypes = {
  RevokeBook: [
    { name: "payer", type: "address" },
    { name: "bookId", type: "bytes32" },
  ],
} as const;

/** What the claim key signs to cash: pay `amount` of the cheque to `recipient`, if mined by `deadline`. */
export function cashTypedData(chainId: number, book: Address, c: Cheque, recipient: Address, amount: bigint, deadline: bigint) {
  return {
    domain: chequebookDomain(chainId, book),
    types: cashTypes,
    primaryType: "Cash" as const,
    message: { cheque: nonceOf(c), recipient, amount, deadline },
  };
}

/** What the payer signs to void every uncashed cheque in a book, without paying gas. */
export function revokeTypedData(chainId: number, book: Address, payer: Address, bookId: Hex) {
  return {
    domain: chequebookDomain(chainId, book),
    types: revokeTypes,
    primaryType: "RevokeBook" as const,
    message: { payer, bookId },
  };
}

/** Signs the cash message with a bearer cheque's link key. The key never has to leave this process. */
export function signCashWithKey(
  key: Hex,
  chainId: number,
  book: Address,
  c: Cheque,
  recipient: Address,
  amount: bigint,
  deadline: bigint,
): Promise<Hex> {
  return privateKeyToAccount(key).signTypedData(cashTypedData(chainId, book, c, recipient, amount, deadline));
}

// ---------------------------------------------------------------- links

/** Everything a cheque link carries. `key` is set for bearer cheques; named cheques have none. */
export interface ChequeLink {
  chainId: number;
  /** The Chequebook contract the cheque is made out to. */
  book: Address;
  cheque: Cheque;
  memo: string;
  payerSig: Hex;
  key?: Hex;
}

export class ChequeLinkError extends Error {
  override name = "ChequeLinkError";
}

const PAYLOAD_KEYS = new Set(["v", "chain", "book", "from", "value", "va", "vb", "bookId", "salt", "memo", "sig", "key", "claimer"]);

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(payload: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(payload)) throw new ChequeLinkError("This link is damaged (bad characters). Ask the sender for it again.");
  const b64 = payload.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (payload.length % 4)) % 4);
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    throw new ChequeLinkError("This link is damaged. Ask the sender for it again.");
  }
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ChequeLinkError("This link is damaged. Ask the sender for it again.");
  }
}

/** The fragment payload (without '#'). */
export function encodeChequePayload(link: ChequeLink): string {
  const { chainId, book, cheque: c, memo, payerSig, key } = link;
  if (key && privateKeyToAddress(key) !== getAddress(c.claimer)) throw new ChequeLinkError("The link key doesn't match the cheque's claimer.");
  if (memoHashOf(memo) !== c.memoHash) throw new ChequeLinkError("The memo doesn't match the cheque.");
  const body: Record<string, string | number> = {
    v: 1,
    chain: chainId,
    book: getAddress(book),
    from: getAddress(c.from),
    value: c.value.toString(),
    va: c.validAfter.toString(),
    vb: c.validBefore.toString(),
    bookId: c.bookId,
    salt: c.salt,
    memo,
    sig: payerSig,
  };
  if (key) body.key = key;
  else body.claimer = getAddress(c.claimer);
  return toBase64Url(JSON.stringify(body));
}

/** `https://<host>/c#<payload>`. The secret goes in the fragment only, never the path or query. */
export function encodeChequeLink(origin: string, link: ChequeLink): string {
  return `${origin.replace(/\/+$/, "")}/c#${encodeChequePayload(link)}`;
}

const uint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);
const bytes32 = (v: unknown): v is Hex => typeof v === "string" && isHex(v) && v.length === 66;
const addr = (v: unknown): v is string => typeof v === "string" && isAddress(v, { strict: false });

/** Parses and checks a fragment payload. Throws ChequeLinkError with a sentence a person can act on. */
export function decodeChequePayload(payload: string): ChequeLink {
  if (!payload) throw new ChequeLinkError("This link has no cheque in it. Ask the sender for the full link.");
  if (payload.length > 8000) throw new ChequeLinkError("This link is too long to be a cheque.");
  let raw: unknown;
  try {
    raw = JSON.parse(fromBase64Url(payload));
  } catch (e) {
    if (e instanceof ChequeLinkError) throw e;
    throw new ChequeLinkError("This link is damaged. Ask the sender for it again.");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ChequeLinkError("This link is damaged.");
  const o = raw as Record<string, unknown>;
  if (o.v !== 1) throw new ChequeLinkError("This cheque was made by a newer version of the app. Open it on the site it came from.");
  for (const k of Object.keys(o)) if (!PAYLOAD_KEYS.has(k)) throw new ChequeLinkError("This link has fields this app doesn't know.");

  const { chain, book, from, value, va, vb, bookId, salt, memo, sig, key, claimer } = o;
  if (typeof chain !== "number" || !Number.isSafeInteger(chain) || chain <= 0) throw new ChequeLinkError("This link has a bad network id.");
  if (!addr(book) || !addr(from)) throw new ChequeLinkError("This link has a bad address in it.");
  if (!uint(value) || BigInt(value) === 0n) throw new ChequeLinkError("This link has a bad amount.");
  if (!uint(va) || !uint(vb) || BigInt(vb) <= BigInt(va)) throw new ChequeLinkError("This link has a bad expiry time.");
  if (!bytes32(bookId)) throw new ChequeLinkError("This link has a bad book id.");
  if (!bytes32(salt)) throw new ChequeLinkError("This link is damaged (bad salt).");
  if (typeof memo !== "string" || memo.length > MEMO_MAX) throw new ChequeLinkError("This link has a bad memo.");
  if (typeof sig !== "string" || !isHex(sig) || sig.length < 4 || (sig.length - 2) / 2 > MAX_SIG_BYTES || sig.length % 2 !== 0) {
    throw new ChequeLinkError("This link has a bad signature.");
  }
  if ((key === undefined) === (claimer === undefined)) throw new ChequeLinkError("This link is damaged (no claim key).");

  let claimerAddr: Address;
  if (key !== undefined) {
    if (!bytes32(key)) throw new ChequeLinkError("This link has a bad claim key.");
    try {
      claimerAddr = privateKeyToAddress(key);
    } catch {
      throw new ChequeLinkError("This link has a bad claim key.");
    }
  } else {
    if (!addr(claimer)) throw new ChequeLinkError("This link has a bad payee address.");
    claimerAddr = getAddress(claimer);
  }

  return {
    chainId: chain,
    book: getAddress(book),
    memo,
    payerSig: sig as Hex,
    key: key as Hex | undefined,
    cheque: {
      from: getAddress(from),
      value: BigInt(value),
      validAfter: BigInt(va),
      validBefore: BigInt(vb),
      claimer: claimerAddr,
      bookId: bookId.toLowerCase() as Hex,
      memoHash: memoHashOf(memo),
      salt: salt.toLowerCase() as Hex,
    },
  };
}

/** Accepts a full link (`https://…/c#payload`) or a bare payload. */
export function decodeChequeLink(linkOrPayload: string): ChequeLink {
  const s = linkOrPayload.trim();
  const hash = s.indexOf("#");
  return decodeChequePayload(hash >= 0 ? s.slice(hash + 1) : s);
}

// ---------------------------------------------------------------- wire format (JSON bodies)

/** A cheque as JSON: uints as decimal strings. Used for /api/cash bodies and cash bundles. */
export interface WireCheque {
  from: string;
  value: string;
  validAfter: string;
  validBefore: string;
  claimer: string;
  bookId: string;
  memoHash: string;
  salt: string;
}

export function chequeToWire(c: Cheque): WireCheque {
  return {
    from: c.from,
    value: c.value.toString(),
    validAfter: c.validAfter.toString(),
    validBefore: c.validBefore.toString(),
    claimer: c.claimer,
    bookId: c.bookId,
    memoHash: c.memoHash,
    salt: c.salt,
  };
}

/** Strict parse of a WireCheque. Returns undefined if anything is off. */
export function chequeFromWire(v: unknown): Cheque | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 8) return undefined;
  const { from, value, validAfter, validBefore, claimer, bookId, memoHash, salt } = o;
  if (
    !addr(from) || !addr(claimer) || !uint(value) || !uint(validAfter) || !uint(validBefore) ||
    !bytes32(bookId) || !bytes32(memoHash) || !bytes32(salt)
  ) {
    return undefined;
  }
  return {
    from: getAddress(from),
    value: BigInt(value),
    validAfter: BigInt(validAfter),
    validBefore: BigInt(validBefore),
    claimer: getAddress(claimer),
    bookId: bookId.toLowerCase() as Hex,
    memoHash: memoHash.toLowerCase() as Hex,
    salt: salt.toLowerCase() as Hex,
  };
}

/** A signature as sent over the wire: hex, even length, 1..MAX_SIG_BYTES bytes. */
export function isWireSig(v: unknown): v is Hex {
  return typeof v === "string" && isHex(v) && v.length >= 4 && v.length % 2 === 0 && (v.length - 2) / 2 <= MAX_SIG_BYTES;
}

// ---------------------------------------------------------------- chequebook files (for agents)

/** A chequebook file: the cheques an owner hands to an agent. Each cheque is a bearer link. */
export interface ChequebookFile {
  kind: "chequebook";
  v: 1;
  chainId: number;
  chequebook: Address;
  payer: Address;
  bookId: Hex;
  /** Face value of each cheque, in token units (decimal string). */
  perCheque: string;
  createdAt: string;
  expiresAt: string;
  cheques: { link: string }[];
}

/** Parses a chequebook file and decodes every link in it. Every cheque must belong to the same book and payer. */
export function parseChequebookFile(json: unknown): { file: ChequebookFile; cheques: ChequeLink[] } {
  if (!json || typeof json !== "object") throw new ChequeLinkError("Not a chequebook file.");
  const f = json as ChequebookFile;
  if (f.kind !== "chequebook" || f.v !== 1 || !Array.isArray(f.cheques)) throw new ChequeLinkError("Not a chequebook file (or an unknown version).");
  const cheques = f.cheques.map((c) => decodeChequeLink(String(c?.link ?? "")));
  for (const c of cheques) {
    if (c.chainId !== f.chainId || c.book !== getAddress(f.chequebook) || c.cheque.from !== getAddress(f.payer) || c.cheque.bookId !== f.bookId.toLowerCase()) {
      throw new ChequeLinkError("A cheque in this file belongs to another book, payer or network.");
    }
    if (!c.key) throw new ChequeLinkError("A cheque in this file is not a bearer cheque.");
  }
  return { file: f, cheques };
}

// ---------------------------------------------------------------- cash bundles (machine payments)

/** Everything needed to cash a cheque for one recipient and amount: the body of POST /api/cash (plus chainId). */
export interface CashBundle {
  cheque: WireCheque;
  payerSig: Hex;
  recipient: Address;
  amount: string;
  deadline: string;
  claimSig: Hex;
}

/** Signs a cash bundle with a bearer cheque's link key. The key itself is not part of the bundle. */
export async function makeCashBundle(link: ChequeLink, recipient: Address, amount: bigint, deadline = claimDeadline()): Promise<CashBundle> {
  if (!link.key) throw new ChequeLinkError("Only bearer cheques can be signed with a link key.");
  const claimSig = await signCashWithKey(link.key, link.chainId, link.book, link.cheque, recipient, amount, deadline);
  return { cheque: chequeToWire(link.cheque), payerSig: link.payerSig, recipient, amount: amount.toString(), deadline: deadline.toString(), claimSig };
}
