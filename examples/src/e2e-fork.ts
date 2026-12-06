/**
 * End-to-end test on a local fork of Aevum: the real tUSD8, the deployed Chequebook, the Next.js
 * relayer routes, and the agent + vendor demo. `make e2e` starts everything and runs this; to run it
 * by hand, see docs/BUILD-NOTES.md.
 *
 * Env: CHEQUEBOOK_ADDRESS (required), FORK_RPC (http://127.0.0.1:8555), APP_URL (http://127.0.0.1:3000).
 * Uses only freshly generated keys; funds them with the fork's anvil cheat codes.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient, createWalletClient, getAddress, hashDomain, hashTypedData, http, parseAbi, parseUnits, toHex, type Address, type Hash, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  aevumFork, cashTypedData, chequebookAbi, chequeToWire, CHEQUE_STATUS, claimDeadline, erc20Abi, makeCashBundle, memoHashOf, newBearerKey,
  nonceOf, parseChequebookFile, payerTypedData, randomBookId, randomSalt, revokeTypedData, signCashWithKey, TUSD8_ADDRESS, TUSD8_DECIMALS,
  type Cheque, type ChequeLink,
} from "@aevum-kit/aevum";

const FORK_RPC = process.env.FORK_RPC?.trim() || "http://127.0.0.1:8555";
const APP_URL = (process.env.APP_URL?.trim() || "http://127.0.0.1:3000").replace(/\/+$/, "");
const BOOK = getAddress(process.env.CHEQUEBOOK_ADDRESS?.trim() || "");
const MINTER: Address = "0x4d4b7031D35B74215bebe33F6AF6e682Ea99d0b1"; // tUSD8 master minter (impersonated on the fork only)
const units = (s: string) => parseUnits(s, TUSD8_DECIMALS);
const chain = { ...aevumFork, rpcUrls: { default: { http: [FORK_RPC] } } };
const client = createPublicClient({ chain, transport: http(FORK_RPC) });
const examplesDir = fileURLToPath(new URL("..", import.meta.url));
const tsxBin = join(examplesDir, "node_modules", ".bin", "tsx");

let passed = 0;
function ok(cond: unknown, what: string): asserts cond {
  if (!cond) throw new Error(`FAIL: ${what}`);
  passed++;
  console.log(`  ok  ${what}`);
}
const step = (s: string) => console.log(`\n# ${s}`);

async function rpc(method: string, params: unknown[]) {
  return client.request({ method: method as never, params: params as never });
}

async function fundTusd8(to: Address, amount: bigint) {
  await rpc("anvil_impersonateAccount", [MINTER]);
  await rpc("anvil_setBalance", [MINTER, toHex(10n ** 20n)]);
  const minter = createWalletClient({ account: MINTER, chain, transport: http(FORK_RPC) });
  const abi = parseAbi(["function configureMinter(address,uint256) returns (bool)", "function mint(address,uint256) returns (bool)"]);
  await client.waitForTransactionReceipt({ hash: await minter.writeContract({ address: TUSD8_ADDRESS, abi, functionName: "configureMinter", args: [MINTER, 10n ** 15n] }) });
  await client.waitForTransactionReceipt({ hash: await minter.writeContract({ address: TUSD8_ADDRESS, abi, functionName: "mint", args: [to, amount] }) });
}

const balance = (who: Address) => client.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [who] });
const status = async (c: Cheque) => {
  const [s, covered] = await client.readContract({ address: BOOK, abi: chequebookAbi, functionName: "status", args: [c] });
  return { status: CHEQUE_STATUS[s], covered };
};

async function writeCheque(payerKey: Hex, value: bigint, opts: { bookId?: Hex; named?: Address; memo?: string; seconds?: number } = {}): Promise<ChequeLink> {
  const payer = privateKeyToAccount(payerKey);
  const bearer = opts.named ? undefined : newBearerKey();
  const memo = opts.memo ?? "e2e";
  const now = Number((await client.getBlock()).timestamp);
  const cheque: Cheque = {
    from: payer.address,
    value,
    validAfter: 0n,
    validBefore: BigInt(now + (opts.seconds ?? 3600)),
    claimer: opts.named ?? bearer!.claimer,
    bookId: opts.bookId ?? randomBookId(),
    memoHash: memoHashOf(memo),
    salt: randomSalt(),
  };
  const payerSig = await payer.signTypedData(payerTypedData(chain.id, BOOK, cheque));
  return { chainId: chain.id, book: BOOK, cheque, memo, payerSig, key: bearer?.key };
}

async function post(path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${APP_URL}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
}

async function cashViaApi(link: ChequeLink, recipient: Address, amount: bigint, claimKey?: Hex) {
  const deadline = claimDeadline(Number((await client.getBlock()).timestamp) * 1000);
  const claimSig = await signCashWithKey(claimKey ?? link.key!, chain.id, BOOK, link.cheque, recipient, amount, deadline);
  return post("/api/cash", {
    chainId: chain.id, cheque: chequeToWire(link.cheque), payerSig: link.payerSig, recipient, amount: amount.toString(), deadline: deadline.toString(), claimSig,
  });
}

async function mined(hash: unknown) {
  const r = await client.waitForTransactionReceipt({ hash: hash as Hash });
  return r.status === "success";
}

/** Runs one of the example scripts as its own process, echoing its output. */
function run(script: string, env: Record<string, string>) {
  const child = spawn(tsxBin, [join(examplesDir, "src", script), ...(env.ARG ? [env.ARG] : [])], { env: { ...process.env, ...env }, cwd: examplesDir });
  let out = "";
  child.stdout.on("data", (d) => {
    out += d;
    process.stdout.write(`    ${String(d).trimEnd().replace(/\n/g, "\n    ")}\n`);
  });
  child.stderr.on("data", (d) => {
    out += d;
    process.stderr.write(`    ${d}`);
  });
  const done = new Promise<number>((resolve) => child.on("exit", (code) => resolve(code ?? 1)));
  return { child, done, output: () => out };
}

