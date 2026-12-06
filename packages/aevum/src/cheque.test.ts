/**
 * Unit tests for the cheque module. Run: pnpm --filter @aevum-kit/aevum test
 * Expected hashes were computed independently with `cast keccak` / `cast abi-encode` (Foundry),
 * and the tUSD8 domain separator was compared with DOMAIN_SEPARATOR() on Aevum testnet.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashDomain, hashTypedData, recoverTypedDataAddress, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  cashTypedData,
  CHEQUE_TYPEHASH,
  claimDeadline,
  chequeFromWire,
  chequeToWire,
  ChequeLinkError,
  decodeChequeLink,
  decodeChequePayload,
  encodeChequeLink,
  encodeChequePayload,
  memoHashOf,
  newBearerKey,
  nonceOf,
  parseChequebookFile,
  payerTypedData,
  randomBookId,
  randomSalt,
  revokeTypedData,
  signCashWithKey,
  type Cheque,
  type ChequeLink,
} from "./cheque";
import { TUSD8_ADDRESS, tusd8Domain } from "./contracts";

const CLAIMER: Address = "0x1111111111111111111111111111111111111111";
const BOOK: Address = "0x2222222222222222222222222222222222222222";
const RECIPIENT: Address = "0x3333333333333333333333333333333333333333";
const BOOK_ID: Hex = "0xd9e1324a9727a5aae58ce9e4b11d1107cf9888bdaeb365a265ece8bf1aec3224"; // cast keccak "book-1"
const MEMO = "lunch, Thursday";
const SALT: Hex = "0xad7b6b88034155f1e86d31a54d7723ede2183a6538ecab39ce7a7144ff280fcd"; // cast keccak "salt-1"
const NONCE: Hex = "0xeeeb1c62798f90fab6c20191c26f49f5997d020f2f936920b1a217c713b51605";

const cheque: Cheque = {
  from: RECIPIENT,
  value: 5_000_000n,
  validAfter: 0n,
  validBefore: 1_800_000_000n,
  claimer: CLAIMER,
  bookId: BOOK_ID,
  memoHash: memoHashOf(MEMO),
  salt: SALT,
};

test("memoHashOf matches keccak256 of the UTF-8 bytes (and of empty bytes)", () => {
  assert.equal(memoHashOf(MEMO), "0xf99dd5eeb2394522a450678ecc68e33a2156e362c03d4456ecc1117f01326ffe");
  assert.equal(memoHashOf(""), "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
});

test("nonceOf equals Chequebook.nonceOf (vector from cast)", () => {
  assert.equal(CHEQUE_TYPEHASH, "0x386fc65c406c6f024137f9582947d4765650e800dcf3a0d590f46d325d17fdda");
  assert.equal(nonceOf(cheque), NONCE);
  // Every field is committed to.
  assert.notEqual(nonceOf({ ...cheque, value: cheque.value + 1n }), NONCE);
  assert.notEqual(nonceOf({ ...cheque, salt: randomSalt() }), NONCE);
});

test("cash typed data hashes to the contract's cashDigest (vector from cast)", () => {
  const td = cashTypedData(44005, BOOK, cheque, RECIPIENT, 2_500_000n, 1_700_000_900n);
  assert.deepEqual(td.domain, { name: "Chequebook", version: "1", chainId: 44005, verifyingContract: BOOK });
  assert.equal(td.primaryType, "Cash");
  assert.deepEqual(td.message, { cheque: NONCE, recipient: RECIPIENT, amount: 2_500_000n, deadline: 1_700_000_900n });
  assert.equal(hashTypedData(td), "0x80689cd6f11a14fbfaaed3b63a9f258801718f59f2ef24769525df7ad20e6846");
});

test("revoke typed data hashes to the contract's revokeDigest (vector from cast)", () => {
  const td = revokeTypedData(44005, BOOK, RECIPIENT, BOOK_ID);
  assert.equal(td.primaryType, "RevokeBook");
  assert.equal(hashTypedData(td), "0xf9e8d52961c818df5f8934155015dff068f1ba63cfaa4938abb633cafd38e720");
});

test("payer typed data is ReceiveWithAuthorization to the Chequebook on tUSD8's domain", () => {
  const td = payerTypedData(44005, BOOK, cheque);
  assert.deepEqual(td.domain, tusd8Domain(44005, TUSD8_ADDRESS));
  // DOMAIN_SEPARATOR() of tUSD8 on Aevum testnet (read with cast call).
  assert.equal(
    hashDomain({ domain: { ...td.domain, chainId: BigInt(td.domain.chainId) }, types: { EIP712Domain: [
      { name: "name", type: "string" },
      { name: "version", type: "string" },
      { name: "chainId", type: "uint256" },
      { name: "verifyingContract", type: "address" },
    ] } }),
    "0x7838e6c46f8f9874236c9747d9896552a03d22c7c3e701b198879de2cb658022",
  );
  assert.deepEqual(td.message, { from: RECIPIENT, to: BOOK, value: 5_000_000n, validAfter: 0n, validBefore: 1_800_000_000n, nonce: NONCE });
  assert.equal(hashTypedData(td), "0xa96979766f8d86cc35958d5fe330d49f265c1f9db32f86d30b0003f2c9e00170");
});

async function makeLink(bearer: boolean): Promise<ChequeLink> {
  const payer = privateKeyToAccount(generatePrivateKey());
  const k = newBearerKey();
  const memo = "pizza 🍕 for Friday";
  const c: Cheque = {
    from: payer.address,
    value: 1_234_567n,
    validAfter: 0n,
    validBefore: 1_900_000_000n,
    claimer: bearer ? k.claimer : CLAIMER,
    bookId: randomBookId(),
    memoHash: memoHashOf(memo),
    salt: randomSalt(),
  };
  const payerSig = await payer.signTypedData(payerTypedData(44005, BOOK, c));
  return { chainId: 44005, book: BOOK, cheque: c, memo, payerSig, key: bearer ? k.key : undefined };
}

test("bearer link round-trips; secret only in the fragment", async () => {
  const link = await makeLink(true);
  const url = encodeChequeLink("https://cheque.example/", link);
  const u = new URL(url);
  assert.equal(u.pathname, "/c");
  assert.equal(u.search, "");
  assert.ok(!u.pathname.includes(link.key!.slice(2)) && u.hash.length > 1);
  const back = decodeChequeLink(url);
  assert.deepEqual(back, link);
  // The payer signature in the link recovers to the payer.
  const signer = await recoverTypedDataAddress({ ...payerTypedData(44005, BOOK, back.cheque), signature: back.payerSig });
  assert.equal(signer, link.cheque.from);
});

test("named link round-trips without a key", async () => {
  const link = await makeLink(false);
  const back = decodeChequePayload(encodeChequePayload(link));
  assert.equal(back.key, undefined);
  assert.equal(back.cheque.claimer, CLAIMER);
  assert.deepEqual(back, link);
});

test("bearer key signs a cash message that recovers to the claimer", async () => {
  const link = await makeLink(true);
  const deadline = claimDeadline();
  const sig = await signCashWithKey(link.key!, 44005, BOOK, link.cheque, RECIPIENT, 1n, deadline);
  const who = await recoverTypedDataAddress({ ...cashTypedData(44005, BOOK, link.cheque, RECIPIENT, 1n, deadline), signature: sig });
  assert.equal(who, link.cheque.claimer);
});

const reencode = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const rawOf = (payload: string) => JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;

test("decode rejects unknown versions, unknown fields and bad values", async () => {
  const link = await makeLink(true);
  const raw = rawOf(encodeChequePayload(link));
  const bad: Record<string, unknown>[] = [
    { ...raw, v: 2 },
    { ...raw, extra: 1 },
    { ...raw, value: "0" },
    { ...raw, value: "-1" },
    { ...raw, vb: "0" },
    { ...raw, chain: "44005" },
    { ...raw, from: "0x123" },
    { ...raw, bookId: "0x12" },
    { ...raw, salt: "0x12" },
    (({ salt: _s, ...r }) => r)(raw), // no salt
    { ...raw, memo: "x".repeat(141) },
    { ...raw, sig: "0xzz" },
    { ...raw, key: "0x1234" },
    { ...raw, claimer: CLAIMER }, // both key and claimer
    (({ key: _k, ...r }) => r)(raw), // neither
  ];
  for (const b of bad) assert.throws(() => decodeChequePayload(reencode(b)), ChequeLinkError, JSON.stringify(b).slice(0, 80));
  assert.throws(() => decodeChequePayload(""), ChequeLinkError);
  assert.throws(() => decodeChequePayload("not base64!"), ChequeLinkError);
  assert.throws(() => decodeChequePayload(reencode([1, 2])), ChequeLinkError);
  assert.throws(() => decodeChequeLink("https://x.example/c#" + reencode("hello")), ChequeLinkError);
});

test("the memo hash is recomputed from the memo, so a swapped memo changes the nonce", async () => {
  const link = await makeLink(true);
  const raw = rawOf(encodeChequePayload(link));
  const swapped = decodeChequePayload(reencode({ ...raw, memo: "something else" }));
  assert.notEqual(nonceOf(swapped.cheque), nonceOf(link.cheque));
});

test("wire format round-trips and is strict", () => {
  assert.deepEqual(chequeFromWire(chequeToWire(cheque)), cheque);
  assert.equal(chequeFromWire({ ...chequeToWire(cheque), value: 5 }), undefined);
  assert.equal(chequeFromWire({ ...chequeToWire(cheque), extra: "1" }), undefined);
  assert.equal(chequeFromWire(null), undefined);
});

test("chequebook files: links must share book, payer and network", async () => {
  const a = await makeLink(true);
  const file = {
    kind: "chequebook",
    v: 1,
    chainId: 44005,
    chequebook: BOOK,
    payer: a.cheque.from,
    bookId: a.cheque.bookId,
    perCheque: "1234567",
    createdAt: new Date().toISOString(),
    expiresAt: new Date().toISOString(),
    cheques: [{ link: encodeChequeLink("https://x.example", a) }],
  };
  assert.equal(parseChequebookFile(file).cheques.length, 1);
  const other = await makeLink(true);
  assert.throws(() => parseChequebookFile({ ...file, cheques: [...file.cheques, { link: encodeChequeLink("https://x.example", other) }] }), ChequeLinkError);
  assert.throws(() => parseChequebookFile({ ...file, v: 2 }), ChequeLinkError);
});
