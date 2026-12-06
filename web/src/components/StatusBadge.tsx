import type { Shown } from "@/lib/cheque-state";

const LOOK: Record<Shown, { text: string; tone: "good" | "warn" | "bad" | "idle" | "info" }> = {
  Loading: { text: "Checking…", tone: "idle" },
  Open: { text: "Open · currently fundable", tone: "info" },
  NotCovered: { text: "Not covered right now", tone: "warn" },
  Cashed: { text: "Cashed", tone: "good" },
  Revoked: { text: "Cancelled by payer", tone: "bad" },
  Cancelled: { text: "Cancelled on the token", tone: "bad" },
  Expired: { text: "Expired", tone: "bad" },
  NotYetValid: { text: "Not valid yet", tone: "warn" },
  Invalid: { text: "Invalid cheque", tone: "bad" },
};

export function StatusBadge({ shown }: { shown: Shown }) {
  const { text, tone } = LOOK[shown];
  return (
    <span className={`badge ${tone}`} role="status">
      <span className="badge-dot" aria-hidden="true" />
      {text}
    </span>
  );
}

/** One plain sentence explaining a state. */
export const STATUS_HELP: Record<Shown, string> = {
  Loading: "Reading the cheque from the chain…",
  Open: "Ready to cash. The payer's balance covers it right now, but the money stays in their wallet until it's cashed, so this isn't a guarantee.",
  NotCovered: "Not covered: the payer's balance is too low right now. It can still be cashed later if they top up before it expires.",
  Cashed: "Paid out on chain. Details below.",
  Revoked: "The payer cancelled this cheque before it was cashed. It can't be cashed.",
  Cancelled: "The payer cancelled this cheque directly on the token. It can't be cashed.",
  Expired: "This cheque expired before it was cashed. Nothing was paid.",
  NotYetValid: "This cheque can't be cashed yet.",
  Invalid: "Invalid cheque: the payer's signature doesn't match. The link was altered or forged. Don't accept it as payment.",
};