async function waitFor(url: string, tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${url} never came up`);
}

// ---------------------------------------------------------------------------------------------

step("setup");
ok((await client.getChainId()) === aevumFork.id, `fork RPC ${FORK_RPC} is chain ${aevumFork.id}`);
ok((await client.getCode({ address: BOOK }))?.length, `Chequebook deployed at ${BOOK}`);
const relay = (await (await fetch(`${APP_URL}/api/relay-status?chainId=${chain.id}`)).json()) as { enabled: boolean; relayer: Address; minValue: string };
ok(relay.enabled && relay.relayer, `relayer enabled at ${APP_URL} (${relay.relayer})`);
await rpc("anvil_setBalance", [relay.relayer, toHex(10n ** 19n)]);

const payerKey = generatePrivateKey();
const payer = privateKeyToAccount(payerKey).address;
await fundTusd8(payer, units("100"));
ok((await balance(payer)) === units("100"), `fresh payer ${payer} holds 100 tUSD8 and no gas`);

step("typed data matches the contract");
{
  const link = await writeCheque(payerKey, units("1"));
  const r = privateKeyToAccount(generatePrivateKey()).address;
  ok((await client.readContract({ address: BOOK, abi: chequebookAbi, functionName: "nonceOf", args: [link.cheque] })) === nonceOf(link.cheque), "nonceOf (viem) == Chequebook.nonceOf");
  const dl = 1_900_000_000n;
  ok(
    (await client.readContract({ address: BOOK, abi: chequebookAbi, functionName: "cashDigest", args: [nonceOf(link.cheque), r, 5n, dl] })) ===
      hashTypedData(cashTypedData(chain.id, BOOK, link.cheque, r, 5n, dl)),
    "cash typed data == Chequebook.cashDigest",
  );
  ok(
    (await client.readContract({ address: BOOK, abi: chequebookAbi, functionName: "revokeDigest", args: [payer, link.cheque.bookId] })) ===
      hashTypedData(revokeTypedData(chain.id, BOOK, payer, link.cheque.bookId)),
    "revoke typed data == Chequebook.revokeDigest",
  );
  const d = payerTypedData(chain.id, BOOK, link.cheque).domain;
  const sep = await client.readContract({ address: TUSD8_ADDRESS, abi: parseAbi(["function DOMAIN_SEPARATOR() view returns (bytes32)"]), functionName: "DOMAIN_SEPARATOR" });
  ok(
    hashDomain({
      domain: { ...d, chainId: BigInt(d.chainId) },
      types: { EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }] },
    }) === sep,
    "tUSD8 domain == token DOMAIN_SEPARATOR() on the fork",
  );
  ok(await client.readContract({ address: BOOK, abi: chequebookAbi, functionName: "payerSigValid", args: [link.cheque, link.payerSig] }), "payerSigValid() accepts the payer's signature");
}

step("bearer cheque: cash in full via /api/cash");
{
  const link = await writeCheque(payerKey, units("5"), { memo: "lunch" });
  const r1 = privateKeyToAccount(generatePrivateKey()).address;
  ok((await status(link.cheque)).status === "Open", "status Open before cashing; money still with the payer");
  const res = await cashViaApi(link, r1, units("5"));
  ok(res.status === 200 && typeof res.data.hash === "string", `relayer accepted, tx ${res.data.hash}`);
  ok(await mined(res.data.hash), "transaction mined");
  ok((await balance(r1)) === units("5"), "recipient received 5 tUSD8");
  ok((await balance(payer)) === units("95"), "payer paid 5 tUSD8");
  ok((await status(link.cheque)).status === "Cashed", "status Cashed");
  const again = await cashViaApi(link, r1, units("5"));
  ok(again.status === 200 && again.data.already === true, "cashing again to the same recipient reports already cashed");
  const other = await cashViaApi(link, privateKeyToAccount(generatePrivateKey()).address, units("5"));
  ok(other.status === 409, `cashing to someone else is refused: "${other.data.error}"`);
}

step("partial cash: pay an exact amount, the rest returns to the payer");
{
  const link = await writeCheque(payerKey, units("10"));
  const r2 = privateKeyToAccount(generatePrivateKey()).address;
  const before = await balance(payer);
  const res = await cashViaApi(link, r2, units("3.25"));
  ok(res.status === 200 && (await mined(res.data.hash)), `cashed 3.25 of 10 in ${res.data.hash}`);
  ok((await balance(r2)) === units("3.25"), "recipient got 3.25");
  ok(before - (await balance(payer)) === units("3.25"), "payer is down exactly 3.25 (6.75 refunded in the same tx)");
}

step("named cheque: the payee signs with their own key");
{
  const payeeKey = generatePrivateKey();
  const payee = privateKeyToAccount(payeeKey).address;
  const link = await writeCheque(payerKey, units("2"), { named: payee });
  const savings = privateKeyToAccount(generatePrivateKey()).address;
  const wrong = await cashViaApi(link, savings, units("2"), generatePrivateKey());
  ok(wrong.status === 400, `someone else's key is refused: "${wrong.data.error}"`);
  const res = await cashViaApi(link, savings, units("2"), payeeKey);
  ok(res.status === 200 && (await mined(res.data.hash)), `payee cashed to their savings address in ${res.data.hash}`);
  ok((await balance(savings)) === units("2"), "savings address got 2");
}

