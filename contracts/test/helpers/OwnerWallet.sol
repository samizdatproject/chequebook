// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @dev A minimal smart-account wallet: a signature is valid if its single owner signed the hash.
contract OwnerWallet is IERC1271 {
    address public immutable owner;

    constructor(address o) {
        owner = o;
    }

    function isValidSignature(bytes32 h, bytes calldata sig) external view returns (bytes4) {
        return ECDSA.recover(h, sig) == owner ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
    }
}
