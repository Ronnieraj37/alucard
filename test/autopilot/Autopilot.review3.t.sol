// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import "../shared/AutopilotFixture.sol";

/// @notice What the review of 28 December 2026 found. Each test failed before its fix.
contract Review3Test is AutopilotFixture {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using CurrencyLibrary for Currency;

    /// @dev A side that moves at a level of the pool's (or Chainlink's) price.
    function _move(uint8 checker, int24 tick) internal view returns (uint256) {
        OrderState.Side memory s = book.decode(_moveAt(tick, false, false, false));
        s.checker = checker;
        return book.encode(s);
    }

    function _side(uint256 word, uint8 checker, int24 value) internal view returns (OrderState.Side memory s) {
        s = book.decode(word);
        (s.checker, s.value) = (checker, value);
    }

    function _attachReverts(uint256 id, IAutopilot.Config memory c) internal {
        vm.prank(alice);
        nft.approve(address(pilot), id);
        _attachFails(alice, id, c);
    }

    // ------------------------------------------------------------------ out and back at one price, across two pools

    function test_aWayOutAndBackAtOnePrice_isRefused_acrossPoolsOfAPair() public {
        PoolKey memory cheap = _pool(c0, c1, 500, 10, Constants.SQRT_PRICE_1_1, 1_000_000e18);
        uint256 id = _plain(alice, home, -600, 600, 10_000e18);
        IAutopilot.Config memory c;
        for (uint8 kind = OrderState.CHECK_TICK; kind <= OrderState.CHECK_LINK; kind += 3) {
            c = _config(0, _move(kind, 100));
            (c.legs, c.parkId, c.awayLower) = (2, _parkNft(alice, cheap, -1200, 1200), _move(kind, 200));
            _attachReverts(id, c);
        }
        c.awayLower = _move(OrderState.CHECK_LINK, 100); // out at 100 and up, back below 100: never both
        c.upper = _move(OrderState.CHECK_LINK, 100);
        _attach(alice, id, c);
    }

    // ------------------------------------------------------------------ dust between the price and the range

    function test_dustBeforeTheRange_doesNotStopAMove() public {
        PoolKey memory k = _pool(c0, c1, 100, 1, Constants.SQRT_PRICE_1_1, 1_000_000e18);
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        uint256 park = _parkNft(alice, k, -636, -436);
        IAutopilot.Config memory c = _config(_moveAt(-300, false, false, false), 0);
        (c.legs, c.parkId, c.awayUpper) = (2, park, _moveAt(-100, false, false, false));
        uint256 id = _open(alice, k, -240, 240, 200_000e18, c);
        _go(k, -400);
        for (int24 i = 1; i <= 17; ++i) {
            _plain(bob, k, -400 - 2 * i, -399 - 2 * i, 1e6);
        }
        uint256 before = _liq(park);
        pilot.run(id, false, runner);
        assertGt(_liq(park), before);
        assertEq(_liq(id), 0);
    }

    // ------------------------------------------------------------------ someone approved after the rule was set

    function test_aMoveWaits_whileSomeoneElseIsApprovedForEitherPosition() public {
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        uint256 park = _parkNft(alice, home, -240, 240);
        IAutopilot.Config memory c = _config(_moveAt(-100, false, false, false), 0);
        (c.legs, c.parkId, c.awayUpper) = (2, park, _moveAt(0, false, false, false));
        uint256 id = _open(alice, home, -600, 600, 100_000e18, c);
        _go(home, -110);
        uint256[2] memory both = [park, id];
        for (uint256 i; i < 2; ++i) {
            vm.prank(alice);
            nft.approve(bob, both[i]);
            assertEq(pilot.whyNot(id, false), Steps.NotApproved.selector);
            vm.expectRevert(Steps.NotApproved.selector);
            pilot.run(id, false, runner);
            vm.prank(alice);
            nft.approve(address(0), both[i]);
        }
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
    }

    // ------------------------------------------------------------------ a fee rate that is never measured

    function test_aFeeRate_isNotStarvedByTheOtherSide() public {
        uint256 id = _plain(alice, home, -600, 600, 100_000e18);
        uint256 apr = book.encode(_side(_exitAt(0, false, false), OrderState.CHECK_APR, 20_000)); // under 200% a year
        OrderState.Side memory s = _side(_compound(120), OrderState.CHECK_FEES, 1);
        _attachReverts(id, _config(apr, book.encode(s))); // 0.01% of fees come in within the hour

        // a short timer, joined with "and" to something that stays true
        s = book.decode(_compound(30));
        (s.combine, s.checker2, s.value2, s.shape) = (OrderState.COMBINE_AND, OrderState.CHECK_LINK, -5000, 1);
        _attachReverts(id, _config(apr, book.encode(s)));

        // slow enough: 1% of fees, or a short timer joined to a slow one
        s = _side(_compound(120), OrderState.CHECK_FEES, 100);
        _attach(alice, id, _config(apr, book.encode(s)));
        (s.combine, s.checker2, s.value2) = (OrderState.COMBINE_AND, OrderState.CHECK_TIME, 5);
        bytes memory rule = abi.encode(_config(apr, book.encode(s)));
        vm.prank(alice);
        pilot.setRule(id, rule);
    }

    // ------------------------------------------------------------------ pushes inside and outside the band

    function test_aPush_doesNotCompleteAHold() public {
        OrderState.Side memory s = book.decode(_exitAt(-300, true, true));
        s.holdMinutes = 60;
        uint256 id = _open(alice, home, -600, 600, 10_000e18, _config(book.encode(s), 0));
        _go(home, -310);
        pilot.poke(id, false);
        _go(home, -250); // it recovers, and nobody notes it
        _wait(2 hours);
        _push(home, -302);
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector);
        _go(home, -310);
        assertEq(pilot.whyNot(id, false), bytes4(0));
    }

    function test_aTrailRemembersChainlinksPrice_whileThePoolIsAway() public {
        uint256 trail = book.encode(_side(_exitAt(0, false, false), OrderState.CHECK_TRAIL, 300));
        uint256 id = _open(alice, home, -6000, 6000, 10_000e18, _config(trail, 0));
        _go(home, 1000);
        _push(home, 1300); // held 3% over Chainlink while the price is at its highest
        pilot.poke(id, false);
        assertApproxEqAbs(book.decode(pilot.ruleOf(id).lower).best, 1000, 2);
        _go(home, 500);
        assertEq(pilot.whyNot(id, false), bytes4(0));
    }

    /// Inside a pool's fee nobody earns anything by undoing a push: with a fee over the band, one push would hold a rule up.
    function test_aPoolWithAFeeOverTheBand_isRefused() public {
        PoolKey memory k = _pool(c0, c1, 20_000, 200, Constants.SQRT_PRICE_1_1, 100_000e18); // 2%: the band
        _open(alice, k, -1000, 1000, 10_000e18, _config(_exitAt(-20, true, true), 0));
        k = _pool(c0, c1, 20_100, 200, Constants.SQRT_PRICE_1_1, 100_000e18);
        uint256 id = _plain(alice, k, -1000, 1000, 10_000e18);
        _attachReverts(id, _config(_exitAt(-20, true, true), 0));
    }

    // ------------------------------------------------------------------ what a move to plain tokens is paid

    function test_movingToPlainTokens_isPaidItsOwnGas() public view {
        assertEq(prices.runGas(IPrices.Run.Wait, false, 1), 700_000);
        assertLt(prices.runGas(IPrices.Run.Wait, false, 1), prices.runGas(IPrices.Run.Move, false, 1));
    }
}
