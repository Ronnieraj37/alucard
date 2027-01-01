// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {INotifier} from "@uniswap/v4-periphery/src/interfaces/INotifier.sol";
import "../shared/AutopilotFixture.sol";

/// @notice What stands between a mistake nobody has found yet and an owner's money: money never comes back while a reason
/// to leave is still true, and the price list's owner can stop runs, and nothing else.
contract StopTest is AutopilotFixture {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using CurrencyLibrary for Currency;

    // ------------------------------------------------------------------ out and back, across two pairs

    function test_moneyDoesNotComeBack_whileItsWayOutIsStillTrue() public {
        PoolKey memory k = _pool(c0, c2, 500, 10, Constants.SQRT_PRICE_1_1, 1_000_000e18); // c2 is worth what c1 is
        IAutopilot.Config memory c = _config(_moveAt(-100, false, true, false), 0);
        (c.legs, c.parkId, c.awayUpper) = (2, _parkNft(alice, k, -1200, 1200), _moveAt(-300, false, true, false));
        uint256 id = _open(alice, home, -600, 600, 10_000e18, c);
        _push(k, -200);
        _go(home, -200); // under the way out (-100), and over the way back (-300)
        pilot.run(id, false, runner);
        assertTrue(pilot.planOf(id).away);
        _wait(5 minutes);
        vm.expectRevert(Steps.WouldLeaveAgain.selector);
        pilot.run(id, true, runner);
        _push(k, -50);
        _go(home, -50); // the reason to leave is gone
        pilot.run(id, true, runner);
        assertFalse(pilot.planOf(id).away);
        _holdsNothing();
    }

    // ------------------------------------------------------------------ stopping runs

    function _stop(bool exitsToo) internal {
        prices.stop(uint40(vm.getBlockTimestamp() + 7 days), exitsToo);
    }

    function test_aStop_holdsWhatPutsMoneyIn_andLetsExitsRun() public {
        uint256 exits = _open(alice, home, -600, 600, 10_000e18, _config(_exitAt(-100, true, true), 0));
        uint256 follows = _open(alice, home, -60, 60, 10_000e18, _config(_followPriceAfterApproval(), 0));
        _go(home, -110);
        _stop(false);
        assertEq(pilot.whyNot(follows, false), IAutopilot.Stopped.selector);
        vm.expectRevert(IAutopilot.Stopped.selector);
        pilot.run(follows, false, runner);
        pilot.run(exits, false, runner);
        assertEq(_liq(exits), 0);
        // and nobody starts a new rule meanwhile
        uint256 id = _plain(alice, home, -600, 600, 10_000e18);
        vm.prank(alice);
        nft.approve(address(pilot), id);
        _attachFails(alice, id, _config(_exitAt(-500, false, false), 0));
        // it ends by itself
        _wait(7 days);
        _market(home); // keeps the price fresh
        feedOf[c1].setAnswer(1e8);
        feedEth.setAnswer(2000e8);
        assertEq(pilot.whyNot(follows, false), bytes4(0));
        _attach(alice, id, _config(_exitAt(-500, false, false), 0));
    }

    function _followPriceAfterApproval() internal returns (uint256) {
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        return _followPrice(2);
    }

    function test_aStopOfEverything_holdsExitsToo_andGroups() public {
        uint256 id = _open(alice, home, -600, 600, 10_000e18, _config(_exitAt(-100, false, false), 0));
        _go(home, -110);
        _stop(true);
        vm.expectRevert(IAutopilot.Stopped.selector);
        pilot.run(id, false, runner);
        uint256[] memory group = new uint256[](1);
        group[0] = id;
        vm.expectRevert(IAutopilot.NothingRan.selector);
        pilot.runTogether(group, false, runner);
        prices.stop(0, false); // goes on
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
    }

    function test_whileStopped_anOwnerTakesEverythingOut() public {
        vm.prank(alice);
        poolManager.setOperator(address(pilot), true);
        IAutopilot.Config memory c = _config(_moveAt(-100, false, true, true), 0);
        (c.legs, c.awayUpper) = (1, _moveAt(0, true, false, false));
        uint256 waits = _open(alice, home, -600, 600, 10_000e18, c);
        uint256 id = _open(alice, home, -600, 600, 10_000e18, _config(_exitAt(-500, false, false), 0));
        _go(home, -110);
        pilot.run(waits, false, runner); // now it waits in plain tokens
        prices.stop(type(uint40).max, true); // for good

        uint256 had = c1.balanceOf(alice);
        uint256[] memory cs = new uint256[](1);
        cs[0] = uint256(uint160(Currency.unwrap(c1)));
        vm.startPrank(alice);
        INotifier(address(positionManager)).unsubscribe(waits);
        pilot.cashOut(cs, alice);
        assertGt(c1.balanceOf(alice), had);
        // the position never left the wallet: out at Uniswap's own contract
        INotifier(address(positionManager)).unsubscribe(id);
        vm.stopPrank();
        assertEq(nft.ownerOf(id), alice);
        assertFalse(_hasRule(id) || _hasRule(waits));
        _holdsNothing();
    }

    function test_onlyThePriceListsOwner_canStop() public {
        vm.prank(bob);
        vm.expectRevert(IPrices.NotOwner.selector);
        prices.stop(type(uint40).max, true);
        assertFalse(prices.stopped(false) || prices.stopped(true));
    }
}
