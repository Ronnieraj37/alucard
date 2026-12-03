// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {CurrencySettler} from "@openzeppelin/uniswap-hooks/src/utils/CurrencySettler.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {RuleSetup} from "./utils/RuleSetup.sol";
import {RuleHook} from "../src/RuleHook.sol";
import {Rules} from "../src/Rules.sol";

/// @dev A token that calls someone in the middle of a transfer.
contract CallingToken is MockERC20("T", "T", 18) {
    address public callee;

    function setCallee(address c) external {
        callee = c;
    }

    function transferFrom(address from, address to, uint256 amount) public override returns (bool ok) {
        address c = callee;
        callee = address(0);
        if (c != address(0)) Crosser(c).cross();
        ok = super.transferFrom(from, to, amount);
    }
}

/// @dev Swaps the price up inside someone else's unlock.
contract Crosser {
    using CurrencySettler for Currency;

    IPoolManager immutable pm;
    PoolKey key;

    constructor(IPoolManager pm_, PoolKey memory key_) {
        pm = pm_;
        key = key_;
    }

    function cross() external {
        BalanceDelta d = pm.swap(key, SwapParams(false, -5e18, TickMath.MAX_SQRT_PRICE - 1), "");
        key.currency1.settle(pm, address(this), uint128(-d.amount1()), false);
        key.currency0.take(pm, address(this), uint128(d.amount0()), false);
        pm.sync(key.currency0); // so the payment we are in the middle of still counts
    }
}

