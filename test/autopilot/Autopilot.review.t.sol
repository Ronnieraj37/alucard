// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "../shared/AutopilotFixture.sol";
import {SettlingOwner, BurningOwner, PushingSubscriber} from "../mocks/Attackers.sol";

/// @notice One test for each bug the December 2026 multi-model review proved (audits/README.md): each failed before its fix.
contract ReviewTest is AutopilotFixture {
    using CurrencyLibrary for Currency;

    uint256 constant L = 10_000e18;

    function _waitRule(int24 down, int24 up) internal view returns (IAutopilot.Config memory c) {
        c = _config(_moveAt(down, false, true, true), 0);
        (c.legs, c.awayUpper) = (1, _moveAt(up, true, false, false));
    }

    function _claims(address who, Currency c, uint256 amount) internal {
        vm.prank(who);
        poolManager.approve(address(pilot), c.toId(), amount);
    }

    function _value(address who) internal view returns (uint256) {
        return c0.balanceOf(who) + c1.balanceOf(who);
    }

    function _collect(address who, uint256 id) internal {
        bytes[] memory p = new bytes[](2);
        p[0] = abi.encode(id, uint256(0), uint128(0), uint128(0), bytes(""));
        p[1] = abi.encode(c0, c1, who);
        bytes memory actions = abi.encodePacked(uint8(Actions.DECREASE_LIQUIDITY), uint8(Actions.TAKE_PAIR));
        vm.prank(who);
        positionManager.modifyLiquidities(abi.encode(actions, p), vm.getBlockTimestamp());
    }

    /// @dev Refused for the rule itself: everything it needs is approved.
    function _refused(uint256 id, IAutopilot.Config memory c) internal {
        vm.startPrank(alice);
        nft.setApprovalForAll(address(pilot), true);
        poolManager.setOperator(address(pilot), true);
        vm.stopPrank();
        _attachFails(alice, id, c);
    }

    function _side(uint8 checker, int24 value, uint256 word) internal view returns (OrderState.Side memory s) {
        s = book.decode(word);
        (s.checker, s.value) = (checker, value);
    }

    // ------------------------------------------------------------------ who may reach whose money

    /// @dev Someone approved for the second position alone would get the first one's money with the next move.
    function test_aHelperOfTheSecondPosition_cannotReachTheFirst() public {
        uint256 big = _plain(alice, home, -600, 600, 10 * L);
        uint256 small = _plain(alice, home, -240, 240, L);
        vm.startPrank(alice);
        nft.setApprovalForAll(address(pilot), true);
        nft.approve(makeAddr("helper"), small);
        vm.stopPrank();
        IAutopilot.Config memory c = _config(_moveAt(-100, false, false, false), 0);
        (c.legs, c.parkId, c.awayUpper) = (2, small, _moveAt(1000, false, false, false));
        _attachFails(alice, big, c);
    }

    /// @dev Cashing out leaves what live rules wait with: an old rule would come back with another rule's tokens.
    function test_cashOut_leavesWhatLiveRulesWaitWith() public {
        _claims(alice, c1, type(uint256).max);
        uint256 a = _open(alice, home, -240, 240, L, _waitRule(-300, -100));
        uint256 b = _open(alice, home, -240, 240, L, _waitRule(-300, -100));
        _go(home, -310);
        pilot.run(a, false, runner);
        uint256[] memory cs = new uint256[](1);
        cs[0] = c1.toId();
        vm.prank(alice);
        vm.expectRevert(Steps.NothingToMove.selector); // all of it waits
        pilot.cashOut(cs, alice);
        pilot.run(b, false, runner);
        _go(home, -90);
        pilot.run(a, true, runner);
        pilot.run(b, true, runner);
        assertGt(_liq(a), L * 9 / 10, "the first rule came back with its own");
        assertApproxEqRel(_liq(a), _liq(b), 0.01e18, "each came back with its own");
        assertEq(poolManager.balanceOf(alice, c1.toId()), 0, "nothing is left waiting");
    }

    /// @dev Ending the rule frees its tokens: the owner can always get everything out.
    function test_cashOut_afterTheRuleEnds_paysEverything() public {
        _claims(alice, c1, type(uint256).max);
        uint256 a = _open(alice, home, -240, 240, L, _waitRule(-300, -100));
        _go(home, -310);
        pilot.run(a, false, runner);
        uint256 waits = poolManager.balanceOf(alice, c1.toId());
        uint256 before = c1.balanceOf(alice);
        uint256[] memory cs = new uint256[](1);
        cs[0] = c1.toId();
        vm.startPrank(alice);
        INotifier(address(positionManager)).unsubscribe(a);
        pilot.cashOut(cs, alice);
        vm.stopPrank();
        assertGt(waits, 0);
        assertEq(c1.balanceOf(alice) - before, waits);
    }

    /// @dev An allowance that a return uses up would strand the next move.
    function test_waitingNeedsAnAllowanceThatDoesNotRunOut() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        _claims(alice, c1, 1_000e18);
        vm.prank(alice);
        nft.approve(address(pilot), id);
        _attachFails(alice, id, _waitRule(-300, -100));
        _claims(alice, c1, type(uint256).max);
        _attach(alice, id, _waitRule(-300, -100));
        assertTrue(_hasRule(id));
    }

    /// @dev Burned in the middle of a payout (our lock is on, but no run is taking from it), a position's rule ends.
    function test_aBurnInsideAPayout_endsTheRule() public {
        BurningOwner owner = new BurningOwner(positionManager, pilot);
        uint256 id = _plain(alice, home, -240, 240, L);
        vm.prank(alice);
        nft.transferFrom(alice, address(owner), id);
        owner.go(id, home, abi.encode(_config(_exitAt(-300, false, false), 0)));
        assertFalse(_hasRule(id));
        assertEq(pilot.count(), 0);
    }

    // ------------------------------------------------------------------ a stop must run

    /// @dev The way back trails another pool, which anyone can push away from Chainlink.
    function test_aStop_runsWhenThePoolItWouldTrailIsOff() public {
        book.registerPool(home);
        uint24 x = book.registerPool(other);
        _claims(alice, c1, type(uint256).max);
        IAutopilot.Config memory c = _waitRule(-300, 1);
        OrderState.Side memory back = _side(OrderState.CHECK_TRAIL, 100, c.awayUpper);
        back.checkPool = x;
        c.awayUpper = book.encode(back);
        uint256 id = _open(alice, home, -240, 240, L, c);
        _go(home, -310);
        _push(other, 221);
        pilot.run(id, false, runner);
        assertTrue(pilot.planOf(id).away);
        assertEq(book.decode(pilot.ruleOf(id).upper).best, 0, "it trails from Chainlink's price");
    }

    /// @dev Gas cannot be priced: the owner's exit does not wait for the runner's refund.
    function test_anExit_runsWithoutAPriceForGas() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        _go(home, -310);
        feedEth.setAnswer(0);
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
    }

    /// @dev Coming back when the price is just outside the range: the swap enters it, so it must stop where the mix fits.
    function test_comingBack_fromJustOutsideTheRange() public {
        _claims(alice, c1, type(uint256).max);
        for (uint256 size = 2_000e18; size <= 200_000e18; size *= 10) {
            uint256 snap = vm.snapshotState();
            uint256 id = _open(alice, home, -240, 240, size, _waitRule(-250, -245));
            _go(home, -260);
            pilot.run(id, false, runner);
            _go(home, -241);
            pilot.run(id, true, runner);
            assertGt(_liq(id), size * 95 / 100);
            vm.revertToState(snap);
        }
    }

    /// @dev A range far wider than the price: the search for the stop needs more steps than a near one.
    function test_comingBack_toTheWholeRange() public {
        PoolKey memory wide = _pool(c0, c1, 3000, 5000, Constants.SQRT_PRICE_1_1, 1_000_000e18);
        _claims(alice, c1, type(uint256).max);
        uint256 id = _open(alice, wide, -885_000, 885_000, L / 10, _waitRule(-100, -50));
        _go(wide, -110);
        pilot.run(id, false, runner);
        _go(wide, -40);
        pilot.run(id, true, runner);
        assertGt(_liq(id), L / 10 * 95 / 100);
    }

    /// @dev An owner paid in ETH leaves a credit open at the PoolManager: only their own payout waits.
    function test_aMemberCannotUndoTheGroup_whenPaidInEth() public {
        SettlingOwner owner = new SettlingOwner(poolManager, pilot);
        uint256 bad = _open(alice, eth, 75_600, 76_440, 1_000e18, _config(_exitAt(75_500, false, false), 0));
        uint256 good = _open(alice, eth, 75_600, 76_440, 1_000e18, _config(_exitAt(75_500, false, false), 0));
        IAutopilot.Config memory c = _config(_exitAt(75_500, false, false), 0);
        vm.prank(alice);
        nft.transferFrom(alice, address(owner), bad);
        _attach(address(owner), bad, c);
        _go(eth, 75_000);
        uint256[] memory ids = new uint256[](2);
        (ids[0], ids[1]) = (good, bad);
        uint256 before = alice.balance;
        pilot.runTogether(ids, false, runner);
        assertGt(alice.balance, before);
        assertGt(pilot.owed(address(owner), ETH), 0);
    }

    // ------------------------------------------------------------------ pushing the price back and forth

    /// @dev Run whatever is due at `tick`, then put the price back. Returns the position the rule is on now.
    function _pushAndRun(PoolKey memory k, uint256 id, int24 tick, bool upper) internal returns (uint256) {
        uint256 next = positionManager.nextTokenId();
        _push(k, tick);
        try pilot.run(id, upper, runner) {
            if (positionManager.nextTokenId() != next) id = next;
        } catch {}
        _push(k, 0);
        return id;
    }

    function _worth(PoolKey memory k, uint256 id, int24 low, int24 high) internal view returns (uint256) {
        return book.worth(k, low, high, _liq(id));
    }

    /// @dev Chainlink never moves. Each push is inside the owner's slippage, but a new range every minute is not one run.
    function test_aFollowRule_isNotWornDownByPushes() public {
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        uint256 id = _open(alice, other, -50, 50, 20_000e18, _config(_followPrice(50), _followPrice(50)));
        uint256 before = _worth(other, id, -50, 50);
        for (uint256 i; i < 20; ++i) {
            _wait(121);
            id = _pushAndRun(other, id, -70, false);
            id = _pushAndRun(other, id, 70, true);
        }
        (, PositionInfo info) = positionManager.getPoolAndPositionInfo(id);
        assertGe(_worth(other, id, info.tickLower(), info.tickUpper()), before * 99 / 100);
    }

    /// @dev The same with a push past a far edge: the new range must be around Chainlink's price too.
    function test_aFollowRule_opensAroundChainlink() public {
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        uint256 id = _open(alice, other, -50, 50, 20_000e18, _config(_followPrice(20), _followPrice(20)));
        _go(other, -55); // the market left the range
        _push(other, -120);
        vm.expectRevert(IRuleBook.PriceMoved.selector);
        pilot.run(id, false, runner);
        _push(other, -55);
        pilot.run(id, false, runner);
    }

    /// @dev A rule that moves out and back: pushed below the one level and above the other in turn.
    function test_aMoveRule_isNotWornDownByPushes() public {
        _claims(alice, c2, type(uint256).max);
        uint256 id = _open(alice, other, -50, 950, 1_000e18, _waitRule(-50, 50));
        uint256 before = _worth(other, id, -50, 950);
        for (uint256 i; i < 20; ++i) {
            _wait(121);
            _pushAndRun(other, id, -80, false);
            _wait(121);
            _pushAndRun(other, id, 80, true);
        }
        assertGe(_worth(other, id, -50, 950), before * 99 / 100);
    }

    // ------------------------------------------------------------------ keepers

    /// @dev One $10 deposit, taken out again, would leave any number of rules that look due and always fail.
    function test_anEmptyPosition_isNotDue() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_compound(1), 0));
        _wait(5 minutes);
        bytes[] memory p = new bytes[](2);
        p[0] = abi.encode(id, uint256(L), uint128(0), uint128(0), bytes(""));
        p[1] = abi.encode(c0, c1, alice);
        bytes memory actions = abi.encodePacked(uint8(Actions.DECREASE_LIQUIDITY), uint8(Actions.TAKE_PAIR));
        vm.prank(alice);
        positionManager.modifyLiquidities(abi.encode(actions, p), vm.getBlockTimestamp());
        assertTrue(_hasRule(id), "the owner may put it back");
        _wait(5 minutes);
        assertEq(pilot.whyNot(id, false), Steps.NothingToMove.selector);
    }

    /// @dev A contract subscribed to the second position would run on the runner's gas, in the middle of a run.
    function test_aSubscriberOnTheSecondPosition_stopsTheRule() public {
        uint256 park = _parkNft(alice, home, -600, 600);
        IAutopilot.Config memory c = _config(_moveAt(-100, false, false, false), 0);
        (c.legs, c.parkId, c.awayUpper) = (2, park, _moveAt(1000, false, false, false));
        uint256 id = _open(alice, home, -240, 240, L, c);
        _go(home, -150);
        assertEq(pilot.whyNot(id, false), bytes4(0));
        PushingSubscriber other_ = new PushingSubscriber(poolManager, home);
        vm.prank(alice);
        INotifier(address(positionManager)).subscribe(park, address(other_), "");
        assertEq(pilot.whyNot(id, false), IAutopilot.OwnerChanged.selector);
    }

    // ------------------------------------------------------------------ groups

    function _trailing() internal view returns (IAutopilot.Config memory c) {
        OrderState.Side memory s = _side(OrderState.CHECK_TRAIL, 50, _exitAt(-100, true, true));
        (s.removeBps, s.repeat) = (2500, true);
        c = _config(book.encode(s), 0);
        c.slippage = 20;
    }

    /// @dev A trailing side starts again from the price its own sale left, alone or in a group.
    function test_aTrailInAGroup_doesNotFireTwiceOnItsOwnSale() public {
        uint256 id = _open(alice, home, -600, 600, 1_500_000e18, _trailing());
        _go(home, -110);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        pilot.runTogether(ids, false, runner);
        _wait(5 minutes);
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector);
    }

    /// @dev A member's own contract moves the pool after the price was checked: the group does not sell past the band.
    function test_aGroup_doesNotSellAtAPriceAMemberPushed() public {
        IAutopilot.Config memory c = _config(_exitAt(1000, true, true), 0);
        c.slippage = 100;
        uint256 victim = _open(alice, home, 60, 300, 2_000_000e18, c);
        uint256 park = _parkNft(bob, home, -600, 600);
        IAutopilot.Config memory d = _config(_moveAt(1000, false, false, false), 0);
        OrderState.Side memory s = _side(OrderState.CHECK_TIME, 1, _exitAt(0, false, false));
        (s.removeBps, s.repeat) = (5000, true);
        (d.legs, d.parkId) = (2, park);
        (d.awayLower, d.awayUpper) = (book.encode(s), _moveAt(5000, false, false, false));
        uint256 own = _open(bob, home, -600, 600, 20_000e18, d);
        _wait(5 minutes);
        pilot.run(own, false, bob);
        PushingSubscriber pushes = new PushingSubscriber(poolManager, home);
        vm.prank(bob);
        INotifier(address(positionManager)).subscribe(park, address(pushes), "");
        _wait(5 minutes);
        _give(c0, address(pushes));
        pushes.arm(-450);
        uint256[] memory ids = new uint256[](2);
        (ids[0], ids[1]) = (victim, own);
        // his rule is skipped (the contract never runs), and the victim's own sale is too big for a group
        vm.expectRevert(IRuleBook.PriceMoved.selector);
        pilot.runTogether(ids, false, bob);
        uint256 before = c1.balanceOf(alice);
        pilot.run(victim, false, runner);
        assertGt(c1.balanceOf(alice) - before, 23_100e18, "sold at a price someone pushed"); // was 22,126
    }

    /// @dev The runner's own big sale first: together the members do not sell past the band, alone they still can.
    function test_aGroup_doesNotSellPastTheBand() public {
        IAutopilot.Config memory c = _config(_exitAt(1000, true, true), 0);
        c.slippage = 100;
        uint256 victim = _open(alice, home, 60, 300, 2_000_000e18, c);
        MockERC20(Currency.unwrap(c0)).mint(bob, 1e26);
        uint256 own = _open(bob, home, 60, 300, 2_000_000e18, c);
        _wait(5 minutes);
        uint256[] memory ids = new uint256[](2);
        (ids[0], ids[1]) = (own, victim);
        vm.expectRevert(IRuleBook.PriceMoved.selector);
        pilot.runTogether(ids, false, bob);
        pilot.run(victim, false, runner);
        assertEq(_liq(victim), 0);
    }

    function test_aGroup_takesEachMemberOnce() public {
        uint256 id = _open(alice, home, -600, 600, 1_500_000e18, _trailing());
        _go(home, -110);
        uint256[] memory ids = new uint256[](2);
        (ids[0], ids[1]) = (id, id);
        try pilot.runTogether(ids, false, runner) {} catch {}
        assertGe(_liq(id), 1_500_000e18 * 3 / 4);
    }

    // ------------------------------------------------------------------ fees and the fee rate

    function _apr(int24 bps, uint16 hold) internal view returns (uint256) {
        OrderState.Side memory s = _side(OrderState.CHECK_APR, bps, _exitAt(0, false, false));
        s.holdMinutes = hold;
        return book.encode(s);
    }

    /// @dev Fees from before the rule would count as earned since: the exit would wait for months.
    function test_aFeeRateRule_startsOnCollectedFees() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        for (uint256 i; i < 10; ++i) {
            _push(home, 230);
            _push(home, 0);
        }
        vm.prank(alice);
        nft.approve(address(pilot), id);
        IAutopilot.Config memory c = _config(_apr(500, 0), 0);
        _attachFails(alice, id, c);
        _collect(alice, id);
        _attach(alice, id, c);
        _wait(2 hours);
        assertEq(pilot.whyNot(id, false), bytes4(0), "it earns nothing: the exit is due");
    }

    /// @dev In the first hour after a collection the rate cannot be read: a poke must not restart the hold.
    function test_aFeeRateHold_survivesACollection() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_apr(500, 1440), _compound(720)));
        _wait(2 hours);
        pilot.poke(id, false);
        uint32 armed = pilot.ruleOf(id).armedLower;
        assertGt(armed, 0);
        _collect(alice, id);
        _wait(1 minutes);
        try pilot.poke(id, false) {} catch {}
        assertEq(pilot.ruleOf(id).armedLower, armed);
    }

    /// @dev A small position earning about 8% a year in a token with 8 decimals: an hour's fees are less than one unit.
    function test_aFeeRate_countsFeesSmallerThanOneUnit() public {
        MockERC20 btc = new MockERC20("BTC", "BTC", 8);
        while (address(btc) < Currency.unwrap(c0)) btc = new MockERC20("BTC", "BTC", 8);
        Currency b = Currency.wrap(address(btc));
        feedOf[b] = new MockAggregator(8, 100_000e8);
        prices.list(address(btc), address(feedOf[b]), 1 days, false);
        btc.mint(address(this), 1e16);
        btc.approve(address(permit2), type(uint256).max);
        permit2.approve(address(btc), address(positionManager), type(uint160).max, type(uint48).max);
        btc.mint(alice, 1e12);
        vm.startPrank(alice);
        btc.approve(address(permit2), type(uint256).max);
        permit2.approve(address(btc), address(positionManager), type(uint160).max, type(uint48).max);
        vm.stopPrank();
        int24 t = -345_405; // 1 token0 = 0.00001 BTC
        PoolKey memory k = _pool(c0, b, 3000, 60, TickMath.getSqrtPriceAtTick(t), 1e10);
        uint256 id = _open(alice, k, -346_020, -344_820, 7.9e13, _config(_apr(100, 0), 0));
        _push(k, t + 2);
        _push(k, t);
        _wait(61 minutes);
        (bool near,) = book.tickOf(book.poolIndexOf(PoolIdLibrary.toId(k)));
        assertTrue(near);
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector);
    }

    /// @dev Taking out next to nothing is not an exit: it would send the fees out at an exit's price.
    function test_lessThanOnePercent_isRefused() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        OrderState.Side memory s = book.decode(_compound(60));
        s.actions = OrderState.ACT_REMOVE;
        s.removeBps = 99;
        _refused(id, _config(book.encode(s), 0));
        s.removeBps = 100;
        _attach(alice, id, _config(book.encode(s), 0));
        assertTrue(_hasRule(id));
    }

    // ------------------------------------------------------------------ sides and their memory

    /// @dev A new range starts the other side's hold again: it was held on the old one.
    function test_aNewRange_startsBothHoldsAgain() public {
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        OrderState.Side memory s = _side(OrderState.CHECK_EDGE, 0, _exitAt(0, false, false));
        s.holdMinutes = 360;
        uint256 id = _open(alice, home, -120, 120, L, _config(_followPrice(2), book.encode(s)));
        _go(home, 130);
        pilot.poke(id, true);
        _go(home, -150);
        pilot.run(id, false, runner);
        assertEq(pilot.ruleOf(positionManager.nextTokenId() - 1).armedUpper, 0);
    }

    /// @dev A new range is new for both sides: the other one does not run in the same minute either.
    function test_aSecondNewRange_waitsToo() public {
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        uint256 id = _open(alice, home, -60, 60, L, _config(_followPrice(1), _followPrice(1)));
        _go(home, -70);
        pilot.run(id, false, runner);
        id = positionManager.nextTokenId() - 1;
        _push(home, 10);
        _market(home);
        assertEq(pilot.whyNot(id, true), IAutopilot.TooSoon.selector);
        _wait(2 minutes);
        assertEq(pilot.whyNot(id, true), bytes4(0));
    }

    /// @dev "At this price, or every day": the daily run would move the price level too.
    function test_aSteppingLevel_cannotShareASideWithOr() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        OrderState.Side memory s = book.decode(_exitAt(-100, false, false));
        (s.removeBps, s.repeat, s.shape) = (1000, true, 100);
        (s.combine, s.checker2, s.value2) = (OrderState.COMBINE_OR, OrderState.CHECK_TIME, 1440);
        _refused(id, _config(book.encode(s), 0));
        s.combine = OrderState.COMBINE_AND;
        _attach(alice, id, _config(book.encode(s), 0));
        assertTrue(_hasRule(id));
    }

    function test_rulesThatCouldNeverRun_areRefused() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        _refused(id, _config(1 << 254, 0));
        _refused(id, _config(1 << 255, 1 << 254));
        OrderState.Side memory s = _side(OrderState.CHECK_EXTERNAL, 0, _exitAt(0, false, false));
        _refused(id, _config(book.encode(s), 0)); // no condition contract
        s = _side(OrderState.CHECK_EDGE, 92_109, _exitAt(0, false, false)); // a price that does not exist
        _refused(id, _config(book.encode(s), 0));
    }

    /// @dev The same question twice: the runner would be paid for one.
    function test_theConditionContract_isAskedOnce() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        OrderState.Side memory s = _side(OrderState.CHECK_EXTERNAL, 0, _exitAt(0, false, false));
        (s.combine, s.checker2) = (OrderState.COMBINE_AND, OrderState.CHECK_EXTERNAL);
        IAutopilot.Config memory c = _config(book.encode(s), 0);
        c.condition = address(this);
        _refused(id, c);
    }
}
