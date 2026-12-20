// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import "../shared/AutopilotFixture.sol";
import {MockConditionSwitch} from "../mocks/MockConditions.sol";
import {MockNoReceive} from "../mocks/MockNoReceive.sol";

/// @notice What a user expects: their position stays in their wallet, the rule does what it says once it is due, and
/// nothing else of theirs is touched.
contract AutopilotTest is AutopilotFixture {
    using CurrencyLibrary for Currency;

    uint256 constant L = 10_000e18; // in +-240 ticks: about $240

    // ------------------------------------------------------------------ attaching and ending

    function test_newPositionWithARule_inOneTransaction_andTheNftIsTheUsers() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        assertEq(nft.ownerOf(id), alice);
        assertTrue(_hasRule(id));
        assertEq(pilot.count(), 1);
        _holdsNothing();
    }

    function test_aPositionMadeBefore_canGetARuleLater() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        _wait(30 days);
        feedOf[c0].setAnswer(1e8);
        feedOf[c1].setAnswer(1e8);
        _attach(alice, id, _config(_exitAt(-300, false, false), 0));
        assertTrue(_hasRule(id));
    }

    function test_transferringTheNft_endsTheRule_forTheNewOwnerToo() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        vm.prank(alice);
        nft.transferFrom(alice, bob, id);
        assertFalse(_hasRule(id));
        assertEq(pilot.count(), 0);
        _go(home, -400);
        vm.expectRevert(IAutopilot.NoRule.selector);
        pilot.run(id, false, runner);
        // and bob can make it his own
        _go(home, 0);
        _attach(bob, id, _config(_exitAt(-300, false, false), 0));
        assertEq(pilot.ruleOf(id).owner, bob);
    }

    /// @dev Uniswap ignores a failing `notifyUnsubscribe`, so the Autopilot must not depend on hearing of a transfer.
    function test_aTransferWeNeverHeardOf_stillStopsTheRule() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        vm.mockCallRevert(address(pilot), abi.encodeCall(pilot.notifyUnsubscribe, (id)), "");
        vm.prank(alice);
        nft.transferFrom(alice, bob, id);
        vm.clearMockedCalls();
        assertTrue(_hasRule(id), "the old rule is still written down");
        vm.prank(bob);
        nft.approve(address(pilot), id);
        _go(home, -400);
        vm.expectRevert(IAutopilot.OwnerChanged.selector);
        pilot.run(id, false, runner);
        assertEq(_liq(id), L);
        // and it must not lock bob out of his own position
        _go(home, 0);
        _attach(bob, id, _config(_exitAt(-300, false, false), 0));
        assertEq(pilot.ruleOf(id).owner, bob);
        assertEq(pilot.count(), 1);
    }

    function test_theOwnerCanAlwaysStop_atUniswap() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        vm.prank(alice);
        INotifier(address(positionManager)).unsubscribe(id);
        assertFalse(_hasRule(id));
        assertEq(_liq(id), L, "the position is untouched");
    }

    function test_takingTheApprovalAway_stopsIt() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        vm.prank(alice);
        nft.approve(address(0), id);
        _go(home, -400);
        vm.expectRevert(IAutopilot.NotApproved.selector);
        pilot.run(id, false, runner);
    }

    function test_theOwnerCanTakeLiquidityOut_atUniswap_whileARuleIsOn() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        bytes[] memory p = new bytes[](2);
        p[0] = abi.encode(id, L, uint128(0), uint128(0), bytes(""));
        p[1] = abi.encode(home.currency0, home.currency1, alice);
        vm.prank(alice);
        positionManager.modifyLiquidities(
            abi.encode(abi.encodePacked(uint8(Actions.DECREASE_LIQUIDITY), uint8(Actions.TAKE_PAIR)), p),
            vm.getBlockTimestamp()
        );
        assertEq(_liq(id), 0);
        _go(home, -400);
        vm.expectRevert(Steps.NothingToMove.selector);
        pilot.run(id, false, runner);
    }

    function test_onlyTheOwnerChangesARule() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        bytes memory next = abi.encode(_config(_exitAt(-600, false, false), 0));
        vm.prank(bob);
        vm.expectRevert(IAutopilot.NotOwner.selector);
        pilot.setRule(id, next);
        vm.prank(alice);
        pilot.setRule(id, next);
        _go(home, -400);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        pilot.run(id, false, runner);
        _go(home, -700);
        pilot.run(id, false, runner);
    }

    function test_aStrangerCannotAttachARuleToMyPosition() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        IAutopilot.Config memory c = _config(_exitAt(-300, false, false), 0);
        _attachFails(bob, id, c);
        vm.prank(bob);
        vm.expectRevert(IAutopilot.WrongCaller.selector);
        pilot.notifySubscribe(id, abi.encode(c));
        vm.prank(bob);
        vm.expectRevert(IAutopilot.WrongCaller.selector);
        pilot.unlockCallback("");
    }

    function test_tinyPositionsAreRefused() public {
        uint256 id = _plain(alice, home, -240, 240, 400e18); // about $9.5
        vm.prank(alice);
        nft.approve(address(pilot), id);
        _attachFails(alice, id, _config(_exitAt(-300, false, false), 0));
    }

    // ------------------------------------------------------------------ exits

    function test_exit_everythingGoesToTheOwner_minusFeeAndGas() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        _wait(5 minutes);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        pilot.run(id, false, runner);

        _go(home, -400); // below the range: the position is all token0
        uint256 a0 = c0.balanceOf(alice);
        pilot.run(id, false, runner);
        uint256 got = c0.balanceOf(alice) - a0;
        uint256 ours = pilot.earned(c0);
        uint256 gas = c0.balanceOf(runner);
        uint256 all = got + ours + gas;
        assertApproxEqRel(ours, all * 15 / 10_000, 1e12, "0.15%");
        assertGt(all, 239e18, "the whole position");
        assertEq(nft.ownerOf(id), alice, "the empty NFT is still theirs");
        assertEq(_liq(id), 0);
        assertFalse(_hasRule(id), "nothing is left to do");
        _holdsNothing();
    }

    function test_stopLoss_sellsIntoTheSafeToken() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        _go(home, -400);
        uint256 a0 = c0.balanceOf(alice);
        uint256 a1 = c1.balanceOf(alice);
        pilot.run(id, false, runner);
        assertEq(c0.balanceOf(alice), a0, "no token0 left to hold");
        // 240 token0 at 0.96, minus 0.3% pool fee, 0.15% and gas
        assertApproxEqRel(c1.balanceOf(alice) - a1, 230e18, 0.02e18);
        _holdsNothing();
    }

    function test_takeProfit_onTheWayUp() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(0, _exitAt(300, false, false)));
        _go(home, 400);
        uint256 a1 = c1.balanceOf(alice);
        pilot.run(id, true, runner);
        assertGt(c1.balanceOf(alice) - a1, 239e18);
        assertEq(_liq(id), 0);
    }

    function test_aPushedPool_runsNothing() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        _push(home, -400); // Chainlink has not moved
        _wait(5 minutes);
        vm.expectRevert(IAutopilot.PriceMoved.selector);
        pilot.run(id, false, runner);
        assertEq(_liq(id), L);
    }

    function test_anExitThatCannotSellFairly_waits() public {
        PoolKey memory thin = _pool(c0, c2, 3000, 60, Constants.SQRT_PRICE_1_1, 1_000e18);
        IAutopilot.Config memory c = _config(_exitAt(-300, true, true), 0);
        c.slippage = 1; // 0.1%
        uint256 id = _open(alice, thin, -240, 240, L, c);
        _go(thin, -400);
        vm.expectRevert(Steps.SlippageLimit.selector);
        pilot.run(id, false, runner);
        assertEq(_liq(id), L, "nothing happened");
    }

    function test_halfNow_restLater() public {
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_TICK;
        s.value = 60;
        s.actions = OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES;
        s.removeBps = 5_000;
        s.repeat = true;
        s.shape = 60; // the next level is 60 ticks higher
        s.runsLeft = 2;
        uint256 id = _open(alice, home, -240, 240, L, _config(0, book.encode(s)));
        _go(home, 70);
        pilot.run(id, true, runner);
        assertEq(_liq(id), L / 2);
        _wait(5 minutes);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        pilot.run(id, true, runner);
        _go(home, 130);
        pilot.run(id, true, runner);
        assertEq(_liq(id), L / 4);
        assertFalse(_hasRule(id), "both runs are used up");
        assertEq(nft.ownerOf(id), alice);
        _holdsNothing();
    }

    // ------------------------------------------------------------------ fees the rule charges

    function test_ourFeeIsCappedAt100Dollars() public {
        uint256 id = _open(alice, home, -240, 240, 8_400_000e18, _config(_exitAt(-300, false, false), 0)); // ~$200,000
        _go(home, -400);
        pilot.run(id, false, runner);
        assertApproxEqRel(pilot.earned(c0), 100e18 * 1.0408e18 / 1e18, 0.001e18, "$100 in token0 at $0.96");
        uint256 t = c0.balanceOf(treasury);
        pilot.collect(c0);
        assertGt(c0.balanceOf(treasury), t);
        _holdsNothing();
    }

    /// Re-ranging pays 0.05% of what moves, reinvesting fees pays 2% of those fees and nothing of the position.
    function test_ourFeeByWhatTheRuleDoes() public {
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        uint256 id = _open(alice, home, -240, 240, L, _config(_followPrice(4), _followPrice(4)));
        _go(home, -300);
        (uint256 value, uint256 fee) = _feeOf(id, false);
        assertGt(value, 200e8, "the whole position moves");
        assertApproxEqRel(fee, value * 5 / 10_000, 1e12, "re-range: 0.05%");

        _go(home, 0);
        id = _open(alice, home, -240, 240, 100 * L, _config(0, _compound(60)));
        for (uint256 i; i < 10; ++i) {
            _push(home, 200);
            _push(home, -200);
        }
        _push(home, 0);
        _wait(2 hours);
        (value, fee) = _feeOf(id, true);
        assertLt(value, 2_400e8, "only the fees move: less than a tenth of the ~$24,000");
        assertApproxEqRel(fee, value * 200 / 10_000, 1e12, "reinvest: 2% of the fees");
    }

    function _feeOf(uint256 id, bool upper) internal returns (uint256 value, uint256 fee) {
        vm.recordLogs();
        pilot.run(id, upper, runner);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != IAutopilot.Ran.selector) continue;
            (,,, value, fee,,) = abi.decode(logs[i].data, (bool, uint8, address, uint256, uint256, uint256, uint256));
        }
    }

    /// forge-config: default.isolate = false
    function test_gasIsNeverPaidAboveTheOwnersLimit() public {
        IAutopilot.Config memory c = _config(_exitAt(-300, false, false), 0);
        c.maxCostCents = 50;
        uint256 id = _open(alice, home, -240, 240, L, c);
        _go(home, -400);
        vm.fee(500 gwei); // a crash: 480k gas is $576
        _runAt(id, false, 600 gwei);
        assertApproxEqRel(c0.balanceOf(runner), 0.5e18 * 1.0408e18 / 1e18, 0.001e18, "50 cents");
    }

    /// forge-config: default.isolate = false
    function test_aTipCannotRaiseTheGasPayment() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        _go(home, -400);
        vm.fee(0.005 gwei);
        _runAt(id, false, 1_000 gwei);
        // at most three times the base fee: 480k x 0.015 gwei x $2,000 + 20% = $0.0173
        assertLt(c0.balanceOf(runner), 0.0185e18);
        assertGt(c0.balanceOf(runner), 0.01e18);
    }

    function _runAt(uint256 id, bool upper, uint256 gasPrice) internal {
        vm.txGasPrice(gasPrice);
        pilot.run(id, upper, runner);
    }

    // ------------------------------------------------------------------ compounding

    /// forge-config: default.isolate = false
    function test_compound_waitsForEnoughFees_thenGrowsTheSamePosition() public {
        vm.fee(0.5 gwei);
        vm.txGasPrice(0.6 gwei);
        uint256 id = _open(alice, home, -240, 240, L, _config(0, _compound(60)));
        _push(home, 5); // a little trading: a cent or so of fees
        _push(home, 0);
        _wait(2 hours);
        vm.expectRevert(IAutopilot.NotWorthIt.selector);
        pilot.run(id, true, runner);
        for (uint256 i; i < 400; ++i) {
            _push(home, 200);
            _push(home, -200);
        }
        _push(home, 0);
        pilot.run(id, true, runner);
        assertGt(_liq(id), L);
    }

    function test_compound_growsTheSamePosition() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(0, _compound(60)));
        for (uint256 i; i < 10; ++i) {
            _push(home, 200);
            _push(home, -200);
        }
        _push(home, 0);
        _market(home);
        _wait(2 hours);
        uint256 a0 = c0.balanceOf(alice);
        uint256 a1 = c1.balanceOf(alice);
        pilot.run(id, true, runner);
        uint256 more = _liq(id) - L;
        assertGt(more, 0);
        // nearly everything went back in: little comes to the wallet
        uint256 left = c0.balanceOf(alice) - a0 + c1.balanceOf(alice) - a1;
        assertLt(left * 100, more * 24 / 1000, "under 1% of it did not fit");
        assertTrue(_hasRule(id));
        vm.expectRevert(IAutopilot.TooSoon.selector);
        pilot.run(id, true, runner);
        _holdsNothing();
    }

    /// The swap that fits the fees pays a fee to this same position. When what is added is under ~0.3% of the position
    /// and the price is near an edge, that fee is more than the deposit needs of the token, and Uniswap refuses to
    /// "settle" a credit (DeltaNotNegative). Found by the invariant run.
    function test_compound_nearTheTopEdge_ownSwapFeesDoNotBreakTheDeposit() public {
        _go(home, 300);
        uint256 id = _open(alice, home, -240, 240, L, _config(0, _compound(60)));
        // down to a hair under the top: the position earns a little token0, and the range needs almost none of it,
        // so the run sells it, and that sale pays this position more token0 than the deposit needs
        pusher.push(home, TickMath.getSqrtPriceAtTick(240) - 1e22);
        _market(home);
        _wait(2 hours);
        pilot.run(id, true, runner);
        assertGt(_liq(id), L, "the fees went back in");
        _holdsNothing();
    }

    // ------------------------------------------------------------------ following the price

    function test_followThePrice_theNewPositionIsTheOwners_andTheRuleGoesOn() public {
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        uint256 untouched = _plain(alice, home, -600, 600, L);
        uint256 id = _open(alice, home, -240, 240, L, _config(_followPrice(4), _followPrice(4)));

        _go(home, -400);
        uint256 a0 = c0.balanceOf(alice);
        pilot.run(id, false, runner);
        uint256 next = positionManager.nextTokenId() - 1;
        assertEq(nft.ownerOf(next), alice);
        assertApproxEqRel(_liq(next), L, 0.03e18);
        assertLt(c0.balanceOf(alice) - a0, 1e18, "almost nothing left over");
        vm.expectRevert();
        nft.ownerOf(id); // the old one is gone
        assertEq(pilot.ruleOf(next).owner, alice);
        assertEq(pilot.count(), 1);
        (, PositionInfo info) = positionManager.getPoolAndPositionInfo(next);
        assertLe(info.tickLower(), -600);
        assertGe(info.tickUpper(), -240);

        _go(home, 0); // and back: it follows again
        pilot.run(next, true, runner);
        assertEq(nft.ownerOf(positionManager.nextTokenId() - 1), alice);
        assertEq(_liq(untouched), L, "her other position is not touched");
        _holdsNothing();
    }

    function test_followingThePrice_needsTheWiderApproval_andSaysSo() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        vm.prank(alice);
        nft.approve(address(pilot), id);
        _attachFails(alice, id, _config(_followPrice(4), 0));
    }

    // ------------------------------------------------------------------ moving to another pool and back

    function _parked() internal returns (uint256 id, uint256 park) {
        park = _parkNft(alice, other, -50, 50);
        IAutopilot.Config memory c = _config(_moveAt(-300, false, true, true), 0);
        c.legs = 2;
        c.parkId = park;
        // back when the home pool is above -60 again: it reads pool 1 (home) from pool 2
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_TICK;
        s.value = -60;
        s.checkPool = 1;
        s.actions = OrderState.ACT_MOVE | OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES | OrderState.ACT_SWAP;
        s.removeBps = 10_000;
        s.repeat = true; // swap into token0 of the other pool: c1
        c.awayUpper = book.encode(s);
        // the pools are numbered as they are first used
        book.registerPool(home);
        id = _open(alice, home, -240, 240, L, c);
    }

    function test_moveToAnotherPool_andBackIntoTheSamePosition() public {
        (uint256 id, uint256 park) = _parked();
        _go(home, -400);
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
        assertGt(_liq(park), 0);
        assertEq(nft.ownerOf(id), alice);
        assertEq(nft.ownerOf(park), alice);
        assertTrue(pilot.planOf(id).away);
        _holdsNothing();

        _wait(5 minutes);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        pilot.run(id, true, runner);

        _go(home, 0);
        pilot.run(id, true, runner);
        assertEq(_liq(park), 0);
        assertFalse(pilot.planOf(id).away);
        // sold at 0.96 and bought back at 1.00: about 4% of it is the price of the round trip
        assertApproxEqRel(_liq(id), L * 96 / 100, 0.01e18);
        _holdsNothing();

        // and it is armed again
        _go(home, -400);
        pilot.run(id, false, runner);
        assertTrue(pilot.planOf(id).away);
    }

    function test_transferringEitherNft_stopsTheMoves_andTheMoneyStaysWhereItIs() public {
        (uint256 id, uint256 park) = _parked();
        _go(home, -400);
        pilot.run(id, false, runner);
        uint128 parkedLiq = _liq(park);
        vm.prank(alice);
        nft.transferFrom(alice, bob, park);
        _go(home, 0);
        vm.expectRevert(IAutopilot.OwnerChanged.selector);
        pilot.run(id, true, runner);
        assertEq(_liq(park), parkedLiq);
    }

    function test_whoeverGetsAParkingPosition_canUseItFreely() public {
        (uint256 id, uint256 park) = _parked();
        _go(home, -400);
        pilot.run(id, false, runner);
        vm.prank(alice);
        nft.transferFrom(alice, bob, park);
        _attach(bob, park, _config(_exitAt(-60, false, false), 0));
        assertEq(pilot.ruleOf(park).owner, bob);
        // alice ending her rule later does not disturb his
        vm.prank(alice);
        INotifier(address(positionManager)).unsubscribe(id);
        assertEq(pilot.ruleOf(park).owner, bob);
        assertEq(pilot.count(), 1);
    }

    function test_oneParkingPosition_servesOneRule() public {
        (, uint256 park) = _parked();
        uint256 id = _plain(alice, home, -240, 240, L);
        IAutopilot.Config memory c = _config(_moveAt(-300, false, true, true), 0);
        c.legs = 2;
        c.parkId = park;
        c.awayUpper = _moveAt(100, false, true, false);
        vm.prank(alice);
        nft.approve(address(pilot), id);
        _attachFails(alice, id, c);
        // nor can the parking position get a rule of its own
        c = _config(_exitAt(-300, false, false), 0);
        _attachFails(alice, park, c);
    }

    function test_aParkingPositionWithMoneyInIt_cannotGetItsOwnRule() public {
        (uint256 id, uint256 park) = _parked();
        _go(home, -400);
        pilot.run(id, false, runner);
        _attachFails(alice, park, _config(_exitAt(-300, false, false), 0));
        assertEq(pilot.parkedFor(park), id);
    }

    // ------------------------------------------------------------------ waiting in plain tokens

    function _waitingRule() internal view returns (IAutopilot.Config memory c) {
        c = _config(_moveAt(-300, false, true, true), 0);
        c.legs = 1;
        c.awayUpper = _moveAt(-60, true, false, false);
    }

    function _waiting() internal returns (uint256 id) {
        vm.prank(alice);
        poolManager.approve(address(pilot), c1.toId(), type(uint256).max);
        id = _open(alice, home, -240, 240, L, _waitingRule());
    }

    function test_waitInTheSafeToken_andComeBack() public {
        uint256 id = _waiting();
        _go(home, -400);
        pilot.run(id, false, runner);
        uint256 held = poolManager.balanceOf(alice, c1.toId());
        assertApproxEqRel(held, 230e18, 0.02e18, "in alice's name");
        assertEq(_liq(id), 0);
        _holdsNothing();

        _go(home, 0);
        pilot.run(id, true, runner);
        assertEq(poolManager.balanceOf(alice, c1.toId()), 0);
        assertApproxEqRel(_liq(id), L * 96 / 100, 0.01e18);
        _holdsNothing();
    }

    /// @dev A rule that could not bring the money back is refused when it is set, and one whose approval was taken
    /// back later does not start.
    function test_waiting_neverStartsIfItCouldNotComeBack() public {
        uint256 plain = _plain(alice, home, -240, 240, L);
        vm.prank(alice);
        nft.approve(address(pilot), plain);
        _attachFails(alice, plain, _waitingRule()); // no approval inside the PoolManager

        uint256 id = _waiting();
        vm.prank(alice);
        poolManager.approve(address(pilot), c1.toId(), 0);
        _go(home, -400);
        vm.expectRevert(Steps.NotApproved.selector);
        pilot.run(id, false, runner);
        assertEq(_liq(id), L);
    }

    function test_whileWaiting_theOwnerCanTakeTheMoney() public {
        uint256 id = _waiting();
        _go(home, -400);
        pilot.run(id, false, runner);
        uint256 held = poolManager.balanceOf(alice, c1.toId());
        uint256[] memory cs = new uint256[](1);
        cs[0] = c1.toId();
        // nobody else can
        vm.prank(bob);
        vm.expectRevert(Steps.NothingToMove.selector);
        pilot.cashOut(cs, bob);
        assertEq(poolManager.balanceOf(alice, c1.toId()), held);
        uint256 before = c1.balanceOf(alice);
        vm.startPrank(alice);
        INotifier(address(positionManager)).unsubscribe(id);
        pilot.cashOut(cs, alice);
        vm.stopPrank();
        assertEq(c1.balanceOf(alice) - before, held);
        _holdsNothing();
    }

    // ------------------------------------------------------------------ many at once

    function test_together_everyoneGetsTheSamePrice() public {
        uint256[] memory ids = new uint256[](6);
        for (uint256 i; i < 6; ++i) {
            ids[i] = _open(i % 2 == 0 ? alice : bob, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        }
        _go(home, -400);
        uint256 a = c1.balanceOf(alice);
        uint256 b = c1.balanceOf(bob);
        pilot.runTogether(ids, false, runner);
        a = c1.balanceOf(alice) - a;
        b = c1.balanceOf(bob) - b;
        assertApproxEqAbs(a, b, 10);
        assertGt(a, 3 * 225e18);
        assertEq(pilot.count(), 0);
        _holdsNothing();
    }

    function test_together_sharesFollowSize_andSkipsWhoIsNotDue() public {
        uint256[] memory ids = new uint256[](4);
        ids[0] = _open(alice, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        ids[1] = _open(bob, home, -240, 240, 3 * L, _config(_exitAt(-300, true, true), 0));
        ids[2] = _open(bob, home, -240, 240, L, _config(_exitAt(-900, true, true), 0)); // not due
        ids[3] = ids[0]; // named twice
        _go(home, -400);
        uint256 a = c1.balanceOf(alice);
        uint256 b = c1.balanceOf(bob);
        pilot.runTogether(ids, false, runner);
        a = c1.balanceOf(alice) - a;
        b = c1.balanceOf(bob) - b;
        assertApproxEqRel(b, 3 * a, 0.001e18);
        assertEq(_liq(ids[2]), L);
        assertTrue(_hasRule(ids[2]));
        _holdsNothing();
    }

    function test_together_onlyTakesExitsOfOnePool() public {
        uint256[] memory ids = new uint256[](2);
        ids[0] = _open(alice, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        ids[1] = _open(bob, home, -240, 240, L, _config(_exitAt(-300, true, false), 0)); // sells the other way
        _go(home, -200);
        _go(home, -301);
        // bob's holds only token0 below the range and wants token0: nothing to sell, so it fits
        pilot.runTogether(ids, false, runner);
        assertEq(pilot.count(), 0);
        _holdsNothing();

        ids[0] = _open(alice, other, -50, 50, L * 10, _config(_exitAt(-60, true, true), 0));
        ids[1] = _open(bob, home, -600, 0, L, _config(_exitAt(-400, true, true), 0));
        _go(home, -500);
        _go(other, -100);
        vm.expectRevert(IAutopilot.BadGroup.selector);
        pilot.runTogether(ids, false, runner);
    }

    function test_together_theStrictestMembersLimitHoldsForAll() public {
        PoolKey memory thin = _pool(c0, c2, 3000, 60, Constants.SQRT_PRICE_1_1, 50_000e18);
        uint256[] memory ids = new uint256[](2);
        IAutopilot.Config memory c = _config(_exitAt(-300, true, true), 0);
        ids[0] = _open(alice, thin, -240, 240, L, c); // ~1%
        c.slippage = 3; // ~0.3%: selling both moves the price by ~1%
        ids[1] = _open(bob, thin, -240, 240, L, c);
        _go(thin, -400);
        vm.expectRevert(Steps.SlippageLimit.selector);
        pilot.runTogether(ids, false, runner);
        (ids[0], ids[1]) = (ids[1], ids[0]);
        vm.expectRevert(Steps.SlippageLimit.selector);
        pilot.runTogether(ids, false, runner);
        pilot.run(ids[1], false, runner); // alice alone is fine
    }

    // ------------------------------------------------------------------ holds, trailing, own conditions

    function test_onlyIfItLasts() public {
        OrderState.Side memory s = book.decode(_exitAt(-300, false, false));
        s.holdMinutes = 30;
        uint256 id = _open(alice, home, -240, 240, L, _config(book.encode(s), 0));
        _go(home, -400);
        vm.expectRevert(IAutopilot.NotHeldLongEnough.selector);
        pilot.run(id, false, runner);
        assertTrue(scanner.scan(pilot, 0, 10)[0].pokeLower);
        pilot.poke(id, false);
        _wait(10 minutes);
        _go(home, 0); // it came back: the wait starts over
        pilot.poke(id, false);
        _go(home, -400);
        pilot.poke(id, false);
        vm.expectRevert(IAutopilot.NothingToPoke.selector);
        pilot.poke(id, false);
        _wait(29 minutes);
        assertFalse(scanner.scan(pilot, 0, 10)[0].runLower);
        _wait(2 minutes);
        assertTrue(scanner.scan(pilot, 0, 10)[0].runLower);
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
    }

    function test_trailingStop_followsTheBestPrice() public {
        OrderState.Side memory s = book.decode(_exitAt(1, false, false));
        s.checker = OrderState.CHECK_TRAIL;
        s.value = 200;
        uint256 id = _open(alice, home, -240, 240, L, _config(book.encode(s), 0));
        _go(home, 180);
        pilot.poke(id, false); // the best price is remembered
        _go(home, 0);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        pilot.run(id, false, runner);
        _go(home, -30); // 210 ticks under the best
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
    }

    function test_yourOwnCondition_decidesWhen() public {
        MockConditionSwitch card = new MockConditionSwitch();
        OrderState.Side memory s = book.decode(_exitAt(1, false, false));
        s.checker = OrderState.CHECK_EXTERNAL;
        s.value = 0;
        IAutopilot.Config memory c = _config(book.encode(s), 0);
        c.condition = address(card);
        uint256 id = _open(alice, home, -240, 240, L, c);
        _wait(5 minutes);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        pilot.run(id, false, runner);
        card.set(true);
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
    }

    // ------------------------------------------------------------------ ETH, and wallets that cannot be paid

    function test_ethPool_exitCompoundAndWait() public {
        uint256 id = _open(alice, eth, 75_600, 76_440, 1_000e18, _config(_exitAt(75_500, false, false), _compound(60)));
        for (uint256 i; i < 10; ++i) {
            _push(eth, 76_200);
            _push(eth, 75_800);
        }
        _push(eth, 76_013);
        _wait(2 hours);
        pilot.run(id, true, runner);
        assertGt(_liq(id), 1_000e18);
        _holdsNothing();
        _go(eth, 75_000);
        uint256 a = alice.balance;
        pilot.run(id, false, runner);
        assertGt(alice.balance, a);
        _holdsNothing();
    }

    /// @notice Selling ETH pays the PoolManager in native ETH (sync, then settle with value).
    function test_ethPool_exitAndSellTheEth() public {
        uint256 id = _open(alice, eth, 75_600, 76_440, 1_000e18, _config(_exitAt(75_500, true, true), 0));
        _go(eth, 75_000); // below the range: the position is all ETH
        uint256 e = alice.balance;
        uint256 got = c1.balanceOf(alice);
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
        assertEq(alice.balance, e, "the ETH was not sold");
        assertGt(c1.balanceOf(alice), got);
        _holdsNothing();
    }

    /// @notice Following the price out of the bottom of the range sells half the ETH inside the deposit.
    function test_ethPool_followThePrice_sellsEthIntoTheNewRange() public {
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        uint256 id = _open(alice, eth, 75_600, 76_440, 1_000e18, _config(_followPrice(4), _followPrice(4)));
        _go(eth, 75_000);
        uint256 e = alice.balance;
        pilot.run(id, false, runner);
        uint256 next = positionManager.nextTokenId() - 1;
        assertTrue(next != id && _liq(next) > 0);
        assertEq(nft.ownerOf(next), alice);
        assertLt(alice.balance - e, 0.01 ether, "most of the ETH did not go into the new range");
        _holdsNothing();
    }

    function test_anOwnerThatRefusesEth_isOwedIt_andTheRunStillHappens() public {
        MockNoReceive grump = new MockNoReceive();
        uint256 id = _open(alice, eth, 75_600, 76_440, 1_000e18, _config(_exitAt(75_500, false, false), 0));
        vm.prank(alice);
        nft.transferFrom(alice, address(grump), id);
        _attach(address(grump), id, _config(_exitAt(75_500, false, false), 0));
        _go(eth, 75_000);
        pilot.run(id, false, runner);
        uint256 due = pilot.owed(address(grump), ETH);
        assertGt(due, 0);
        vm.prank(address(grump));
        pilot.withdraw(ETH, bob);
        assertEq(pilot.owed(address(grump), ETH), 0);
        assertEq(bob.balance, 1_000 ether + due);
        _holdsNothing();
    }

    /// @notice Anyone can force ETH into a contract (selfdestruct). A run pays out only what it took out: the forced
    /// ETH stays where it is and goes to nobody's run.
    function test_forcedEth_isNeverPaidOut() public {
        uint256 id = _open(alice, eth, 75_600, 76_440, 1_000e18, _config(_exitAt(75_500, false, false), 0));
        vm.deal(address(pilot), 1 ether);
        _go(eth, 75_000);
        uint256 before = alice.balance;
        pilot.run(id, false, runner);
        assertEq(address(pilot).balance, 1 ether + pilot.earned(ETH), "forced ETH was paid out");
        assertLt(alice.balance - before, 1 ether, "the owner got more than the position held");
    }

    // ------------------------------------------------------------------ the price list

    function test_aListedFeedCanNeverBeChanged() public {
        MockAggregator fake = new MockAggregator(8, 5e8);
        vm.expectRevert(IPrices.AlreadyListed.selector);
        prices.list(Currency.unwrap(c0), address(fake), 1 days, false);
        address t = address(deployToken());
        vm.prank(bob);
        vm.expectRevert(IPrices.NotOwner.selector);
        prices.list(t, address(fake), 1 days, false);
    }

    function test_staleChainlink_stopsRuns() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        _go(home, -400);
        feedOf[c0].setUpdatedAt(vm.getBlockTimestamp());
        _wait(2 days);
        vm.expectRevert(IAutopilot.PriceMoved.selector);
        pilot.run(id, false, runner);
    }

    // ------------------------------------------------------------------ refused

    function test_aRuleThatMakesNoSense_isRefused() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        IAutopilot.Config memory good = _config(_exitAt(-300, false, false), 0);
        IAutopilot.Config memory c = abi.decode(abi.encode(good), (IAutopilot.Config));
        c.slippage = 0;
        _refused(id, c);
        c.slippage = 101;
        _refused(id, c);
        c = abi.decode(abi.encode(good), (IAutopilot.Config));
        c.maxCostCents = 0; // nobody could ever be paid to run it
        _refused(id, c);
        c = abi.decode(abi.encode(good), (IAutopilot.Config));
        c.legs = 3;
        _refused(id, c);
        c = abi.decode(abi.encode(good), (IAutopilot.Config));
        c.expiry = uint32(vm.getBlockTimestamp()); // over before it starts
        _refused(id, c);
        c = abi.decode(abi.encode(good), (IAutopilot.Config));
        c.condition = makeAddr("not a contract");
        _refused(id, c);
        c = abi.decode(abi.encode(good), (IAutopilot.Config));
        c.parkId = id + 1; // a second position the rule never uses
        _refused(id, c);
        _attach(alice, id, good);
    }

    /// @dev Approved and with every other field right, so the field under test is the only reason.
    function _refused(uint256 id, IAutopilot.Config memory c) internal {
        vm.prank(alice);
        nft.approve(address(pilot), id);
        _attachFails(alice, id, c);
    }

    /// @dev While its money is away a rule cannot be replaced (the new one would not know where the money is).
    function test_aRuleCannotBeReplaced_whileItsMoneyIsAway() public {
        uint256 id = _waiting();
        _go(home, -400);
        pilot.run(id, false, runner);
        bytes memory data = abi.encode(_waitingRule());
        vm.prank(alice);
        vm.expectRevert(IAutopilot.WhileAway.selector);
        pilot.setRule(id, data);
        _go(home, 0);
        pilot.run(id, true, runner);
        vm.prank(alice);
        pilot.setRule(id, data);
        assertTrue(_hasRule(id));
    }
}
