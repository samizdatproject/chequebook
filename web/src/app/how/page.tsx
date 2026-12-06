"use client";

import { addressUrl, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import Link from "next/link";
import { Addr } from "@/components/Copy";
import { useRelayStatus } from "@/lib/cheque-state";
import { repoUrl } from "@/lib/env";
import { formatAmount } from "@/lib/format";
import { useNetwork } from "@/lib/network";

const sections = [
  { id: "flow", label: "How it works" },
  { id: "proves", label: "What a cheque proves" },
  { id: "trust", label: "Trust and limits" },
  { id: "agents", label: "Agents" },
  { id: "contract", label: "Contract" },
];

export default function HowPage() {
  const { net } = useNetwork();
  const relay = useRelayStatus(net.chain.id);
  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">How it works</p>
          <h1>A cheque is a signed promise, cashed on chain</h1>
          <p className="lede">No escrow, no deposit, no account. The money moves once, from the payer&apos;s wallet to whoever cashes the cheque.</p>
        </div>
      </div>

      <div className="docs">
        <nav className="docs-toc" aria-label="On this page">
          <p className="docs-toc-title">On this page</p>
          {sections.map((s) => (
            <a key={s.id} href={`#${s.id}`}>
              {s.label}
            </a>
          ))}
        </nav>
        <div className="docs-body">
          <section id="flow">
            <h2>How it works</h2>
            <Diagram />
            <ol>
              <li>
                <strong>Write.</strong> You pick an amount, memo and expiry. Your wallet signs one tUSD8 &ldquo;receive with authorization&rdquo; (EIP-3009)
                made out to the Chequebook contract. Nothing moves yet, and it costs no gas.
              </li>
              <li>
                <strong>Send.</strong> The cheque becomes a link. Everything secret sits after the <code>#</code>, which browsers never send to a server
                (Telegram&apos;s link previews can&apos;t see it either). A bearer link also carries a fresh one-time key that only this cheque uses.
              </li>
              <li>
                <strong>Cash.</strong> The holder chooses where the money goes. Their browser signs &ldquo;pay this cheque to this address&rdquo; with the
                link key (or, for a named cheque, the payee&apos;s own wallet). A relayer submits it and pays the gas.
              </li>
              <li>
                <strong>Settle.</strong> In one transaction the contract pulls the cheque&apos;s value from the payer, pays the recipient, and returns any
                remainder to the payer. The contract never holds money between transactions.
              </li>
            </ol>
          </section>

          <section id="proves">
            <h2>What a cheque proves</h2>
            <ul>
              <li>The payer authorized exactly this amount, memo, expiry and claim key. Change any of them and the payer&apos;s signature stops matching.</li>
              <li>Only the claim key can choose the recipient. Someone watching the network can&apos;t redirect a cashing to themselves.</li>
              <li>A cashing signature expires 15 minutes after it&apos;s made, so a stale one can&apos;t be replayed later.</li>
              <li>Every cashing and cancellation is a public transaction on Aevum with a <code>Cashed</code> or <code>BookRevoked</code> event.</li>
            </ul>
          </section>

          <section id="trust">
            <h2>Trust and limits</h2>
            <ul>
              <li>
                <strong>A cheque isn&apos;t a guarantee.</strong> The money stays in the payer&apos;s wallet. &ldquo;Open&rdquo; means the payer&apos;s balance
                covers it <em>right now</em>; it can bounce (&ldquo;not covered&rdquo;) if they spend the money first.
              </li>
              <li>
                <strong>The payer can cancel before it&apos;s cashed.</strong> Cancelling stops cheques not yet cashed. It can&apos;t undo one that was
                already cashed, and a cashing already on its way can still land first.
              </li>
              <li>
                <strong>Anyone with a bearer link can cash it.</strong> Send it privately and cash cheques you receive promptly. Use a named cheque when
                you know the payee&apos;s address.
              </li>
              <li>
                <strong>Your wallet shows an opaque nonce.</strong> When you sign, the wallet shows the amount, expiry and the Chequebook contract, but the
                memo and claim key are folded into a random-looking nonce. You trust this app to build that nonce honestly; the source is public so you
                can check.
              </li>
              <li>
                <strong>The relayer pays gas and can say no.</strong> It is rate limited, has a daily cap and refuses cheques under{" "}
                {relay.data ? formatAmount(BigInt(relay.data.minValue)) : "0.01"} tUSD8. If it&apos;s down, cash from your own wallet. It never sees the link
                key, only signatures.
              </li>
              <li>Cheques last at most 30 days in this app. This is testnet money (tUSD8) only.</li>
            </ul>
          </section>

          <section id="agents">
            <h2>Chequebooks for agents</h2>
            <p>
              A chequebook is up to 10 bearer cheques that share one book id. An agent holding the file can pay a seller by signing &ldquo;pay this
              cheque to the seller, for exactly the price&rdquo;; the rest of the cheque goes back to you. It can never spend more than the cheques it
              holds, each one expires, and one signed revocation stops all the cheques not yet cashed. See the demo agent and seller in{" "}
              <code>examples/</code>. <Link href="/agents">Make a chequebook</Link>.
            </p>
          </section>

          <section id="contract">
            <h2>Contract</h2>
            <table className="data docs-table">
              <tbody>
                <tr>
                  <th scope="row">Network</th>
                  <td>
                    {net.chain.name} (chain {net.chain.id})
                  </td>
                </tr>
                <tr>
                  <th scope="row">Chequebook</th>
                  <td>{net.chequebook ? <Addr address={net.chequebook} explorer={net.hasExplorer} /> : "not configured"}</td>
                </tr>
                <tr>
                  <th scope="row">Token</th>
                  <td>
                    tUSD8 (6 decimals){" "}
                    {net.hasExplorer ? (
                      <a href={addressUrl(TUSD8_ADDRESS)} target="_blank" rel="noreferrer" className="mono">
                        {TUSD8_ADDRESS}
                      </a>
                    ) : (
                      <span className="mono">{TUSD8_ADDRESS}</span>
                    )}
                  </td>
                </tr>
                <tr>
                  <th scope="row">Relayer</th>
                  <td>
                    {relay.data?.enabled && relay.data.relayer ? (
                      <>
                        <Addr address={relay.data.relayer} explorer={net.hasExplorer} />
                        {relay.data.balance !== null && <> · {(Number(relay.data.balance) / 1e18).toFixed(4)} {net.chain.nativeCurrency.symbol} for gas</>}
                      </>
                    ) : (
                      "off"
                    )}
                  </td>
                </tr>
                <tr>
                  <th scope="row">Source</th>
                  <td>
                    <a href={`${repoUrl}/blob/main/contracts/src/Chequebook.sol`} target="_blank" rel="noreferrer">
                      contracts/src/Chequebook.sol
                    </a>{" "}
                    · no owner, no admin, no fees
                  </td>
                </tr>
              </tbody>
            </table>
          </section>
        </div>
      </div>
    </main>
  );
}

