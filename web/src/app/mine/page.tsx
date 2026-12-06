"use client";

import Link from "next/link";
import { useState } from "react";
import { getAddress, type Hash } from "viem";
import { useAccount, useConfig } from "wagmi";
import { Addr, CopyButton, TxLink } from "@/components/Copy";
import { StatusBadge } from "@/components/StatusBadge";
import { useChequeState, useRelayStatus } from "@/lib/cheque-state";
import { explain } from "@/lib/errors";
import { formatAmount, relativeTime } from "@/lib/format";
import { forgetCheque, useMine, type MineEntry } from "@/lib/mine";
import { useNetwork } from "@/lib/network";
import { revokeBook } from "@/lib/revoke";

export default function MinePage() {
  const items = useMine();
  return (
    <main className="shell narrow">
      <div className="page-head">
        <div>
          <p className="eyebrow">My cheques</p>
          <h1>Cheques you wrote</h1>
          <p className="lede">Kept only in this browser. The links are never sent to our server. Status updates live from the chain.</p>
        </div>
      </div>
      {items === null ? (
        <p className="empty">Loading…</p>
      ) : items.length === 0 ? (
        <div className="card empty">
          <p>No cheques written in this browser yet.</p>
          <p style={{ marginTop: 12 }}>
            <Link className="btn" href="/write">
              Write a cheque
            </Link>
          </p>
        </div>
      ) : (
        <ul className="cheque-list">
          {items.map((it) => (
            <Row key={it.link} item={it} bookSize={it.bookLabel ? items.filter((x) => x.decoded.cheque.bookId === it.decoded.cheque.bookId).length : 1} />
          ))}
        </ul>
      )}
    </main>
  );
}

function Row({ item, bookSize }: { item: MineEntry; bookSize: number }) {
  const { decoded: link } = item;
  const state = useChequeState(link);
  const config = useConfig();
  const { select } = useNetwork();
  const { address, chainId } = useAccount();
  const relay = useRelayStatus(state.net?.chain.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<Hash | null>(null);
  const c = link.cheque;
  const net = state.net;
  const isBook = Boolean(item.bookLabel);
  const cancellable = state.shown === "Open" || state.shown === "NotCovered" || state.shown === "NotYetValid";
  const isPayer = address !== undefined && getAddress(address) === c.from;

  async function onCancel() {
    if (!net || !address) return;
    if (isBook && !window.confirm(`This stops every cheque in "${item.bookLabel}" that hasn't been cashed yet (${bookSize} in this list). Continue?`)) return;
    setBusy(true);
    setError(null);
    try {
      if (chainId !== net.chain.id) {
        select(net.key);
        throw new Error(`Switch your wallet to ${net.chain.name}, then press Cancel again.`);
      }
      const h = await revokeBook(config, net, address, c.bookId, relay.data?.enabled ?? false);
      setHash(h);
      await state.refetch();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="card cheque-row">
      <div className="cheque-row-top">
        <div>
          <span className="row-amount num">{formatAmount(c.value)} tUSD8</span>
          {link.memo && <span className="row-memo"> · {link.memo}</span>}
        </div>
        {state.problem ? <span className="badge idle">Other network</span> : <StatusBadge shown={state.shown} />}
      </div>
      <div className="row-meta">
        <span>{link.key ? "Anyone with the link" : <>Only <Addr address={c.claimer} explorer={net?.hasExplorer} /></>}</span>
        <span>Expires {relativeTime(c.validBefore)}</span>
        {isBook && <span className="tag">{item.bookLabel}</span>}
        {state.cashedTo && (
          <span>
            Cashed to <Addr address={state.cashedTo} explorer={net?.hasExplorer} />
          </span>
        )}
      </div>
      {error && (
        <div className="notice bad" role="alert">
          {error}
        </div>
      )}
      {hash && (
        <p className="fine">
          Cancelled in <TxLink hash={hash} explorer={net?.hasExplorer} />
        </p>
      )}
      <div className="actions">
        <CopyButton text={item.link} label="Copy link" />
        <a className="btn ghost small" href={item.link}>
          Open
        </a>
        {cancellable && net && (
          <button
            type="button"
            className="btn warn small"
            disabled={busy || !isPayer}
            title={isPayer ? undefined : "Connect the wallet that wrote this cheque"}
            onClick={onCancel}
          >
            {busy ? "Check your wallet…" : isBook ? "Revoke whole book" : "Cancel"}
          </button>
        )}
        {!cancellable && state.shown !== "Loading" && (
          <button type="button" className="btn ghost small" onClick={() => forgetCheque(item.link)}>
            Remove from list
          </button>
        )}
      </div>
      {cancellable && !isPayer && <p className="fine">To cancel, connect the wallet that wrote it ({c.from.slice(0, 8)}…).</p>}
    </li>
  );
}
