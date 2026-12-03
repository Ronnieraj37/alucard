// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {IUniswapV4Router04} from "hookmate/interfaces/router/IUniswapV4Router04.sol";

import {RuleHook} from "../../src/RuleHook.sol";
import {CreatePools, IFeed} from "./03_CreatePools.s.sol";
import {Net} from "./Net.sol";

/// @notice Once, for pools made before 03 gave WETH/WBTC a full-range position: it only had +-2%, the market left that
/// band, and the pool was empty at an extreme price. Sells $1M back into the band and adds $1M per side, full range.
contract WidenWethWbtc is CreatePools {
    using StateLibrary for IPoolManager;

    function run() external override {
        string memory core = vm.readFile(Net.file(block.chainid, "./deployments", "core"));
        string memory toks = vm.readFile(Net.file(block.chainid, "./deployments", "tokens"));
        Net.Feeds memory f = Net.feeds(block.chainid);
        poolManager = IPoolManager(vm.parseJsonAddress(core, ".poolManager"));
        posm = IPositionManager(vm.parseJsonAddress(core, ".positionManager"));
        hook = RuleHook(vm.parseJsonAddress(core, ".ruleHook"));
        Tok memory t0 = Tok(vm.parseJsonAddress(toks, ".WETH"), 18, _feed(f.eth));
        Tok memory t1 = Tok(vm.parseJsonAddress(toks, ".WBTC"), 8, _feed(f.btc));
        if (t1.addr < t0.addr) (t0, t1) = (t1, t0);
        PoolKey memory key = PoolKey(Currency.wrap(t0.addr), Currency.wrap(t1.addr), 500, 10, IHooks(address(hook)));
        (, int24 tick,,) = poolManager.getSlot0(key.toId());

        vm.startBroadcast();
        me = msg.sender;
        if (poolManager.getLiquidity(key.toId()) == 0) {
            bool sell0 = tick > 0;
            Tok memory tin = sell0 ? t0 : t1;
            uint256 amount = 1_000_000 * 1e8 * 10 ** tin.decimals / tin.usd;
            address router = vm.parseJsonAddress(core, ".swapRouter");
            IERC20(tin.addr).approve(router, type(uint256).max);
            IUniswapV4Router04(payable(router))
                .swapExactTokensForTokens(amount, 0, sell0, key, "", me, block.timestamp + 1 days);
        }
        (uint160 sqrtP,,,) = poolManager.getSlot0(key.toId());
        _add(key, t0, t1, sqrtP, _range(0, 0, 10), 1_000_000);
        vm.stopBroadcast();
    }
}
