"use client";

import { chequebookAbi, CHEQUE_STATUS, nonceOf, type ChequeLink } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { getAddress, zeroAddress, type Address } from "viem";
import { useReadContracts } from "wagmi";
import { networkByChainId, type Network } from "./env";

/** What the app shows for a cheque. "NotCovered" = Open, but the payer's balance is too low right now. */
export type Shown = "Loading" | "Open" | "NotCovered" | "Cashed" | "Revoked" | "Cancelled" | "Expired" | "NotYetValid" | "Invalid";

/** The network a link belongs to, but only if it names that network's configured Chequebook. */
export function networkOfLink(link: ChequeLink | undefined): { net?: Network; problem?: string } {
  if (!link) return {};
  const net = networkByChainId(link.chainId);
  if (!net) return { problem: `This cheque is for network ${link.chainId}, which this site doesn't support.` };
  if (!net.chequebook) return { problem: `Cheques aren't set up on ${net.label} on this site yet.` };
  if (getAddress(net.chequebook) !== link.book) return { problem: "This cheque was written for a different Chequebook contract than the one this site uses." };
  return { net };
}

function shownOf(status: number | undefined, covered: boolean | undefined, sigOk: boolean | undefined): Shown {
  if (status === undefined || sigOk === undefined) return "Loading";
  const s = CHEQUE_STATUS[status];
  if (s === "Cashed") return "Cashed";
  if (!sigOk) return "Invalid";
  if (s === "Open") return covered ? "Open" : "NotCovered";
  return s ?? "Invalid";
}

/** Live state of one cheque, polled every 4 s (Aevum has no websockets). Reads only the configured Chequebook. */
export function useChequeState(link: ChequeLink | undefined) {
  const { net, problem } = networkOfLink(link);
  const enabled = Boolean(link && net?.chequebook);
  const base = { address: net?.chequebook, abi: chequebookAbi, chainId: net?.chain.id } as const;
  const reads = useReadContracts({
    contracts: link
      ? [
          { ...base, functionName: "status", args: [link.cheque] },
          { ...base, functionName: "payerSigValid", args: [link.cheque, link.payerSig] },
          { ...base, functionName: "cashedTo", args: [link.cheque.from, nonceOf(link.cheque)] },
        ]
      : [],
    query: { enabled, refetchInterval: 4000 },
  });
  const [st, sig, to] = reads.data ?? [];
  const statusTuple = st?.result as readonly [number, boolean] | undefined;
  const cashedTo = to?.result as Address | undefined;
  return {
    net,
    problem,
    shown: enabled ? shownOf(statusTuple?.[0], statusTuple?.[1], sig?.result as boolean | undefined) : ("Loading" as Shown),
    covered: statusTuple?.[1],
    cashedTo: cashedTo && cashedTo !== zeroAddress ? cashedTo : undefined,
    readError: reads.error ?? st?.error ?? sig?.error,
    refetch: reads.refetch,
  };
}

export interface RelayStatus {
  enabled: boolean;
  relayer: Address | null;
  balance: string | null;
  minValue: string;
}

export function useRelayStatus(chainId: number | undefined) {
  return useQuery({
    queryKey: ["relay-status", chainId],
    enabled: chainId !== undefined,
    refetchInterval: 30_000,
    queryFn: async () => (await fetch(`/api/relay-status?chainId=${chainId}`)).json() as Promise<RelayStatus>,
  });
}
