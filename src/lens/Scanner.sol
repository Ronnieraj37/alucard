// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IAutopilot} from "../interfaces/IAutopilot.sol";
import {IRuleBook} from "../interfaces/IRuleBook.sol";
import {IScanner} from "../interfaces/IScanner.sol";

/// @title Scanner
/// @notice A read-only lens over the Autopilot for keepers. See IScanner.
contract Scanner is IScanner {
    /// @inheritdoc IScanner
    function scan(IAutopilot pilot, uint256 from, uint256 size) external view returns (Due[] memory due) {
        uint256[] memory ids = pilot.ids(from, size);
        IRuleBook book = pilot.book();
        due = new Due[](ids.length);
        for (uint256 i; i < ids.length; ++i) {
            Due memory d = due[i];
            d.id = ids[i];
            d.runLower = pilot.whyNot(d.id, false) == 0;
            d.runUpper = pilot.whyNot(d.id, true) == 0;
            if (!d.runLower) d.pokeLower = _pokes(pilot, book, d.id, false);
            if (!d.runUpper) d.pokeUpper = _pokes(pilot, book, d.id, true);
        }
    }

    /// @dev Whether poking a side would change its memory.
    function _pokes(IAutopilot pilot, IRuleBook book, uint256 id, bool upper) internal view returns (bool changed) {
        IAutopilot.Rule memory rule = pilot.ruleOf(id);
        if (rule.expiry != 0 && block.timestamp > rule.expiry) return false;
        (,, changed) = book.poked(pilot.lookOf(id, upper), upper ? rule.armedUpper : rule.armedLower);
    }
}
