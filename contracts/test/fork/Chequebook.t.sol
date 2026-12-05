// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ITUSD8} from "../../src/ITUSD8.sol";
import {Chequebook} from "../../src/Chequebook.sol";
import {OwnerWallet} from "../helpers/OwnerWallet.sol";

/// @notice Chequebook against the REAL tUSD8 on a fork of Aevum testnet.
///         Run with: make test-fork
contract ChequebookForkTest is Test {
    ITUSD8 constant T = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);
    bytes32 constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    bytes32 constant CANCEL_TYPEHASH = keccak256("CancelAuthorization(address authorizer,bytes32 nonce)");

    Chequebook book;
    address payer;
    uint256 payerPk;
    address linkKey; // the one-time claim key carried in a bearer link
    uint256 linkPk;
    address alice = makeAddr("alice");
    address mallory = makeAddr("mallory");
    address relayer = makeAddr("relayer");

    event Cashed(
        address indexed from, bytes32 indexed nonce, bytes32 indexed bookId, address recipient, uint256 amount, uint256 refund
    );

    function setUp() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        book = new Chequebook(T);
        (payer, payerPk) = makeAddrAndKey("payer");
        (linkKey, linkPk) = makeAddrAndKey("link");
        deal(address(T), payer, 100e6);
    }

    // ---------- helpers ----------

    function _cheque(address from, uint256 value, address claimer, bytes32 bookId)
        internal
        view
        returns (Chequebook.Cheque memory)
    {
        return Chequebook.Cheque({
            from: from,
            value: value,
            validAfter: 0,
            validBefore: block.timestamp + 1 days,
            claimer: claimer,
            bookId: bookId,
            memoHash: keccak256("lunch, Thursday")
        });
    }

    function _sig(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    /// The payer's EIP-3009 signature for a cheque, made out to `to` (normally the Chequebook).
    function _payerSig(uint256 pk, Chequebook.Cheque memory c, address to) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(
            abi.encode(RECEIVE_TYPEHASH, c.from, to, c.value, c.validAfter, c.validBefore, book.nonceOf(c))
        );
        return _sig(pk, keccak256(abi.encodePacked("\x19\x01", T.DOMAIN_SEPARATOR(), structHash)));
    }

    function _claimSig(uint256 pk, Chequebook.Cheque memory c, address recipient, uint256 amount)
        internal
        view
        returns (bytes memory)
    {
        return _sig(pk, book.cashDigest(book.nonceOf(c), recipient, amount));
    }

    // ---------- cashing ----------

    function test_bearer_cashFull() public {
        Chequebook.Cheque memory c = _cheque(payer, 5e6, linkKey, keccak256("b1"));
        bytes memory ps = _payerSig(payerPk, c, address(book));
        bytes memory cs = _claimSig(linkPk, c, alice, 5e6);

        (Chequebook.Status s0, bool covered) = book.status(c);
        assertEq(uint8(s0), uint8(Chequebook.Status.Open));
        assertTrue(covered);
        assertEq(T.balanceOf(payer), 100e6, "money stays with the payer until cashed");

        vm.expectEmit(true, true, true, true, address(book));
        emit Cashed(payer, book.nonceOf(c), c.bookId, alice, 5e6, 0);
        vm.prank(relayer);
        book.cash(c, ps, alice, 5e6, cs);

        assertEq(T.balanceOf(alice), 5e6);
        assertEq(T.balanceOf(payer), 95e6);
        assertEq(T.balanceOf(address(book)), 0, "the contract holds nothing");
        assertEq(T.balanceOf(relayer), 0);
        (Chequebook.Status s1,) = book.status(c);
        assertEq(uint8(s1), uint8(Chequebook.Status.Cashed));
        assertEq(book.cashedTo(payer, book.nonceOf(c)), alice);
    }

    function test_partialAmount_refundsPayer() public {
        Chequebook.Cheque memory c = _cheque(payer, 10e6, linkKey, keccak256("b2"));
        vm.prank(relayer);
        book.cash(c, _payerSig(payerPk, c, address(book)), alice, 3_250_000, _claimSig(linkPk, c, alice, 3_250_000));
        assertEq(T.balanceOf(alice), 3_250_000);
        assertEq(T.balanceOf(payer), 100e6 - 3_250_000);
        assertEq(T.balanceOf(address(book)), 0);
    }

    function test_namedCheque_payeeSignsWithOwnKey() public {
        (address bob, uint256 bobPk) = makeAddrAndKey("bob");
        Chequebook.Cheque memory c = _cheque(payer, 2e6, bob, keccak256("b3"));
        // Bob may send it anywhere he likes, e.g. his savings address.
        address savings = makeAddr("bobSavings");
        vm.prank(relayer);
        book.cash(c, _payerSig(payerPk, c, address(book)), savings, 2e6, _claimSig(bobPk, c, savings, 2e6));
        assertEq(T.balanceOf(savings), 2e6);
    }

    // ---------- the mempool can't redirect or change a cashing ----------

    function test_frontRun_changedRecipient_reverts() public {
        Chequebook.Cheque memory c = _cheque(payer, 5e6, linkKey, keccak256("b4"));
        bytes memory ps = _payerSig(payerPk, c, address(book));
        bytes memory cs = _claimSig(linkPk, c, alice, 5e6);
        vm.prank(mallory);
        vm.expectRevert(Chequebook.BadClaimSignature.selector);
        book.cash(c, ps, mallory, 5e6, cs);
    }

    function test_frontRun_changedAmount_reverts() public {
        Chequebook.Cheque memory c = _cheque(payer, 5e6, linkKey, keccak256("b5"));
        bytes memory ps = _payerSig(payerPk, c, address(book));
        bytes memory cs = _claimSig(linkPk, c, alice, 1e6);
        vm.expectRevert(Chequebook.BadClaimSignature.selector);
        book.cash(c, ps, alice, 5e6, cs);
    }

    function test_cannotCashTwice() public {
        Chequebook.Cheque memory c = _cheque(payer, 5e6, linkKey, keccak256("b6"));
        bytes memory ps = _payerSig(payerPk, c, address(book));
        bytes memory cs = _claimSig(linkPk, c, alice, 5e6);
        book.cash(c, ps, alice, 5e6, cs);
        vm.expectRevert();
        book.cash(c, ps, alice, 5e6, cs);
    }

    function test_memoSwap_reverts() public {
        Chequebook.Cheque memory c = _cheque(payer, 5e6, linkKey, keccak256("b7"));
        bytes memory ps = _payerSig(payerPk, c, address(book));
        c.memoHash = keccak256("rent, December"); // a different nonce, so the payer's signature no longer matches
        bytes memory cs = _claimSig(linkPk, c, alice, 5e6);
        vm.expectRevert();
        book.cash(c, ps, alice, 5e6, cs);
    }

    function test_valueRaise_reverts() public {
        Chequebook.Cheque memory c = _cheque(payer, 5e6, linkKey, keccak256("b8"));
        bytes memory ps = _payerSig(payerPk, c, address(book));
        c.value = 50e6;
        bytes memory cs = _claimSig(linkPk, c, alice, 50e6);
        vm.expectRevert();
        book.cash(c, ps, alice, 50e6, cs);
    }

    function test_otherChequebook_cannotUseSignatures() public {
        Chequebook other = new Chequebook(T);
        Chequebook.Cheque memory c = _cheque(payer, 5e6, linkKey, keccak256("b9"));
        bytes memory ps = _payerSig(payerPk, c, address(book));
        bytes memory cs = _claimSig(linkPk, c, alice, 5e6);
        vm.expectRevert(); // claim signature is bound to `book`'s EIP-712 domain
        other.cash(c, ps, alice, 5e6, cs);
        // even with a claim signature for `other`, the payer's authorization names `book` as payee
        bytes memory cs2 = _sig(linkPk, other.cashDigest(other.nonceOf(c), alice, 5e6));
        vm.expectRevert();
        other.cash(c, ps, alice, 5e6, cs2);
    }

    function test_badInputs_revert() public {
        Chequebook.Cheque memory c = _cheque(payer, 5e6, linkKey, keccak256("b10"));
        bytes memory ps = _payerSig(payerPk, c, address(book));
        bytes memory toZero = _claimSig(linkPk, c, address(0), 5e6);
        bytes memory toBook = _claimSig(linkPk, c, address(book), 5e6);
        bytes memory zeroAmt = _claimSig(linkPk, c, alice, 0);
        bytes memory tooMuch = _claimSig(linkPk, c, alice, 6e6);
        Chequebook.Cheque memory z = _cheque(payer, 5e6, address(0), keccak256("b10"));
        bytes memory zps = _payerSig(payerPk, z, address(book));

        vm.expectRevert(Chequebook.BadRecipient.selector);
        book.cash(c, ps, address(0), 5e6, toZero);
        vm.expectRevert(Chequebook.BadRecipient.selector);
        book.cash(c, ps, address(book), 5e6, toBook);
        vm.expectRevert(Chequebook.BadAmount.selector);
        book.cash(c, ps, alice, 0, zeroAmt);
        vm.expectRevert(Chequebook.BadAmount.selector);
        book.cash(c, ps, alice, 6e6, tooMuch);
        vm.expectRevert(Chequebook.BadClaimer.selector);
        book.cash(z, zps, alice, 5e6, hex"");
    }

    // ---------- expiry, bounce, cancellation, revocation ----------

    function test_expired_reverts_andStatus() public {
        Chequebook.Cheque memory c = _cheque(payer, 5e6, linkKey, keccak256("b11"));
        bytes memory ps = _payerSig(payerPk, c, address(book));
        bytes memory cs = _claimSig(linkPk, c, alice, 5e6);
        vm.warp(c.validBefore);
        (Chequebook.Status s,) = book.status(c);
        assertEq(uint8(s), uint8(Chequebook.Status.Expired));
        vm.expectRevert();
        book.cash(c, ps, alice, 5e6, cs);
    }

    function test_notYetValid_reverts_andStatus() public {
        Chequebook.Cheque memory c = _cheque(payer, 5e6, linkKey, keccak256("b12"));
        c.validAfter = block.timestamp + 1 hours; // a post-dated cheque
        bytes memory ps = _payerSig(payerPk, c, address(book));
        bytes memory cs = _claimSig(linkPk, c, alice, 5e6);
        (Chequebook.Status s,) = book.status(c);
        assertEq(uint8(s), uint8(Chequebook.Status.NotYetValid));
        vm.expectRevert();
        book.cash(c, ps, alice, 5e6, cs);
        vm.warp(c.validAfter + 1);
        book.cash(c, ps, alice, 5e6, cs);
        assertEq(T.balanceOf(alice), 5e6);
    }

    function test_bounce_whenNotCovered() public {
        Chequebook.Cheque memory c = _cheque(payer, 500e6, linkKey, keccak256("b13"));
        (Chequebook.Status s, bool covered) = book.status(c);
        assertEq(uint8(s), uint8(Chequebook.Status.Open));
        assertFalse(covered);
        bytes memory ps = _payerSig(payerPk, c, address(book));
        bytes memory cs = _claimSig(linkPk, c, alice, 500e6);
        vm.expectRevert();
        book.cash(c, ps, alice, 500e6, cs);
        assertEq(T.balanceOf(payer), 100e6);
    }

    function test_cancelOnToken_reverts_andStatus() public {
        Chequebook.Cheque memory c = _cheque(payer, 5e6, linkKey, keccak256("b14"));
        bytes memory ps = _payerSig(payerPk, c, address(book));
        bytes memory cs = _claimSig(linkPk, c, alice, 5e6);
        bytes32 nonce = book.nonceOf(c);
        bytes memory cancelSig = _sig(
            payerPk,
            keccak256(
                abi.encodePacked("\x19\x01", T.DOMAIN_SEPARATOR(), keccak256(abi.encode(CANCEL_TYPEHASH, payer, nonce)))
            )
        );
        vm.prank(relayer);
        T.cancelAuthorization(payer, nonce, cancelSig);
        (Chequebook.Status s,) = book.status(c);
        assertEq(uint8(s), uint8(Chequebook.Status.Cancelled));
        vm.expectRevert();
        book.cash(c, ps, alice, 5e6, cs);
    }

    function test_revokeBook_voidsEveryChequeInIt_only() public {
        bytes32 agentBook = keccak256("agent-allowance");
        (address k2, uint256 pk2) = makeAddrAndKey("link2");
        Chequebook.Cheque memory c1 = _cheque(payer, 1e6, linkKey, agentBook);
        Chequebook.Cheque memory c2 = _cheque(payer, 1e6, k2, agentBook);
        Chequebook.Cheque memory other = _cheque(payer, 1e6, k2, keccak256("someone-else"));

        bytes memory ps1 = _payerSig(payerPk, c1, address(book));
        bytes memory cs1 = _claimSig(linkPk, c1, alice, 1e6);
        bytes memory ps2 = _payerSig(payerPk, c2, address(book));
        bytes memory cs2 = _claimSig(pk2, c2, alice, 1e6);

        vm.prank(payer);
        book.revokeBook(agentBook);

        vm.expectRevert(Chequebook.BookIsRevoked.selector);
        book.cash(c1, ps1, alice, 1e6, cs1);
        vm.expectRevert(Chequebook.BookIsRevoked.selector);
        book.cash(c2, ps2, alice, 1e6, cs2);
        (Chequebook.Status s,) = book.status(c1);
        assertEq(uint8(s), uint8(Chequebook.Status.Revoked));

        // a cheque in another book still works
        book.cash(other, _payerSig(payerPk, other, address(book)), alice, 1e6, _claimSig(pk2, other, alice, 1e6));
        assertEq(T.balanceOf(alice), 1e6);
    }

    function test_revokeBook_onlyAffectsCallersOwnBooks() public {
        bytes32 b = keccak256("shared-id");
        Chequebook.Cheque memory c = _cheque(payer, 1e6, linkKey, b);
        vm.prank(mallory);
        book.revokeBook(b); // revokes mallory's book with that id, not the payer's
        book.cash(c, _payerSig(payerPk, c, address(book)), alice, 1e6, _claimSig(linkPk, c, alice, 1e6));
        assertEq(T.balanceOf(alice), 1e6);
    }

    function test_revokeBookFor_gasless() public {
        bytes32 b = keccak256("b15");
        Chequebook.Cheque memory c = _cheque(payer, 1e6, linkKey, b);
        bytes memory forged = _sig(uint256(keccak256("not the payer")), book.revokeDigest(payer, b));
        bytes memory real = _sig(payerPk, book.revokeDigest(payer, b));
        bytes memory ps = _payerSig(payerPk, c, address(book));
        bytes memory cs = _claimSig(linkPk, c, alice, 1e6);

        vm.prank(relayer);
        vm.expectRevert(Chequebook.BadRevokeSignature.selector);
        book.revokeBookFor(payer, b, forged);

        vm.prank(relayer);
        book.revokeBookFor(payer, b, real);
        assertTrue(book.revoked(payer, b));
        vm.expectRevert(Chequebook.BookIsRevoked.selector);
        book.cash(c, ps, alice, 1e6, cs);
    }

    // ---------- smart-account payers ----------

    function test_erc1271Payer_cashAndRevoke() public {
        (address owner, uint256 ownerPk) = makeAddrAndKey("walletOwner");
        OwnerWallet wallet = new OwnerWallet(owner);
        deal(address(T), address(wallet), 20e6);

        Chequebook.Cheque memory c = _cheque(address(wallet), 4e6, linkKey, keccak256("w1"));
        // The wallet's owner signs; the token checks it through ERC-1271.
        book.cash(c, _payerSig(ownerPk, c, address(book)), alice, 4e6, _claimSig(linkPk, c, alice, 4e6));
        assertEq(T.balanceOf(alice), 4e6);
        assertEq(T.balanceOf(address(wallet)), 16e6);

        bytes32 b = keccak256("w2");
        book.revokeBookFor(address(wallet), b, _sig(ownerPk, book.revokeDigest(address(wallet), b)));
        assertTrue(book.revoked(address(wallet), b));
    }

    function testFuzz_partialAmounts(uint256 amount) public {
        amount = bound(amount, 1, 7e6);
        Chequebook.Cheque memory c = _cheque(payer, 7e6, linkKey, keccak256("fz"));
        book.cash(c, _payerSig(payerPk, c, address(book)), alice, amount, _claimSig(linkPk, c, alice, amount));
        assertEq(T.balanceOf(alice), amount);
        assertEq(T.balanceOf(payer), 100e6 - amount);
        assertEq(T.balanceOf(address(book)), 0);
    }
}
