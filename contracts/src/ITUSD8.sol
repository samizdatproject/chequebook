// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice The parts of tUSD8 (a USDC-style FiatToken v2.2) that Chequebook uses.
///         The `bytes signature` overloads accept 65-byte EOA signatures and ERC-1271 smart-account signatures.
interface ITUSD8 is IERC20 {
    function decimals() external view returns (uint8);
    function version() external view returns (string memory);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address authorizer, bytes32 nonce) external view returns (bool);

    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes memory signature
    ) external;

    function cancelAuthorization(address authorizer, bytes32 nonce, bytes memory signature) external;
}
