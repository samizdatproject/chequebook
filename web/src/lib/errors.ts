import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

/** Plain sentences for the Chequebook's custom errors. */
const CHEQUEBOOK_ERRORS: Record<string, string> = {
  BadRecipient: "That recipient address can't receive this cheque. Use a normal wallet address.",
  BadAmount: "The amount must be more than zero and no more than the cheque's value.",
  BadClaimer: "This cheque is invalid (it names no one who can cash it).",
  BookIsRevoked: "The payer cancelled this cheque. It can't be cashed.",
  BadClaimSignature: "The cashing signature doesn't match this cheque, recipient or amount. Try again.",
  BadRevokeSignature: "The cancel signature doesn't match. Sign again with the wallet that wrote the cheque.",
  ClaimExpired: "Your cashing signature timed out before it reached the chain. Nothing was paid. Try again.",
};

/** Turns wallet / RPC / revert errors into one sentence a user can act on. */
export function explain(error: unknown): string {
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  // MetaMask won't add a network whose RPC URL another saved network already uses.
  const dup = /same RPC endpoint as existing network for chain \w+ \('([^']*)'\)/.exec(fullMessage(error));
  if (dup) return `Your wallet already has a network ("${dup[1]}") using the same RPC address. Edit or remove that network in your wallet, then try again.`;
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return "You cancelled the request in your wallet. Nothing was sent.";
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name && CHEQUEBOOK_ERRORS[name]) return CHEQUEBOOK_ERRORS[name];
      const reason = revert.reason ?? "";
      if (/invalid signature/i.test(reason)) return "The payer's signature doesn't match this cheque. The link may have been altered.";
      if (/expired/i.test(reason)) return "This cheque has expired.";
      if (/not yet valid/i.test(reason)) return "This cheque isn't valid yet.";
      if (/used or canceled/i.test(reason)) return "This cheque was already cashed or cancelled.";
      if (/exceeds balance|insufficient/i.test(reason)) return "The payer's balance is too low to cover this cheque right now.";
      if (reason) return reason;
    }
    if (/insufficient funds/i.test(error.message)) return "Not enough tQDAY for gas.";
    return error.shortMessage;
  }
  return error.message;
}

/** Wallet errors often hide the real reason in `cause` or `data.cause`. */
function fullMessage(error: unknown, depth = 0): string {
  if (!error || typeof error !== "object" || depth > 5) return "";
  const e = error as { message?: unknown; details?: unknown; cause?: unknown; data?: { cause?: unknown; message?: unknown } };
  return [e.message, e.details, e.data?.message, fullMessage(e.cause, depth + 1), fullMessage(e.data?.cause, depth + 1)]
    .filter((m) => typeof m === "string" && m)
    .join(" | ");
}
