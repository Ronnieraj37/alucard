// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "../shared/AutopilotFixture.sol";
import {IAlucardCondition} from "../../src/interfaces/IAlucardCondition.sol";

/// @dev An owner's condition contract that says what it is told to.
contract Says is IAlucardCondition {
    bool yes = true;

    function set(bool y) external {
        yes = y;
    }

    function isMet(address, uint256, bool) external view returns (bool) {
        return yes;
    }
}

/// @notice One test for each problem the third pass of the December 2026 review found (audits/README.md), in the code as
/// it was after the first two passes' fixes. Each failed before its fix.
contract Review2Test is AutopilotFixture {
    using CurrencyLibrary for Currency;
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    uint256 constant L = 10_000e18;

    function _all(address who) internal {
        vm.startPrank(who);
        nft.setApprovalForAll(address(pilot), true);
        poolManager.setOperator(address(pilot), true);
        vm.stopPrank();
    }

    /// @dev Refused for the rule itself: everything it needs is approved, and the same rule without `the problem` is not.
    function _refused(uint256 id, IAutopilot.Config memory c) internal {
        _all(alice);
        _attachFails(alice, id, c);
    }

    function _accepted(uint256 id, IAutopilot.Config memory c) internal {
        _all(alice);
        vm.prank(alice);
        INotifier(address(positionManager)).subscribe(id, address(pilot), abi.encode(c));
        assertTrue(_hasRule(id));
    }

    function _part(uint8 checker, int24 value, uint16 bps, uint24 step) internal pure returns (OrderState.Side memory s) {
        (s.checker, s.value, s.removeBps, s.shape) = (checker, value, bps, step);
        (s.actions, s.repeat) = (OrderState.ACT_REMOVE, true);
    }

    function _two(uint8 legs, uint256 out, uint256 backLower, uint256 backUpper)
        internal
        pure
        returns (IAutopilot.Config memory c)
    {
        c = _config(out, 0);
        (c.legs, c.awayLower, c.awayUpper) = (legs, backLower, backUpper);
    }

    function _value(address who) internal view returns (uint256) {
        return c0.balanceOf(who) + c1.balanceOf(who);
    }

    // ------------------------------------------------------------------ who may attach

    /// @dev Someone approved for one position could attach a rule of their own, which outlived the approval.
    function test_whileSomeoneElseIsApproved_noRuleIsAttached() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        address helper = makeAddr("helper");
        vm.startPrank(alice);
        nft.setApprovalForAll(address(pilot), true);
        nft.approve(helper, id);
        vm.stopPrank();
        IAutopilot.Config memory c = _config(0, _exitAt(-1, false, false));
        _attachFails(helper, id, c);
        vm.prank(alice);
        nft.approve(address(0), id);
        _accepted(id, c);
    }

    // ------------------------------------------------------------------ pushing the pool

    /// @dev A take-profit that steps was sold round by round, each time for the price of one push.
    function test_aRepeatingExit_waitsForChainlink() public {
        OrderState.Side memory s = _part(OrderState.CHECK_TICK, 50, 2500, 1);
        uint256 id = _open(alice, home, -600, 600, L, _config(0, book.encode(s)));
        _wait(5 minutes);
        _push(home, 120);
        assertEq(pilot.whyNot(id, true), IAutopilot.ConditionNotMet.selector, "a push alone sells nothing");
        _go(home, 130);
        pilot.run(id, true, runner);
        assertApproxEqRel(_liq(id), L * 3 / 4, 1e12, "the market itself does");
    }

    function test_outAndBackIntoTheSameRange_isRefused() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        OrderState.Side memory s = _part(OrderState.CHECK_TRAIL, 50, 10_000, 0);
        s.actions = OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES | OrderState.ACT_ADD;
        _refused(id, _config(book.encode(s), 0));
        s.removeBps = 100; // nor a little of it, to compound at a move's fee
        _refused(id, _config(book.encode(s), 0));
        _accepted(id, _config(0, _compound(60)));
    }

    /// @dev Where the owner is nearly all of the pool's liquidity, anyone could hold its price far away for gas alone.
    function test_anExitWithoutASale_runsWhileThePoolIsFarFromChainlink() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-100, false, false), _exitAt(200, true, true)));
        _go(home, -50);
        _push(home, 3000);
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector, "Chainlink does not say so yet");
        feedOf[c0].setAnswer(0.985e8); // the market fell through the level, the pool is held elsewhere
        assertEq(pilot.whyNot(id, true), IAutopilot.PriceMoved.selector, "one that sells still waits");
        uint256 before = _value(alice);
        uint256 worth = book.worth(home, -240, 240, uint128(L));
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
        // what it was worth at the real price is the least it got
        uint256 got = c0.balanceOf(alice) * 985 / 1000 + c1.balanceOf(alice);
        assertGt(got, 0);
        assertGt(_value(alice) - before, worth * 1e10 * 98 / 100);
    }

    /// @dev Nor does it run on a price nobody vouches for.
    function test_anExitWithoutASale_needsAChainlinkPrice() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-100, false, false), 0));
        _go(home, -110);
        assertEq(pilot.whyNot(id, false), bytes4(0));
        feedOf[c0].setAnswer(0);
        assertEq(pilot.whyNot(id, false), IAutopilot.PriceMoved.selector);
    }

    /// @dev A hold of two conditions was kept while one of them could not be judged and the other was plainly false.
    function test_aHoldWithAnd_isForgottenWhenOneConditionIsFalse() public {
        book.registerPool(home);
        uint24 x = book.registerPool(other);
        OrderState.Side memory s = book.decode(_exitAt(-100, true, true));
        (s.combine, s.checker2, s.value2, s.checkPool2) = (OrderState.COMBINE_AND, OrderState.CHECK_TICK, 100, x);
        s.holdMinutes = 30;
        uint256 id = _open(alice, home, -600, 600, L, _config(book.encode(s), 0));
        _go(home, -110);
        pilot.poke(id, false);
        assertGt(pilot.ruleOf(id).armedLower, 0);
        _push(other, 3000); // cannot be judged now
        _go(home, 0); // and the first one is false
        pilot.poke(id, false);
        assertEq(pilot.ruleOf(id).armedLower, 0);
    }

    // ------------------------------------------------------------------ the second position

    /// @dev A contract subscribed to the second position stopped the first one's stop-loss as well.
    function test_theSecondPosition_cannotHoldUpAnExitFromTheFirst() public {
        uint256 park = _parkNft(alice, home, -1200, 1200);
        IAutopilot.Config memory c =
            _config(_exitAt(-100, false, false), _moveAt(100, false, false, false));
        (c.legs, c.parkId, c.awayLower) = (2, park, _moveAt(50, false, false, false));
        uint256 id = _plain(alice, home, -600, 600, L);
        _accepted(id, c);
        vm.prank(alice);
        nft.transferFrom(alice, bob, park);
        _go(home, 110);
        assertEq(pilot.whyNot(id, true), IAutopilot.OwnerChanged.selector, "the move needs it");
        _go(home, -110);
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
    }

    /// @dev A second position that went to someone else and came back served two rules at once.
    function test_aSecondPosition_servesOneRuleOnly() public {
        _all(alice);
        _all(bob);
        uint256 park = _parkNft(alice, home, -1200, 1200);
        IAutopilot.Config memory c = _config(_moveAt(-100, false, false, false), 0);
        (c.legs, c.parkId, c.awayUpper) = (2, park, _moveAt(1000, false, false, false));
        uint256 a = _plain(alice, home, -600, 600, L);
        uint256 d = _plain(alice, home, -600, 600, L);
        uint256 x = _plain(bob, home, -600, 600, L);
        _accepted(a, c);
        vm.prank(alice);
        nft.transferFrom(alice, bob, park);
        vm.prank(bob);
        INotifier(address(positionManager)).subscribe(x, address(pilot), abi.encode(c));
        vm.prank(bob);
        nft.transferFrom(bob, alice, park);
        _accepted(d, c);
        _go(home, -110);
        assertEq(pilot.whyNot(d, false), bytes4(0));
        assertEq(pilot.whyNot(a, false), IAutopilot.OwnerChanged.selector);
    }

    // ------------------------------------------------------------------ rules that run too often, or never

    function test_aWayOutAndAWayBackThatOverlap_areRefused() public {
        uint256 id = _plain(alice, home, -600, 600, L);
        uint256 out = _moveAt(100, false, true, true);
        _refused(id, _two(1, out, 0, _moveAt(-100, true, false, false))); // both true from -100 to 100
        _refused(id, _two(1, out, _moveAt(50, true, false, false), 0)); // both true below 50
        OrderState.Side memory s = book.decode(out);
        (s.checker, s.value) = (OrderState.CHECK_EDGE, 0); // leave below -600, come back above -700
        _refused(id, _two(1, book.encode(s), 0, _moveAt(-700, true, false, false)));
        _accepted(id, _two(1, book.encode(s), 0, _moveAt(-600, true, false, false)));
    }

    function test_aDistanceNoPriceReaches_isRefused() public {
        (int24 lo, int24 hi) = (TickMath.minUsableTick(60), TickMath.maxUsableTick(60));
        uint256 id = _plain(alice, home, lo, hi, L);
        OrderState.Side memory s = book.decode(_exitAt(0, false, false));
        s.checker = OrderState.CHECK_EDGE;
        _refused(id, _config(book.encode(s), 0));
        _refused(id, _config(0, book.encode(s)));
        _accepted(id, _config(_exitAt(-100, false, false), 0));
    }

    function test_aRuleWithBothSidesOff_isRefused_whateverItsUnusedBits() public {
        uint256 id = _plain(alice, home, -600, 600, L);
        for (uint256 bit = 203; bit < 206; ++bit) {
            _refused(id, _config(1 << bit, 0));
        }
    }

    /// @dev The other side collected the fees every half hour: their rate was never measured, and the exit never ran.
    function test_compoundingMoreOftenThanTheRateIsMeasured_isRefused() public {
        uint256 id = _plain(alice, home, -600, 600, L);
        OrderState.Side memory s = book.decode(_exitAt(0, false, false));
        (s.checker, s.value) = (OrderState.CHECK_APR, 500);
        _refused(id, _config(book.encode(s), _compound(119)));
        _accepted(id, _config(book.encode(s), _compound(120)));
    }

    /// @dev Fees could not be read while the pool was off, and counted as none.
    function test_aFeeRateRule_isNotAttachedWhileTheFeesCannotBeRead() public {
        uint256 id = _plain(alice, home, -600, 600, L);
        OrderState.Side memory s = book.decode(_exitAt(0, false, false));
        (s.checker, s.value) = (OrderState.CHECK_APR, 500);
        _push(home, 201);
        _refused(id, _config(book.encode(s), 0));
    }

    /// @dev The owner's contract may say yes for ever.
    function test_aRepeatingOwnCondition_needsAnotherThatEnds() public {
        uint256 id = _plain(alice, home, -600, 600, L);
        IAutopilot.Config memory c;
        OrderState.Side memory s = book.decode(_compound(60));
        (s.checker, s.value) = (OrderState.CHECK_EXTERNAL, 0);
        c = _config(0, book.encode(s));
        c.condition = address(new Says());
        _refused(id, c);
        (s.combine, s.checker2, s.value2) = (OrderState.COMBINE_OR, OrderState.CHECK_TIME, 60);
        c.upper = book.encode(s);
        _refused(id, c);
        s.combine = OrderState.COMBINE_AND;
        c.upper = book.encode(s);
        _accepted(id, c);
    }

    /// @dev Keepers would note each change of its mind for free.
    function test_aHoldOnAnOwnCondition_isRefused() public {
        uint256 id = _plain(alice, home, -600, 600, L);
        OrderState.Side memory s = book.decode(_exitAt(0, false, false));
        s.checker = OrderState.CHECK_EXTERNAL;
        IAutopilot.Config memory c = _config(book.encode(s), 0);
        c.condition = address(new Says());
        s.holdMinutes = 5;
        uint256 without = c.lower;
        c.lower = book.encode(s);
        _refused(id, c);
        c.lower = without;
        _accepted(id, c);
    }

    function test_poolsWithAHugeFee_areNotListed() public {
        PoolKey memory k = _pool(c0, c1, 100_001, 60, Constants.SQRT_PRICE_1_1, 1000e18);
        vm.expectRevert(IRuleBook.PoolNotAllowed.selector);
        book.registerPool(k);
        k = _pool(c0, c1, 100_000, 60, Constants.SQRT_PRICE_1_1, 1000e18);
        assertGt(book.registerPool(k), 0);
    }

    // ------------------------------------------------------------------ following the price

    /// @dev A range narrower than the gap between the pool and Chainlink is moved to hold both, when it can.
    function test_aNarrowFollow_opensARangeWithBothPrices() public {
        PoolKey memory k = _pool(c0, c1, 100, 1, Constants.SQRT_PRICE_1_1, 1_000_000e18);
        OrderState.Side memory s = book.decode(_followPrice(6));
        _all(alice);
        uint256 id = _open(alice, k, -20, 20, 100 * L, _config(book.encode(s), 0));
        _go(k, -40);
        _push(k, -50); // ten ticks below Chainlink: more than the six on that side
        uint256 next = positionManager.nextTokenId();
        pilot.run(id, false, runner);
        (, PositionInfo info) = positionManager.getPoolAndPositionInfo(next);
        (, int24 tick,,) = poolManager.getSlot0(k.toId());
        assertEq(info.tickUpper() - info.tickLower(), 12, "as wide as asked");
        assertLe(info.tickLower(), tick);
        assertLt(tick, info.tickUpper());
        assertLe(info.tickLower(), -41);
        assertLt(-41, info.tickUpper());
    }

    /// @dev Dust on 32 ticks made the plan guess the rest of the way, aim past the owner's limit, and fail every run.
    function test_dustOnEveryTick_doesNotStopAFollow() public {
        PoolKey memory k = _pool(c0, c1, 100, 1, Constants.SQRT_PRICE_1_1, 20 * L);
        _all(alice);
        uint256 id = _open(alice, k, -400, 400, 20 * L, _config(_followPrice(400), 0));
        _go(k, -450);
        for (int24 i = 1; i <= 40; ++i) {
            _plain(bob, k, -450 + 2 * i, -449 + 2 * i, 1e12);
            _plain(bob, k, -450 - 2 * i, -449 - 2 * i, 1e12);
        }
        pilot.run(id, false, runner);
        assertGt(_liq(positionManager.nextTokenId() - 1), 0);
    }

    // ------------------------------------------------------------------ money

    /// @dev Moving to plain tokens is leaving: it cost a third of an exit.
    function test_movingToPlainTokens_costsWhatAnExitCosts() public {
        _all(alice);
        uint256 a = _open(alice, home, -600, 600, L, _config(_exitAt(-100, true, true), 0));
        uint256 b =
            _open(alice, home, -600, 600, L, _two(1, _moveAt(-100, false, true, true), 0, _moveAt(0, true, false, false)));
        _go(home, -110);
        uint256 e0 = pilot.earned(c1);
        pilot.run(a, false, runner);
        uint256 exit = pilot.earned(c1) - e0;
        pilot.run(b, false, runner);
        // (the first one's sale moved the price a little)
        assertApproxEqRel(pilot.earned(c1) - e0 - exit, exit, 0.02e18);
        // the way back is a move into a range
        (uint256 was0, uint256 was1) = (pilot.earned(c0), pilot.earned(c1));
        _go(home, 10);
        pilot.run(b, true, runner);
        uint256 back = pilot.earned(c0) - was0 + pilot.earned(c1) - was1;
        assertApproxEqRel(back * 1e4 / 5, _heldAfter(b), 0.02e18);
    }

    function _heldAfter(uint256 id) internal view returns (uint256) {
        return book.worth(home, -600, 600, _liq(id)) * 1e10;
    }

    /// @dev It paid nothing, said nothing, and the rule could not be replaced either.
    function test_cashOut_saysWhenEverythingWaits() public {
        _all(alice);
        IAutopilot.Config memory c = _two(1, _moveAt(-100, false, true, true), 0, _moveAt(0, true, false, false));
        c.expiry = uint32(vm.getBlockTimestamp() + 1 days);
        uint256 id = _open(alice, home, -600, 600, L, c);
        _go(home, -110);
        pilot.run(id, false, runner);
        _wait(2 days);
        uint256[] memory cs = new uint256[](1);
        cs[0] = c1.toId();
        vm.prank(alice);
        vm.expectRevert(Steps.NothingToMove.selector);
        pilot.cashOut(cs, alice);
        uint256 before = c1.balanceOf(alice);
        vm.startPrank(alice);
        INotifier(address(positionManager)).unsubscribe(id);
        pilot.cashOut(cs, alice);
        vm.stopPrank();
        assertGt(c1.balanceOf(alice), before);
    }

    // ------------------------------------------------------------------ the backup keeper

    /// @dev Junk rules on one $10 deposit, used again for each, looked due and used up its gas.
    function test_aRuleThatCannotRepayARun_isNotTheBackupKeepersToRun() public {
        vm.txGasPrice(0.006 gwei);
        IAutopilot.Config memory c = _config(_exitAt(-100, false, false), 0);
        uint256 good = _open(alice, home, -600, 600, L, c);
        uint256 empty = _open(alice, home, -600, 600, L, c);
        vm.startPrank(alice);
        bytes[] memory p = new bytes[](2);
        p[0] = abi.encode(empty, L - 1, uint128(0), uint128(0), bytes(""));
        p[1] = abi.encode(c0, c1, alice);
        positionManager.modifyLiquidities(
            abi.encode(abi.encodePacked(uint8(Actions.DECREASE_LIQUIDITY), uint8(Actions.TAKE_PAIR)), p),
            vm.getBlockTimestamp()
        );
        vm.stopPrank();
        _go(home, -110);
        assertEq(pilot.whyNot(empty, false), bytes4(0), "it looks due");
        assertFalse(scanner.pays(pilot, empty));
        assertTrue(scanner.pays(pilot, good));
        vm.txGasPrice(1000 gwei);
        vm.fee(1000 gwei);
        assertFalse(scanner.pays(pilot, good), "the owner's limit does not cover it");
    }

    /// @dev Without a price for gas a run repays nobody, so the backup keeper must not take it for one that pays.
    function test_withoutAGasPrice_noRuleLooksLikeItPays() public {
        vm.txGasPrice(0.006 gwei);
        uint256 good = _open(alice, home, -600, 600, L, _config(_exitAt(-100, false, false), 0));
        assertTrue(scanner.pays(pilot, good));
        vm.mockCall(address(pilot.prices()), abi.encodeWithSelector(IPrices.runCost.selector), abi.encode(false, uint256(0)));
        assertFalse(scanner.pays(pilot, good));
    }

    /// @dev When a parked leg watched only its upper side (awayLower = 0), CHECK_EDGE read the home range instead of parkId's.
    function test_theWayBackFromParkingUsesTheParkingRange_evenWithOnlyUpperSide() public {
        _all(alice);
        int24 nearTop = TickMath.maxUsableTick(60) - 1200; // aligned to 60; +1000 exceeds MAX_TICK - 1000
        uint256 wideHome = _plain(alice, home, -600, nearTop, L);
        uint256 park = _parkNft(alice, home, -60, 60);
        OrderState.Side memory backUp = book.decode(_moveAt(0, false, false, false));
        (backUp.checker, backUp.value) = (OrderState.CHECK_EDGE, 1000);
        IAutopilot.Config memory c = _two(2, _moveAt(-700, false, true, true), 0, book.encode(backUp));
        c.parkId = park;
        _accepted(wideHome, c);
    }
}