function Diagram() {
  return (
    <svg className="diagram" viewBox="0 0 640 222" role="img" aria-label="Payer signs a cheque, sends the link, holder signs a claim, relayer submits, Chequebook pays the recipient">
      <defs>
        <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 0L10 5L0 10z" fill="currentColor" />
        </marker>
      </defs>
      <g fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="10" y="20" width="130" height="56" rx="10" />
        <rect x="255" y="20" width="130" height="56" rx="10" />
        <rect x="500" y="20" width="130" height="56" rx="10" />
        <rect x="255" y="140" width="130" height="56" rx="10" />
        <rect x="500" y="140" width="130" height="56" rx="10" />
        <path d="M140 48H253" markerEnd="url(#arr)" />
        <path d="M385 48H498" markerEnd="url(#arr)" />
        <path d="M565 76V138" markerEnd="url(#arr)" />
        <path d="M500 168H387" markerEnd="url(#arr)" />
        <path d="M565 196V212H75V78" strokeDasharray="4 4" markerEnd="url(#arr)" />
      </g>
      <g fill="currentColor" fontSize="13" textAnchor="middle" fontFamily="inherit">
        <text x="75" y="44" fontWeight="600">Payer</text>
        <text x="75" y="62" fontSize="11">signs cheque</text>
        <text x="320" y="44" fontWeight="600">Link holder</text>
        <text x="320" y="62" fontSize="11">signs claim</text>
        <text x="565" y="44" fontWeight="600">Relayer</text>
        <text x="565" y="62" fontSize="11">pays gas</text>
        <text x="565" y="164" fontWeight="600">Chequebook</text>
        <text x="565" y="182" fontSize="11">cash()</text>
        <text x="320" y="164" fontWeight="600">Recipient</text>
        <text x="320" y="182" fontSize="11">gets tUSD8</text>
        <text x="196" y="40" fontSize="11">link</text>
        <text x="442" y="40" fontSize="11">signatures</text>
        <text x="160" y="206" fontSize="11">any remainder back to payer</text>
      </g>
    </svg>
  );
}
