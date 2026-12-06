"use client";

import { erc20Abi, MEMO_MAX, randomBookId, TUSD8_ADDRESS, type ChequeLink } from "@aevum-kit/aevum";
import Link from "next/link";
import { useState } from "react";
import { getAddress, isAddress } from "viem";
import { useAccount, useConfig, useReadContract } from "wagmi";
import { CopyButton } from "@/components/Copy";
import { Qr } from "@/components/Qr";
import { WalletGate } from "@/components/WalletGate";
import { useRelayStatus } from "@/lib/cheque-state";
import { explain } from "@/lib/errors";
import { dateTime, EXPIRY_CHOICES, formatAmount, parseAmount } from "@/lib/format";
import { saveCheques } from "@/lib/mine";
import { useNetwork } from "@/lib/network";
import { telegramShareUrl, writeCheque } from "@/lib/write";

type Kind = "bearer" | "named";

export default function WritePage() {
  const { net } = useNetwork();
  const config = useConfig();
  const { address } = useAccount();
  const relay = useRelayStatus(net.chain.id);

  const [amountText, setAmountText] = useState("");
  const [memo, setMemo] = useState("");
  const [expiry, setExpiry] = useState(1);
  const [kind, setKind] = useState<Kind>("bearer");
  const [payeeText, setPayeeText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ link: ChequeLink; url: string } | null>(null);

  const balance = useReadContract({
    address: TUSD8_ADDRESS,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(address), refetchInterval: 10_000 },
  });

  const amount = parseAmount(amountText);
  const minValue = relay.data ? BigInt(relay.data.minValue) : 0n;
  const payeeOk = kind === "bearer" || isAddress(payeeText.trim(), { strict: false });
  const tooSmall = amount !== undefined && amount < minValue;
  const short = amount !== undefined && balance.data !== undefined && balance.data < amount;
  const canSign = Boolean(address && net.chequebook && amount && payeeOk && !busy && memo.length <= MEMO_MAX);

  async function onSign() {
    if (!address || !net.chequebook || !amount) return;
    setBusy(true);
    setError(null);
    try {
      const payee = kind === "named" ? getAddress(payeeText.trim()) : undefined;
      if (payee && payee === address) throw new Error("That's your own address. Name the person you want to pay.");
      const out = await writeCheque(config, {
        chainId: net.chain.id,
        book: net.chequebook,
        from: address,
        value: amount,
        seconds: EXPIRY_CHOICES[expiry].seconds,
        bookId: randomBookId(),
        memo: memo.trim(),
        payee,
      });
      saveCheques([{ link: out.url, createdAt: Date.now() }]);
      setResult(out);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    const { link, url } = result;
    const bearer = Boolean(link.key);
    const shareText = `A cheque for ${formatAmount(link.cheque.value)} tUSD8${link.memo ? `: ${link.memo}` : ""}`;
    return (
      <main className="shell narrow">
        <div className="page-head">
          <div>
            <p className="eyebrow">Cheque written</p>
            <h1>{formatAmount(link.cheque.value)} tUSD8</h1>
            <p className="lede">
              {link.memo ? <>&ldquo;{link.memo}&rdquo; · </> : null}expires {dateTime(link.cheque.validBefore)}.
              The money stays in your wallet until it&apos;s cashed.
            </p>
          </div>
        </div>
        {bearer ? (
          <div className="notice warn">
            <strong>Anyone who gets this link can cash it. Send it privately.</strong>
            <span>Don&apos;t post it in a group or a public channel. If it leaks, cancel it on My cheques before it&apos;s cashed.</span>
          </div>
        ) : (
          <div className="notice good">
            <strong>Only {link.cheque.claimer} can cash this cheque.</strong>
            <span>They open the link and sign with that wallet.</span>
          </div>
        )}
        <section className="card share">
          <Qr text={url} />
          <div className="stack" style={{ gap: 12, minWidth: 0, flex: "1 1 260px" }}>
            <label className="label" htmlFor="link">
              Cheque link
            </label>
            <textarea id="link" className="field link-box" readOnly value={url} rows={4} onFocus={(e) => e.currentTarget.select()} />
            <div className="actions">
              <CopyButton text={url} label="Copy link" className="btn" />
              <a className="btn secondary" href={telegramShareUrl(url, shareText)} target="_blank" rel="noreferrer">
                Share on Telegram
              </a>
            </div>
            <p className="fine">The secret part of the link is after the #. Browsers never send it to any server, and link previews can&apos;t see it.</p>
          </div>
        </section>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={() => setResult(null)}>
            Write another
          </button>
          <Link className="btn ghost" href="/mine">
            My cheques
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="shell narrow">
      <div className="page-head">
        <div>
          <p className="eyebrow">Write a cheque</p>
          <h1>Who are you paying?</h1>
          <p className="lede">You sign one message. Nothing leaves your wallet until the cheque is cashed, and you can cancel it before then.</p>
        </div>
      </div>

      <section className="card stack">
        <WalletGate why="Connect the wallet that will pay. Signing is free; it doesn't send anything yet.">
          <div className="field-group">
            <label className="label" htmlFor="amount">
              Amount (tUSD8)
            </label>
            <input
              id="amount"
              className="field big-field"
              inputMode="decimal"
              placeholder="5.00"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              autoComplete="off"
            />
            <span className="hint">
              {balance.data !== undefined ? <>Your balance: {formatAmount(balance.data)} tUSD8. </> : null}
              {amountText && !amount ? "Enter a positive amount with at most 6 decimals." : null}
              {tooSmall ? `The relayer only cashes cheques of at least ${formatAmount(minValue)} tUSD8.` : null}
            </span>
            {short && (
              <span className="hint warn-text">
                Your balance is lower than this amount. The cheque would bounce (&ldquo;not covered&rdquo;) unless you top up before it&apos;s cashed.
              </span>
            )}
          </div>

          <div className="field-group">
            <label className="label" htmlFor="memo">
              Memo <span className="optional">(optional)</span>
            </label>
            <input id="memo" className="field" maxLength={MEMO_MAX} placeholder="Lunch on Thursday" value={memo} onChange={(e) => setMemo(e.target.value)} />
            <span className="hint">
              {memo.length}/{MEMO_MAX}. Signed into the cheque, so it can&apos;t be changed. Anyone with the link can read it.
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

          <fieldset className="field-group">
            <legend className="label">Who can cash it</legend>
            <div className="modes" role="radiogroup">
              <button type="button" role="radio" className="mode" aria-checked={kind === "bearer"} onClick={() => setKind("bearer")}>
                <span className="mode-top">Anyone with the link</span>
                <span className="mode-desc">Like cash. They don&apos;t need a wallet to receive it, just an address.</span>
              </button>
              <button type="button" role="radio" className="mode" aria-checked={kind === "named"} onClick={() => setKind("named")}>
                <span className="mode-top">Only a named person</span>
                <span className="mode-desc">Only their wallet can cash it, even if the link leaks.</span>
              </button>
            </div>
            {kind === "named" && (
              <>
                <input
                  className="field"
                  placeholder="Their address, 0x…"
                  value={payeeText}
                  onChange={(e) => setPayeeText(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Payee address"
                />
                {payeeText && !payeeOk && <span className="hint warn-text">That isn&apos;t a valid address.</span>}
              </>
            )}
          </fieldset>

          {error && (
            <div className="notice bad" role="alert">
              {error}
            </div>
          )}
          <button type="button" className="btn big block" disabled={!canSign} onClick={onSign}>
            {busy ? "Check your wallet…" : amount ? `Sign cheque for ${formatAmount(amount)} tUSD8` : "Sign cheque"}
          </button>
          <p className="fine">
            Your wallet will show a &ldquo;ReceiveWithAuthorization&rdquo; for tUSD8 to the Chequebook contract, with a random-looking nonce. That nonce
            is a fingerprint of this exact cheque (amount, expiry, memo and who can cash it).
          </p>
        </WalletGate>
      </section>
    </main>
  );
}
