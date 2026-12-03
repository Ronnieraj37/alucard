// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {EasyPosm} from "./utils/libraries/EasyPosm.sol";
import {RuleSetup} from "./utils/RuleSetup.sol";
import {RuleHook} from "../src/RuleHook.sol";
import {Rules} from "../src/Rules.sol";
import {SharedPositions} from "../src/SharedPositions.sol";

/// @dev A router that pays before it swaps (sync, transfer, swap, settle).
contract PayFirstRouter is IUnlockCallback {
    IPoolManager pm;

    constructor(IPoolManager p) {
        pm = p;
    }

    function swap(PoolKey memory k, uint256 amt) external {
        pm.unlock(abi.encode(k, amt));
    }

    function unlockCallback(bytes calldata d) external returns (bytes memory) {
        (PoolKey memory k, uint256 amt) = abi.decode(d, (PoolKey, uint256));
        pm.sync(k.currency0);
        MockERC20(Currency.unwrap(k.currency0)).transfer(address(pm), amt);
        BalanceDelta b = pm.swap(k, SwapParams(true, -int256(amt), TickMath.MIN_SQRT_PRICE + 1), "");
        pm.settle();
        pm.take(k.currency1, address(this), uint128(b.amount1()));
        return "";
    }
}

/// @dev An LP paid in ETH that swaps across the level, or calls back in, while it is being paid.
contract ReentrantLP {
    IPoolManager pm;
    SharedPositions shared;
    PoolKey key;
    uint256 public bucket;
    uint8 public mode; // 1 swap in the open unlock, 2 leave again, 3 claim again, 4 refuse
    bool public tried;
    bool public failed;

    constructor(IPoolManager p, SharedPositions s) {
        (pm, shared) = (p, s);
    }

    function join(SharedPositions.JoinParams calldata p) external payable {
        MockERC20(Currency.unwrap(p.key.currency1)).approve(address(shared), type(uint256).max);
        key = p.key;
        bucket = shared.join{value: msg.value}(p);
    }

    function set(uint8 m) external {
        mode = m;
        tried = false;
    }

    function leave() external {
        shared.leave(bucket, address(this));
    }

    function claim(address to) external {
        shared.claim(bucket, to);
    }

    receive() external payable {
        if (mode == 0 || tried) return;
        tried = true;
        if (mode == 4) revert("no");
        if (mode == 1) {
            // the PoolManager is unlocked: push the price across everyone's level in the middle of the payout
            BalanceDelta d = pm.swap(key, SwapParams(true, -2e18, TickMath.MIN_SQRT_PRICE + 1), "");
            pm.settle{value: 2e18}();
            pm.take(key.currency1, address(this), uint128(d.amount1()));
        } else {
            (bool ok,) = address(shared)
                .call(
                    mode == 2
                        ? abi.encodeCall(shared.leave, (bucket, address(this)))
                        : abi.encodeCall(shared.claim, (bucket, address(this)))
                );
            failed = !ok;
        }
    }
}