/// @notice Limit orders and the pool table, from the user's side: a limit order is only ever theirs, it is either
/// waiting (and can be taken back) or filled (and can be claimed), never both, and nonsense is refused.
contract LimitSafetyTest is RuleSetup {
    function _place(address who, int24 tickLower, bool sellToken0, uint256 amount) internal returns (uint256 id) {
        vm.prank(who);
        id = hook.placeLimit(poolKey, tickLower, sellToken0, amount);
    }

    // ---------------------------------------------------------------- waiting or filled, never both

    function test_aWaitingOrderCannotBeClaimedAndAFilledOneCannotBeTakenBack() public {
        uint256 id = _place(alice, 60, true, 1e18);
        vm.prank(alice);
        vm.expectRevert(RuleHook.NotFilled.selector);
        hook.claimLimit(id, alice);
        (uint256 c0, uint256 c1) = hook.claimable(id, alice);
        assertEq(c0 + c1, 0);

        _swap(false, 5e18); // through the bucket
        assertTrue(hook.isFilled(id));
        vm.prank(alice);
        vm.expectRevert(RuleHook.AlreadyFilled.selector);
        hook.cancelLimit(id, alice);
        (, c1) = hook.claimable(id, alice);
        assertGt(c1, 1e18);
    }

    /// Taking back an order the price never reached returns what was put in (to rounding).
    function test_takingBackAnUntouchedOrderReturnsIt() public {
        uint256 before = _bal(currency0, alice);
        uint256 id = _place(alice, 600, true, 1e18);
        vm.prank(alice);
        hook.cancelLimit(id, alice);
        assertApproxEqAbs(_bal(currency0, alice), before, 2);
        assertEq(hook.openEpoch(poolId, 600, true), 0); // the empty bucket is gone
    }

    /// The bucket is filled while the order is being paid for (a token that calls out): the order is refused, instead of
    /// being booked into a bucket that is already gone.
    function test_audit_aBucketFilledDuringThePaymentIsRefused() public {
        deployCodeTo("LimitSafety.t.sol:CallingToken", Currency.unwrap(currency0));
        MockERC20(Currency.unwrap(currency0)).mint(alice, 100e18);
        MockERC20(Currency.unwrap(currency0)).mint(bob, 100e18);
        MockERC20(Currency.unwrap(currency0)).mint(address(poolManager), 1000e18);
        vm.prank(alice);
        MockERC20(Currency.unwrap(currency0)).approve(address(hook), type(uint256).max);
        vm.prank(bob);
        MockERC20(Currency.unwrap(currency0)).approve(address(hook), type(uint256).max);
        uint256 id = _place(bob, 60, true, 1e18);
        Crosser c = new Crosser(poolManager, poolKey);
        MockERC20(Currency.unwrap(currency1)).mint(address(c), 100e18);

        CallingToken(Currency.unwrap(currency0)).setCallee(address(c));
        vm.prank(alice);
        vm.expectRevert(RuleHook.AlreadyFilled.selector);
        hook.placeLimit(poolKey, 60, true, 1e18);
        assertFalse(hook.isFilled(id));
    }

    function test_nobodyElseCanTakeOrClaimYourOrder() public {
        uint256 id = _place(alice, 60, true, 1e18);
        vm.prank(bob);
        vm.expectRevert(RuleHook.NothingToClaim.selector);
        hook.cancelLimit(id, bob);
        _swap(false, 5e18);
        vm.prank(bob);
        vm.expectRevert(RuleHook.NothingToClaim.selector);
        hook.claimLimit(id, bob);
    }

    /// Several buckets above the price, one big swap up: every one the price fully crossed is filled, the one it
    /// did not reach is still waiting.
    function test_oneSwapFillsEveryBucketItCrosses() public {
        uint256 a = _place(alice, 60, true, 0.5e18);
        uint256 b = _place(bob, 120, true, 0.5e18);
        uint256 c = _place(alice, 180, true, 0.5e18);
        uint256 far = _place(bob, 6000, true, 0.5e18);
        _swap(false, 10e18);
        assertGe(_tick(), 240);
        assertTrue(hook.isFilled(a));
        assertTrue(hook.isFilled(b));
        assertTrue(hook.isFilled(c));
        assertFalse(hook.isFilled(far));
    }

    // ---------------------------------------------------------------- refused

    function test_unknownOrdersAreRefused() public {
        vm.expectRevert(RuleHook.UnknownEpoch.selector);
        hook.cancelLimit(999, alice);
        vm.expectRevert(RuleHook.UnknownEpoch.selector);
        hook.fillBucket(poolKey, 600, true); // no bucket there
    }

    function test_aBucketIsFilledByHandOnlyOnceCrossed() public {
        _place(alice, 600, true, 1e18);
        vm.expectRevert(RuleHook.NotCrossed.selector);
        hook.fillBucket(poolKey, 600, true);
    }

    function test_limitOrdersOnlyInThisHooksPools() public {
        PoolKey memory plain = PoolKey(currency0, currency1, 500, 10, IHooks(address(0)));
        vm.prank(alice);
        vm.expectRevert(RuleHook.PoolNotAllowed.selector);
        hook.placeLimit(plain, 60, true, 1e18);
        vm.expectRevert(RuleHook.PoolNotAllowed.selector);
        hook.fillBucket(plain, 60, true);

        PoolKey memory notMade = PoolKey(currency0, currency1, 500, 10, IHooks(hook)); // never initialized
        vm.prank(alice);
        vm.expectRevert(RuleHook.UnknownPool.selector);
        hook.placeLimit(notMade, 60, true, 1e18);
    }

    function test_nothingToSellIsRefused() public {
        vm.prank(alice);
        vm.expectRevert(RuleHook.ZeroLiquidity.selector);
        hook.placeLimit(poolKey, 60, true, 0);
    }

    function test_ethWithATokenOrderIsRefused() public {
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert(RuleHook.BadMsgValue.selector);
        hook.placeLimit{value: 1 ether}(poolKey, 60, true, 1e18);
    }

    // ---------------------------------------------------------------- the pool table

    /// Pools strategies can use are added by anyone, but only once they exist, only hookless ones or this hook's,
    /// and each gets one number for good.
    function test_registeringPools() public {
        PoolKey memory plain = PoolKey(currency0, currency1, 500, 10, IHooks(address(0)));
        vm.expectRevert(Rules.UnknownPool.selector);
        rules.registerPool(plain); // not initialized yet
        poolManager.initialize(plain, Constants.SQRT_PRICE_1_1);
        uint24 index = rules.registerPool(plain);
        assertGt(index, 0);
        assertEq(rules.registerPool(plain), index); // again: same number

        PoolKey memory other = PoolKey(currency0, currency1, 500, 10, IHooks(address(0xBEEF)));
        vm.expectRevert(Rules.PoolNotAllowed.selector);
        rules.registerPool(other);
    }
}
