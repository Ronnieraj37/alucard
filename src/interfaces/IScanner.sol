// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import {IAutopilot} from "./IAutopilot.sol";

/// @title IScanner
/// @notice What there is to do now, for anyone who runs rules. One call answers for a page of rules, so a keeper needs
/// no index and no event history.
interface IScanner {
    /// @notice What can be done with one rule now
    struct Due {
        uint256 id;
        bool runLower;
        bool runUpper;
        bool pokeLower; // only when the side cannot run
        bool pokeUpper;
    }

    /// @notice `size` rules from place `from` (there are `pilot.count()`)
    function scan(IAutopilot pilot, uint256 from, uint256 size) external view returns (Due[] memory due);
}
