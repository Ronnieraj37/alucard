// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "../shared/AutopilotFixture.sol";

/// @notice Money goes back into a pool only at a fair price. Someone can push a pool's price inside the Chainlink band
/// (2%) for the length of a transaction. An owner expects that never to decide the range or the price their money goes
/// in at: liquidity is added only while the pool is within the owner's own slippage of Chainlink. Taking money out is
/// not held back by this, so a stop-loss still runs.
contract DepositTest is AutopilotFixture {
    using CurrencyLibrary for Currency;

    uint256 constant L = 10_000e18;

    /// @dev alice's tokens plus her newest position, at the pool's price (both tokens are $1), 18 decimals.
    function _wealth() internal view returns (uint256 v) {
        v = c0.balanceOf(alice) + c1.balanceOf(alice);
        uint256 id = positionManager.nextTokenId() - 1;
        if (_liq(id) == 0 || nft.ownerOf(id) != alice) return v;
        (PoolKey memory k, PositionInfo info) = positionManager.getPoolAndPositionInfo(id);
        v += book.worth(k, info.tickLower(), info.tickUpper(), _liq(id)) * 1e10;
    }

    function _following(uint8 slippage) internal returns (uint256 id) {
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        IAutopilot.Config memory c = _config(_followPrice(4), _followPrice(4));
        c.slippage = slippage;
        id = _open(alice, home, -240, 240, L, c);
    }

    /// @dev The market really fell out of alice's range, so "follow the price" is due. Someone pushes the pool back
    /// part of the way (in her favour, so her balancing swap goes through), runs it, and trades the pool back to the
    /// real price. She must end up with what a run at the real price gives her (within `slack`).
    function _attack(
        PoolKey memory k,
        int24 lo,
        int24 hi,
        uint256 liq,
        int24 real,
        int24[3] memory pushes,
        int256 slack
    ) internal {
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        IAutopilot.Config memory c = _config(_followPrice(4), _followPrice(4));
        c.slippage = 5; // ~0.5%
        uint256 id = _open(alice, k, lo, hi, liq, c);
        _go(k, real);
        uint256 snap = vm.snapshotState();
        pilot.run(id, false, runner);
        uint256 fair = _wealth();
        for (uint256 i; i < 3; ++i) {
            vm.revertToState(snap);
            snap = vm.snapshotState();
            _push(k, real + pushes[i]);
            try pilot.run(id, false, runner) {
                emit log_named_int("ran at a pushed price, ticks", pushes[i]);
            } catch (bytes memory why) {
                emit log_named_bytes("waited", why);
            }
            _push(k, real);
            int256 diff = int256(_wealth()) - int256(fair);
            emit log_named_decimal_int("  alice compared with a fair run, $", diff, 18);
            assertGe(diff, -slack, "a pushed price cost alice money");
        }
    }

    function test_aPushedPrice_neverSetsWhereMoneyGoesIn() public {
        _attack(home, -240, 240, L, -400, [int24(60), 120, 190], 0.05e18); // about $240, 0.3% pool
    }

    /// @dev The worst case for her: a 0.01% pool (little fee back) and a range only 8 ticks wide.
    function test_aPushedPrice_narrowRange_lowFeePool() public {
        _attack(other, -4, 4, 2_000_000e18, -20, [int24(5), 15, 40], 0.05e18); // about $800
    }

    /// @dev No balancing swap protects her when her tokens already fit the range at the pushed price. A rule that waits
    /// in both tokens took them out at `out`; coming back at the real price `back`, someone pushes the pool to `out`,
    /// where they fit exactly, runs it (no swap), and trades the pool back.
    function _comeBackAttack(
        PoolKey memory k,
        int24 lo,
        int24 hi,
        uint256 liq,
        int24 out,
        int24 back,
        bool timer,
        uint8 slippage,
        int256 slack
    ) internal {
        IAutopilot.Config memory c = _config(_moveAt(out, false, false, false), 0);
        c.legs = 1;
        c.slippage = slippage;
        c.awayUpper = _moveAt(back, true, false, false);
        if (timer) {
            OrderState.Side memory t = book.decode(c.awayUpper);
            t.checker = OrderState.CHECK_TIME;
            t.value = 60; // come back after an hour, wherever the price is
            c.awayUpper = book.encode(t);
        }
        vm.startPrank(alice);
        poolManager.approve(address(pilot), k.currency0.toId(), type(uint256).max);
        poolManager.approve(address(pilot), k.currency1.toId(), type(uint256).max);
        vm.stopPrank();
        uint256 id = _open(alice, k, lo, hi, liq, c);
        _go(k, out - 1);
        pilot.run(id, false, runner);
        _go(k, back + 1);
        _wait(2 hours);
        uint256 snap = vm.snapshotState();
        pilot.run(id, true, runner);
        uint256 fair = _wealthOf(id);
        vm.revertToState(snap);
        _push(k, out - 1);
        try pilot.run(id, true, runner) {
            emit log("came back at the pushed price");
        } catch (bytes memory why) {
            emit log_named_bytes("waited", why);
        }
        _push(k, back + 1);
        int256 diff = int256(_wealthOf(id)) - int256(fair);
        emit log_named_decimal_int("  alice compared with a fair run, $", diff, 18);
        emit log_named_decimal_uint("  of a position worth, $", fair - c0.balanceOf(alice) - c1.balanceOf(alice), 18);
        assertGe(diff, -slack, "a pushed price cost alice money");
    }

    function _wealthOf(uint256 id) internal view returns (uint256 v) {
        v = c0.balanceOf(alice) + c1.balanceOf(alice);
        v += poolManager.balanceOf(alice, c0.toId()) + poolManager.balanceOf(alice, c1.toId());
        v += poolManager.balanceOf(alice, c2.toId());
        if (_liq(id) == 0) return v;
        (PoolKey memory k, PositionInfo info) = positionManager.getPoolAndPositionInfo(id);
        v += book.worth(k, info.tickLower(), info.tickUpper(), _liq(id)) * 1e10;
    }

    function test_comingBack_atAPushedPrice_03pool() public {
        _comeBackAttack(home, -240, 240, L, -200, -60, false, 10, 0.05e18);
    }

    function test_comingBack_onATimer_atAPushedPrice_03pool() public {
        _comeBackAttack(home, -240, 240, L, -200, -60, true, 10, 0.05e18); // 140 ticks, past her 1%: waits
    }

    function test_comingBack_atAPushedPrice_001pool() public {
        _comeBackAttack(other, -100, 100, 100_000e18, -80, -10, false, 10, 0.05e18);
    }

    function test_comingBack_onATimer_atAPushedPrice_001pool() public {
        _comeBackAttack(other, -100, 100, 100_000e18, -80, -10, true, 5, 0.05e18); // 70 ticks, past her 0.5%: waits
    }

    /// @dev A push inside the owner's own slippage can cost her, but never more than that slippage of what goes in.
    function test_comingBack_onATimer_withinHerSlippage_costsLessThanIt() public {
        _comeBackAttack(other, -100, 100, 100_000e18, -80, -10, true, 10, 9.97e18); // 1% of about $997
    }

    /// @dev Same for putting fees back in (compound): a pushed pool waits.
    function test_compound_waitsWhileThePoolIsPushed() public {
        IAutopilot.Config memory c = _config(0, _compound(60));
        c.slippage = 5;
        uint256 id = _open(alice, home, -240, 240, L, c);
        for (uint256 i; i < 20; ++i) {
            _push(home, 200);
            _push(home, -200);
        }
        _push(home, 0);
        _wait(2 hours);
        _push(home, 120); // 120 ticks off Chainlink, past alice's 50
        vm.expectRevert(IRuleBook.PriceMoved.selector);
        pilot.run(id, true, runner);
        _push(home, 30); // within her slippage: fine
        pilot.run(id, true, runner);
        _holdsNothing();
    }

    /// @dev The market really moved (pool and Chainlink together): following still works.
    function test_aRealMove_isStillFollowed() public {
        uint256 id = _following(5);
        _go(home, -390);
        pilot.run(id, false, runner);
        assertEq(nft.ownerOf(positionManager.nextTokenId() - 1), alice);
        _holdsNothing();
    }

    /// @dev Taking money out is never held back by the owner's slippage: a stop-loss in a pushed pool still runs.
    function test_aStopLoss_stillRunsInAPushedPool() public {
        IAutopilot.Config memory c = _config(_exitAt(-300, false, false), 0);
        c.slippage = 1;
        uint256 id = _open(alice, home, -240, 240, L, c);
        _go(home, -200);
        _push(home, -390);
        pilot.run(id, false, runner);
        assertFalse(_hasRule(id));
        _holdsNothing();
    }
}
