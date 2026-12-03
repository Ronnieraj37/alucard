// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {SharedPositions} from "../src/SharedPositions.sol";
import {RuleSetup} from "./utils/RuleSetup.sol";
import {console2} from "forge-std/console2.sol";

/// @notice What shared positions cost a swapper, and that the number of LPs behind a bucket does not change it. The
/// Chainlink check is on (its gas is part of a run).
/// forge-config: default.isolate = true
contract SharedGasTest is RuleSetup {
    function setUp() public override {
        tokenFeedDecimals = 5; // $1,000 a token
        super.setUp();
    }

    function _joinAs(address who, int24 lo, int24 hi, int24 low, int24 up, uint128 l) internal {
        vm.prank(who);
        shared.join(SharedPositions.JoinParams(poolKey, lo, hi, low, up, l, type(uint128).max, type(uint128).max));
    }

    function _many(uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            address who = vm.addr(5000 + i);
            _fund(who);
            _joinAs(who, -600, 600, -60, 600, uint128(50e18 / n));
        }
    }

    function _gas(bool z, uint256 amt) internal returns (uint256 g) {
        _swap(z, amt);
        g = vm.lastCallGas().gasTotalUsed;
    }

    function _run(uint256 n) internal returns (uint256 g) {
        _swap(true, 1e12);
        _many(n);
        _band(2000);
        g = _gas(true, 2e18);
        assertTrue(shared.bucketInfo(1).ran);
        console2.log(n, "LPs, one bucket withdrawn:", g);
    }

    function test_gas_theSameFor1And100And500LPs() public {
        uint256 snap = vm.snapshotState();
        _swap(true, 1e12);
        _band(2000);
        console2.log("plain swap of the same size:", _gas(true, 2e18));
        vm.revertToState(snap);
        uint256 one = _run(1);
        vm.revertToState(snap);
        uint256 hundred = _run(100);
        vm.revertToState(snap);
        uint256 many = _run(500);
        assertApproxEqAbs(one, hundred, 6_000);
        assertApproxEqAbs(many, hundred, 6_000);
    }

    function test_gas_idleSwaps() public {
        uint256 snap = vm.snapshotState();
        _swap(true, 1e12);
        console2.log("idle, nothing shared:", _gas(true, 1e15));
        vm.revertToState(snap);
        _many(20);
        _swap(true, 1e12);
        console2.log("idle, buckets waiting:", _gas(true, 1e15));
        console2.log("same tick, buckets waiting:", _gas(true, 1e6));
    }

    function test_gas_threeBuckets() public {
        _swap(true, 1e12);
        for (int24 i; i < 5; ++i) {
            _joinAs(alice, -600 - 60 * i, 600 + 60 * i, -60, 60, 10e18);
        }
        _band(2000);
        console2.log("three buckets withdrawn:", _gas(true, 3e18));
        console2.log("the two left over:", _gas(true, 1e10));
    }

    /// The most a run can cost: everything cold, both ticks cleared, neighbours in both lists.
    function test_gas_worstRunFitsMinRunGas() public {
        _swap(true, 1e12);
        _joinAs(alice, -900, 900, -60, 660, 2e18);
        _joinAs(alice, -600, 600, -60, 660, 2e18); // in the middle
        _joinAs(alice, -1200, 1200, -60, 660, 1e18);
        _band(2000);
        // swaps with every gas limit up to plenty: never a swap that runs a bucket and then fails for gas
        uint256 snap = vm.snapshotState();
        uint256 first;
        uint256 gap;
        bool ok;
        for (uint256 g = 120_000; g < 1_400_000; g += 5_000) {
            try swapRouter.swapExactTokensForTokens{gas: g}(
                5e18, 0, true, poolKey, "", address(this), type(uint256).max
            ) {
                if (first == 0) first = g;
                ok = true;
                for (uint256 id = 1; id < 4; ++id) {
                    assertTrue(shared.bucketInfo(id).ran, "skipped");
                }
            } catch {
                if (ok) ++gap;
            }
            vm.revertToState(snap);
        }
        console2.log("a swap works from", first, "gas; limits above that failing:", gap);
        assertEq(gap, 0, "more gas must never make a swap fail");
    }

    /// Off the band with a leftover: every swap asks Chainlink once.
    function test_gas_aLeftoverDuringAPush() public {
        _joinAs(alice, -600, 600, -60, 660, 20e18);
        _band(100);
        _swap(true, 3e18);
        _swap(true, 1e10);
        console2.log("swap with a leftover it may not run:", _gas(true, 1e10));
    }
}
