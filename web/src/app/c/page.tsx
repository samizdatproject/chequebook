"use client";

import {
  cashTypedData, chequebookAbi, chequeToWire, ChequeLinkError, claimDeadline, decodeChequeLink, MAX_LOG_RANGE, nonceOf,
  signCashWithKey, type ChequeLink,
} from "@aevum-kit/aevum";
import { useEffect, useState } from "react";
import { getAddress, isAddress, type Address, type Hash, type Hex } from "viem";
import { useAccount, useConfig } from "wagmi";
import { getPublicClient, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { Addr, TxLink } from "@/components/Copy";
import { STATUS_HELP, StatusBadge } from "@/components/StatusBadge";
import { WalletGate } from "@/components/WalletGate";
import { useChequeState, useRelayStatus } from "@/lib/cheque-state";
import type { Network } from "@/lib/env";
import { explain } from "@/lib/errors";
import { dateTime, formatAmount, parseAmount, relativeTime } from "@/lib/format";
import { cashTxOf, rememberCashTx } from "@/lib/mine";

type Phase = "idle" | "signing" | "sending" | "confirming" | "done" | "error";

export default function CashPage() {
  const [link, setLink] = useState<ChequeLink | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [paste, setPaste] = useState("");

  // The cheque lives in the fragment, which only exists in the browser. Read it after mount.
  useEffect(() => {
    const read = () => {
      const payload = window.location.hash.slice(1);
      if (!payload) {
        setLink(null);
        setLinkError(null);
      } else {
        try {
          setLink(decodeChequeLink(payload));
          setLinkError(null);
        } catch (e) {
          setLink(null);
          setLinkError(e instanceof ChequeLinkError ? e.message : "This link is damaged. Ask the sender for it again.");
        }
      }
      setLoaded(true);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  if (!loaded) {
    return (
      <main className="shell narrow">
        <p className="empty">Opening cheque…</p>
      </main>
    );
  }

  if (!link) {
    return (
      <main className="shell narrow">
        <div className="page-head">
          <div>
            <p className="eyebrow">Cash a cheque</p>
            <h1>{linkError ? "This cheque link doesn't work" : "Open a cheque"}</h1>
            <p className="lede">{linkError ?? "Paste the cheque link you were sent."}</p>
          </div>
        </div>
        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            const i = paste.indexOf("#");
            window.location.hash = i >= 0 ? paste.slice(i + 1).trim() : paste.trim();
          }}
        >
          <label className="label" htmlFor="paste">
            Cheque link
          </label>
          <input id="paste" className="field" placeholder="https://…/c#…" value={paste} onChange={(e) => setPaste(e.target.value)} autoComplete="off" spellCheck={false} />
          <button type="submit" className="btn" disabled={!paste.trim()}>
            Open
          </button>
        </form>
      </main>
    );
  }

  return <ChequeView link={link} />;
}

function ChequeView({ link }: { link: ChequeLink }) {
  const state = useChequeState(link);
  const { net, problem, shown, cashedTo } = state;
  const bearer = Boolean(link.key);
  const c = link.cheque;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  return (
    <main className="shell narrow">
      <section className="card cheque">
        <div className="cheque-top">
          <span className="eyebrow" style={{ margin: 0 }}>
            {bearer ? "Bearer cheque" : "Named cheque"}
          </span>
          {!problem && <StatusBadge shown={shown} />}
        </div>
        <p className="cheque-amount num">
          {formatAmount(c.value)} <small>tUSD8</small>
        </p>
        {link.memo && <p className="cheque-memo">&ldquo;{link.memo}&rdquo;</p>}
        <dl className="kv">
          <dt>From</dt>
          <dd>
            <Addr address={c.from} explorer={net?.hasExplorer} />
          </dd>
          <dt>{bearer ? "Pay to" : "Payable to"}</dt>
          <dd>{bearer ? "Whoever holds this link" : <Addr address={c.claimer} explorer={net?.hasExplorer} />}</dd>
          <dt>Expires</dt>
          <dd>
            {relativeTime(c.validBefore, now)} <span className="muted">({dateTime(c.validBefore)})</span>
          </dd>
          {net && (
            <>
              <dt>Network</dt>
              <dd>{net.chain.name}</dd>
            </>
          )}
        </dl>
      </section>

      {problem ? (
        <div className="notice bad" role="alert">
          {problem}
        </div>
      ) : (
        <>
          <p className="status-help">{STATUS_HELP[shown]}</p>
          {state.readError && shown === "Loading" && <div className="notice warn">Can&apos;t reach the network right now. Retrying…</div>}
          {net && (shown === "Open" || shown === "NotCovered") && <CashPanel link={link} net={net} shown={shown} onDone={() => state.refetch()} />}
          {net && shown === "Cashed" && <CashedInfo link={link} net={net} cashedTo={cashedTo} />}
        </>
      )}
    </main>
  );
}

function CashPanel({ link, net, shown, onDone }: { link: ChequeLink; net: Network; shown: "Open" | "NotCovered"; onDone: () => void }) {
  const config = useConfig();
  const { address, chainId } = useAccount();
  const relay = useRelayStatus(net.chain.id);
  const bearer = Boolean(link.key);
  const c = link.cheque;
  const book = net.chequebook!;
  const [recipientText, setRecipientText] = useState("");
  const [amountText, setAmountText] = useState(() => formatAmount(c.value));
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<Hash | null>(null);
  const [paidTo, setPaidTo] = useState<Address | null>(null);

  useEffect(() => {
    if (address && !recipientText) setRecipientText(address);
  }, [address, recipientText]);

  const recipientOk = isAddress(recipientText.trim(), { strict: false });
  const parsed = parseAmount(amountText);
  const amount = parsed !== undefined && parsed <= c.value ? parsed : undefined;
  const busy = phase === "signing" || phase === "sending" || phase === "confirming";
  const gasless = relay.data?.enabled ?? false;
  const isPayee = !bearer && address !== undefined && getAddress(address) === c.claimer;
  const walletOnChain = address !== undefined && chainId === net.chain.id;

  async function claimSignature(recipient: Address, amount: bigint, deadline: bigint): Promise<Hex> {
    if (link.key) return signCashWithKey(link.key, net.chain.id, book, c, recipient, amount, deadline);
    return signTypedData(config, { account: address!, ...cashTypedData(net.chain.id, book, c, recipient, amount, deadline) });
  }

  async function confirm(txHash: Hash, recipient: Address) {
    setHash(txHash);
    setPhase("confirming");
    const receipt = await waitForTransactionReceipt(config, { hash: txHash, chainId: net.chain.id });
    if (receipt.status === "success") {
      rememberCashTx(link, txHash);
      setPaidTo(recipient);
      setPhase("done");
    } else {
      setError("The transaction didn't go through. The status above shows the cheque's current state.");
      setPhase("error");
    }
    onDone();
  }

  /** Gasless: sign here, send only signatures to the relayer. The link key never leaves this page. */
  async function cashGasless() {
    setError(null);
    setPhase("signing");
    try {
      const recipient = getAddress(recipientText.trim());
      const deadline = claimDeadline();
      const claimSig = await claimSignature(recipient, amount!, deadline);
      setPhase("sending");
      const res = await fetch("/api/cash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chainId: net.chain.id,
          cheque: chequeToWire(c),
          payerSig: link.payerSig,
          recipient,
          amount: amount!.toString(),
          deadline: deadline.toString(),
          claimSig,
        }),
      });
      const data = (await res.json()) as { hash?: Hash; already?: boolean; recipient?: Address; error?: string };
      if (data.already && data.recipient && getAddress(data.recipient) === recipient) {
        setPaidTo(recipient);
        setPhase("done");
        onDone();
        return;
      }
      if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the cheque. Try again.");
      await confirm(data.hash, recipient);
    } catch (e) {
      setError(explain(e));
      setPhase("error");
      onDone();
    }
  }

  /** Fallback when the relayer is off: the connected wallet submits cash() and pays the gas. */
  async function cashSelf() {
    setError(null);
    setPhase("signing");
    try {
      const recipient = getAddress(recipientText.trim());
      const deadline = claimDeadline();
      const claimSig = await claimSignature(recipient, amount!, deadline);
      const { request } = await simulateContract(config, {
        account: address!,
        address: book,
        abi: chequebookAbi,
        functionName: "cash",
        args: [c, link.payerSig, recipient, amount!, deadline, claimSig],
        chainId: net.chain.id,
      });
      setPhase("sending");
      const txHash = await writeContract(config, request);
      await confirm(txHash, recipient);
    } catch (e) {
      setError(explain(e));
      setPhase("error");
      onDone();
    }
  }

  if (phase === "done" && paidTo) {
    return (
      <div className="notice good" role="status">
        <strong>
          Cashed. {formatAmount(amount!)} tUSD8 sent to your address.
          {amount! < c.value && <> The other {formatAmount(c.value - amount!)} tUSD8 stayed with the payer.</>}
        </strong>
        <span>
          To <Addr address={paidTo} explorer={net.hasExplorer} />
        </span>
        {hash && (
          <span>
            Transaction <TxLink hash={hash} explorer={net.hasExplorer} />
          </span>
        )}
      </div>
    );
  }

  const cashButton = (
    <button type="button" className="btn big block" disabled={!recipientOk || !amount || busy || shown !== "Open"} onClick={gasless ? cashGasless : cashSelf}>
      {phase === "signing"
        ? bearer
          ? "Signing…"
          : "Check your wallet…"
        : phase === "sending"
          ? "Sending…"
          : phase === "confirming"
            ? "Confirming on chain…"
            : `Cash ${amount ? formatAmount(amount) : ""} tUSD8`}
    </button>
  );

  return (
    <section className="card stack">
      <h2>Cash this cheque</h2>
      {bearer && (
        <div className="notice warn">
          <strong>Cash it soon.</strong>
          <span>Whoever holds this link can cash it, and the payer can cancel it until it&apos;s cashed.</span>
        </div>
      )}
      {!bearer && !isPayee ? (
        <WalletGate target={net} why={`Only ${c.claimer} can cash this cheque. Connect that wallet to sign.`}>
          <div className="notice warn">
            This cheque is made out to <Addr address={c.claimer} />. Your connected wallet is a different address. Switch accounts in your wallet.
          </div>
        </WalletGate>
      ) : (
        <>
          <div className="field-group">
            <label className="label" htmlFor="recipient">
              Send the money to
            </label>
            <input
              id="recipient"
              className="field"
              placeholder="Your address, 0x…"
              value={recipientText}
              onChange={(e) => setRecipientText(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            <span className="hint">
              {recipientText && !recipientOk
                ? "That isn't a valid address."
                : bearer
                  ? "Any address works. You don't need a wallet connected or any gas."
                  : "Your own address by default. You sign with your wallet; you don't pay gas."}
            </span>
          </div>
          <div className="field-group">
            <label className="label" htmlFor="amount">
              Amount (tUSD8)
            </label>
            <input
              id="amount"
              className="field"
              inputMode="decimal"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              disabled={busy}
              autoComplete="off"
            />
            <span className="hint">
              {!amount
                ? `Enter an amount above zero, up to ${formatAmount(c.value)}, with at most 6 decimals.`
                : amount < c.value
                  ? `The other ${formatAmount(c.value - amount)} tUSD8 stays with the payer, in the same transaction.`
                  : "The full value. You can cash less; the rest stays with the payer."}
            </span>
          </div>
          {error && (
            <div className="notice bad" role="alert">
              {error}
            </div>
          )}
          {hash && phase === "confirming" && (
            <p className="fine">
              Submitted: <TxLink hash={hash} explorer={net.hasExplorer} />
            </p>
          )}
          {gasless || relay.isLoading ? (
            !bearer && !walletOnChain ? (
              <WalletGate target={net} why="Connect your wallet to sign.">
                {cashButton}
              </WalletGate>
            ) : (
              cashButton
            )
          ) : (
            <>
              <div className="notice warn">The gasless relayer is off right now. You can still cash it from a wallet that has a little tQDAY for gas.</div>
              <WalletGate target={net} why="Connect a wallet to submit the cheque yourself.">
                {cashButton}
              </WalletGate>
            </>
          )}
          {relay.data?.enabled && relay.data.relayer && (
            <p className="fine">
              Gas is paid by the relayer <Addr address={relay.data.relayer} explorer={net.hasExplorer} />. It only ever sees signatures, never the link.
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** Shows who got paid, and finds the cashing transaction (from this browser's memory or the chain's logs). */
function CashedInfo({ link, net, cashedTo }: { link: ChequeLink; net: Network; cashedTo?: Address }) {
  const config = useConfig();
  const [hash, setHash] = useState<Hash | undefined>(undefined);
  const [searching, setSearching] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  useEffect(() => setHash(cashTxOf(link)), [link]);

  async function find() {
    const client = getPublicClient(config, { chainId: net.chain.id });
    if (!client) return;
    setNotFound(false);
    const nonce = nonceOf(link.cheque);
    const event = chequebookAbi.find((x) => x.type === "event" && x.name === "Cashed")!;
    const latest = await client.getBlockNumber();
    const floor = net.deployBlock ?? (latest > 200_000n ? latest - 200_000n : 0n);
    // Newest first: cheques are usually cashed recently. Stop at the deploy block.
    for (let to = latest; to >= floor; to -= MAX_LOG_RANGE) {
      const from = to - MAX_LOG_RANGE + 1n > floor ? to - MAX_LOG_RANGE + 1n : floor;
      setSearching(`Searching blocks ${from}–${to}…`);
      const logs = await client.getLogs({ address: net.chequebook, event, args: { from: link.cheque.from, nonce }, fromBlock: from, toBlock: to });
      if (logs[0]) {
        setHash(logs[0].transactionHash);
        rememberCashTx(link, logs[0].transactionHash);
        setSearching(null);
        return;
      }
      if (from === floor) break;
    }
    setSearching(null);
    setNotFound(true);
  }

  return (
    <div className="notice good" role="status">
      <strong>This cheque has been cashed.</strong>
      {cashedTo && (
        <span>
          Paid to <Addr address={cashedTo} explorer={net.hasExplorer} />
        </span>
      )}
      {hash ? (
        <span>
          Transaction <TxLink hash={hash} explorer={net.hasExplorer} />
        </span>
      ) : searching ? (
        <span className="fine">{searching}</span>
      ) : (
        <span>
          <button type="button" className="btn ghost small" onClick={() => void find().catch(() => setSearching(null))}>
            Find the transaction
          </button>
          {notFound && <span className="fine"> Not found in the recent blocks.</span>}
        </span>
      )}
    </div>
  );
}
