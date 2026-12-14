// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "./shared/AutopilotFixture.sol";

/// @notice The price checks every run depends on, over random markets and pushes.
contract RuleBookTest is AutopilotFixture {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint24 homeIndex;

    function setUp() public override {
        super.setUp();
        homeIndex = book.registerPool(home);
    }

    /// @dev The market goes to `market`, then someone pushes the pool `push` ticks away from it.
    function _scene(int256 market, int256 push) internal returns (int24 pool, int24 link) {
        _go(home, int24(bound(market, -5000, 5000)));
        (, link) = prices.pairTick(Currency.unwrap(c0), Currency.unwrap(c1));
        _push(home, link + int24(bound(push, -1000, 1000)));
        (, pool,,) = poolManager.getSlot0(home.toId());
    }

    function _gap(int24 a, int24 b) internal pure returns (uint256) {
        return a > b ? uint256(int256(a) - b) : uint256(int256(b) - a);
    }

    /// @notice A swap never sells for less than the owner's slippage below Chainlink's price, or below the pool's,
    /// however the pool was pushed.
    function testFuzz_swapLimit_neverWorseThanSlippageFromEither(
        int256 market,
        int256 push,
        uint8 slippage,
        bool zeroForOne
    ) public {
        (int24 pool, int24 link) = _scene(market, push);
        slippage = uint8(bound(slippage, 1, 100));
        int24 limit = TickMath.getTickAtSqrtPrice(book.swapLimit(home, zeroForOne, slippage));
        int256 slip = int256(uint256(slippage)) * 10;
        if (zeroForOne) {
            // selling token0: the price falls, the limit is a floor
            assertGe(limit, int256(link) - slip - 1, "below Chainlink by more than the slippage");
            assertGe(limit, int256(pool) - slip - 1, "below the pool by more than the slippage");
        } else {
            assertLe(limit, int256(link) + slip, "above Chainlink by more than the slippage");
            assertLe(limit, int256(pool) + slip, "above the pool by more than the slippage");
        }
    }

    /// @notice Liquidity goes in only near Chainlink: within the band and the owner's slippage.
    function testFuzz_checkDeposit_onlyNearChainlink(int256 market, int256 push, uint8 slippage) public {
        (int24 pool, int24 link) = _scene(market, push);
        slippage = uint8(bound(slippage, 1, 100));
        bool near = _gap(pool, link) <= 200 && _gap(pool, link) <= uint256(slippage) * 10;
        if (!near) vm.expectRevert(IRuleBook.PriceMoved.selector);
        book.checkDeposit(home, slippage);
    }

    /// @notice A pool pushed past the band is not believed: no price condition is true there, and nothing runs.
    function testFuzz_pushedPastTheBand_nothingRuns(int256 market, int256 push, int24 below, int24 above) public {
        _go(home, int24(bound(market, -3000, 3000)));
        (, int24 link) = prices.pairTick(Currency.unwrap(c0), Currency.unwrap(c1));
        int24 mid = link / 60 * 60;
        // a stop-loss and a take-profit anywhere around the price
        below = int24(bound(below, -3000, 3000));
        above = int24(bound(above, -3000, 3000));
        uint256 id = _open(
            alice,
            home,
            mid - 600,
            mid + 600,
            10_000e18,
            _config(_exitAt(link + below, false, false), _exitAt(link + above, false, false))
        );
        _wait(2 minutes); // past MIN_GAP: the pushed price is the only reason left
        int256 by = bound(push, 201, 1000);
        _push(home, link + int24(push % 2 == 0 ? by : -by));
        (bool ok,) = book.tickOf(homeIndex);
        assertFalse(ok, "a pushed pool was believed");
        assertFalse(book.met(pilot.lookOf(id, false)), "a condition was met at a pushed price");
        assertFalse(book.met(pilot.lookOf(id, true)), "a condition was met at a pushed price");
        assertEq(pilot.whyNot(id, false), IAutopilot.PriceMoved.selector);
        assertEq(pilot.whyNot(id, true), IAutopilot.PriceMoved.selector);
    }

    /// @notice With nothing removed, a side only sends the fees out: one that also keeps them, swaps or adds could
    /// never run (it would always find nothing to move), so it is refused when it is set.
    function test_removingNothing_onlySendsTheFeesOut() public {
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_TIME;
        s.value = 60;
        s.repeat = true;
        s.actions = OrderState.ACT_REMOVE; // collect and send the fees: fine
        book.checkSide(book.encode(s), true, homeIndex, OrderState.LEG_RANGE, false);
        uint8[3] memory extra = [OrderState.ACT_ADD, OrderState.ACT_KEEP_FEES, OrderState.ACT_SWAP];
        for (uint256 i; i < extra.length; ++i) {
            s.actions = OrderState.ACT_REMOVE | extra[i];
            uint256 word = book.encode(s);
            vm.expectRevert(IRuleBook.InvalidSide.selector);
            book.checkSide(word, true, homeIndex, OrderState.LEG_RANGE, false);
        }
    }
}

