"use client";

import { decodeChequeLink, nonceOf, type ChequeLink } from "@aevum-kit/aevum";
import { useCallback, useEffect, useState } from "react";
import type { Hash, Hex } from "viem";

/**
 * "My cheques": what this browser wrote, kept in localStorage only. The links hold the claim keys,
 * so they are never sent to the server.
 */
export interface SavedCheque {
  link: string;
  createdAt: number;
  /** Set for cheques written on the agents page, so the list can group a book. */
  bookLabel?: string;
}

const MINE_KEY = "chequebook:mine";
const TX_KEY = "chequebook:tx";
const EVENT = "chequebook:mine-changed";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    window.dispatchEvent(new Event(EVENT));
  } catch {
    // Storage blocked (private mode): the cheque still works, it just isn't listed here.
  }
}

export function saveCheques(items: SavedCheque[]) {
  const all = read<SavedCheque[]>(MINE_KEY, []);
  const known = new Set(all.map((c) => c.link));
  write(MINE_KEY, [...items.filter((i) => !known.has(i.link)), ...all]);
}

export function forgetCheque(link: string) {
  write(MINE_KEY, read<SavedCheque[]>(MINE_KEY, []).filter((c) => c.link !== link));
}

/** Remember the transaction that cashed a cheque (keyed by payer + nonce), so it can be linked later. */
export function rememberCashTx(link: ChequeLink, hash: Hash) {
  const all = read<Record<string, Hash>>(TX_KEY, {});
  all[txKey(link)] = hash;
  write(TX_KEY, all);
}

export function cashTxOf(link: ChequeLink): Hash | undefined {
  return read<Record<string, Hash>>(TX_KEY, {})[txKey(link)];
}

function txKey(link: ChequeLink): string {
  return `${link.chainId}:${link.cheque.from.toLowerCase()}:${nonceOf(link.cheque) as Hex}`;
}

export interface MineEntry extends SavedCheque {
  decoded: ChequeLink;
}

/** The saved cheques, newest first, decoded. Re-renders when another tab or page changes them. */
export function useMine() {
  const [items, setItems] = useState<MineEntry[] | null>(null);
  const load = useCallback(() => {
    const out: MineEntry[] = [];
    for (const s of read<SavedCheque[]>(MINE_KEY, [])) {
      try {
        out.push({ ...s, decoded: decodeChequeLink(s.link) });
      } catch {
        // A damaged entry is skipped rather than breaking the page.
      }
    }
    setItems(out);
  }, []);
  useEffect(() => {
    load();
    const onChange = () => load();
    window.addEventListener(EVENT, onChange);
    window.addEventListener("storage", onChange);
    return () => {
      window.removeEventListener(EVENT, onChange);
      window.removeEventListener("storage", onChange);
    };
  }, [load]);
  return items;
}