/// @notice Shared positions: what they promise an LP, and the ways someone could try to break them.
contract SharedPositionsTest is RuleSetup {
    using EasyPosm for IPositionManager;
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    function setUp() public override {
        tokenFeedDecimals = 5; // $1,000 a token
        super.setUp();
    }

    int24 constant NO_LOWER = type(int24).min;
    int24 constant NO_UPPER = type(int24).max;

    receive() external payable {}

    // ---------------------------------------------------------------- helpers

    function _jp(int24 lo, int24 hi, int24 low, int24 up, uint128 liq)
        internal
        view
        returns (SharedPositions.JoinParams memory p)
    {
        p = SharedPositions.JoinParams(poolKey, lo, hi, low, up, liq, type(uint128).max, type(uint128).max);
    }

    function _join(address who, int24 lo, int24 hi, int24 low, int24 up, uint128 liq) internal returns (uint256 id) {
        vm.prank(who);
        id = shared.join(_jp(lo, hi, low, up, liq));
    }

    /// Range [-600, 600], out when the price leaves it.
    function _edge(address who, uint128 liq) internal returns (uint256) {
        return _join(who, -600, 600, -600, 600, liq);
    }

    function _ran(uint256 id) internal view returns (bool) {
        return shared.bucketInfo(id).ran;
    }

    function _down() internal {
        while (_tick() >= -600) _swap(true, 2e18);
    }

    function _up() internal {
        while (_tick() < 600) _swap(false, 2e18);
    }

    function _claim(address who, uint256 id) internal returns (uint256 a0, uint256 a1) {
        uint256 b0 = _bal(currency0, who);
        uint256 b1 = _bal(currency1, who);
        vm.prank(who);
        (a0, a1) = shared.claim(id, who);
        assertEq(_bal(currency0, who) - b0, a0);
        assertEq(_bal(currency1, who) - b1, a1);
    }

    function _count(uint256[6] memory id) internal view returns (uint256 n) {
        for (uint256 i; i < 6; ++i) {
            if (_ran(id[i])) ++n;
        }
    }

    function _firstWaiting(uint256[6] memory id) internal view returns (uint256) {
        for (uint256 i; i < 6; ++i) {
            if (!_ran(id[i])) return id[i];
        }
        revert("none");
    }

    function _books(uint256 maxDust) internal view {
        uint256 h0 = poolManager.balanceOf(address(shared), currency0.toId());
        uint256 h1 = poolManager.balanceOf(address(shared), currency1.toId());
        assertLe(h0, maxDust);
        assertLe(h1, maxDust);
        assertEq(_bal(currency0, address(shared)), 0);
        assertEq(_bal(currency1, address(shared)), 0);
    }

    // ---------------------------------------------------------------- what it promises

    /// One swap leaves the range: the whole bucket is out in it, and each LP claims by size.
    function test_oneSwapWithdrawsEveryone() public {
        uint256 a = _edge(alice, 9e18);
        uint256 b = _edge(bob, 3e18);
        assertEq(a, b);
        _swap(true, 8e18);
        assertTrue(_ran(a));
        (uint256 a0, uint256 a1) = _claim(alice, a);
        (uint256 b0, uint256 b1) = _claim(bob, a);
        assertApproxEqAbs(a0, b0 * 3, 3);
        assertApproxEqAbs(a1, b1 * 3, 3);
        assertGt(a0, 0);
        _books(4);
    }

    function test_takeProfitAtTheTop() public {
        uint256 a = _edge(alice, 9e18);
        _swap(false, 8e18);
        assertTrue(_ran(a));
        (uint256 a0, uint256 a1) = _claim(alice, a);
        assertEq(a0, 0); // above the range: all token1
        assertGt(a1, 0.5e18);
    }

    /// The point of the hook: after the price has come back, the bucket is still out (a plain position would be in).
    function test_theExitSurvivesThePriceComingBack() public {
        uint256 a = _edge(alice, 9e18);
        _down();
        _up();
        assertTrue(_ran(a));
        (uint256 a0, uint256 a1) = _claim(alice, a);
        assertGt(a0, 0.5e18); // all token0, what it was when it left
        assertLt(a1, a0 / 50); // (fees)
    }

    function test_levelInsideTheRange() public {
        uint256 a = _join(alice, -600, 600, -120, 180, 9e18);
        _swap(true, 0.4e18); // not there yet
        assertGe(_tick(), -120);
        assertFalse(_ran(a));
        _swap(true, 1e18);
        assertLt(_tick(), -120);
        assertTrue(_ran(a));
        (uint256 a0, uint256 a1) = _claim(alice, a);
        assertTrue(a0 > 0 && a1 > 0);
    }

    /// A lower level fires below it, an upper one at it: the same as the vault's conditions.
    function test_exactLevels() public {
        uint256 a = _join(alice, -600, 600, -60, NO_UPPER, 9e18);
        uint256 b = _join(alice, -600, 600, NO_LOWER, 60, 9e18);
        _limitSwap(true, TickMath.getSqrtPriceAtTick(-60));
        assertEq(_tick(), -60);
        assertFalse(_ran(a));
        _limitSwap(true, TickMath.getSqrtPriceAtTick(-60) - 1);
        assertEq(_tick(), -61);
        assertTrue(_ran(a));
        _limitSwap(false, TickMath.getSqrtPriceAtTick(60) - 1);
        assertEq(_tick(), 59);
        assertFalse(_ran(b));
        _limitSwap(false, TickMath.getSqrtPriceAtTick(60));
        assertTrue(_ran(b));
    }

    /// Swap until the price is exactly `limit` (this contract is the router).
    function _limitSwap(bool z, uint160 limit) internal {
        poolManager.unlock(abi.encode(z, limit));
    }

    function unlockCallback(bytes calldata d) external returns (bytes memory) {
        (bool z, uint160 limit) = abi.decode(d, (bool, uint160));
        BalanceDelta b = poolManager.swap(poolKey, SwapParams(z, -100e18, limit), "");
        (Currency i, Currency o) = z ? (currency0, currency1) : (currency1, currency0);
        (int128 ai, int128 ao) = z ? (b.amount0(), b.amount1()) : (b.amount1(), b.amount0());
        poolManager.sync(i);
        MockERC20(Currency.unwrap(i)).transfer(address(poolManager), uint128(-ai));
        poolManager.settle();
        poolManager.take(o, address(this), uint128(ao));
        return "";
    }

    function test_leaveBeforeTheRunGivesEverythingBack() public {
        uint256 b0 = _bal(currency0, alice);
        uint256 b1 = _bal(currency1, alice);
        uint256 a = _edge(alice, 9e18);
        _edge(bob, 5e18);
        vm.prank(alice);
        shared.leave(a, alice);
        assertApproxEqAbs(_bal(currency0, alice), b0, 2);
        assertApproxEqAbs(_bal(currency1, alice), b1, 2);
        _down();
        assertTrue(_ran(a));
        _claim(bob, a);
        _books(4);
        vm.prank(alice);
        vm.expectRevert(SharedPositions.NothingHere.selector);
        shared.claim(a, alice);
    }

    function test_afterARunTheStrategyStartsANewBucket() public {
        uint256 a = _edge(alice, 9e18);
        _down();
        while (_tick() < 0) _swap(false, 1e18);
        uint256 b = _edge(bob, 9e18);
        assertTrue(b != a);
        vm.prank(bob);
        vm.expectRevert(SharedPositions.NothingHere.selector);
        shared.claim(a, bob);
        _up();
        assertTrue(_ran(b));
        _claim(alice, a);
        _claim(bob, b);
        _books(6);
    }

    /// Fees earned before someone joins are not theirs.
    function test_aLateJoinerGetsNoEarlierFees() public {
        uint256 a = _edge(alice, 9e18);
        for (uint256 i; i < 6; ++i) {
            _swap(true, 1e18);
            _swap(false, 1e18);
        }
        _edge(bob, 9e18);
        _swap(true, 12e18);
        assertTrue(_ran(a));
        (uint256 a0, uint256 a1) = _claim(alice, a);
        (uint256 b0, uint256 b1) = _claim(bob, a);
        assertGt(a0, b0);
        assertGt(a1, b1);
        _books(4);
    }

    function test_joiningTwiceKeepsWhatWasEarned() public {
        uint256 a = _edge(alice, 9e18);
        _edge(bob, 18e18);
        for (uint256 i; i < 6; ++i) {
            _swap(true, 1e18);
            _swap(false, 1e18);
        }
        _edge(alice, 9e18); // same size as bob from here, half of his before
        _swap(true, 14e18);
        assertTrue(_ran(a));
        (uint256 a0,) = _claim(alice, a);
        (uint256 b0,) = _claim(bob, a);
        assertGt(b0, a0);
        _books(4);
    }

    // ---------------------------------------------------------------- several buckets

    /// Three per swap; the next swaps and `run` finish the rest, whichever way they go.
    function test_theCapAndTheLeftovers() public {
        uint256[6] memory id;
        for (uint256 i; i < 6; ++i) {
            id[i] = _join(alice, -600 - 60 * int24(int256(i)), 600, -60, 600, 2e18);
        }
        _swap(true, 3e18);
        assertEq(_count(id), 3);
        vm.prank(keeper);
        shared.run(_firstWaiting(id));
        assertEq(_count(id), 4);
        _swap(false, 1e12);
        assertEq(_count(id), 6);
        (uint32 listed,,, bool dl, bool ul) = shared.poolState(1);
        assertTrue(listed == 0 && !dl && !ul);
        for (uint256 i; i < 6; ++i) {
            _claim(alice, id[i]);
        }
        _books(20);
    }

    /// Leftovers whose price came back do not run; they do at the next crossing.
    function test_leftoversWaitIfThePriceComesBack() public {
        uint256[6] memory id;
        for (uint256 i; i < 6; ++i) {
            id[i] = _join(alice, -600 - 60 * int24(int256(i)), 600, -60, 600, 2e18);
        }
        _swap(true, 3e18);
        while (_tick() < -30) _limitSwap(false, TickMath.getSqrtPriceAtTick(-30));
        _swap(true, 1e12);
        _swap(false, 1e12);
        assertEq(_count(id), 3);
        _swap(true, 3e18);
        assertEq(_count(id), 6);
    }

    /// Limit orders and shared positions share one cap, so a swap's extra cost stays bounded.
    function test_theCapIsSharedWithLimitOrders() public {
        vm.startPrank(alice);
        hook.placeLimit(poolKey, 60, true, 1e18);
        hook.placeLimit(poolKey, 120, true, 1e18);
        vm.stopPrank();
        uint256 a = _join(alice, -600, 600, NO_LOWER, 180, 2e18);
        uint256 b = _join(alice, -660, 600, NO_LOWER, 180, 2e18);
        _swap(false, 4e18);
        assertTrue(_ran(a) != _ran(b)); // 2 limit buckets + 1 shared
        _swap(false, 1e12);
        assertTrue(_ran(a) && _ran(b));
    }

    function test_nearestLevelFirst() public {
        uint256 far1 = _join(alice, -600, 600, -180, 600, 2e18);
        uint256 far2 = _join(alice, -660, 600, -180, 600, 2e18);
        uint256 n1 = _join(alice, -720, 600, -60, 600, 2e18);
        uint256 n2 = _join(alice, -780, 600, -60, 600, 2e18);
        _swap(true, 4e18);
        assertTrue(_ran(n1) && _ran(n2));
        assertTrue(_ran(far1) != _ran(far2));
    }

    // ---------------------------------------------------------------- attacks

    /// A price pushed away from Chainlink runs nothing; once the market agrees, it does.
    function test_aPushRunsNothing() public {
        uint256 a = _join(alice, -600, 600, -120, 600, 9e18);
        _band(200);
        _swap(true, 5e18);
        assertLt(_tick(), -200);
        assertFalse(_ran(a));
        vm.expectRevert(Rules.PriceMoved.selector);
        shared.run(a);
        assertFalse(shared.canRun(a));
        _market();
        _swap(true, 1e12); // the leftover is remembered
        assertTrue(_ran(a));
    }

    /// Chainlink down: swaps go on, nothing runs, and everyone can still leave.
    function test_noChainlinkPrice() public {
        uint256 a = _join(alice, -600, 600, -120, 600, 9e18);
        _band(2000);
        feed0.setAnswer(0);
        _swap(true, 3e18);
        assertFalse(_ran(a));
        vm.prank(alice);
        shared.leave(a, alice);
        _books(4);
    }

    /// Found on Sepolia (2026-12-03): where writing state costs far more than here (EIP-8037), running out of gas in a run
    /// leaves plenty for the rest of the swap. Out of gas = no error data: the swap fails, however much gas is left.
    function test_sepolia_aRunThatRanOutOfGasFailsTheSwap() public {
        uint256 a = _edge(alice, 9e18);
        bytes memory code = address(shared).code;
        vm.etch(address(shared), hex"5f5ffd"); // reverts with no data, at once
        vm.expectRevert();
        swapRouter.swapExactTokensForTokens(9e18, 0, true, poolKey, "", address(this), type(uint256).max);
        assertEq(_tick(), 0);
        vm.etch(address(shared), hex"60045ffd"); // reverts with an error of its own: the swap goes on
        _swap(true, 9e18);
        assertLt(_tick(), -600);
        vm.etch(address(shared), code);
        assertFalse(_ran(a));
        shared.run(a); // and the bucket can still be run
        assertTrue(_ran(a));
    }

    /// Too little gas for the run: the swap fails, instead of skipping it.
    function test_littleGasCannotSkipARun() public {
        uint256 a = _edge(alice, 9e18);
        vm.expectRevert();
        swapRouter.swapExactTokensForTokens{gas: 260_000}(9e18, 0, true, poolKey, "", address(this), type(uint256).max);
        assertFalse(_ran(a));
        assertEq(_tick(), 0);
    }

    function hookListed() internal view returns (uint32 listed) {
        (listed,,,,) = shared.poolState(1);
    }

    /// Any gas limit: the swap either fails as a whole or runs everything it crossed.
    function testFuzz_anyGasLimit(uint32 gas) public {
        uint256 a = _edge(alice, 9e18);
        _join(alice, -660, 600, -600, 600, 5e18);
        uint256 g = bound(gas, 80_000, 1_500_000);
        try swapRouter.swapExactTokensForTokens{gas: g}(9e18, 0, true, poolKey, "", address(this), type(uint256).max) {
            assertLt(_tick(), -600);
            assertTrue(_ran(a), "skipped");
            assertEq(hookListed(), 0, "skipped one");
        } catch {
            assertGe(_tick(), -600);
        }
        _down();
        _swap(true, 1e12);
        assertTrue(_ran(a));
        _claim(alice, a);
    }

    /// Hundreds of dust buckets at one level do not change what a swap costs.
    function test_dustSpamCostsSwapsNothing() public {
        _edge(alice, 9e18); // so the pool has something listed
        _swap(true, 1e15);
        _swap(true, 1e15);
        uint256 before = vm.lastCallGas().gasTotalUsed;
        for (uint256 i; i < 200; ++i) {
            _join(bob, -600, 660 + 60 * int24(int256(i)), -60, NO_UPPER, 1e12);
        }
        _swap(true, 1e15);
        assertApproxEqAbs(vm.lastCallGas().gasTotalUsed, before, 500);
    }

    function test_aBucketThatShrinksToDustIsUnlisted() public {
        uint256 a = _edge(alice, 9e18);
        _edge(bob, 0.01e18);
        assertTrue(shared.bucketInfo(a).listed);
        vm.prank(alice);
        shared.leave(a, alice);
        assertFalse(shared.bucketInfo(a).listed);
        (,,,,,, bool flag) = hook.backlog(poolId);
        assertFalse(flag);
    }

    /// The tokens went up: a bucket too small at its join can be listed now, by anyone.
    function test_refresh() public {
        uint256 a = _edge(alice, 1e18); // about $60
        shared.refresh(a);
        assertFalse(shared.bucketInfo(a).listed);
        feed0.setAnswer(2e8);
        feed1.setAnswer(2e8);
        shared.refresh(a);
        assertTrue(shared.bucketInfo(a).listed);
        _down();
        assertTrue(_ran(a));
    }

    function test_listedFrom100Dollars() public {
        // value = liquidity * (1 - 1.0001^-300) * 2 * $1,000
        assertFalse(shared.bucketInfo(_edge(alice, 1.68e18)).listed); // $100 needs 1.692e18
        assertTrue(shared.bucketInfo(_edge(alice, 0.02e18)).listed);
    }

    /// Attack: add a lot of liquidity for one transaction, make a big bucket look like dust, and have it unlisted.
    function test_flashLiquidityCannotUnlistABucket() public {
        uint256 a = _edge(alice, 3e18);
        _edge(bob, 1e12); // the attacker, already in
        uint256 big = _join(bob, -600, 660, -600, 660, 9_000e18);
        shared.refresh(a);
        assertTrue(shared.bucketInfo(a).listed, "refresh");
        _edge(bob, 1e12);
        assertTrue(shared.bucketInfo(a).listed, "join");
        vm.startPrank(bob);
        shared.leave(a, bob);
        assertTrue(shared.bucketInfo(a).listed, "leave");
        shared.leave(big, bob);
        vm.stopPrank();
        _down();
        assertTrue(_ran(a));
    }

    /// Attack: push the price to where the pool is thin, list dust there, let the price come back.
    function test_noJoiningOrListingAtAPushedPrice() public {
        uint256 a = _edge(alice, 0.05e18); // dust
        _band(200);
        _swap(false, 2e18);
        assertGt(_tick(), 200);
        vm.prank(bob);
        vm.expectRevert(Rules.PriceMoved.selector);
        shared.join(_jp(-600, 600, -600, 600, 1e12));
        vm.expectRevert(Rules.PriceMoved.selector);
        shared.refresh(a);
        vm.prank(alice);
        shared.leave(a, alice); // leaving is always possible
    }

    /// Attack: starve the swap of gas, then `run` for pay. There is no pay, so there is no reason to.
    function test_runPaysNothing() public {
        uint256 a = _edge(alice, 0.09e18);
        _down();
        uint256 b0 = _bal(currency0, keeper);
        uint256 b1 = _bal(currency1, keeper);
        vm.prank(keeper);
        shared.run(a);
        assertEq(_bal(currency0, keeper), b0);
        assertEq(_bal(currency1, keeper), b1);
        SharedPositions.Bucket memory b = shared.bucketInfo(a);
        (uint256 a0, uint256 a1) = _claim(alice, a);
        assertApproxEqAbs(a0, b.proceeds0, 1);
        assertApproxEqAbs(a1, b.proceeds1, 1);
        _books(2);
    }

    function test_payFirstRouter() public {
        uint256 a = _edge(alice, 9e18);
        PayFirstRouter r = new PayFirstRouter(poolManager);
        MockERC20(Currency.unwrap(currency0)).transfer(address(r), 10e18);
        r.swap(poolKey, 9e18);
        assertTrue(_ran(a));
    }

    function test_onlyTheHookCallsOnSwap() public {
        _edge(alice, 9e18);
        vm.expectRevert(SharedPositions.NotHook.selector);
        shared.onSwap(poolKey, 1, 0, -10_000, 3);
        vm.expectRevert(RuleHook.NotSharedPositions.selector);
        hook.setShared(1, false);
        vm.expectRevert(SharedPositions.NotPoolManager.selector);
        shared.unlockCallback("");
    }

    function test_nobodyElseTouchesAShare() public {
        uint256 a = _edge(alice, 9e18);
        vm.prank(bob);
        vm.expectRevert(SharedPositions.NothingHere.selector);
        shared.leave(a, bob);
        vm.expectRevert(SharedPositions.NotRun.selector);
        shared.claim(a, bob);
        vm.expectRevert(SharedPositions.NotCrossed.selector);
        shared.run(a);
        _down();
        vm.prank(bob);
        vm.expectRevert(SharedPositions.NothingHere.selector);
        shared.claim(a, bob);
        vm.prank(alice);
        vm.expectRevert(SharedPositions.AlreadyRun.selector);
        shared.leave(a, alice);
        vm.expectRevert(SharedPositions.AlreadyRun.selector);
        shared.run(a);
        _claim(alice, a);
        vm.prank(alice);
        vm.expectRevert(SharedPositions.NothingHere.selector);
        shared.claim(a, alice);
    }

    function test_badStrategies() public {
        vm.startPrank(alice);
        SharedPositions.JoinParams memory p = _jp(-600, 600, NO_LOWER, NO_UPPER, 1e18);
        vm.expectRevert(SharedPositions.BadLevels.selector);
        shared.join(p);
        p = _jp(-600, 600, -61, 600, 1e18);
        vm.expectRevert(SharedPositions.BadLevels.selector);
        shared.join(p);
        p = _jp(-600, 600, 600, -600, 1e18);
        vm.expectRevert(SharedPositions.BadLevels.selector);
        shared.join(p);
        p = _jp(-601, 600, -600, 600, 1e18);
        vm.expectRevert(SharedPositions.BadRange.selector);
        shared.join(p);
        p = _jp(600, -600, -600, 600, 1e18);
        vm.expectRevert(SharedPositions.BadRange.selector);
        shared.join(p);
        p = _jp(-600, 600, 60, 600, 1e18); // already below
        vm.expectRevert(SharedPositions.AlreadyCrossed.selector);
        shared.join(p);
        p = _jp(-600, 600, -600, 0, 1e18); // already at
        vm.expectRevert(SharedPositions.AlreadyCrossed.selector);
        shared.join(p);
        p = _jp(-600, 600, -600, 600, 0);
        vm.expectRevert(SharedPositions.ZeroLiquidity.selector);
        shared.join(p);
        p = _jp(-600, 600, -600, 600, 1e18);
        p.amount0Max = 1;
        vm.expectRevert(SharedPositions.TooMuchIn.selector);
        shared.join(p);
        p = _jp(-600, 600, -600, 600, 1e18);
        p.key.hooks = IHooks(address(0));
        vm.expectRevert(SharedPositions.WrongPool.selector);
        shared.join(p);
        vm.deal(alice, 1 ether);
        p = _jp(-600, 600, -600, 600, 1e18);
        vm.expectRevert(SharedPositions.BadMsgValue.selector);
        shared.join{value: 1}(p);
        vm.stopPrank();
    }

    /// Only the hook that was told about this contract can be its hook.
    function test_constructorChecksTheHook() public {
        vm.expectRevert(SharedPositions.WrongHook.selector);
        new SharedPositions(poolManager, hook, rules);
    }

    /// A pool of unlisted tokens has no Chainlink price: it cannot be joined.
    function test_unlistedTokens() public {
        MockERC20 x = new MockERC20("x", "x", 18);
        PoolKey memory k = PoolKey(currency0, Currency.wrap(address(x)), 3000, 60, IHooks(hook));
        if (address(x) < Currency.unwrap(currency0)) (k.currency0, k.currency1) = (k.currency1, k.currency0);
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
        SharedPositions.JoinParams memory p = _jp(-600, 600, -600, 600, 1e18);
        p.key = k;
        vm.expectRevert(Rules.TokenNotAllowed.selector);
        shared.join(p);
    }

    // ---------------------------------------------------------------- ETH and reentrancy

    function _ethPool() internal returns (PoolKey memory k) {
        k = PoolKey(Currency.wrap(address(0)), currency1, 3000, 60, IHooks(hook));
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
        vm.deal(address(this), 10_000 ether);
        positionManager.mint(
            k,
            TickMath.minUsableTick(60),
            TickMath.maxUsableTick(60),
            100e18,
            200 ether,
            type(uint256).max,
            address(this),
            type(uint256).max,
            ""
        );
    }

    function _ethSwap(PoolKey memory k, uint256 amt) internal {
        swapRouter.swapExactTokensForTokens{value: amt}(amt, 0, true, k, "", address(this), type(uint256).max);
    }

    function test_nativeEth() public {
        PoolKey memory k = _ethPool();
        SharedPositions.JoinParams memory p = _jp(-600, 600, -600, 600, 9e18);
        p.key = k;
        vm.deal(alice, 20 ether);
        vm.prank(alice);
        uint256 id = shared.join{value: 20 ether}(p);
        assertEq(address(shared).balance, 0); // the rest came back
        assertGt(alice.balance, 19 ether);
        vm.prank(alice);
        vm.expectRevert(SharedPositions.BadMsgValue.selector);
        shared.join{value: 1}(p);
        _ethSwap(k, 9 ether);
        assertTrue(_ran(id));
        uint256 b = alice.balance;
        vm.prank(alice);
        shared.claim(id, alice);
        assertGt(alice.balance, b + 0.5 ether);
    }

    /// An LP that cannot take ETH cannot block a swap, the others, or itself (it claims to another address).
    function test_anLpRefusingEthBlocksNobody() public {
        PoolKey memory k = _ethPool();
        (ReentrantLP x, uint256 id) = _reentrant(k);
        x.set(4);
        _ethSwap(k, 9 ether);
        assertTrue(_ran(id));
        vm.expectRevert();
        x.claim(address(x));
        vm.prank(alice);
        shared.claim(id, alice);
        x.claim(bob);
        assertGt(bob.balance, 0);
    }

    function _reentrant(PoolKey memory k) internal returns (ReentrantLP x, uint256 id) {
        x = new ReentrantLP(poolManager, shared);
        MockERC20(Currency.unwrap(currency1)).transfer(address(x), 100e18);
        SharedPositions.JoinParams memory p = _jp(-600, 600, -60, 600, 9e18);
        p.key = k;
        x.join{value: 20 ether}(p);
        vm.deal(alice, 20 ether);
        vm.prank(alice);
        id = shared.join{value: 20 ether}(p);
        assertEq(id, x.bucket());
        vm.deal(address(x), 10 ether);
    }

    /// While an LP is paid out, it swaps across the level: that swap runs the bucket like any other (all books are
    /// written before anyone is paid), and the other LP loses nothing.
    function test_swapInsideAPayout() public {
        PoolKey memory k = _ethPool();
        (ReentrantLP x, uint256 id) = _reentrant(k);
        x.set(1);
        x.leave();
        assertTrue(x.tried());
        assertTrue(_ran(id));
        vm.prank(alice);
        (uint256 a0, uint256 a1) = shared.claim(id, alice);
        assertGt(a0 + a1, 0.4e18);
    }

    function test_reenteringLeaveAndClaim() public {
        PoolKey memory k = _ethPool();
        (ReentrantLP x, uint256 id) = _reentrant(k);
        x.set(2);
        uint256 s = vm.snapshotState();
        x.leave();
        assertTrue(x.tried() && x.failed());
        vm.revertToState(s);
        _ethSwap(k, 9 ether);
        assertTrue(_ran(id));
        x.set(3);
        x.claim(address(x));
        assertTrue(x.tried() && x.failed());
        vm.prank(alice);
        shared.claim(id, alice);
    }

    /// If SharedPositions ever fails (with an error: no error is what running out of gas looks like), swaps do not.
    function test_aBrokenSharedPositionsDoesNotStopSwaps() public {
        _edge(alice, 9e18);
        vm.etch(address(shared), hex"60045ffd"); // every call fails
        _swap(true, 9e18);
        assertLt(_tick(), -600);
    }

    /// A swap over many empty ticks (spacing 1): what it crosses beyond the words it looks through waits for the next
    /// swap, and the limit starts again at every level that is run.
    function test_farApartLevels() public {
        PoolKey memory k = PoolKey(currency0, currency1, 500, 1, IHooks(hook));
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
        fullRangeLiquidity = 100e18;
        positionManager.mint(
            k, -887272, 887272, 100e18, type(uint256).max, type(uint256).max, address(this), type(uint256).max, ""
        );
        poolKey = k;
        uint256 a = _join(alice, -600, 600, -700, NO_UPPER, 9e18);
        uint256 b = _join(alice, -600, 600, -1200, NO_UPPER, 9e18);
        uint256 c = _join(alice, -600, 600, -3500, NO_UPPER, 9e18);
        _swap(true, 25e18);
        (, int24 t,,) = poolManager.getSlot0(k.toId());
        assertLt(t, -3500);
        assertTrue(_ran(a) && _ran(b));
        assertFalse(_ran(c));
        _swap(true, 1e10);
        _swap(true, 1e10);
        assertTrue(_ran(c));
    }

    // ---------------------------------------------------------------- found by the auditors (solidity-auditor, Dec 2026)

    function _emptyPool() internal returns (PoolKey memory k) {
        k = PoolKey(currency0, currency1, 500, 60, IHooks(hook));
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
        poolKey = k; // the helpers use it from here
    }

    /// Alone in an empty pool with liquidity 1, an attacker donates and takes it back. Others can still join: when the
    /// attacker has left, and when they stay in.
    function test_audit_aPoisonedFeeCounterBlocksNobody() public {
        for (uint256 stay; stay < 2; ++stay) {
            uint256 snap = vm.snapshotState();
            PoolKey memory k = _emptyPool();
            _edge(bob, 1);
            if (stay == 1) _edge(alice, 1);
            Donor d = new Donor(poolManager);
            MockERC20(Currency.unwrap(currency0)).transfer(address(d), 1000e18);
            d.donate(k, 1000e18);
            vm.prank(bob);
            shared.leave(1, bob);
            uint256 id = _edge(alice, 9e18);
            assertEq(id, stay == 0 ? 2 : 1, "an emptied bucket is not reused");
            assertEq(shared.bucketInfo(id).liquidity, 9e18 + stay);
            vm.prank(alice);
            shared.leave(id, alice);
            vm.revertToState(snap);
            poolKey = PoolKey(currency0, currency1, 3000, 60, IHooks(hook));
        }
    }

    /// Nearly free liquidity in far ranges, or in an empty pool, does not put a bucket in front of anybody.
    function test_audit_cheapLiquidityIsNotListed() public {
        uint256 a = _join(alice, -600, 600, -60, NO_UPPER, 9e18);
        for (int24 i; i < 30; ++i) {
            uint256 far = _join(bob, -887220, -887160 + 60 * i, -60, NO_UPPER, 1e18);
            uint256 thin = _join(bob, 600 + 60 * i, 660 + 60 * i, -60, NO_UPPER, 0.11e18);
            assertFalse(shared.bucketInfo(far).listed);
            assertFalse(shared.bucketInfo(thin).listed);
        }
        _swap(true, 2e18);
        assertTrue(_ran(a));
    }

    function test_audit_dustInAnEmptyPoolIsNotListed() public {
        _emptyPool();
        for (int24 i; i < 9; ++i) {
            assertFalse(shared.bucketInfo(_join(bob, -600, 600 + 60 * i, -60, NO_UPPER, 1)).listed);
        }
    }

    /// First come, first run: whoever joins a level later waits behind.
    function test_audit_laterBucketsDoNotJumpTheQueue() public {
        uint256 a = _join(alice, -600, 600, -60, NO_UPPER, 9e18);
        for (int24 i = 1; i < 10; ++i) {
            _join(bob, -600, 600 + 60 * i, -60, NO_UPPER, 9e18);
        }
        _swap(true, 4e18);
        assertTrue(_ran(a));
    }

    /// Big liquidity around the first join, gone before the victim's: the victim stays listed when the attacker leaves.
    function test_audit_anInflatedThresholdCannotUnlist() public {
        uint256 big = _join(bob, -600, 660, -600, 660, 4_000e18);
        uint256 a = _edge(bob, 5e18);
        vm.prank(bob);
        shared.leave(big, bob);
        _edge(alice, 4e18);
        vm.prank(bob);
        shared.leave(a, bob);
        assertTrue(shared.bucketInfo(a).listed);
        _down();
        assertTrue(_ran(a));
    }

    /// A push cannot make a bucket look too small to keep.
    function test_audit_aPushCannotUnlist() public {
        uint256 a = _edge(alice, 2e18);
        _edge(bob, 1e18);
        assertTrue(shared.bucketInfo(a).listed);
        _band(50);
        while (_tick() > -500) _swap(true, 1e18);
        vm.prank(bob);
        shared.leave(a, bob);
        assertTrue(shared.bucketInfo(a).listed);
    }

    function test_audit_refreshDoesNotListACrossedBucket() public {
        uint256 a = _edge(alice, 0.05e18);
        _down();
        vm.expectRevert(SharedPositions.AlreadyCrossed.selector);
        shared.refresh(a);
        shared.run(a);
    }

    /// A limit fill uses up the gas first, then the call to SharedPositions runs out: no gas limit skips the run or
    /// forgets the crossing. (`poolManager.swap` itself is given the limit; the settlement has its own gas.)
    /// Krait: a swap to both ends of the tick range and back must not keep the next swaps away from the levels they
    /// cross.
    function test_audit_aRoundTripDoesNotJamTheLevels() public {
        PoolKey memory k = PoolKey(currency0, currency1, 100, 1, IHooks(hook));
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
        poolKey = k;
        poolId = k.toId();
        positionManager.mint(
            k, -100, 100, 1_000e18, type(uint256).max, type(uint256).max, address(this), type(uint256).max, ""
        );
        uint256 a = _join(alice, -100, 100, -50, 50, 20e18);
        _band(75);
        _limitSwap(false, TickMath.getSqrtPriceAtTick(880_000));
        _limitSwap(true, TickMath.getSqrtPriceAtTick(-880_000));
        _limitSwap(false, TickMath.getSqrtPriceAtTick(0));
        assertFalse(_ran(a));
        for (uint256 up; up < 2; ++up) {
            uint256 snap = vm.snapshotState();
            while (up == 0 ? _tick() >= -50 : _tick() < 50) _swap(up == 0, 0.1e18);
            uint256 n;
            while (!_ran(a)) {
                _swap(up == 0, 1e6);
                ++n;
            }
            assertLe(n, 0); // 832 before
            vm.revertToState(snap);
        }
    }

    /// Krait: liquidity added for one transaction must not take a limit order out of the swaps' list.
    function test_audit_flashLiquidityCannotUnlistALimitOrder() public {
        vm.prank(alice);
        uint256 e = hook.placeLimit(poolKey, 600, true, 10e18);
        vm.prank(bob);
        hook.placeLimit(poolKey, 600, true, 1e6);
        fullRangeLiquidity = 4_000_000e18;
        _addFullRange(poolKey);
        vm.prank(bob);
        hook.cancelLimit(e, bob);
        (,,,,,,, bool inBitmap,,,) = hook.epochs(e);
        assertTrue(inBitmap);
    }

    /// What a far round trip leaves behind is bounded: a few swaps later there is nothing left to look through.
    function test_audit_aFarLeftoverIsSoonGone() public {
        PoolKey memory k = PoolKey(currency0, currency1, 100, 1, IHooks(hook));
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
        poolKey = k;
        poolId = k.toId();
        positionManager.mint(
            k, -100, 100, 1_000e18, type(uint256).max, type(uint256).max, address(this), type(uint256).max, ""
        );
        _join(alice, -100, 100, -50, 50, 20e18);
        _band(75);
        _limitSwap(false, TickMath.getSqrtPriceAtTick(880_000));
        _limitSwap(true, TickMath.getSqrtPriceAtTick(0));
        for (uint256 i; i < 4; ++i) {
            _swap(i % 2 == 0, 1e6);
        }
        (,,, bool d, bool u) = shared.poolState(hook.poolIndexOf(poolId));
        assertFalse(d || u);
    }

    /// The last run of a pool must not leave an old bookmark behind for the buckets that come later.
    function test_audit_noStaleLeftoverAfterTheLastRun() public {
        PoolKey memory k = PoolKey(currency0, currency1, 100, 1, IHooks(hook));
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
        poolKey = k;
        poolId = k.toId();
        positionManager.mint(
            k, -887272, 887272, 100e18, type(uint256).max, type(uint256).max, address(this), type(uint256).max, ""
        );
        uint256 a = _join(alice, -600, 600, -5, NO_UPPER, 9e18);
        _limitSwap(true, TickMath.getSqrtPriceAtTick(-10_000));
        assertTrue(_ran(a));
        (uint32 listed,,, bool d, bool u) = shared.poolState(hook.poolIndexOf(poolId));
        assertTrue(listed == 0 && !d && !u);
        uint256 b = _join(alice, -10_600, -9_400, -10_100, NO_UPPER, 20e18);
        _limitSwap(true, TickMath.getSqrtPriceAtTick(-10_200));
        assertTrue(_ran(b));
    }

    /// Leaving works with a feed that has no code or answers nonsense, and dust cannot stay listed through an outage.
    function test_audit_leavingWithABrokenFeed() public {
        uint256 a = _edge(alice, 9e18);
        _edge(bob, 9e18);
        uint256 snap = vm.snapshotState();
        vm.etch(address(feed0), "");
        vm.prank(alice);
        shared.leave(a, alice);
        vm.revertToState(snap);
        vm.mockCall(address(feed0), abi.encodeWithSignature("latestRoundData()"), hex"01");
        vm.prank(alice);
        shared.leave(a, alice);
    }

    function test_audit_dustIsUnlistedAfterAnOutage() public {
        uint256 a = _edge(alice, 9e18);
        _edge(bob, 1);
        feed0.setAnswer(0);
        vm.prank(alice);
        shared.leave(a, alice);
        assertTrue(shared.bucketInfo(a).listed); // unknown value: not unlisted
        feed0.setAnswer(1e8);
        shared.refresh(a);
        assertFalse(shared.bucketInfo(a).listed);
    }

    /// Heavy price feeds (45k gas each) and a pushed price: no gas limit forgets the crossing.
    function test_audit_heavyFeedsForgetNothing() public {
        uint256 a = _edge(alice, 9e18);
        _band(100);
        HeavyFeed h = new HeavyFeed();
        vm.etch(address(feed0), address(h).code);
        vm.etch(address(feed1), address(h).code);
        GasRouter r = new GasRouter(poolManager);
        MockERC20(Currency.unwrap(currency0)).transfer(address(r), 100e18);
        uint256 snap = vm.snapshotState();
        uint256 worked;
        for (uint256 g = 150_000; g < 700_000; g += 499) {
            try r.swap(poolKey, 9e18, g) {
                (,,, bool left,) = shared.poolState(1);
                assertTrue(left, "forgotten");
                ++worked;
            } catch {}
            vm.revertToState(snap);
        }
        assertGt(worked, 0);
        assertFalse(_ran(a));
    }

    function test_audit_noGasLimitSkipsARun() public {
        _sweep(0);
    }

    function test_audit_noGasLimitSkipsARunAfterALimitFill() public {
        _sweep(1);
    }

    function test_audit_noGasLimitSkipsARunAfterTwoLimitFills() public {
        _sweep(2);
    }

    function _sweep(uint256 fills) internal {
        uint256 a = _edge(alice, 9e18);
        for (uint256 f; f < fills; ++f) {
            vm.prank(alice);
            hook.placeLimit(poolKey, -180 - 60 * int24(int256(f)), false, 0.01e18);
        }
        GasRouter r = new GasRouter(poolManager);
        MockERC20(Currency.unwrap(currency0)).transfer(address(r), 100e18);
        uint256 snap = vm.snapshotState();
        uint256 worked;
        for (uint256 g = 150_000; g < 900_000; g += 499) {
            try r.swap(poolKey, 9e18, g) {
                assertTrue(_ran(a), "skipped");
                ++worked;
            } catch {}
            vm.revertToState(snap);
        }
        assertGt(worked, 0);
    }
}

