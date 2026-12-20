// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IAutopilot} from "../interfaces/IAutopilot.sol";
import {IScanner} from "../interfaces/IScanner.sol";
import {ReactivePayer} from "./ReactivePayer.sol";

/// @title ReactiveKeeper
/// @notice A keeper that Reactive Network wakes up, as a backup for the ordinary ones. It has no special rights: it
/// calls the same public functions as anyone, so the Autopilot's own checks decide what runs, and losing it changes
/// nothing but who runs a rule. What a run pays goes to `owner`, who funds the deliveries.
contract ReactiveKeeper is ReactivePayer {
    error NotClock();

    event Ticked(uint256 looked, uint256 ran, uint256 next);

    /// @dev Kept back from every call, so a rule that burns all its gas cannot stop the turn from being written down
    uint256 internal constant RESERVE = 250_000;

    /// @notice Where the rules are
    IAutopilot public immutable pilot;
    /// @notice Says what is due
    IScanner public immutable scanner;
    /// @notice The ReactiveClock that may wake it
    address public immutable clock;
    /// @notice Gas that must be left to start on one more rule
    uint256 public immutable gasPerRule;

    /// @notice Where the next look starts: rules take turns, so a long list is covered over several ticks
    uint256 public cursor;

    constructor(IAutopilot _pilot, IScanner _scanner, address proxy, address _clock, uint256 _gasPerRule)
        payable
        ReactivePayer(proxy, msg.sender)
    {
        pilot = _pilot;
        scanner = _scanner;
        clock = _clock;
        gasPerRule = _gasPerRule;
    }

    /// @notice Run and poke what is due, for as many rules as the gas allows. One that fails does not stop the others.
    /// @param sender written by Reactive Network: the contract that asked for this call
    function tick(address sender) external onlyProvider {
        if (sender != clock) revert NotClock();
        uint256 count = pilot.count();
        uint256 from = cursor;
        uint256 left = count; // each rule gets one turn
        uint256 looked;
        uint256 ran;
        while (looked < left && gasleft() > gasPerRule) {
            if (from >= count) from = 0;
            // a run can take a rule off the list, so `from` then already points at another one
            if (_look(from)) ++ran;
            ++looked;
            if (pilot.count() == count) ++from;
            else --count;
        }
        cursor = from;
        emit Ticked(looked, ran, from);
    }

    /// @dev Run or poke the rule at one place of the list. One at a time, so one that cannot be read hides no other.
    function _look(uint256 place) private returns (bool ran) {
        if (!_pays(place)) return false;
        try scanner.scan{gas: _spare()}(pilot, place, 1) returns (IScanner.Due[] memory due) {
            if (due.length == 0) return false;
            IScanner.Due memory d = due[0];
            if (d.runLower) ran = _run(d.id, false);
            if (!ran && d.runUpper) ran = _run(d.id, true);
            if (ran) return true;
            if (d.pokeLower) _poke(d.id, false);
            if (d.pokeUpper) _poke(d.id, true);
        } catch {}
    }

    /// @dev Rules that cannot repay a run are left to others, before anything of theirs is asked (a condition contract, say).
    function _pays(uint256 place) private view returns (bool) {
        try scanner.pays{gas: _spare()}(pilot, pilot.ids(place, 1)[0]) returns (bool yes) {
            return yes;
        } catch {
            return false;
        }
    }

    function _run(uint256 id, bool upper) private returns (bool) {
        try pilot.run{gas: _spare()}(id, upper, owner) {
            return true;
        } catch {
            return false;
        }
    }

    function _poke(uint256 id, bool upper) private {
        try pilot.poke{gas: _spare()}(id, upper) {} catch {}
    }

    /// @dev At most one rule's share: a rule that burns all it gets must not use up the others' turns.
    function _spare() private view returns (uint256 spare) {
        spare = gasleft();
        spare = spare > RESERVE ? spare - RESERVE : 0;
        if (spare > gasPerRule) spare = gasPerRule;
    }
}
