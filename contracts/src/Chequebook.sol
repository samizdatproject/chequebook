// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ITUSD8} from "./ITUSD8.sol";

/// @title Chequebook: stablecoin cheques you can send as a link
/// @notice A cheque is an EIP-3009 `receiveWithAuthorization` signed by the payer, made out to this contract.
///         The money stays in the payer's wallet until the cheque is cashed. Only this contract can redeem the
///         authorization (tUSD8 requires msg.sender == to), and it pays out only to whoever the cheque's claim key
///         names, so a cheque intercepted in the mempool can't be redirected.
///
///         - Bearer cheque: the claim key is a one-time key carried in the link. Whoever holds the link chooses the
///           recipient by signing with that key.
///         - Named cheque: the claim key is the payee's own address (an EOA or an ERC-1271 smart account).
///         - Chequebook: many cheques share a `bookId`. The payer voids every uncashed cheque in a book with one
///           revocation, signed or sent directly. An AI agent can hold a book instead of a funded key.
///
///         The claim key may cash less than the face value (to pay an exact price); the rest goes back to the payer
///         in the same transaction. No owner, no admin, no fees; the contract holds no funds between transactions.
contract Chequebook is EIP712 {
    using SafeERC20 for ITUSD8;

    struct Cheque {
        address from; // payer: an EOA or an ERC-1271 smart account
        uint256 value; // face value, in token units (tUSD8 has 6 decimals)
        uint256 validAfter; // unix seconds; 0 = valid now
        uint256 validBefore; // unix seconds; the cheque is void from this moment
        address claimer; // one-time link key (bearer) or the payee's address (named)
        bytes32 bookId; // revocation group; a lone cheque gets its own random id
        bytes32 memoHash; // keccak256 of the memo text, so the memo can't be swapped
        bytes32 salt; // 32 random bytes, so two otherwise identical cheques never share a nonce
    }

    enum Status {
        Open,
        Cashed,
        Revoked, // its book was revoked by the payer
        Cancelled, // the payer cancelled the authorization directly on the token
        Expired,
        NotYetValid,
        Invalid // zero claimer or zero value: can never be cashed
    }

    bytes32 public constant CHEQUE_TYPEHASH = keccak256(
        "Cheque(address from,uint256 value,uint256 validAfter,uint256 validBefore,address claimer,bytes32 bookId,bytes32 memoHash,bytes32 salt)"
    );
    bytes32 public constant CASH_TYPEHASH =
        keccak256("Cash(bytes32 cheque,address recipient,uint256 amount,uint256 deadline)");
    bytes32 private constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    bytes32 public constant REVOKE_TYPEHASH = keccak256("RevokeBook(address payer,bytes32 bookId)");

    ITUSD8 public immutable token;

    /// payer => bookId => revoked
    mapping(address => mapping(bytes32 => bool)) public revoked;
    /// payer => nonce => who received the money (zero if not cashed through this contract)
    mapping(address => mapping(bytes32 => address)) public cashedTo;

    event Cashed(
        address indexed from,
        bytes32 indexed nonce,
        bytes32 indexed bookId,
        address recipient,
        uint256 amount,
        uint256 refund
    );
    event BookRevoked(address indexed payer, bytes32 indexed bookId);

    error BadRecipient();
    error BadAmount();
    error BadClaimer();
    error BookIsRevoked();
    error BadClaimSignature();
    error BadRevokeSignature();
    error ClaimExpired();

    constructor(ITUSD8 token_) EIP712("Chequebook", "1") {
        token = token_;
    }

    /// @notice The EIP-3009 nonce the payer signs: a hash of every field of the cheque, so it identifies exactly
    ///         one cheque (payer, value, validity, claim key, book, memo and a random salt).
    function nonceOf(Cheque calldata c) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                CHEQUE_TYPEHASH, c.from, c.value, c.validAfter, c.validBefore, c.claimer, c.bookId, c.memoHash, c.salt
            )
        );
    }

    /// @notice What the claim key signs to cash a cheque: pay `amount` of cheque `nonce` to `recipient`, valid until
    ///         `deadline`. Bound to this contract and chain through the EIP-712 domain, and to one cheque by its nonce.
    function cashDigest(bytes32 nonce, address recipient, uint256 amount, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(CASH_TYPEHASH, nonce, recipient, amount, deadline)));
    }

    /// @notice Whether `payerSig` is the payer's valid EIP-3009 authorization for this cheque. Apps should check this
    ///         before showing a cheque as open: `status()` alone can't tell a forged link from a real one.
    function payerSigValid(Cheque calldata c, bytes calldata payerSig) public view returns (bool) {
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                token.DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(RECEIVE_TYPEHASH, c.from, address(this), c.value, c.validAfter, c.validBefore, nonceOf(c))
                )
            )
        );
        return SignatureChecker.isValidSignatureNow(c.from, digest, payerSig);
    }

    function revokeDigest(address payer, bytes32 bookId) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(REVOKE_TYPEHASH, payer, bookId)));
    }

    /// @notice Cash a cheque. Anyone may submit (normally a gas-paying relayer); the money can only go to the
    ///         recipient the claim key signed for.
    /// @param payerSig the payer's EIP-3009 ReceiveWithAuthorization signature (65 bytes, or ERC-1271 data)
    /// @param amount   how much to pay `recipient` (1..value); the rest returns to the payer
    /// @param deadline the claim signature is void after this time (apps use a few minutes)
    /// @param claimSig the claim key's signature over cashDigest(nonce, recipient, amount, deadline)
    function cash(
        Cheque calldata c,
        bytes calldata payerSig,
        address recipient,
        uint256 amount,
        uint256 deadline,
        bytes calldata claimSig
    ) external {
        if (block.timestamp > deadline) revert ClaimExpired();
        if (recipient == address(0) || recipient == address(this)) revert BadRecipient();
        if (amount == 0 || amount > c.value) revert BadAmount();
        if (c.claimer == address(0)) revert BadClaimer();
        if (revoked[c.from][c.bookId]) revert BookIsRevoked();

        bytes32 nonce = nonceOf(c);
        if (!SignatureChecker.isValidSignatureNow(c.claimer, cashDigest(nonce, recipient, amount, deadline), claimSig)) {
            revert BadClaimSignature();
        }

        cashedTo[c.from][nonce] = recipient;

        // Pulls the full face value from the payer. The token enforces the payer's signature, the validity
        // window, the balance, and that this nonce was never used or cancelled.
        token.receiveWithAuthorization(c.from, address(this), c.value, c.validAfter, c.validBefore, nonce, payerSig);

        token.safeTransfer(recipient, amount);
        uint256 refund = c.value - amount;
        if (refund > 0) token.safeTransfer(c.from, refund);

        emit Cashed(c.from, nonce, c.bookId, recipient, amount, refund);
    }

    /// @notice Void every uncashed cheque in one of your books.
    function revokeBook(bytes32 bookId) external {
        _revoke(msg.sender, bookId);
    }

    /// @notice Gasless revocation: anyone submits the payer's signature (EOA or ERC-1271).
    function revokeBookFor(address payer, bytes32 bookId, bytes calldata sig) external {
        if (!SignatureChecker.isValidSignatureNow(payer, revokeDigest(payer, bookId), sig)) {
            revert BadRevokeSignature();
        }
        _revoke(payer, bookId);
    }

    function _revoke(address payer, bytes32 bookId) internal {
        if (!revoked[payer][bookId]) {
            revoked[payer][bookId] = true;
            emit BookRevoked(payer, bookId);
        }
    }

    /// @notice A cheque's state, and whether the payer's balance covers it right now ("currently fundable", not a
    ///         guarantee: the payer can spend the money or cancel before the cheque is cashed). This does not check
    ///         the payer's signature; use payerSigValid() for that.
    function status(Cheque calldata c) external view returns (Status s, bool covered) {
        bytes32 nonce = nonceOf(c);
        covered = token.balanceOf(c.from) >= c.value;
        if (c.claimer == address(0) || c.value == 0) return (Status.Invalid, covered);
        if (cashedTo[c.from][nonce] != address(0)) return (Status.Cashed, covered);
        if (token.authorizationState(c.from, nonce)) return (Status.Cancelled, covered);
        if (revoked[c.from][c.bookId]) return (Status.Revoked, covered);
        if (block.timestamp >= c.validBefore) return (Status.Expired, covered);
        if (block.timestamp <= c.validAfter) return (Status.NotYetValid, covered);
        return (Status.Open, covered);
    }
}
