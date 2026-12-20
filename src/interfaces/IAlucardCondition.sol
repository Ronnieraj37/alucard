// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title Your own condition: a contract anyone can write
/// @notice A position's owner gives its address with the rule (Autopilot.Config.condition), and the rule's sides use it
/// as condition type 8 (CHECK_EXTERNAL). RuleBook calls `isMet` read-only (staticcall) with 200,000 gas. Only a clean
/// `true` counts: a revert, running out of gas, or any other answer means "not now", so the rule does not run.
/// It only decides WHEN. What a run does, and every guard on it, stays with Autopilot.
/// A side that uses it cannot have a hold ("only if it lasts"): the contract can do that waiting itself. A side that uses it
/// and repeats needs a second condition joined with "and" that stops being true after a run, like a timer.
interface IAlucardCondition {
    /// @param autopilot the Autopilot (read the rule with `ruleOf(positionId)`)
    /// @param positionId the position asking (it changes when a rule follows the price into a new range)
    /// @param upper which side asks: the upper side (the price rising) or the lower one
    /// @return true when the rule may run now
    function isMet(address autopilot, uint256 positionId, bool upper) external view returns (bool);
}
