// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "../shared/AutopilotFixture.sol";

/// @notice What a rule remembers between runs (a trailing stop's best price, when a hold started) must come from real
/// prices. Someone can push a pool inside the Chainlink band for one transaction and call `poke`; an owner expects that
/// never to move their trailing stop or start their hold's clock.
contract MemoryTest is AutopilotFixture {
    uint256 constant L = 10_000e18;

    function _trailing(int24 distance) internal returns (uint256) {
        OrderState.Side memory s = book.decode(_exitAt(1, false, false));
        s.checker = OrderState.CHECK_TRAIL;
        s.value = distance;
        return _open(alice, home, -240, 240, L, _config(book.encode(s), 0));
    }

    /// @dev A 3% trailing stop. Someone pushes the pool up 1.9% and pokes: the stop must not move up with it, so a
    /// real fall of 1.5% does not sell alice out.
    function test_aPush_doesNotRaiseATrailingStop() public {
        uint256 id = _trailing(300);
        _go(home, 0);
        _push(home, 190);
        try pilot.poke(id, false) {} catch {}
        _push(home, 0);
        _go(home, -150);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        pilot.run(id, false, runner);
        _go(home, -301); // a real 3% fall from the real best
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
    }

    /// @dev The other direction: a real rise is remembered, even if the pool was pushed down at the time.
    function test_aRealRise_isRemembered() public {
        uint256 id = _trailing(300);
        _go(home, 200);
        pilot.poke(id, false);
        _go(home, -50); // 250 under the best
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        pilot.run(id, false, runner);
        _go(home, -110); // 310 under the best
        pilot.run(id, false, runner);
    }

    /// @dev A trailing stop around price 0 (two $1 tokens) works like anywhere else: tick 0 is a real price.
    function test_aTrailingStop_atTickZero() public {
        _go(home, 0);
        uint256 id = _trailing(100);
        _go(home, -50);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        pilot.run(id, false, runner);
        _go(home, -101);
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
    }

    /// @dev "Sell if under -300 for 30 minutes." Someone pushes the pool under -300 for one transaction and pokes; half
    /// an hour later they push again and run. The real price never went under -300, so it must not run.
    function test_aPush_doesNotStartAHold() public {
        OrderState.Side memory s = book.decode(_exitAt(-300, false, false));
        s.holdMinutes = 30;
        uint256 id = _open(alice, home, -240, 240, L, _config(book.encode(s), 0));
        _go(home, -200);
        _push(home, -390);
        try pilot.poke(id, false) {} catch {}
        _push(home, -200);
        _wait(31 minutes);
        _push(home, -390);
        vm.expectRevert(IAutopilot.NotHeldLongEnough.selector);
        pilot.run(id, false, runner);
    }

    /// @dev Nor can a push the other way reset a hold that real prices started.
    function test_aPush_doesNotResetAHold() public {
        OrderState.Side memory s = book.decode(_exitAt(-300, false, false));
        s.holdMinutes = 30;
        uint256 id = _open(alice, home, -240, 240, L, _config(book.encode(s), 0));
        _go(home, -400);
        pilot.poke(id, false);
        _push(home, -210); // pushed back over -300 for a moment
        try pilot.poke(id, false) {} catch {}
        _push(home, -400);
        _wait(31 minutes);
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
    }

    /// @dev A hold that real prices started and ended is forgotten as before.
    function test_aRealReturn_stillResetsAHold() public {
        OrderState.Side memory s = book.decode(_exitAt(-300, false, false));
        s.holdMinutes = 30;
        uint256 id = _open(alice, home, -240, 240, L, _config(book.encode(s), 0));
        _go(home, -400);
        pilot.poke(id, false);
        _go(home, -200);
        pilot.poke(id, false);
        _go(home, -400);
        _wait(20 minutes);
        vm.expectRevert(IAutopilot.NotHeldLongEnough.selector);
        pilot.run(id, false, runner);
    }
}
