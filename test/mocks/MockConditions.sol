// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IAlucardCondition} from "../../src/interfaces/IAlucardCondition.sol";

/// @notice An owner's condition contract whose answer the test sets.
contract MockConditionSwitch is IAlucardCondition {
    bool on;

    function set(bool v) external {
        on = v;
    }

    function isMet(address, uint256, bool) external view returns (bool) {
        return on;
    }
}

/// @notice An owner's condition contract that is always true.
contract MockConditionYes is IAlucardCondition {
    function isMet(address, uint256, bool) external pure returns (bool) {
        return true;
    }
}
