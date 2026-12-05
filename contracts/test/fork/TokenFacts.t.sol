// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ITUSD8} from "../../src/ITUSD8.sol";

/// @dev A minimal smart-account payer: valid if its single owner signed the hash.
contract OwnerWallet is IERC1271 {
    address public immutable owner;

    constructor(address o) {
        owner = o;
    }

    function isValidSignature(bytes32 h, bytes calldata sig) external view returns (bytes4) {
        return ECDSA.recover(h, sig) == owner ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
    }
}

/// @notice Facts about the REAL tUSD8 that Chequebook relies on. These run on a fork of Aevum testnet,
///         so they check the deployed token, not our memory of FiatToken.
contract TokenFactsTest is Test {
    ITUSD8 constant T = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);
    bytes32 constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    bytes32 constant CANCEL_TYPEHASH = keccak256("CancelAuthorization(address authorizer,bytes32 nonce)");

    function _digest(bytes32 structHash) internal view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", T.DOMAIN_SEPARATOR(), structHash));
    }

    function _receiveSig(uint256 pk, address from, address to, uint256 value, bytes32 nonce)
        internal
        view
        returns (bytes memory)
    {
        bytes32 h = _digest(keccak256(abi.encode(RECEIVE_TYPEHASH, from, to, value, 0, block.timestamp + 1 hours, nonce)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, h);
        return abi.encodePacked(r, s, v);
    }

    function test_decimalsAndVersion() public view {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        assertEq(T.decimals(), 6);
        assertEq(T.version(), "2");
    }

    /// receiveWithAuthorization only works when msg.sender == to.
    function test_receive_callerMustBePayee() public {
        (address payer, uint256 pk) = makeAddrAndKey("payer");
        address payee = makeAddr("payee");
        deal(address(T), payer, 10e6);
        bytes memory sig = _receiveSig(pk, payer, payee, 1e6, keccak256("n1"));

        vm.prank(makeAddr("someoneElse"));
        vm.expectRevert();
        T.receiveWithAuthorization(payer, payee, 1e6, 0, block.timestamp + 1 hours, keccak256("n1"), sig);

        vm.prank(payee);
        T.receiveWithAuthorization(payer, payee, 1e6, 0, block.timestamp + 1 hours, keccak256("n1"), sig);
        assertEq(T.balanceOf(payee), 1e6);
        assertTrue(T.authorizationState(payer, keccak256("n1")));
    }

    /// The bytes-signature overload accepts an ERC-1271 smart account as the payer.
    function test_receive_erc1271Payer() public {
        (address owner, uint256 pk) = makeAddrAndKey("owner");
        OwnerWallet wallet = new OwnerWallet(owner);
        address payee = makeAddr("payee");
        deal(address(T), address(wallet), 10e6);
        bytes memory sig = _receiveSig(pk, address(wallet), payee, 2e6, keccak256("n2"));

        vm.prank(payee);
        T.receiveWithAuthorization(address(wallet), payee, 2e6, 0, block.timestamp + 1 hours, keccak256("n2"), sig);
        assertEq(T.balanceOf(payee), 2e6);
    }

    /// cancelAuthorization is authenticated by the authorizer's signature, so anyone may submit it.
    function test_cancel_bySignature_anySender() public {
        (address payer, uint256 pk) = makeAddrAndKey("payer");
        address payee = makeAddr("payee");
        deal(address(T), payer, 10e6);
        bytes32 nonce = keccak256("n3");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, _digest(keccak256(abi.encode(CANCEL_TYPEHASH, payer, nonce))));

        vm.prank(makeAddr("relayer"));
        T.cancelAuthorization(payer, nonce, abi.encodePacked(r, s, v));
        assertTrue(T.authorizationState(payer, nonce));

        bytes memory sig = _receiveSig(pk, payer, payee, 1e6, nonce);
        vm.prank(payee);
        vm.expectRevert();
        T.receiveWithAuthorization(payer, payee, 1e6, 0, block.timestamp + 1 hours, nonce, sig);
    }

    /// A payer without enough balance makes the receive revert (the cheque "bounces").
    function test_receive_insufficientBalanceReverts() public {
        (address payer, uint256 pk) = makeAddrAndKey("payer");
        address payee = makeAddr("payee");
        deal(address(T), payer, 1e6);
        bytes memory sig = _receiveSig(pk, payer, payee, 5e6, keccak256("n4"));
        vm.prank(payee);
        vm.expectRevert();
        T.receiveWithAuthorization(payer, payee, 5e6, 0, block.timestamp + 1 hours, keccak256("n4"), sig);
    }
}
