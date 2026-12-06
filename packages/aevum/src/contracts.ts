import { parseAbi, type Address } from "viem";

/** tUSD8 on Aevum testnet: a USDC-style token (FiatTokenV2) with 6 decimals, EIP-2612 and EIP-3009. */
export const TUSD8_ADDRESS: Address = "0x456569838f1d43009A91ebA4263147Afd7233483";
export const TUSD8_DECIMALS = 6;

/** EIP-712 domain of tUSD8. MockUSD8 (local) uses the same name and version. */
export function tusd8Domain(chainId: number, verifyingContract: Address) {
  return { name: "tUSD8", version: "2", chainId, verifyingContract } as const;
}

export const erc20Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

export const eip3009Abi = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

const CHEQUE = "(address from, uint256 value, uint256 validAfter, uint256 validBefore, address claimer, bytes32 bookId, bytes32 memoHash, bytes32 salt)";

/** ABI of contracts/src/Chequebook.sol. `status` returns (Status, covered); Status order is CHEQUE_STATUS. */
export const chequebookAbi = parseAbi([
  "function token() view returns (address)",
  "function CHEQUE_TYPEHASH() view returns (bytes32)",
  "function CASH_TYPEHASH() view returns (bytes32)",
  "function REVOKE_TYPEHASH() view returns (bytes32)",
  "function revoked(address payer, bytes32 bookId) view returns (bool)",
  "function cashedTo(address payer, bytes32 nonce) view returns (address)",
  `function nonceOf(${CHEQUE} c) pure returns (bytes32)`,
  "function cashDigest(bytes32 nonce, address recipient, uint256 amount, uint256 deadline) view returns (bytes32)",
  "function revokeDigest(address payer, bytes32 bookId) view returns (bytes32)",
  `function cash(${CHEQUE} c, bytes payerSig, address recipient, uint256 amount, uint256 deadline, bytes claimSig)`,
  `function payerSigValid(${CHEQUE} c, bytes payerSig) view returns (bool)`,
  "function revokeBook(bytes32 bookId)",
  "function revokeBookFor(address payer, bytes32 bookId, bytes sig)",
  `function status(${CHEQUE} c) view returns (uint8 s, bool covered)`,
  "event Cashed(address indexed from, bytes32 indexed nonce, bytes32 indexed bookId, address recipient, uint256 amount, uint256 refund)",
  "event BookRevoked(address indexed payer, bytes32 indexed bookId)",
  "error BadRecipient()",
  "error BadAmount()",
  "error BadClaimer()",
  "error BookIsRevoked()",
  "error BadClaimSignature()",
  "error BadRevokeSignature()",
  "error ClaimExpired()",
]);

/** Chequebook.Status, in the contract's enum order. */
export const CHEQUE_STATUS = ["Open", "Cashed", "Revoked", "Cancelled", "Expired", "NotYetValid", "Invalid"] as const;
export type ChequeStatus = (typeof CHEQUE_STATUS)[number];

/** ABI of contracts/src/Checkout.sol. */
export const checkoutAbi = parseAbi([
  "function token() view returns (address)",
  "function merchant() view returns (address)",
  "function pay(bytes32 orderId, uint256 amount)",
  "function payWithAuthorization(bytes32 orderId, address from, uint256 amount, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function authorizationNonce(bytes32 orderId) view returns (bytes32)",
  "function isPaid(bytes32 orderId) view returns (bool)",
  "function paymentOf(bytes32 orderId) view returns ((address payer, uint64 paidAt, uint256 amount))",
  "event Paid(bytes32 indexed orderId, address indexed payer, uint256 amount)",
  "error AlreadyPaid(bytes32 orderId)",
  "error ZeroAmount()",
  "error ZeroAddress()",
]);