step("revoke via /api/revoke, then cashing fails");
{
  const bookId = randomBookId();
  const a = await writeCheque(payerKey, units("1"), { bookId });
  const b = await writeCheque(payerKey, units("1"), { bookId });
  const sig = await privateKeyToAccount(payerKey).signTypedData(revokeTypedData(chain.id, BOOK, payer, bookId));
  const res = await post("/api/revoke", { chainId: chain.id, payer, bookId, sig });
  ok(res.status === 200 && (await mined(res.data.hash)), `book revoked gaslessly in ${res.data.hash}`);
  ok((await status(a.cheque)).status === "Revoked" && (await status(b.cheque)).status === "Revoked", "both cheques in the book are Revoked");
  const again = await post("/api/revoke", { chainId: chain.id, payer, bookId, sig });
  ok(again.data.already === true, "revoking again is skipped");
  const cash = await cashViaApi(a, privateKeyToAccount(generatePrivateKey()).address, units("1"));
  ok(cash.status === 409 && /cancel/i.test(String(cash.data.error)), `cashing a revoked cheque fails: "${cash.data.error}"`);
}

step("rails: forged cheque, too small, expired claim, wrong network");
{
  const forged = await writeCheque(payerKey, units("1"));
  forged.payerSig = await privateKeyToAccount(generatePrivateKey()).signTypedData(payerTypedData(chain.id, BOOK, forged.cheque));
  ok(!(await client.readContract({ address: BOOK, abi: chequebookAbi, functionName: "payerSigValid", args: [forged.cheque, forged.payerSig] })), "payerSigValid() rejects a forged signature");
  const f = await cashViaApi(forged, privateKeyToAccount(generatePrivateKey()).address, units("1"));
  ok(f.status === 400 && /invalid/i.test(String(f.data.error)), `forged cheque refused: "${f.data.error}"`);

  // Forged requests naming the payer must not use up the payer's budget and block their cancellation.
  for (let i = 0; i < 13; i++) await cashViaApi(forged, privateKeyToAccount(generatePrivateKey()).address, units("1"));
  const victimBook = randomBookId();
  const vsig = await privateKeyToAccount(payerKey).signTypedData(revokeTypedData(chain.id, BOOK, payer, victimBook));
  const v = await post("/api/revoke", { chainId: chain.id, payer, bookId: victimBook, sig: vsig });
  ok(v.status === 200 && (await mined(v.data.hash)), "after 13 forged cash requests naming the payer, their gasless revoke still works");

  const tiny = await writeCheque(payerKey, BigInt(relay.minValue) - 1n);
  const t = await cashViaApi(tiny, privateKeyToAccount(generatePrivateKey()).address, tiny.cheque.value);
  ok(t.status === 400 && /at least/i.test(String(t.data.error)), `below-minimum cheque refused: "${t.data.error}"`);

  const late = await writeCheque(payerKey, units("1"));
  const r = privateKeyToAccount(generatePrivateKey()).address;
  const oldDeadline = BigInt(Number((await client.getBlock()).timestamp) - 10);
  const lateSig = await signCashWithKey(late.key!, chain.id, BOOK, late.cheque, r, units("1"), oldDeadline);
  const l = await post("/api/cash", { chainId: chain.id, cheque: chequeToWire(late.cheque), payerSig: late.payerSig, recipient: r, amount: units("1").toString(), deadline: oldDeadline.toString(), claimSig: lateSig });
  ok(l.status === 400 && /timed out/i.test(String(l.data.error)), `expired claim refused: "${l.data.error}"`);

  const w = await post("/api/cash", { chainId: 1, cheque: chequeToWire(late.cheque), payerSig: late.payerSig, recipient: r, amount: "1", deadline: "1", claimSig: lateSig });
  ok(w.status === 400, `unknown network refused: "${w.data.error}"`);
}