contract Donor is IUnlockCallback {
    IPoolManager pm;

    constructor(IPoolManager p) {
        pm = p;
    }

    function donate(PoolKey memory k, uint256 amount) external {
        pm.unlock(abi.encode(k, amount));
    }

    function unlockCallback(bytes calldata d) external returns (bytes memory) {
        (PoolKey memory k, uint256 amount) = abi.decode(d, (PoolKey, uint256));
        pm.donate(k, amount, 0, "");
        pm.sync(k.currency0);
        MockERC20(Currency.unwrap(k.currency0)).transfer(address(pm), amount);
        pm.settle();
        return "";
    }
}

contract GasRouter is IUnlockCallback {
    IPoolManager pm;

    constructor(IPoolManager p) {
        pm = p;
    }

    function swap(PoolKey memory k, uint256 amt, uint256 g) external {
        pm.unlock(abi.encode(k, amt, g));
    }

    function unlockCallback(bytes calldata d) external returns (bytes memory) {
        (PoolKey memory k, uint256 amt, uint256 g) = abi.decode(d, (PoolKey, uint256, uint256));
        BalanceDelta b = pm.swap{gas: g}(k, SwapParams(true, -int256(amt), TickMath.MIN_SQRT_PRICE + 1), "");
        pm.sync(k.currency0);
        MockERC20(Currency.unwrap(k.currency0)).transfer(address(pm), amt);
        pm.settle();
        pm.take(k.currency1, address(this), uint128(b.amount1()));
        return "";
    }
}

/// @dev A price feed as heavy as they come.
contract HeavyFeed {
    function decimals() external pure returns (uint8) {
        return 5;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        uint256 g = gasleft();
        uint256 x;
        while (g - gasleft() < 45_000) ++x;
        return (1, 1e8, block.timestamp, block.timestamp, 1);
    }
}
