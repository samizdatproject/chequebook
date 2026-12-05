// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {Chequebook} from "../src/Chequebook.sol";
import {ITUSD8} from "../src/ITUSD8.sol";

/// @notice Deploys Chequebook against the real tUSD8 (Aevum testnet 44005, or `make fork` 440050).
///         Chequebook has no owner and no settings, so the deployer gets no special rights.
///
///   make deploy-fork
///   make deploy-aevum ACCOUNT=<keystore name>
contract Deploy is Script {
    address constant AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    function run() external returns (Chequebook book) {
        require(AEVUM_TUSD8.code.length > 0, "tUSD8 not found. Use Aevum testnet (44005) or `make fork`.");
        vm.startBroadcast();
        book = new Chequebook(ITUSD8(AEVUM_TUSD8));
        vm.stopBroadcast();
        console.log("chainId   ", block.chainid);
        console.log("block     ", block.number);
        console.log("Chequebook", address(book));
    }
}
