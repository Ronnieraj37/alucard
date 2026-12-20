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

    /// @notice A pool pushed past the band is not believed: no price condition is true there, and nothing that trades runs.
    function testFuzz_pushedPastTheBand_nothingThatTradesRuns(int256 market, int256 push, int24 below, int24 above) public {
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
            _config(_exitAt(link + below, true, true), _exitAt(link + above, true, false))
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

    /// @notice There, an exit that only takes liquidity out goes by Chainlink's price alone, whatever the pool says.
    function testFuzz_pushedPastTheBand_aPlainExitGoesByChainlink(int256 market, int256 push, int24 level) public {
        _go(home, int24(bound(market, -3000, 3000)));
        (, int24 link) = prices.pairTick(Currency.unwrap(c0), Currency.unwrap(c1));
        int24 mid = link / 60 * 60;
        level = link + int24(bound(level, -3000, 3000));
        uint256 rule = _exitAt(level, false, false);
        uint256 id = _open(alice, home, mid - 600, mid + 600, 10_000e18, _config(rule, rule));
        _wait(2 minutes);
        int256 by = bound(push, 201, 1000);
        _push(home, link + int24(push % 2 == 0 ? by : -by));
        assertEq(pilot.whyNot(id, false) == 0, link < level, "lower");
        assertEq(pilot.whyNot(id, true) == 0, link >= level, "upper");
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

    // ------------------------------------------------------------------ pools

    /// @notice A pool with a token nobody listed is refused, also after a stranger measured storage: that once listed the
    /// price list's own address, and one rule reading such a pool made every keeper's scan of that page fail.
    function test_aPoolOfAnUnlistedToken_isRefused_evenAfterMeasuring() public {
        vm.prank(bob);
        prices.measureStorage();
        Currency fake = Currency.wrap(address(prices));
        (Currency a, Currency b) = fake < c0 ? (fake, c0) : (c0, fake);
        PoolKey memory k = PoolKey(a, b, 3000, 60, IHooks(address(0)));
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
        vm.expectRevert(IRuleBook.TokenNotAllowed.selector);
        book.registerPool(k);
    }

    function test_aPoolThatDoesNotExist_isRefused() public {
        vm.expectRevert(IRuleBook.UnknownPool.selector);
        book.registerPool(PoolKey(c0, c1, 500, 10, IHooks(address(0))));
    }

    /// @notice A pool with a hook is refused until the price list's owner, and nobody else, allows that hook.
    function test_onlyThePriceListsOwner_allowsAHook() public {
        address hook = 0xabc0000000000000000000000000000000000000; // no permission bits: never called
        PoolKey memory k = PoolKey(c0, c1, 0x800000, 60, IHooks(hook)); // a hook with no flags needs a dynamic fee
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
        vm.expectRevert(IRuleBook.PoolNotAllowed.selector);
        book.registerPool(k);
        vm.prank(bob);
        vm.expectRevert(IRuleBook.NotOwner.selector);
        book.allowHook(hook);
        book.allowHook(hook);
        assertGt(book.registerPool(k), 0);
    }

    function test_poolState_isUniswaps() public {
        _go(home, 777);
        (uint160 p, int24 tick, uint128 liq) = book.poolState(homeIndex);
        (uint160 p0, int24 t0,,) = poolManager.getSlot0(home.toId());
        assertEq(p, p0);
        assertEq(tick, t0);
        assertEq(liq, poolManager.getLiquidity(home.toId()));
    }

    // ------------------------------------------------------------------ fees as a condition

    /// @dev Trades up and down through the range: about 0.3% of the position in fees each time.
    function _trade(uint256 times) internal {
        for (uint256 i; i < times; ++i) {
            _push(home, 239);
            _push(home, 0);
        }
    }

    /// @dev An exit of everything on one condition about the fees.
    function _exitOnFees(uint8 checker, int24 bps) internal view returns (uint256) {
        OrderState.Side memory s = book.decode(_exitAt(1, false, false));
        s.checker = checker;
        s.value = bps;
        return book.encode(s);
    }

    /// @notice The fees a condition reads are the fees Uniswap pays out: two $1 tokens, so amounts are dollars.
    function testFuzz_feeBps_isWhatUniswapPays(uint256 times) public {
        uint256 id = _plain(alice, home, -240, 240, 10_000e18);
        _trade(bound(times, 1, 8));
        (bool ok, uint256 bps) = book.feeBps(address(positionManager), id, homeIndex, -240, 240);
        assertTrue(ok);

        uint256 b0 = c0.balanceOf(alice);
        uint256 b1 = c1.balanceOf(alice);
        _takeOut(id, 0);
        uint256 fees = c0.balanceOf(alice) - b0 + c1.balanceOf(alice) - b1;
        b0 = c0.balanceOf(alice);
        b1 = c1.balanceOf(alice);
        _takeOut(id, 10_000e18);
        uint256 value = c0.balanceOf(alice) - b0 + c1.balanceOf(alice) - b1;
        assertGt(fees, 0);
        assertApproxEqAbs(bps, fees * 10_000 / value, 1);

        (ok,) = book.feeBps(address(positionManager), id, homeIndex, -240, 240);
        assertFalse(ok, "an empty position has no rate");
    }

    function _takeOut(uint256 id, uint256 liquidity) internal {
        bytes[] memory p = new bytes[](2);
        p[0] = abi.encode(id, liquidity, uint128(0), uint128(0), bytes(""));
        p[1] = abi.encode(home.currency0, home.currency1, alice);
        vm.prank(alice);
        positionManager.modifyLiquidities(
            abi.encode(abi.encodePacked(uint8(Actions.DECREASE_LIQUIDITY), uint8(Actions.TAKE_PAIR)), p),
            vm.getBlockTimestamp()
        );
    }

    /// @notice "When it has earned 1%": waits while it has earned less, then runs.
    function test_feesEarned_runsOnceTheyReachTheLevel() public {
        uint256 id = _open(alice, home, -240, 240, 10_000e18, _config(0, _exitOnFees(OrderState.CHECK_FEES, 100)));
        _wait(5 minutes);
        _trade(1);
        assertEq(pilot.whyNot(id, true), IAutopilot.ConditionNotMet.selector, "0.3% is not 1%");
        _trade(4);
        assertEq(pilot.whyNot(id, true), bytes4(0));
        pilot.run(id, true, runner);
        assertEq(_liq(id), 0);
    }

    /// @notice "When it earns under 10% a year": not judged in the first hour, not while it earns more, then runs.
    function test_earnsTooLittle_isJudgedAfterAnHour() public {
        uint256 id = _open(alice, home, -240, 240, 10_000e18, _config(_exitOnFees(OrderState.CHECK_APR, 1000), 0));
        _wait(59 minutes);
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector, "too early to say");
        _trade(1);
        _wait(1 days);
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector, "0.3% in a day is over 100% a year");
        _wait(30 days);
        assertEq(pilot.whyNot(id, false), bytes4(0), "0.3% in a month is under 4% a year");
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
    }
}
