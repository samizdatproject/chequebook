# Build notes

What was built on top of the kit, how to run it, and what is still missing. The top-level README is separate.

## What's here

| Area | Files |
| --- | --- |
| Shared cheque module | `packages/aevum/src/cheque.ts` (types, `nonceOf`, payer / cash / revoke typed data, link encode/decode, wire format, chequebook files, cash bundles), `contracts.ts` (`chequebookAbi`, `CHEQUE_STATUS`), unit tests in `cheque.test.ts` |
| Web pages | `web/src/app/`: `/` landing, `/write`, `/c` (cash), `/mine`, `/agents`, `/how` |
| Relayer routes | `web/src/app/api/cash`, `api/revoke`, `api/relay-status`; shared rails in `web/src/lib/relayer.ts` |
| Agent demo | `examples/src/vendor.ts`, `agent.ts`, `owner-make-book.ts` |
| End-to-end test | `examples/src/e2e-fork.ts`, run by `tools/e2e-fork.sh` (`make e2e`) |

The kit's Checkout pages, receipts, activity, docs page, relay route, `order.ts`, `useToken.ts`, `checkoutAbi` and its two examples were removed. The `local` (plain anvil) network was dropped from the app: plain anvil has no tUSD8, so there's nothing to write cheques on. Use `make fork`.

## Cheque links

`https://<host>/c#<payload>`. The payload is base64url of compact JSON:
`{v:1, chain, book, from, value, va, vb, bookId, salt, memo, sig, key | claimer}`.

- Everything secret is in the fragment, which browsers never send to servers and link-preview bots can't see.
- `memoHash` is not carried. It is recomputed as `keccak256(utf8(memo))` on decode, so a swapped memo changes the nonce and the payer's signature no longer matches.
- Decoding rejects unknown versions, unknown fields and any malformed value. A bearer `key` must derive to the claimer.
- Every cheque gets a fresh random `salt`. Bearer cheques also get a fresh one-time claim key.

## Run it locally (fork)

```bash
make install
make fork                     # terminal 1: anvil on 127.0.0.1:8555, chain 440050
make deploy-fork              # prints "Chequebook 0x…" and the deploy block
make deal TO=<your wallet>    # 100 tUSD8 + gas on the fork
```

Then create `web/.env.local`:

```
NEXT_PUBLIC_NETWORKS=fork,aevum
NEXT_PUBLIC_CHEQUEBOOK_FORK=0x…        # from deploy-fork
NEXT_PUBLIC_DEPLOY_BLOCK_FORK=…        # optional
RELAYER_PRIVATE_KEY=0x…                # a throwaway key; fund it with: make deal TO=<its address>
```

Run `make dev` and open http://localhost:3000. Add the fork network in your wallet when the app asks. `NEXT_PUBLIC_*` values are read when the server starts, so deploy first, then start the dev server.

## Agent demo

The agent demo uses `examples/.env` (see `examples/.env.example`), with `RPC_URL=http://127.0.0.1:8555` and `CHEQUEBOOK_ADDRESS`. pnpm runs the scripts from `examples/`, so relative paths are relative to that folder.

```bash
PAYER_KEY=0x<test key with tUSD8> pnpm example owner-make-book   # writes examples/chequebook.json
VENDOR_ADDRESS=0x<any address> pnpm example vendor              # terminal 2; uses the app's /api/cash relayer
CALLS=3 pnpm example agent chequebook.json                       # pays 0.25 per quote, stops when out of cheques
```

You can also download a chequebook file from `/agents` and pass it to `agent`.

## Tests

| Command | What it runs | Result |
| --- | --- | --- |
| `make check` | `forge build`, Shanghai opcode check, 30 fork tests, `pnpm -r typecheck`, 12 unit tests | all pass |
| `make e2e` | Starts or reuses a fork on `FORK_PORT` (8555), deploys a fresh Chequebook, starts `next dev` on `APP_PORT` (3100) with a throwaway relayer key, runs `examples/src/e2e-fork.ts`, then stops what it started | 46 checks pass |
| `pnpm build` | `next build` | passes |

The e2e checks cover:

- Typed data against the contract's `nonceOf`, `cashDigest`, `revokeDigest` and the token's `DOMAIN_SEPARATOR`, and `payerSigValid`.
- Bearer cash, the "already cashed" answer, and refusal of a different recipient.
- Partial cash with a refund, a named cheque, and a gasless revoke followed by a failed cash.
- A forged cheque, a below-minimum cheque, an expired claim and an unknown network. Forged requests naming a payer can't block that payer's gasless revoke.
- The agent buying twice from the vendor and stopping when it runs out of cheques, its per-call cap, the vendor refusing a wrong amount, a wrong recipient and a replayed bundle, and the vendor cashing with its own key (`VENDOR_PRIVATE_KEY`).

