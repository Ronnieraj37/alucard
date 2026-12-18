// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {StdStorage, stdStorage} from "forge-std/StdStorage.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {Prices} from "../src/Prices.sol";
import {IPrices} from "../src/interfaces/IPrices.sol";
import {PriceMath} from "../src/libraries/PriceMath.sol";
import {MockAggregator} from "../src/testnet/MockAggregator.sol";
import {MockL1FeeOracle} from "./mocks/MockL1FeeOracle.sol";

contract PricesTest is Test {
    using stdStorage for StdStorage;

    Prices prices;

    function setUp() public {
        prices = new Prices(address(this), address(0), address(0));
    }

    function _token(uint8 decimals, int256 usd8) internal returns (address token) {
        token = address(new MockERC20("T", "T", decimals));
        prices.list(token, address(new MockAggregator(8, usd8)), 1 hours, false);
    }

    /// @notice The two ways Prices reads Chainlink agree: the pool tick it gives for a pair, and the USD value of each
    /// token. A token0 amount and what it is worth in token1 at that tick have the same USD value, within one tick
    /// (0.01%) and rounding.
    function testFuzz_pairTick_agreesWithUsd(uint8 dec0, uint8 dec1, uint256 usd0, uint256 usd1) public {
        dec0 = uint8(bound(dec0, 6, 18));
        dec1 = uint8(bound(dec1, 6, 18));
        // $0.0001 to $1,000,000 a token
        usd0 = bound(usd0, 1e4, 1e14);
        usd1 = bound(usd1, 1e4, 1e14);
        address t0 = _token(dec0, int256(usd0));
        address t1 = _token(dec1, int256(usd1));
        (bool ok, int24 tick) = prices.pairTick(t0, t1);
        assertTrue(ok);
        // enough of token0 that what it is worth in token1 is at least 1e12 raw units: the comparison is about the tick,
        // not about rounding the token1 amount to a whole unit
        uint256 amount0 = 1_000_000 * 10 ** dec0;
        uint256 amount1 = PriceMath.in1(amount0, TickMath.getSqrtPriceAtTick(tick));
        while (amount1 < 1e12) {
            amount0 *= 1000;
            amount1 = PriceMath.in1(amount0, TickMath.getSqrtPriceAtTick(tick));
        }
        (, uint256 v0) = prices.usd(t0, amount0);
        (, uint256 v1) = prices.usd(t1, amount1);
        assertApproxEqRel(v1, v0, 2.5e14, "the tick and the USD prices disagree"); // 0.025%
    }

    /// @notice A runner who sets a high gas price is paid for at most three times the base fee, plus the margin.
    function testFuzz_gasCost_cappedAtThreeTimesTheBaseFee(uint256 units, uint256 baseFee, uint256 gasPrice) public {
        prices.list(address(0), address(new MockAggregator(8, 2000e8)), 1 hours, false);
        units = bound(units, 0, 10_000_000);
        baseFee = bound(baseFee, 0, 1000 gwei);
        gasPrice = bound(gasPrice, baseFee, 100_000 gwei);
        vm.fee(baseFee);
        vm.txGasPrice(gasPrice);
        (bool ok, uint256 cost) = prices.gasCost(units, 1);
        assertTrue(ok);
        uint256 paidPrice = gasPrice < 3 * baseFee ? gasPrice : 3 * baseFee;
        (, uint256 expected) = prices.usd(address(0), units * paidPrice * 12_000 / 10_000);
        assertApproxEqAbs(cost, expected, 1);
    }

    /// @notice On an OP Stack chain, the members of a group share one L1 fee: together they pay it once.
    /// On a chain where a new slot costs the usual 22,100 nothing is added, and measuring again changes nothing.
    function test_measureStorage_findsNothingHere() public {
        assertEq(prices.storageGas(), 0);
        prices.measureStorage();
        assertEq(prices.storageGas(), 0);
        assertEq(prices.runGas(IPrices.Run.Exit, false, 1), 480_000);
        assertEq(prices.runGas(IPrices.Run.Follow, true, 1), 1_450_000);
        assertEq(prices.runGas(IPrices.Run.Member, false, 5), 320_000);
    }

    /// Only the write is measured: on a normal chain that is 22,100 gas and a few pushes.
    function test_measureStorage_countsOnlyTheWrite() public {
        stdstore.target(address(prices)).sig("storageGas()").checked_write(uint256(0));
        uint256 before = gasleft();
        prices.measureStorage();
        assertGt(before - gasleft(), 22_100, "a new slot is written");
        // with the 22,100 taken away nothing is left above the 1,000 that are ignored
        assertEq(prices.storageGas(), 0);
    }

    /// Nobody can lower it: too little gas, or a chain that looks cheaper for once, leaves it as it is.
    function testFuzz_measureStorage_neverGoesDown(uint32 gas) public {
        stdstore.target(address(prices)).sig("storageGas()").checked_write(uint256(88_000));
        (bool ok,) =
            address(prices).call{gas: bound(gas, 30_000, 1_000_000)}(abi.encodeCall(IPrices.measureStorage, ()));
        ok;
        assertEq(prices.storageGas(), 88_000);
        assertEq(prices.runGas(IPrices.Run.Exit, false, 1), 480_000 + 3 * 88_000);
        assertEq(prices.runGas(IPrices.Run.Follow, false, 1), 1_250_000 + 14 * 88_000);
    }

    function testFuzz_gasCost_l1FeeSharedOnce(uint256 fee, uint8 shares) public {
        fee = bound(fee, 0, 1 ether);
        shares = uint8(bound(shares, 1, 50));
        Prices op = new Prices(address(this), address(0), address(new MockL1FeeOracle(fee)));
        op.list(address(0), address(new MockAggregator(8, 2000e8)), 1 hours, false);
        vm.fee(0);
        vm.txGasPrice(0);
        (, uint256 one) = op.gasCost(0, 1);
        (, uint256 part) = op.gasCost(0, shares);
        assertLe(part * shares, one);
        assertApproxEqAbs(part * shares, one, uint256(shares) * 2);
    }

    /// @notice An old, zero, negative or huge answer is no price, and so is a feed that reverts.
    function testFuzz_badAnswersAreNoPrice(int256 answer, uint256 age) public {
        MockAggregator feed = new MockAggregator(8, 1e8);
        address token = address(new MockERC20("T", "T", 18));
        prices.list(token, address(feed), 1 hours, false);
        vm.warp(10 days);
        age = bound(age, 0, 5 days);
        feed.setUpdatedAt(block.timestamp - age);
        feed.setAnswer(answer);
        (bool ok,) = prices.usd(token, 1e18);
        bool good = answer > 0 && uint256(answer) <= type(uint96).max && age <= 1 hours;
        assertEq(ok, good);
        feed.setBroken(true);
        (ok,) = prices.usd(token, 1e18);
        assertFalse(ok);
    }

    function test_onlyTheOwnerLists() public {
        address token = address(new MockERC20("T", "T", 18));
        address feed = address(new MockAggregator(8, 1e8));
        vm.prank(makeAddr("someone"));
        vm.expectRevert(IPrices.NotOwner.selector);
        prices.list(token, feed, 1 hours, false);
    }

    /// @notice Only the owner lists tokens. Measuring writes to a slot of its own, however often anyone calls it: it once
    /// landed on the list itself, and the second call listed this contract's own address as a token.
    function test_measuringNeverListsAToken() public {
        address feed = address(new MockAggregator(8, 1e8));
        for (uint256 i; i < 20; ++i) {
            vm.prank(makeAddr("someone"));
            prices.measureStorage();
            assertFalse(prices.isListed(address(prices)), "a stranger listed a token");
        }
        assertEq(prices.tokens().length, 0);
        assertEq(prices.owner(), address(this));
        assertEq(prices.pendingOwner(), address(0));
        prices.list(address(new MockERC20("T", "T", 18)), feed, 1 hours, false);
        assertEq(prices.tokens().length, 1);
    }

    /// @notice An exit costs its owner no more because the runner called it a group: not with one member, not with many.
    function testFuzz_aGroupNeverPaysMoreThanSingleExits(uint256 members, uint256 storageGas) public {
        members = bound(members, 1, 1000);
        stdstore.target(address(prices)).sig("storageGas()").checked_write(bound(storageGas, 0, 1_000_000));
        assertLe(prices.runGas(IPrices.Run.Member, false, members), prices.runGas(IPrices.Run.Exit, false, 1));
    }

    /// @notice The list changes hands in two steps, so it cannot be sent to an address nobody holds.
    function test_ownership_movesOnlyWhenTheNewOwnerAccepts() public {
        address next = makeAddr("next");
        vm.prank(next);
        vm.expectRevert(IPrices.NotOwner.selector);
        prices.transferOwnership(next);

        prices.transferOwnership(next);
        assertEq(prices.owner(), address(this), "not before they accept");
        vm.prank(makeAddr("someone"));
        vm.expectRevert(IPrices.NotOwner.selector);
        prices.acceptOwnership();

        vm.prank(next);
        prices.acceptOwnership();
        assertEq(prices.owner(), next);
        address token = address(new MockERC20("T", "T", 18));
        address feed = address(new MockAggregator(8, 1e8));
        vm.expectRevert(IPrices.NotOwner.selector);
        prices.list(token, feed, 1 hours, false); // the old owner is out
        vm.prank(next);
        vm.expectRevert(IPrices.NotOwner.selector);
        prices.acceptOwnership(); // an offer is used once
    }

    /// @notice A feed that could not be used is refused when it is listed: it can never be replaced later.
    function test_aFeedThatDoesNotWork_isRefused() public {
        address token = address(new MockERC20("T", "T", 18));
        MockAggregator good = new MockAggregator(8, 1e8);
        vm.expectRevert(IPrices.BadFeed.selector);
        prices.list(token, address(good), 0, false); // no age an answer may have
        MockAggregator precise = new MockAggregator(19, 1e19);
        vm.expectRevert(IPrices.BadFeed.selector);
        prices.list(token, address(precise), 1 hours, false);
        MockAggregator zero = new MockAggregator(8, 0);
        vm.expectRevert(IPrices.BadFeed.selector);
        prices.list(token, address(zero), 1 hours, false);
        MockAggregator old = new MockAggregator(8, 1e8);
        vm.warp(10 days);
        old.setUpdatedAt(block.timestamp - 2 hours);
        vm.expectRevert(IPrices.BadFeed.selector);
        prices.list(token, address(old), 1 hours, false);
        address odd = address(new MockERC20("T", "T", 19));
        vm.expectRevert(IPrices.BadFeed.selector);
        prices.list(odd, address(good), 1 hours, false);
        prices.list(token, address(good), 1 hours, false);
    }

    /// @notice On a layer 2, no price is believed while the sequencer is down, for an hour after it is back, or when
    /// its feed cannot be read.
    function testFuzz_sequencer_noPriceUntilAnHourAfterItIsBack(bool down, uint256 ago) public {
        vm.warp(10 days);
        MockAggregator sequencer = new MockAggregator(0, down ? int256(1) : int256(0));
        Prices l2 = new Prices(address(this), address(sequencer), address(0));
        address token = address(new MockERC20("T", "T", 18));
        address quote = address(new MockERC20("Q", "Q", 18));
        l2.list(token, address(new MockAggregator(8, 5e8)), 1 hours, false);
        l2.list(quote, address(new MockAggregator(8, 1e8)), 1 hours, false);
        ago = bound(ago, 0, 5 days);
        sequencer.setUpdatedAt(block.timestamp - ago); // when it last went down or came back
        bool expected = !down && ago >= 1 hours;
        (bool ok, uint256 value) = l2.usd(token, 1e18);
        assertEq(ok, expected);
        if (ok) assertEq(value, 5e8);
        (ok,) = l2.pairTick(token, quote);
        assertEq(ok, expected);
        sequencer.setBroken(true);
        (ok,) = l2.usd(token, 1e18);
        assertFalse(ok);
    }

    /// @notice The narrow band is for two stablecoins only.
    function test_theNarrowBand_needsTwoStablecoins() public {
        address a = address(new MockERC20("A", "A", 18));
        address b = address(new MockERC20("B", "B", 6));
        prices.list(a, address(new MockAggregator(8, 1e8)), 1 hours, true);
        prices.list(b, address(new MockAggregator(8, 1e8)), 1 hours, true);
        address c = _token(18, 1e8);
        assertEq(prices.bandOf(a, b), 50);
        assertEq(prices.bandOf(a, c), 200);
        assertEq(prices.bandOf(c, b), 200);
    }
}