step("agent buys from a vendor with a chequebook");
{
  const tmp = mkdtempSync(join(tmpdir(), "chequebook-e2e-"));
  try {
    // A second payer, so this part has its own per-payer rate-limit budget.
    const ownerKey = generatePrivateKey();
    const owner = privateKeyToAccount(ownerKey).address;
    await fundTusd8(owner, units("10"));
    const vendor = privateKeyToAccount(generatePrivateKey()).address;
    const bookFile = join(tmp, "book.json");
    const common = { RPC_URL: FORK_RPC, CHEQUEBOOK_ADDRESS: BOOK };

    const mk = run("owner-make-book.ts", { ...common, PAYER_KEY: ownerKey, COUNT: "2", PER_CHEQUE: "1", APP_URL, OUT: bookFile });
    ok((await mk.done) === 0, "owner-make-book wrote a 2-cheque book (1 tUSD8 each)");
    const { cheques } = parseChequebookFile(JSON.parse(readFileSync(bookFile, "utf8")));
    ok(cheques.length === 2 && cheques[0]!.cheque.bookId === cheques[1]!.cheque.bookId && nonceOf(cheques[0]!.cheque) !== nonceOf(cheques[1]!.cheque), "cheques share a bookId but have distinct nonces");

    const port = "8791";
    const v = run("vendor.ts", { ...common, VENDOR_ADDRESS: vendor, RELAYER_URL: APP_URL, PORT: port, PRICE: "0.25" });
    try {
      await waitFor(`http://127.0.0.1:${port}/health`);
      const terms = await fetch(`http://127.0.0.1:${port}/quote`);
      ok(terms.status === 402, "GET /quote without payment -> 402 Payment Required");

      const agent = run("agent.ts", { RPC_URL: FORK_RPC, VENDOR_URL: `http://127.0.0.1:${port}`, CALLS: "3", MAX_PER_CALL: "0.5", ARG: bookFile });
      ok((await agent.done) === 0, "agent ran");
      ok(/done: 2 purchases/.test(agent.output()) && /out of usable cheques/.test(agent.output()), "agent bought twice, then stopped when out of cheques");
      ok((await balance(vendor)) === units("0.5"), "vendor received exactly 2 x 0.25 tUSD8");
      ok((await balance(owner)) === units("9.5"), "owner spent only 0.50 (1.50 refunded from the two 1.00 cheques)");

      const capped = run("agent.ts", { RPC_URL: FORK_RPC, VENDOR_URL: `http://127.0.0.1:${port}`, MAX_PER_CALL: "0.1", ARG: bookFile });
      await capped.done;
      ok(/above my per-call limit/.test(capped.output()), "agent refuses a price above its per-call limit");

      // Vendor rules: exact price to the vendor only, and no delivery twice for one cheque.
      const extra = await writeCheque(ownerKey, units("1"));
      const wrongAmount = await makeCashBundle(extra, vendor, units("0.1"));
      const wa = await fetch(`http://127.0.0.1:${port}/quote`, { method: "POST", body: JSON.stringify({ cashBundle: wrongAmount }) });
      ok(wa.status === 400, "vendor refuses a bundle for the wrong amount");
      const wrongTo = await makeCashBundle(extra, owner, units("0.25"));
      const wt = await fetch(`http://127.0.0.1:${port}/quote`, { method: "POST", body: JSON.stringify({ cashBundle: wrongTo }) });
      ok(wt.status === 400, "vendor refuses a bundle paying someone else");
      const good = await makeCashBundle(extra, vendor, units("0.25"));
      const g = await fetch(`http://127.0.0.1:${port}/quote`, { method: "POST", body: JSON.stringify({ cashBundle: good }) });
      const gBody = (await g.json()) as { txHash?: string };
      ok(g.status === 200 && gBody.txHash, `vendor delivers for a correct bundle (tx ${gBody.txHash})`);
      const replay = await fetch(`http://127.0.0.1:${port}/quote`, { method: "POST", body: JSON.stringify({ cashBundle: good }) });
      ok(replay.status !== 200, `replaying the same bundle delivers nothing (${replay.status})`);

      // The vendor can also submit with its own key (and gas) instead of the relayer.
      const vendorKey = generatePrivateKey();
      const vendor2 = privateKeyToAccount(vendorKey).address;
      await rpc("anvil_setBalance", [vendor2, toHex(10n ** 18n)]);
      const direct = run("vendor.ts", { ...common, VENDOR_PRIVATE_KEY: vendorKey, PORT: "8792", PRICE: "0.25" });
      try {
        await waitFor("http://127.0.0.1:8792/health");
        const extra2 = await writeCheque(ownerKey, units("1"));
        const d = await fetch("http://127.0.0.1:8792/quote", { method: "POST", body: JSON.stringify({ cashBundle: await makeCashBundle(extra2, vendor2, units("0.25")) }) });
        const dBody = (await d.json()) as { txHash?: string };
        ok(d.status === 200 && dBody.txHash && (await balance(vendor2)) === units("0.25"), `vendor with its own key cashed and delivered (tx ${dBody.txHash})`);
      } finally {
        direct.child.kill();
      }
    } finally {
      v.child.kill();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(`\nAll ${passed} checks passed.`);
