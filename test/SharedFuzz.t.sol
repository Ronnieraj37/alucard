// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";

import {RuleSetup} from "./utils/RuleSetup.sol";
import {SharedPositions} from "../src/SharedPositions.sol";

/// @notice Random joins, leaves, swaps, runs and claims, next to a model of what every LP would have with a position of
/// their own: the principal at the price of the run (or of leaving) and the PoolManager's own fee growth. The shared
/// position must pay the same to a few wei, never more than it holds, and run exactly when a level is crossed.
contract SharedFuzzTest is RuleSetup {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint256 constant LPS = 5;
    uint256 constant Q128 = 1 << 128;
    address[LPS] lp;

    struct Solo {
        uint128 liquidity;
        uint256 fg0; // fee growth inside at the last change
        uint256 fg1;
        uint256 fees0;
        uint256 fees1;
        uint256 joins;
    }

    mapping(uint256 id => mapping(address => Solo)) solo;
    mapping(uint256 id => uint160) ranAt;
    mapping(uint256 id => uint128) ranLiquidity;
    uint256 known; // highest bucket id seen
    uint256 changes;
    uint256 runs;
    uint256 claims;

    function setUp() public override {
        tokenFeedDecimals = 5; // $1,000 a token
        super.setUp();
        for (uint256 i; i < LPS; ++i) {
            lp[i] = vm.addr(1000 + i);
            _fund(lp[i]);
        }
    }

    function _sqrt() internal view returns (uint160 p) {
        (p,,,) = poolManager.getSlot0(poolId);
    }

    function _fg(uint256 id) internal view returns (uint256 f0, uint256 f1) {
        SharedPositions.Bucket memory b = shared.bucketInfo(id);
        (, f0, f1) = poolManager.getPositionInfo(poolId, address(shared), b.tickLower, b.tickUpper, bytes32(id));
    }

    function _accrue(uint256 id, address who) internal {
        Solo storage s = solo[id][who];
        (uint256 f0, uint256 f1) = _fg(id);
        unchecked {
            s.fees0 += FullMath.mulDiv(f0 - s.fg0, s.liquidity, Q128);
            s.fees1 += FullMath.mulDiv(f1 - s.fg1, s.liquidity, Q128);
        }
        (s.fg0, s.fg1) = (f0, f1);
    }

    function _principal(uint256 id, uint160 p, uint128 l) internal view returns (uint256, uint256) {
        SharedPositions.Bucket memory b = shared.bucketInfo(id);
        uint160 a = TickMath.getSqrtPriceAtTick(b.tickLower);
        uint160 z = TickMath.getSqrtPriceAtTick(b.tickUpper);
        uint160 m = p < a ? a : p > z ? z : p;
        return (SqrtPriceMath.getAmount0Delta(m, z, l, false), SqrtPriceMath.getAmount1Delta(a, m, l, false));
    }

    /// After every step: a bucket ran only if its level is crossed now, and one left waiting is remembered.
    function _check() internal {
        int24 t = _tick();
        for (uint256 id = 1; id <= known; ++id) {
            SharedPositions.Bucket memory b = shared.bucketInfo(id);
            bool out = t < b.lowerLevel || t >= b.upperLevel;
            if (b.ran && ranAt[id] == 0) {
                assertTrue(out, "ran inside its levels");
                ranAt[id] = _sqrt();
                ranLiquidity[id] = b.liquidity;
                ++runs;
            }
            if (!b.ran && b.listed && out) {
                (,, int24 upFrom, bool downLeft, bool upLeft) = shared.poolState(1);
                (, int24 downFrom,,,) = shared.poolState(1);
                if (t < b.lowerLevel) assertTrue(downLeft && b.lowerLevel <= downFrom, "forgotten below");
                else assertTrue(upLeft && b.upperLevel > upFrom, "forgotten above");
            }
            if (!b.ran) {
                (uint128 l,,) =
                    poolManager.getPositionInfo(poolId, address(shared), b.tickLower, b.tickUpper, bytes32(id));
                assertEq(l, b.liquidity);
                uint256 sum;
                for (uint256 i; i < LPS; ++i) {
                    sum += solo[id][lp[i]].liquidity;
                }
                assertEq(sum, l);
            }
        }
        (,,,,,, bool flag) = hook.backlog(poolId);
        (uint32 listed,,,,) = shared.poolState(1);
        assertEq(flag, listed != 0, "flag");
    }

    function _pay(uint256 id, address who, uint160 p, uint256 got0, uint256 got1) internal {
        Solo memory s = solo[id][who];
        (uint256 a0, uint256 a1) = _principal(id, p, s.liquidity);
        uint256 tol = 4 + 4 * (changes + s.joins);
        assertApproxEqAbs(got0, a0 + s.fees0, tol, "pays like a position of their own (0)");
        assertApproxEqAbs(got1, a1 + s.fees1, tol, "pays like a position of their own (1)");
        assertLe(got0, a0 + s.fees0 + tol);
        delete solo[id][who];
        ++claims;
    }

    function testFuzz_likeAPositionOfTheirOwn(uint256 seed) public {
        _life(seed, 50);
    }

    /// Band on: the pushed part of the life runs nothing, and everything still adds up.
    function testFuzz_likeAPositionOfTheirOwnWithABand(uint256 seed) public {
        _band(uint24(60 + seed % 600));
        _life(seed, 50);
    }

    function _life(uint256 seed, uint256 steps) internal {
        for (uint256 i; i < steps; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            address who = lp[(r >> 8) % LPS];
            uint256 op = r % 100;
            if (op < 35) {
                _joinRandom(who, r >> 16);
            } else if (op < 75) {
                uint256 amt = ((r >> 16) % 4 == 0 ? 6e18 : 2e18) * (1 + (r >> 32) % 100) / 100;
                _swap((r >> 24) % 2 == 0, amt); // must never revert
            } else if (op < 85 && known != 0) {
                uint256 id = 1 + (r >> 16) % known;
                Solo memory s = solo[id][who];
                if (s.liquidity != 0) _out(id, who);
            } else if (op < 92 && known != 0) {
                uint256 id = 1 + (r >> 16) % known;
                if (shared.canRun(id)) shared.run(id);
            } else if (known != 0) {
                try shared.refresh(1 + (r >> 16) % known) {} catch {}
                if ((r >> 64) % 2 == 0) _market();
            }
            _check();
        }
        // the end: both ways, with the market in agreement; every listed bucket must be run by swaps alone
        _band(0);
        for (uint256 i; i < 3; ++i) {
            _swap(true, 30e18);
            _drain();
            _check();
            _swap(false, 70e18);
            _drain();
            _check();
            _swap(true, 40e18);
        }
        for (uint256 id = 1; id <= known; ++id) {
            SharedPositions.Bucket memory b = shared.bucketInfo(id);
            if (b.listed) assertTrue(b.lowerLevel < -6000 || b.upperLevel > 6000, "a listed bucket never ran");
        }
        for (uint256 id = 1; id <= known; ++id) {
            for (uint256 i; i < LPS; ++i) {
                if (solo[id][lp[i]].liquidity != 0) _out(id, lp[i]);
            }
        }
        assertLe(poolManager.balanceOf(address(shared), currency0.toId()), 20 * (changes + 10));
        assertLe(poolManager.balanceOf(address(shared), currency1.toId()), 20 * (changes + 10));
        assertEq(_bal(currency0, address(shared)), 0);
        assertEq(_bal(currency1, address(shared)), 0);
    }

    function _drain() internal {
        for (uint256 i; i < 20; ++i) {
            _swap(i % 2 == 0, 1e10);
        }
    }

    function _joinRandom(address who, uint256 r) internal {
        int24 lo = -60 * int24(int256(1 + r % 8));
        int24 hi = 60 * int24(int256(1 + (r >> 8) % 8));
        int24 low = (r >> 16) % 4 == 0 ? type(int24).min : -60 * int24(int256((r >> 24) % 10));
        int24 up = (r >> 32) % 4 == 0 ? type(int24).max : 60 * int24(int256(1 + (r >> 40) % 10));
        uint128 l = uint128((r >> 48) % 5 == 0 ? 1 + (r >> 56) % 1e15 : 1e16 + (r >> 56) % 5e18);
        vm.prank(who);
        try shared.join(
            SharedPositions.JoinParams(poolKey, lo, hi, low, up, l, type(uint128).max, type(uint128).max)
        ) returns (
            uint256 id
        ) {
            if (id > known) known = id;
            _accrue(id, who);
            solo[id][who].liquidity += l;
            ++solo[id][who].joins;
            ++changes;
        } catch (bytes memory e) {
            bytes4 sel = bytes4(e);
            assertTrue(
                sel == SharedPositions.AlreadyCrossed.selector || sel == SharedPositions.BadLevels.selector
                    || sel == bytes4(keccak256("PriceMoved()")),
                "an odd join failure"
            );
        }
    }

    function _out(uint256 id, address who) internal {
        SharedPositions.Bucket memory b = shared.bucketInfo(id);
        uint256 b0 = _bal(currency0, who);
        uint256 b1 = _bal(currency1, who);
        vm.prank(who);
        if (b.ran) shared.claim(id, who);
        else shared.leave(id, who);
        if (!b.ran) ++changes;
        uint160 p = b.ran ? ranAt[id] : _sqrt();
        _accrue(id, who);
        _pay(id, who, p, _bal(currency0, who) - b0, _bal(currency1, who) - b1);
    }

    /// Nothing ever runs here: only joins, joins again and leaves while fees come in. Everyone can always leave, so the
    /// fees kept as claims cover what is owed to the wei.
    function testFuzz_everyoneCanAlwaysLeave(uint256 seed) public {
        for (uint256 i; i < 60; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            address who = lp[(r >> 8) % LPS];
            if (r % 3 == 0) {
                vm.prank(who);
                shared.join(
                    SharedPositions.JoinParams(
                        poolKey,
                        -600,
                        600,
                        -887160,
                        type(int24).max,
                        uint128(1 + (r >> 16) % 1e19),
                        type(uint128).max,
                        type(uint128).max
                    )
                );
                solo[1][who].liquidity = 1;
            } else if (r % 3 == 1) {
                _swap((r >> 16) % 2 == 0, 1e9 + (r >> 24) % 1e17);
            } else if (solo[1][who].liquidity != 0 && r % 5 == 0) {
                _leaveAll(who);
            }
        }
        for (uint256 i; i < LPS; ++i) {
            _leaveAll(lp[i]);
        }
    }

    function _leaveAll(address who) internal {
        solo[1][who].liquidity = 0;
        uint256[] memory ids = shared.bucketsOf(who);
        for (uint256 j; j < ids.length; ++j) {
            (uint128 l,,) = shared.shares(ids[j], who);
            if (l == 0) continue;
            vm.prank(who);
            shared.leave(ids[j], who);
        }
    }

    uint256[] queueLow; // the model: buckets waiting at level -60, and at 60, in the order they came
    uint256[] queueUp;

    function _drop(uint256[] storage q, uint256 id) internal {
        uint256 n = q.length;
        for (uint256 i; i < n; ++i) {
            if (q[i] != id) continue;
            for (uint256 j = i + 1; j < n; ++j) {
                q[j - 1] = q[j];
            }
            q.pop();
            return;
        }
    }

    /// Every link of both lists of a level pair, after every step: the order is the order of arrival, the first bucket
    /// points back at the last.
    function _checkQueue(uint256[] storage q, bool upper) internal view {
        uint256 n = q.length;
        for (uint256 i; i < n; ++i) {
            SharedPositions.Bucket memory b = shared.bucketInfo(q[i]);
            assertTrue(b.listed);
            assertEq(upper ? b.upPrev : b.lowPrev, q[i == 0 ? n - 1 : i - 1], "prev");
            assertEq(upper ? b.upNext : b.lowNext, i + 1 == n ? 0 : q[i + 1], "next");
        }
    }

    function testFuzz_firstComeFirstRun(uint256 seed) public {
        address who = lp[0];
        _fund(who);
        uint256 made;
        for (uint256 i; i < 40; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            bool low = (r >> 8) % 3 != 0;
            bool up = !low || (r >> 16) % 2 == 0;
            if (r % 10 < 5 || queueLow.length + queueUp.length == 0) {
                ++made;
                vm.prank(who);
                uint256 id = shared.join(
                    SharedPositions.JoinParams(
                        poolKey,
                        -600 - 60 * int24(int256(made)),
                        600,
                        low ? int24(-60) : type(int24).min,
                        up ? int24(60) : type(int24).max,
                        2e18,
                        type(uint128).max,
                        type(uint128).max
                    )
                );
                if (low) queueLow.push(id);
                if (up) queueUp.push(id);
            } else if (r % 10 < 8) {
                uint256[] storage q = (low && queueLow.length != 0) || queueUp.length == 0 ? queueLow : queueUp;
                uint256 id = q[(r >> 24) % q.length];
                vm.prank(who);
                shared.leave(id, who);
                _drop(queueLow, id);
                _drop(queueUp, id);
            } else {
                _cross(low);
            }
            _checkQueue(queueLow, false);
            _checkQueue(queueUp, true);
        }
        while (queueLow.length != 0) _cross(true);
        while (queueUp.length != 0) _cross(false);
        (uint32 listed,,,,) = shared.poolState(1);
        assertEq(listed, 0);
    }

    /// Cross one level and come back inside: the first three waiting there have run, in order.
    function _cross(bool down) internal {
        uint256[] storage q = down ? queueLow : queueUp;
        uint256[3] memory first;
        uint256 n = q.length < 3 ? q.length : 3;
        for (uint256 i; i < n; ++i) {
            first[i] = q[i];
        }
        uint256 rest = q.length - n;
        while (down ? _tick() >= -60 : _tick() < 60) _swap(down, 3e18);
        for (uint256 i; i < n; ++i) {
            assertTrue(shared.bucketInfo(first[i]).ran, "not in order");
            _drop(queueLow, first[i]);
            _drop(queueUp, first[i]);
        }
        // the leftovers: three a swap, in order too
        while (rest != 0) {
            n = q.length < 3 ? q.length : 3;
            for (uint256 i; i < n; ++i) {
                first[i] = q[i];
            }
            _swap(down, 1e10);
            for (uint256 i; i < n; ++i) {
                assertTrue(shared.bucketInfo(first[i]).ran, "leftover not in order");
                _drop(queueLow, first[i]);
                _drop(queueUp, first[i]);
            }
            rest -= n;
        }
        _back(!down);
        _checkQueue(queueLow, false);
        _checkQueue(queueUp, true);
    }

    /// Back to the middle without reaching the other level.
    function _back(bool down) internal {
        uint256 amount = 1e18;
        while (down ? _tick() >= 30 : _tick() < -30) {
            uint256 snap = vm.snapshotState();
            _swap(down, amount);
            if (down ? _tick() < -40 : _tick() > 40) {
                vm.revertToState(snap);
                amount /= 2;
            }
        }
    }
}
