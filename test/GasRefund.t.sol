// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {console2} from "forge-std/console2.sol";
import {RuleSetup} from "./utils/RuleSetup.sol";
import {RuleHook} from "../src/RuleHook.sol";
import {SharedPositions} from "../src/SharedPositions.sol";
import {GasRouter} from "./SharedPositions.t.sol";

/// @notice Whoever pays the gas of a run or a fill gets it back from the bucket: the gas, not more, never above 0.1%, and
/// nothing about it can get in the way of an exit. Tokens are $1,000, ETH is $2,000.
/// forge-config: default.isolate = false
contract GasRefundTest is RuleSetup {
    address swapper = makeAddr("swapper");

    function setUp() public override {
        tokenFeedDecimals = 5;
        super.setUp();
        vm.fee(1 gwei);
    }

    function _join(address who, uint128 l) internal returns (uint256) {
        return _joinAt(who, l, 0);
    }

    function _joinAt(address who, uint128 l, int24 wider) internal returns (uint256) {
        vm.prank(who);
        return shared.join(
            SharedPositions.JoinParams(poolKey, -600 - wider, 600, -600, 600, l, type(uint128).max, type(uint128).max)
        );
    }

    /// The swap comes through a router, and the account that sent it is the swapper.
    function _swapAs(address origin, bool zeroForOne, uint256 amount) internal {
        vm.prank(address(this), origin);
        swapRouter.swapExactTokensForTokens(amount, 0, zeroForOne, poolKey, "", address(this), type(uint256).max);
    }

    function _ran(uint256 id) internal view returns (bool) {
        return shared.bucketInfo(id).ran;
    }

    function _refunds(address who) internal view returns (uint256) {
        return shared.refunds(who, currency0) + shared.refunds(who, currency1);
    }

    /// wei of gas -> token units ($2,000 ETH, $1,000 tokens, 18 decimals)
    function _tokens(uint256 gas_) internal view returns (uint256) {
        return gas_ * block.basefee * 2;
    }

    // ---------------------------------------------------------------- what is paid, to whom

    function test_theSwapperGetsTheGasBack() public {
        uint256 id = _join(alice, 100e18);
        _swapAs(swapper, true, 11e18);
        assertTrue(_ran(id));
        uint256 r = shared.refunds(swapper, currency0); // all in token0 below the range
        console2.log("gas refunded:", r / 2 / block.basefee);
        assertGt(r, _tokens(100_000));
        assertLt(r, _tokens(400_000));
        assertEq(shared.refunds(swapper, currency1), 0);
        assertEq(shared.refunds(address(swapRouter), currency0), 0);
        assertEq(shared.refunds(address(this), currency0), 0);
    }

    /// Never more than the run really added to the swap (a swap of the same size without the bucket's run).
    function test_neverMoreThanTheGasItCost() public {
        uint256 id = _join(alice, 100e18);
        uint256 snap = vm.snapshotState();
        uint256 g = gasleft();
        _swapAs(swapper, true, 11e18);
        uint256 with_ = g - gasleft();
        assertTrue(_ran(id));
        uint256 paidFor = shared.refunds(swapper, currency0) / 2 / block.basefee;
        vm.revertToState(snap);
        vm.etch(address(shared), hex"60045ffd"); // the same swap, nothing runs
        g = gasleft();
        _swapAs(swapper, true, 11e18);
        uint256 without = g - gasleft();
        console2.log("extra gas", with_ - without, "refunded", paidFor);
        assertLe(paidFor, with_ - without);
    }

    function test_theLPsPayItAndNothingElse() public {
        uint256 id = _join(alice, 60e18);
        _join(bob, 40e18);
        uint256 snap = vm.snapshotState();
        vm.fee(0);
        _swapAs(swapper, true, 11e18);
        SharedPositions.Bucket memory free = shared.bucketInfo(id);
        vm.revertToState(snap);
        _swapAs(swapper, true, 11e18);
        SharedPositions.Bucket memory b = shared.bucketInfo(id);
        uint256 r = shared.refunds(swapper, currency0);
        assertEq(uint256(b.proceeds0) + r, uint256(free.proceeds0) + 1); // at no base fee it is one unit
        assertEq(b.proceeds1, free.proceeds1);

        // and everyone can be paid: the LPs, then the swapper
        vm.prank(alice);
        shared.claim(id, alice);
        vm.prank(bob);
        shared.claim(id, bob);
        vm.prank(swapper);
        assertEq(shared.claimRefund(currency0, swapper), r);
        assertEq(_bal(currency0, swapper), r);
        assertLt(poolManager.balanceOf(address(shared), currency0.toId()), 5);
        assertLt(poolManager.balanceOf(address(shared), currency1.toId()), 5);
    }

    function testFuzz_capAndSolvency(uint64 fee, uint96 liq) public {
        uint128 l = uint128(bound(liq, 0.01e18, 100e18)); // from about $600
        uint256 id = _join(alice, l);
        vm.fee(bound(fee, 0, 100_000 gwei));
        _swapAs(swapper, true, 15e18);
        if (!_ran(id)) return;
        SharedPositions.Bucket memory b = shared.bucketInfo(id);
        uint256 r = shared.refunds(swapper, currency0);
        assertLe(r, (uint256(b.proceeds0) + r) / 1000);
        assertEq(shared.refunds(swapper, currency1), 0);
        vm.prank(alice);
        shared.claim(id, alice);
        vm.prank(swapper);
        shared.claimRefund(currency0, swapper);
    }

    function test_atMostATenthOfAPercent() public {
        vm.fee(100_000 gwei);
        uint256 id = _join(alice, 100e18);
        _swapAs(swapper, true, 11e18);
        uint256 r = shared.refunds(swapper, currency0);
        assertEq(r, (uint256(shared.bucketInfo(id).proceeds0) + r) / 1000);
    }

    /// A builder can put any gas price on their own transaction: it changes nothing.
    function test_theSendersGasPriceDoesNotMatter() public {
        _join(alice, 100e18);
        uint256 snap = vm.snapshotState();
        _swapAs(swapper, true, 11e18);
        uint256 r = shared.refunds(swapper, currency0);
        vm.revertToState(snap);
        vm.txGasPrice(5000 gwei);
        _swapAs(swapper, true, 11e18);
        assertEq(shared.refunds(swapper, currency0), r);
    }

    /// The gas limit of the transaction is not what was used.
    function test_theGasLimitDoesNotMatter() public {
        uint256 id = _join(alice, 100e18);
        GasRouter router = new GasRouter(poolManager);
        MockERC20(Currency.unwrap(currency0)).transfer(address(router), 100e18);
        uint256 snap = vm.snapshotState();
        vm.prank(address(this), swapper);
        router.swap(poolKey, 11e18, 2_000_000);
        uint256 r = shared.refunds(swapper, currency0);
        assertTrue(_ran(id));
        vm.revertToState(snap);
        vm.prank(address(this), swapper);
        router.swap(poolKey, 11e18, 25_000_000);
        assertApproxEqRel(shared.refunds(swapper, currency0), r, 0.01e18);
    }

    /// No gas limit lets a swap through without its refund (a wallet's estimate would find it).
    function test_everyGasLimitRefundsOrFails() public {
        _join(alice, 100e18);
        _joinAt(bob, 100e18, 60);
        vm.prank(alice);
        hook.placeLimit(poolKey, -180, false, 1e18);
        GasRouter router = new GasRouter(poolManager);
        MockERC20(Currency.unwrap(currency0)).transfer(address(router), 100e18);
        uint256 snap = vm.snapshotState();
        uint256 worked;
        for (uint256 g = 150_000; g < 1_400_000; g += 997) {
            vm.prank(address(this), swapper);
            try router.swap(poolKey, 25e18, g) {
                assertTrue(_ran(1) && _ran(2), "skipped");
                assertGt(shared.refunds(swapper, currency0), _tokens(130_000), "no refund");
                assertGt(hook.refunds(swapper, currency0), _tokens(40_000), "no limit refund");
                ++worked;
            } catch {}
            vm.revertToState(snap);
        }
        assertGt(worked, 0);
    }

    /// A bucket under $100 is left by swaps; whoever runs it has at most 0.1% of it back.
    function test_runIsRefunded() public {
        uint256 id = _join(alice, 0.001e18); // about $0.06 here
        assertFalse(shared.bucketInfo(id).listed);
        _swapAs(swapper, true, 11e18);
        assertFalse(_ran(id));
        assertEq(_refunds(swapper), 0);
        vm.prank(keeper, keeper);
        shared.run(id);
        uint256 r = shared.refunds(keeper, currency0);
        assertGt(r, 0);
        assertLe(r, (uint256(shared.bucketInfo(id).proceeds0) + r) / 1000);
    }

    /// Below the 0.1%, a run gives back its gas and no more.
    function test_runGivesBackItsGasAndNoMore() public {
        uint256 id = _join(alice, 0.001e18);
        _swapAs(swapper, true, 11e18);
        vm.fee(0.0001 gwei);
        vm.prank(keeper, keeper);
        uint256 gasBefore = gasleft();
        shared.run(id);
        uint256 used = gasBefore - gasleft();
        assertGt(shared.refunds(keeper, currency0), _tokens(used / 2));
        assertLt(shared.refunds(keeper, currency0), _tokens(used));
    }

    // ---------------------------------------------------------------- collecting

    function test_onlyYoursAndOnlyOnce() public {
        _join(alice, 100e18);
        _swapAs(swapper, true, 11e18);
        vm.prank(bob);
        vm.expectRevert(SharedPositions.NothingHere.selector);
        shared.claimRefund(currency0, bob);
        vm.prank(swapper);
        shared.claimRefund(currency0, swapper);
        vm.prank(swapper);
        vm.expectRevert(SharedPositions.NothingHere.selector);
        shared.claimRefund(currency0, swapper);
        vm.prank(swapper);
        vm.expectRevert(SharedPositions.NothingHere.selector);
        shared.claimRefund(currency1, swapper);
    }

    function test_refundsAddUp() public {
        _join(alice, 100e18);
        _joinAt(bob, 100e18, 60);
        _swapAs(swapper, true, 25e18);
        assertTrue(_ran(1) && _ran(2));
        uint256 r = shared.refunds(swapper, currency0);
        assertGt(r, _tokens(130_000)); // two runs
        vm.prank(alice);
        shared.claim(1, alice);
        vm.prank(bob);
        shared.claim(2, bob);
        vm.prank(swapper);
        assertEq(shared.claimRefund(currency0, bob), r); // to anyone they like
    }

    // ---------------------------------------------------------------- nothing about it stops an exit

    function test_withoutAnEthPriceTheExitIsFree() public {
        uint256 id = _join(alice, 100e18);
        vm.etch(address(feedEth), "");
        _swapAs(swapper, true, 11e18);
        assertTrue(_ran(id));
        assertEq(_refunds(swapper), 0);
    }

    function test_anOldEthPriceRefundsNothing() public {
        uint256 id = _join(alice, 100e18);
        feedEth.setUpdatedAt(1);
        (bool ok, uint256 price,) = feeds.priceOf(address(0));
        assertTrue(!ok);
        console2.log("old price", price);
        _swapAs(swapper, true, 11e18);
        assertTrue(_ran(id));
        assertEq(_refunds(swapper), 0);
    }

    function test_anEthFeedThatBurnsGasStopsNothing() public {
        uint256 id = _join(alice, 100e18);
        vm.prank(alice);
        hook.placeLimit(poolKey, -180, false, 1e18);
        vm.etch(address(feedEth), hex"5b5f56"); // loops until its gas is gone
        _swapAs(swapper, true, 11e18);
        assertTrue(_ran(id));
        assertEq(_refunds(swapper), 0);
    }

    /// Nor with a wallet's gas limit: only the gas set aside for the refund is lost.
    function test_aFeedThatBurnsGasStopsNothingAtAnOrdinaryGasLimit() public {
        uint256 id = _join(alice, 100e18);
        uint256 id2 = _joinAt(bob, 100e18, 60);
        vm.prank(alice);
        uint256 epoch = hook.placeLimit(poolKey, -180, false, 1e18);
        vm.etch(address(feedEth), hex"5b5f56");
        GasRouter router = new GasRouter(poolManager);
        MockERC20(Currency.unwrap(currency0)).transfer(address(router), 100e18);
        vm.prank(address(this), swapper);
        router.swap(poolKey, 25e18, 2_000_000);
        assertTrue(_ran(id) && _ran(id2));
        assertTrue(hook.isFilled(epoch));
        assertEq(_refunds(swapper) + hook.refunds(swapper, currency0), 0);
    }

    // ---------------------------------------------------------------- limit orders

    function test_aFillInsideASwapIsRefunded() public {
        vm.prank(alice);
        uint256 id = hook.placeLimit(poolKey, 60, true, 10e18);
        _swapAs(swapper, false, 25e18);
        assertTrue(hook.isFilled(id));
        uint256 r = hook.refunds(swapper, currency1); // what the bucket received
        console2.log("gas refunded for a fill:", r / 2 / block.basefee);
        assertGt(r, _tokens(40_000));
        assertLt(r, _tokens(200_000));
        assertEq(hook.refunds(swapper, currency0), 0);
        vm.prank(alice);
        hook.claimLimit(id, alice);
        vm.prank(swapper);
        assertEq(hook.claimRefund(currency1, swapper), r);
        assertEq(_bal(currency1, swapper), r);
        assertLt(poolManager.balanceOf(address(hook), currency1.toId()), 5);
        vm.prank(swapper);
        vm.expectRevert(RuleHook.NothingToClaim.selector);
        hook.claimRefund(currency1, swapper);
    }

    /// fillBucket has its own reward (0.1%) and no refund on top.
    function test_fillBucketIsNotPaidTwice() public {
        fullRangeLiquidity = 1_000_000e18;
        MockERC20(Currency.unwrap(currency0)).mint(address(this), 10_000_000e18);
        MockERC20(Currency.unwrap(currency1)).mint(address(this), 10_000_000e18);
        _addFullRange(poolKey);
        vm.prank(alice);
        uint256 id = hook.placeLimit(poolKey, 60, true, 0.01e18); // too small for swaps
        _swapAs(swapper, false, 20_000e18);
        assertFalse(hook.isFilled(id));
        vm.prank(keeper, keeper);
        assertGt(hook.fillBucket(poolKey, 60, true), 0);
        assertEq(hook.refunds(keeper, currency0) + hook.refunds(keeper, currency1), 0);
    }

    /// A pool of tokens without a Chainlink price: filled as ever, no refund.
    function test_unlistedTokensAreFilledWithoutARefund() public {
        (Currency a, Currency b) = deployCurrencyPair();
        PoolKey memory k = PoolKey(a, b, 3000, 60, IHooks(hook));
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
        _addFullRange(k);
        _fundToken(alice, a);
        vm.prank(alice);
        uint256 id = hook.placeLimit(k, 60, true, 1e18);
        vm.prank(address(this), swapper);
        swapRouter.swapExactTokensForTokens(5e18, 0, false, k, "", address(this), type(uint256).max);
        assertTrue(hook.isFilled(id));
        assertEq(hook.refunds(swapper, a) + hook.refunds(swapper, b), 0);
        vm.prank(alice);
        hook.claimLimit(id, alice);
    }
}
