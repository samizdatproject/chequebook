# Chequebook

**Stablecoin cheques you can send as a link.** Write a cheque for tUSD8 and send it in a chat, an email or a QR code. The money stays in your wallet until the cheque is cashed, you can cancel it until then, and the person you send it to cashes it without paying gas or setting up a wallet first.

For AI agents, Chequebook replaces "give the agent a funded key" with **a book of capped, expiring cheques**. The agent can spend only the cheques it holds, never more than each one's value, and you void every uncashed cheque in the book with one revocation.

Built for the [QDay Aevum Builder Challenge #1](https://dorahacks.io/hackathon/qday/detail) on Aevum testnet (chain 44005).

- **App:** https://chequebook.cls9.com
- **Contract:** see [Deployed on Aevum testnet](#deployed-on-aevum-testnet)
- **Demo video:** [chequebook-demo.mp4](https://github.com/samizdatproject/chequebook/releases/download/demo-video/chequebook-demo.mp4) (3 min, silent, captioned; recorded on the live site against Aevum testnet)

https://github.com/user-attachments/assets/c04b49fc-d273-45c4-997c-45988a93d413

## Why

Paying someone in stablecoins today means one of three things:

- **You need their address first.**
- **You lock money in an escrow or vault.**
- **You hand a funded key to software.** An agent or a bot then holds a key with money behind it.

Cheques fix all three, and they're a payment form everyone already understands:

- **Pay anyone, even before they have a wallet.** Send the link; they choose the address when they cash it.
- **No money locked up.** A cheque is a signed authorization, not a deposit. Until it's cashed the money is in your wallet and you can still use it.
- **Cancel, expire, revoke.** Cancel one cheque, or revoke a whole book, gaslessly. Every cheque has an expiry date.
- **Least privilege for agents.** An agent holding a chequebook has no key that can move your funds. If it's fooled or leaked, the loss is capped at the cheques it holds, and you revoke them in one step.
- **Exact amounts.** The holder can cash less than the face value (an agent paying a price of 0.25 from a 1.00 cheque); the rest goes back to you in the same transaction.

## How it works

```mermaid
sequenceDiagram
    participant P as Payer (wallet or smart account)
    participant L as Link holder / agent
    participant R as Relayer (pays gas)
    participant C as Chequebook contract
    participant T as tUSD8 (EIP-3009)
    P->>P: sign ReceiveWithAuthorization (to = Chequebook, nonce = hash of the cheque)
    P-->>L: link: https://chequebook.cls9.com/c#<cheque + one-time claim key>
    L->>L: sign "pay <amount> to <recipient> before <deadline>" with the claim key
    L->>R: signatures only (never the key)
    R->>C: cash(cheque, payerSig, recipient, amount, deadline, claimSig)
    C->>T: receiveWithAuthorization(payer → Chequebook)
    C->>L: transfer amount to recipient, refund the rest to payer
```

1. **Writing a cheque.** The payer signs one EIP-3009 `ReceiveWithAuthorization` on tUSD8, made out to the Chequebook contract. Its nonce is a hash of every field of the cheque:
   - payer, value and validity window;
   - the claim key, the book and the memo hash;
   - a random 32-byte salt.

   No transaction is sent, and nothing moves.
2. **The link.** The cheque, the payer's signature and a fresh one-time **claim key** are packed into the URL **fragment** (`/c#…`). Browsers never send the fragment to servers, and link-preview bots can't see it. A *named* cheque uses the payee's own address as the claim key instead, so only they can cash it.
3. **Cashing.**
   - The holder picks a recipient. The browser signs `Cash(cheque, recipient, amount, deadline)` with the claim key, locally.
   - The relayer submits `cash()` and pays the gas.
   - The contract pulls the money from the payer through `receiveWithAuthorization` and pays the recipient in the same transaction. tUSD8 only lets the named payee (the contract) redeem the authorization.
   - Someone watching the mempool can't redirect the payment, because they don't have the claim key.
4. **Cancelling.** The payer signs a `RevokeBook(payer, bookId)` message and the relayer submits it. Every uncashed cheque in that book is void. A lone cheque gets its own random book, so revoking it is cancelling it. The token-level `cancelAuthorization` also works.

The contract ([`contracts/src/Chequebook.sol`](contracts/src/Chequebook.sol), about 200 lines) has **no owner, no admin, no fees and no upgrades**, and holds no money between transactions.

## Aevum integration

- **tUSD8's own EIP-3009.** Cheques are the token's native signed authorizations: `receiveWithAuthorization` with the `bytes signature` overloads, and `cancelAuthorization`. There is no wrapper token and no deposit.
- **Smart-account payers and payees (ERC-1271).** The payer can be a smart account, because tUSD8 v2.2 checks ERC-1271 signatures. A named cheque can be made out to a smart account too. Both are tested against the real tUSD8.
- **Gasless for everyone but the relayer.** Writing a cheque is a signature; cashing and revoking go through a relayer, which rejects bad requests before it spends gas:
  - it simulates every transaction first and caps gas;
  - it enforces a minimum value;
  - it rate-limits per IP and per payer and keeps a daily cap;
  - it never forwards arbitrary calls.
- **Shanghai EVM.** Built with solc 0.8.24 for `evm_version = shanghai` and checked with the kit's opcode checker. No TSTORE, MCOPY or 7702.
- **Verifiable activity.** Every cashing emits `Cashed(from, nonce, bookId, recipient, amount, refund)`, and every revocation emits `BookRevoked`. The app links each transaction to the Aevum explorer, and the contract source is verified there.

## Safety model

| Risk | What stops it |
|---|---|
| Someone intercepts a cashing in the mempool and changes the recipient or amount | The claim key signs recipient, amount and deadline. The contract checks that signature before any money moves (tested). |
| An old cashing signature is replayed later | Claim signatures expire (the app uses 15 minutes) and name exactly one cheque. |
| A cheque is reused, or two cheques collide | The nonce hashes the whole cheque, including a random salt. tUSD8 marks a used nonce, so each cheque cashes at most once. |
| A signature is replayed on another chain or another deployment | The claim signature uses this contract's EIP-712 domain (chain ID plus address). The payer's authorization names this contract as payee. |
| A forged link ("500 tUSD8 from a rich address") | The cash page calls `payerSigValid()` and shows *Invalid cheque*. |
| An agent is fooled or its cheques leak | Its loss is capped at the cheques it holds. The owner revokes the whole book in one gasless step. |
| The payer's balance is too low | The page shows *Not covered right now*; cashing reverts and nothing moves, as with a bounced cheque. |
| A malicious or careless relayer | The relayer only ever sees signatures, never the claim key. It can't change who gets paid. It can only refuse to submit, and then the holder can submit with their own gas. |

An independent security review found no way to steal funds or lock them in the contract. It did find three ways to abuse cashing signatures (an old one reused, two cheques sharing a nonce, a signature replayed on another payer's cheque) and a forged-link display gap. All four are fixed, and each has a test (see commit `caf3c95`).

**Trust assumptions and limits (by design):**

- **Cancelling races cashing.** A payer can cancel or spend the money until the cheque is cashed. A cheque is a promise, not escrowed money, so "covered" means *currently fundable*, not guaranteed. Revocation stops cheques **not yet cashed**: anyone holding a bearer link can still race it.
- **A bearer link is like cash.** Anyone who has the link can cash it, so send it privately. Sharing on Telegram gives Telegram the full link.
- **Wallets show an opaque nonce.** When signing, the payer's wallet shows the amount and the payee contract, but only an opaque nonce instead of the claim key, book and memo. The app is trusted to build that nonce honestly.
- **The relayer's limits live in memory,** which suits the single server this runs on.

## The agent demo

[`examples/`](examples/) has a vendor and an agent that pay each other with cheques, so an API call can be paid for with no wallet on the agent:

1. The **owner** makes a chequebook, either on `/agents` in the app or with `owner-make-book` for tests. That's N cheques of at most X tUSD8 each, expiring in a day, all in one book.
2. The **vendor** (`vendor.ts`) answers `GET /quote` with `402 Payment Required` and its price.
3. The **agent** (`agent.ts`) picks an unspent cheque, signs a claim for exactly the price to the vendor's address and sends it.
4. The vendor checks the cheque on chain and cashes it through the relayer, or with its own key. It delivers only after the `Cashed` event pays it the exact price. The rest of the cheque goes back to the owner.
5. The agent enforces its own per-call limit and stops when it runs out of cheques. The owner can revoke the rest at any time.

## Run it

You need Node 22+, pnpm and Foundry.

```bash
git clone --recursive https://github.com/samizdatproject/chequebook.git && cd chequebook
make install
make check        # build, Shanghai check, 30 fork tests against the real tUSD8, typecheck, unit tests
make e2e          # local fork + app + relayer + agent demo end to end (46 checks)
```

To run the app against a local copy of Aevum (no funds needed):

```bash
make fork                     # terminal 1: anvil fork of Aevum on 127.0.0.1:8555 (chain 440050)
make deploy-fork              # prints the Chequebook address
make deal TO=<your wallet>    # 100 tUSD8 + gas, on the fork only
# web/.env.local: NEXT_PUBLIC_NETWORKS=fork,aevum
#                 NEXT_PUBLIC_CHEQUEBOOK_FORK=<address>
#                 RELAYER_PRIVATE_KEY=<throwaway key>
make dev                      # http://localhost:3000
```

All settings and relayer limits are listed in [`docs/BUILD-NOTES.md`](docs/BUILD-NOTES.md) and [`web/.env.example`](web/.env.example).

## Tests

- **30 Foundry tests, run on a fork of Aevum against the real tUSD8** ([`contracts/test/fork/`](contracts/test/fork/)):
  - what the token guarantees (payee-only redemption, ERC-1271 payers, signed cancellation, bounce);
  - full and partial cashing, bearer and named cheques, ERC-1271 payers and payees;
  - front-running, cashing twice, memo swaps, value raises, cross-contract and cross-payer replay;
  - expired and not-yet-valid cheques, bounces, token-level cancellation, book revocation (direct and signed), sibling cheques;
  - claim deadlines, forged cheques, and a fuzz test showing the contract always ends with a zero balance.
- **12 unit tests** for the cheque module: nonce, typed data, link encoding and strict decoding.
- **`make e2e`: 46 end-to-end checks** across contract, relayer API, the vendor and the agent on a local fork.

## Deployed on Aevum testnet

| | |
|---|---|
| Chequebook | [`0x7660d73A1C1aa16B5C1F740Ae7569FCdd2935e06`](https://explorer-test.qday.info/address/0x7660d73A1C1aa16B5C1F740Ae7569FCdd2935e06) (source verified) |
| Deploy transaction | [`0xe35308a3…9d12e`](https://explorer-test.qday.info/tx/0xe35308a34cf5fad8fbbc82b7e4dccc73385b6cda7e0439e8506ac2267469d12e) (block 5118526) |
| Relayer (pays gas) | [`0xaf2945bD6D90b6d6FA325453D303Ddd3CE62F9e6`](https://explorer-test.qday.info/address/0xaf2945bD6D90b6d6FA325453D303Ddd3CE62F9e6) |
| tUSD8 | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |

Real transactions from the live site. The relayer sent each one, so the payer and the recipient paid no gas.

| Example | Transaction |
|---|---|
| Partial cashing: 0.40 of a 1.00 cheque paid, 0.60 back to the payer | [`0xdbff90a4…b6c0b`](https://explorer-test.qday.info/tx/0xdbff90a4a215bbdd22f09ce3fd8c6a22891230e9322553a0f3fc279c8b8b6c0b) |
| Full cashing to another address | [`0xc1b17867…dc2db`](https://explorer-test.qday.info/tx/0xc1b17867924a33106ea17f8ef570a0be8eb9fb529d4ad65b69bafb0b80bdc2db) |
| Book revoked with one gasless signature | [`0x426840fc…1e9c5`](https://explorer-test.qday.info/tx/0x426840fc95292f7bdea1f2864a191a8a90875811d8d322d1f78f3bb50b61e9c5) |

## Roadmap

- **Sharing:** cheques printed as paper QR codes, and a Telegram bot that writes and cashes them in chat.
- **Certified cheques:** an optional mode that escrows the amount up front for payees who need a guarantee.
- **Payer-side limits:** spending limits per book and per day enforced by a smart-account module, so revocation isn't the only control.
- **Post-quantum signatures:** when Aevum ships ML-DSA accounts (planned for 2027), the payer and the claim key can use them with no change to the cheque format, since both are checked through ERC-1271.

## Credits and disclosure

- Started from the [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, PQA Labs): its chain config, wallet setup, relayer pattern and Shanghai checker. Everything specific to cheques was written during the challenge window. Third-party licenses are in [NOTICE.md](NOTICE.md).
- **AI-assisted development:** Claude Code (Anthropic) wrote most of the code, tests and docs under the author's direction. An independent AI security review was run on the contract, and its findings were fixed with tests.
- Not affiliated with QDay or PQA Labs.
