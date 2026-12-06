"use client";

import { randomBookId, type ChequebookFile } from "@aevum-kit/aevum";
import { useState } from "react";
import type { Hash } from "viem";
import { useAccount, useConfig } from "wagmi";
import { CopyButton, TxLink } from "@/components/Copy";
import { WalletGate } from "@/components/WalletGate";
import { useRelayStatus } from "@/lib/cheque-state";
import { explain } from "@/lib/errors";
import { EXPIRY_CHOICES, formatAmount, parseAmount } from "@/lib/format";
import { saveCheques } from "@/lib/mine";
import { useNetwork } from "@/lib/network";
import { revokeBook } from "@/lib/revoke";
import { writeCheque } from "@/lib/write";

const MAX_CHEQUES = 10;

export default function AgentsPage() {
  const { net } = useNetwork();
  const config = useConfig();
  const { address } = useAccount();
  const relay = useRelayStatus(net.chain.id);

  const [capText, setCapText] = useState("1.00");
  const [count, setCount] = useState(5);
  const [expiry, setExpiry] = useState(1);
  const [label, setLabel] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<ChequebookFile | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeHash, setRevokeHash] = useState<Hash | null | undefined>(undefined);

  const cap = parseAmount(capText);
  const minValue = relay.data ? BigInt(relay.data.minValue) : 0n;
  const busy = progress !== null;
  const valid = cap !== undefined && cap >= minValue && count >= 1 && count <= MAX_CHEQUES;

  async function onCreate() {
    if (!address || !net.chequebook || !cap) return;
    setError(null);
    setRevokeHash(undefined);
    const bookId = randomBookId();
    const seconds = EXPIRY_CHOICES[expiry].seconds;
    const name = label.trim() || `Agent book ${bookId.slice(2, 6).toUpperCase()}`;
    const links: string[] = [];
    try {
      for (let i = 0; i < count; i++) {
        setProgress(i + 1);
        // Each cheque gets its own one-time claim key and salt; they share the bookId so one revocation stops them all.
        const { url } = await writeCheque(config, { chainId: net.chain.id, book: net.chequebook, from: address, value: cap, seconds, bookId, memo: `${name} #${i + 1}` });
        links.push(url);
      }
      const now = Date.now();
      const out: ChequebookFile = {
        kind: "chequebook",
        v: 1,
        chainId: net.chain.id,
        chequebook: net.chequebook,
        payer: address,
        bookId,
        perCheque: cap.toString(),
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + seconds * 1000).toISOString(),
        cheques: links.map((link) => ({ link })),
      };
      saveCheques(links.map((link) => ({ link, createdAt: now, bookLabel: name })));
      setFile(out);
    } catch (e) {
      setError(
        links.length
          ? `${explain(e)} ${links.length} of ${count} cheques were signed; they are saved in My cheques. Revoke that book there if you won't use them.`
          : explain(e),
      );
      if (links.length) saveCheques(links.map((link) => ({ link, createdAt: Date.now(), bookLabel: name })));
    } finally {
      setProgress(null);
    }
  }

  async function onRevoke() {
    if (!file || !address) return;
    setRevoking(true);
    setError(null);
    try {
      setRevokeHash(await revokeBook(config, net, address, file.bookId, relay.data?.enabled ?? false));
    } catch (e) {
      setError(explain(e));
    } finally {
      setRevoking(false);
    }
  }

  const json = file ? JSON.stringify(file, null, 2) : "";

  return (
    <main className="shell narrow">
      <div className="page-head">
        <div>
          <p className="eyebrow">Chequebook for AI agents</p>
          <h1>Give an agent a budget, not your key</h1>
          <p className="lede">
            Sign a small book of capped cheques and hand the file to your agent. It pays sellers by cashing a cheque for the exact price; the rest
            goes back to you in the same transaction. Your wallet asks for one signature per cheque (up to 10).
          </p>
        </div>
      </div>

      <section className="grid-3 tight">
        <div className="card">
          <h2>Your key stays home</h2>
          <p className="sub">The agent gets cheques, never your wallet key.</p>
        </div>
        <div className="card">
          <h2>Hard limits</h2>
          <p className="sub">It can spend at most the cheques it holds, each capped and expiring.</p>
        </div>
        <div className="card">
          <h2>One-step revoke</h2>
          <p className="sub">One signature stops every cheque in the book not yet cashed.</p>
        </div>
      </section>

      {!file ? (
        <section className="card stack">
          <WalletGate why="Connect the wallet that funds the agent. Signing is free.">
            <div className="field-group">
              <label className="label" htmlFor="cap">
                Max per cheque (tUSD8)
              </label>
              <input id="cap" className="field big-field" inputMode="decimal" value={capText} onChange={(e) => setCapText(e.target.value)} autoComplete="off" />
              <span className="hint">
                {capText && !cap ? "Enter a positive amount with at most 6 decimals." : cap && cap < minValue ? `At least ${formatAmount(minValue)} tUSD8.` : "The most a single purchase can cost."}
              </span>
            </div>
            <div className="field-group">
              <label className="label" htmlFor="count">
                Number of cheques
              </label>
              <input id="count" className="field" type="number" min={1} max={MAX_CHEQUES} value={count} onChange={(e) => setCount(Math.max(1, Math.min(MAX_CHEQUES, Number(e.target.value) || 1)))} />
              <span className="hint">
                Up to {MAX_CHEQUES}. Total budget: {cap ? formatAmount(cap * BigInt(count)) : "—"} tUSD8. Your wallet asks for one signature per cheque.
              </span>
            </div>
            <fieldset className="field-group">
              <legend className="label">Expires after</legend>
              <div className="seg" role="radiogroup">
                {EXPIRY_CHOICES.map((c, i) => (
                  <button key={c.label} type="button" role="radio" aria-checked={expiry === i} onClick={() => setExpiry(i)}>
                    {c.label}
                  </button>
                ))}
              </div>
            </fieldset>
            <div className="field-group">
              <label className="label" htmlFor="label">
                Name <span className="optional">(optional)</span>
              </label>
              <input id="label" className="field" maxLength={40} placeholder="Research agent" value={label} onChange={(e) => setLabel(e.target.value)} />
              <span className="hint">Goes into each cheque&apos;s memo, e.g. &ldquo;Research agent #3&rdquo;.</span>
            </div>
            {error && (
              <div className="notice bad" role="alert">
                {error}
              </div>
            )}
            <button type="button" className="btn big block" disabled={!valid || busy} onClick={onCreate}>
              {busy ? `Signing cheque ${progress} of ${count}… check your wallet` : `Sign ${count} cheque${count > 1 ? "s" : ""}`}
            </button>
          </WalletGate>
        </section>
      ) : (
        <section className="card stack">
          <h2>Chequebook ready</h2>
          <p className="sub" style={{ margin: 0 }}>
            {file.cheques.length} cheques of up to {formatAmount(BigInt(file.perCheque))} tUSD8, expiring {new Date(file.expiresAt).toLocaleString()}. Treat this
            file like cash: anyone holding it can spend the cheques.
          </p>
          <textarea className="field link-box" readOnly rows={8} value={json} onFocus={(e) => e.currentTarget.select()} aria-label="Chequebook file" />
          <div className="actions">
            <a className="btn" href={`data:application/json;charset=utf-8,${encodeURIComponent(json)}`} download={`chequebook-${file.bookId.slice(2, 10)}.json`}>
              Download file
            </a>
            <CopyButton text={json} label="Copy JSON" className="btn secondary" />
          </div>
          <p className="fine">
            Run the demo agent with it: <code>pnpm example agent path/to/chequebook.json</code> (see docs/BUILD-NOTES.md in the repo).
          </p>
          {error && (
            <div className="notice bad" role="alert">
              {error}
            </div>
          )}
          {revokeHash !== undefined ? (
            <div className="notice good" role="status">
              <strong>Book revoked. Every cheque in it that wasn&apos;t cashed yet is now void.</strong>
              {revokeHash && (
                <span>
                  Transaction <TxLink hash={revokeHash} explorer={net.hasExplorer} />
                </span>
              )}
            </div>
          ) : (
            <WalletGate why="Connect the wallet that signed the book to revoke it.">
              <button type="button" className="btn warn" disabled={revoking} onClick={onRevoke}>
                {revoking ? "Check your wallet…" : "Revoke whole book"}
              </button>
            </WalletGate>
          )}
          <button type="button" className="btn ghost" onClick={() => setFile(null)}>
            Make another book
          </button>
        </section>
      )}
    </main>
  );
}
