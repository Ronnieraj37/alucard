// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title ReentrancyLock
/// @notice A lock in transient storage: every entry point of the Autopilot holds it, and Uniswap's callbacks read it to
/// tell a run's own withdrawals from the owner's.
abstract contract ReentrancyLock {
    /// @notice Thrown on reentry
    error Locked();

    bool transient _locked;

    modifier lock() {
        if (_locked) revert Locked();
        _locked = true;
        _;
        _locked = false;
    }
}