`make e2e` raises `RELAYER_PER_IP_PER_MINUTE` to 120 for its dev server, because every request comes from one IP. The other rails are unchanged.

## Env vars (web)

| Variable | Notes |
| --- | --- |
| `NEXT_PUBLIC_NETWORKS` | `aevum`, `fork` or both; the first is the default |
| `NEXT_PUBLIC_CHEQUEBOOK_AEVUM`, `NEXT_PUBLIC_CHEQUEBOOK_FORK` | Chequebook address per network |
| `NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM`, `NEXT_PUBLIC_DEPLOY_BLOCK_FORK` | Lower bound for "Find the transaction" log scans |
| `NEXT_PUBLIC_REPO_URL` | Default https://github.com/samizdatproject/chequebook |
| `NEXT_PUBLIC_WC_PROJECT_ID` | Optional WalletConnect |
| `RELAYER_PRIVATE_KEY` | Server only. anvil's public keys are refused except on the fork |
| `RELAYER_DAILY_TX_LIMIT` | Default 500 |
| `RELAYER_PER_IP_PER_MINUTE` | Default 20 |
| `RELAYER_PER_PAYER_PER_MINUTE` | Default 12 |
| `RELAYER_MIN_VALUE` | Default 10000 units (0.01 tUSD8) |
| `RELAYER_MAX_GAS` | Default 500000 |
| `TRUSTED_IP_HEADER` | The header your host sets with the real client IP |

## Relayer rails

`/api/cash` and `/api/revoke` do the following:

1. Accept only the configured Chequebook on a configured network.
2. Validate every field and cap the body at 16 KB and signatures at 2 KB.
3. Refuse cheques under the minimum value or lasting more than 31 days.
4. Refuse claim deadlines that are past or more than 1 hour ahead.
5. Before taking the lock, read `cashedTo`, `status()` and `payerSigValid()` and answer in plain words: already cashed, invalid, revoked, cancelled, expired, not yet valid, or not covered.
6. Take an in-flight lock per (chain, payer, nonce).
7. Apply rate limits per IP and per payer, and a daily cap. Per-payer budgets are separate for cash and revoke, and they are charged only after the payer's signature has proved valid, so forged requests can't block a payer's cancellation.
8. Simulate with a gas cap, estimate, then send a legacy transaction.

Limits are kept in process memory, which suits a single `next start` server.

## Known gaps

- **Wallet flows weren't clicked through in a browser with a real wallet extension.** The flows that need a wallet signature are `/write`, the Cancel button on `/mine`, signing on `/agents`, and the named-cheque cash on `/c`. The same contract and API paths are covered by `make e2e` with test keys. The wallet-free bearer cash on `/c` was clicked through in Chrome against the fork and worked: status went from Open to Cashed and the transaction showed.
- **Phone width was checked only in a 375px iframe in headless Chrome.** Landing, how-it-works and write looked right there, with no horizontal scroll. In that headless setup RainbowKit's Connect button stayed hidden (it waits for wagmi to finish reconnecting); in desktop Chrome it showed.
- **No testnet deployment yet.** Nothing here is deployed to Aevum testnet, so there are no testnet transaction hashes; set NEXT_PUBLIC_CHEQUEBOOK_AEVUM after `make deploy-aevum`.
- **Dust cheques can still cost the relayer gas.** There is no fixed price, so they can burn relayer gas within the per-IP, per-payer and daily caps. The minimum value (0.01 tUSD8) limits this but doesn't remove it.
- **Rate limits and the in-flight lock are in memory.** On serverless hosts or with several instances, move them to a shared store.
- **"Find the transaction" scans logs.** It searches newest first in 1,000-block chunks down to the deploy block (or the last 200k blocks if none is set). Without `NEXT_PUBLIC_DEPLOY_BLOCK_*`, older cashings may not be found. Cashings made in the same browser are remembered locally.
- **The vendor's replay guard is in memory.** On restart, the on-chain status check still stops a cashed cheque from being accepted, because it is no longer Open.
- **Partial amounts in the web UI.** The `/c` page always cashes the full value. Partial cashing is used by agents through `makeCashBundle`.
- **Telegram sees the full link.** "Share on Telegram" passes the whole link, fragment included, to t.me. That's inherent to sharing a link through Telegram: the fragment stays hidden from servers that *load* the page, but not from the app you paste or share it into.
- **Next.js upgrade recommended.** `next build` / `next dev` report that Next.js 16.4.3 has a known security advisory and recommend upgrading. No upgrade was done here. `next dev` may also stop once to show that notice, so `tools/e2e-fork.sh` allows one restart.
