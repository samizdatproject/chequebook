"use client";

import { useState } from "react";
import { addressUrl, txUrl } from "@aevum-kit/aevum";
import { short } from "@/lib/format";

export function CopyButton({ text, label = "Copy", className = "btn ghost small" }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          window.prompt("Copy this:", text);
        }
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}

/** A short address with a copy button, and an explorer link on the real testnet. */
export function Addr({ address, explorer }: { address: string; explorer?: boolean }) {
  return (
    <span className="addr">
      {explorer ? (
        <a className="mono" href={addressUrl(address)} target="_blank" rel="noreferrer" title={address}>
          {short(address)}
        </a>
      ) : (
        <span className="mono" title={address}>
          {short(address)}
        </span>
      )}
      <CopyButton text={address} label="Copy" className="copy-mini" />
    </span>
  );
}

/** A transaction hash, linked to the explorer on the real testnet. */
export function TxLink({ hash, explorer }: { hash: string; explorer?: boolean }) {
  return (
    <span className="addr">
      {explorer ? (
        <a className="mono" href={txUrl(hash)} target="_blank" rel="noreferrer" title={hash}>
          {short(hash, 10, 8)} ↗
        </a>
      ) : (
        <span className="mono" title={hash}>
          {short(hash, 10, 8)}
        </span>
      )}
      <CopyButton text={hash} label="Copy" className="copy-mini" />
    </span>
  );
}
