// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "../shared/AutopilotFixture.sol";
import {Thief, Payee, CallbackToken, TokenPayee} from "../mocks/Attackers.sol";

/// @notice Uniswap's PositionManager keeps one running balance per currency for everyone in a transaction. An owner
/// expects their run to get exactly what their own position gave, whatever else happens in the same transaction: a
/// debt someone else left on the PositionManager must never be paid out of an owner's money.
contract IsolationTest is AutopilotFixture {
    using CurrencyLibrary for Currency;

    uint256 constant L = 10_000e18;

    /// @dev Leaves the PositionManager owing `amount` (it takes tokens it was never given), then runs a group exit in
    /// the same unlock. Without isolation, the group's exits pay that debt and the thief keeps the tokens.
    function test_aDebtLeftByAnotherCaller_isNeverPaidByOwners() public {
        uint256[] memory ids = new uint256[](2);
        ids[0] = _open(alice, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        ids[1] = _open(bob, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        _go(home, -400);

        uint256 snap = vm.snapshotState();
        uint256 fair = c1.balanceOf(alice);
        pilot.runTogether(ids, false, runner);
        fair = c1.balanceOf(alice) - fair;
        vm.revertToState(snap);

        Thief thief = new Thief(poolManager, positionManager, pilot);
        uint256 before = c1.balanceOf(alice);
        try thief.steal(ids, home.currency0, 200e18) {} catch {}
        assertEq(c0.balanceOf(address(thief)), 0, "the thief kept tokens paid for by owners");
        uint256 got = c1.balanceOf(alice) - before;
        assertTrue(got == 0 || got >= fair - 10, "alice's exit was cut");
    }

    /// @dev The same trick from inside a run, by whoever is paid in ETH: its `receive` leaves a debt on the
    /// PositionManager before the next member of the group takes its money out.
    /// forge-config: default.isolate = false
    /// forge-config: deep.isolate = false
    function test_aPayeeCannotLeaveADebtForTheNextMember() public {
        uint256[] memory ids = new uint256[](2);
        ids[0] = _open(alice, eth, 75_600, 76_440, 1_000e18, _config(_exitAt(75_500, false, false), 0));
        ids[1] = _open(alice, eth, 75_600, 76_440, 1_000e18, _config(_exitAt(75_500, false, false), 0));
        _go(eth, 75_000);
        // the payee is paid (gas has a price, and the test is not isolated), so its receive runs, with PAYOUT_GAS only
        vm.fee(1 gwei);
        vm.txGasPrice(1 gwei);

        uint256 snap = vm.snapshotState();
        uint256 fair = alice.balance;
        pilot.runTogether(ids, false, runner);
        fair = alice.balance - fair;
        vm.revertToState(snap);

        Payee payee = new Payee(positionManager, 0.01 ether);
        uint256 before = alice.balance;
        try pilot.runTogether(ids, false, address(payee)) {} catch {}
        assertTrue(address(payee).balance > 0 || pilot.owed(address(payee), ETH) > 0, "the payee was never paid");
        assertFalse(payee.took(), "a payee left a debt for the next member");
        uint256 got = alice.balance - before;
        assertTrue(got == 0 || got + 1e9 >= fair, "alice's exits was cut");
    }

    /// @dev A group exit runs only in its own unlock.
    function test_aGroupDoesNotRunInsideSomeoneElsesUnlock() public {
        uint256[] memory ids = new uint256[](2);
        ids[0] = _open(alice, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        ids[1] = _open(bob, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        _go(home, -400);
        Thief thief = new Thief(poolManager, positionManager, pilot);
        vm.expectRevert();
        thief.steal(ids, home.currency0, 0);
    }

    /// @dev A payee paid in a token that calls it back runs with all the gas left (not PAYOUT_GAS): its debt at the
    /// PositionManager undoes the payment (Steps.pay), not the group: the payee is owed it, and the debt is gone.
    /// forge-config: default.isolate = false
    /// forge-config: deep.isolate = false
    function test_aDebtLeftInsideARun_undoesThePaymentOnly() public {
        CallbackToken cb = new CallbackToken();
        MockAggregator feed = new MockAggregator(8, 1e8);
        prices.list(address(cb), address(feed), 1 days, false);
        feedOf[Currency.wrap(address(cb))] = feed;
        (Currency a, Currency b) =
            address(cb) < Currency.unwrap(c1) ? (Currency.wrap(address(cb)), c1) : (c1, Currency.wrap(address(cb)));
        cb.mint(address(this), 10_000_000e18);
        cb.approve(address(permit2), type(uint256).max);
        permit2.approve(address(cb), address(positionManager), type(uint160).max, type(uint48).max);
        PoolKey memory k = _pool(a, b, 3000, 60, Constants.SQRT_PRICE_1_1, 1_000_000e18);
        book.registerPool(k);
        cb.transfer(alice, 1_000_000e18);
        vm.startPrank(alice);
        cb.approve(address(permit2), type(uint256).max);
        permit2.approve(address(cb), address(positionManager), type(uint160).max, type(uint48).max);
        vm.stopPrank();

        uint256[] memory ids = new uint256[](2);
        ids[0] = _open(alice, k, -240, 240, L, _config(_exitAt(0, false, false), 0));
        ids[1] = _open(alice, k, -240, 240, L, _config(_exitAt(0, false, false), 0));
        _go(k, -100); // in the range: the keeper is paid in both tokens, the callback token among them
        vm.fee(1 gwei);
        vm.txGasPrice(1 gwei);
        TokenPayee payee = new TokenPayee(positionManager, c1, 100e18);
        uint256 snap = vm.snapshotState();
        uint256 fair = c1.balanceOf(alice);
        pilot.runTogether(ids, false, runner);
        fair = c1.balanceOf(alice) - fair;
        vm.revertToState(snap);
        uint256 before = c1.balanceOf(alice);
        pilot.runTogether(ids, false, address(payee));
        assertFalse(payee.took());
        assertGt(pilot.owed(address(payee), Currency.wrap(address(cb))), 0);
        assertApproxEqRel(c1.balanceOf(alice) - before, fair, 1e12, "alice was paid less");
    }
}

