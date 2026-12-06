import Link from "next/link";

export default function Home() {
  return (
    <main className="shell narrow">
      <section className="hero">
        <p className="eyebrow">Stablecoin cheques on QDay Aevum</p>
        <h1>Pay anyone with a link.</h1>
        <p className="lede">
          Send stablecoin cheques as a link. The money stays in your wallet until it&apos;s cashed. Cancel any time before. The person you pay
          doesn&apos;t need gas, and doesn&apos;t even need a wallet until they cash it.
        </p>
        <div className="actions">
          <Link className="btn big" href="/write">
            Write a cheque
          </Link>
          <Link className="btn secondary big" href="/agents">
            Chequebook for agents
          </Link>
          <Link className="btn ghost big" href="/how">
            How it works
          </Link>
        </div>
      </section>

      <section className="grid-3" aria-label="How a cheque works">
        <div className="card">
          <p className="step-num">1</p>
          <h2>Sign once</h2>
          <p className="sub">Pick an amount, a memo and an expiry. Your wallet signs one message. No gas, nothing leaves your wallet yet.</p>
        </div>
        <div className="card">
          <p className="step-num">2</p>
          <h2>Send the link</h2>
          <p className="sub">Share it privately: Telegram, Signal, a QR code. Whoever holds a bearer link can cash it, so treat it like cash.</p>
        </div>
        <div className="card">
          <p className="step-num">3</p>
          <h2>They cash it</h2>
          <p className="sub">They pick where the money goes and tap Cash. A relayer pays the gas. Every step is a transaction you can check on chain.</p>
        </div>
      </section>

      <section className="card info">
        <h2>For AI agents</h2>
        <p className="sub" style={{ marginBottom: 0 }}>
          Give an agent a chequebook instead of your key: up to 10 capped cheques that expire. It can spend at most the cheques it holds, pays exact
          prices (the rest goes back to you), and you can stop every cheque not yet cashed with one gasless signature.
        </p>
      </section>
    </main>
  );
}
