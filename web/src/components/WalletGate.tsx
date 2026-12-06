"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import type { ReactNode } from "react";
import { useAccount } from "wagmi";
import type { Network } from "@/lib/env";
import { useNetwork } from "@/lib/network";

/**
 * Shows `children` only when a wallet is connected on `target` (default: the app's network) and that
 * network has a Chequebook. Otherwise one clear next step. Wallets refuse to sign typed data for
 * another chain, so this matters before every signature.
 */
export function WalletGate({ children, target, why }: { children: ReactNode; target?: Network; why: string }) {
  const { net: appNet, select } = useNetwork();
  const net = target ?? appNet;
  const { isConnected, chainId } = useAccount();
  if (!net.chequebook) {
    return <div className="notice warn">Cheques aren&apos;t set up on {net.label} on this site yet (no Chequebook address configured).</div>;
  }
  if (!isConnected) {
    return (
      <div className="gate">
        <p>{why}</p>
        <ConnectButton label="Connect wallet" />
      </div>
    );
  }
  if (chainId !== net.chain.id) {
    return (
      <div className="gate">
        <p>Your wallet is on another network. Switch to {net.chain.name} to continue.</p>
        <button type="button" className="btn" onClick={() => select(net.key)}>
          Switch to {net.label}
        </button>
      </div>
    );
  }
  return <>{children}</>;
}
