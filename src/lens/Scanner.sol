// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PositionInfo} from "@uniswap/v4-periphery/src/libraries/PositionInfoLibrary.sol";

import {IPrices} from "../interfaces/IPrices.sol";
import {IAutopilot} from "../interfaces/IAutopilot.sol";
import {IRuleBook} from "../interfaces/IRuleBook.sol";
import {IScanner} from "../interfaces/IScanner.sol";
import {Steps} from "../libraries/Steps.sol";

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

    /// @inheritdoc IScanner
    function pays(IAutopilot pilot, uint256 id) external view returns (bool) {
        IRuleBook book = pilot.book();
        IAutopilot.Rule memory rule = pilot.ruleOf(id);
        IAutopilot.Plan memory plan = pilot.planOf(id);
        PoolKey memory key = book.poolKeyAt(rule.pool);
        uint256 worth;
        if (rule.legs == pilot.LEGS_WAIT() && plan.away) {
            IPoolManager pm = pilot.poolManager();
            uint256 has0 = pm.balanceOf(rule.owner, key.currency0.toId());
            uint256 has1 = pm.balanceOf(rule.owner, key.currency1.toId());
            worth = book.valueOf(key, has0 < plan.held0 ? has0 : plan.held0, has1 < plan.held1 ? has1 : plan.held1);
        } else {
            uint256 live = plan.away ? plan.parkId : id;
            (, PositionInfo info) = pilot.positionManager().getPoolAndPositionInfo(live);
            worth = book.worth(
                key, info.tickLower(), info.tickUpper(), pilot.positionManager().getPositionLiquidity(live)
            );
        }
        (bool ok, uint256 cost) = pilot.prices().runCost(IPrices.Run.Exit, false, 1);
        if (!ok) return false; // without a price for gas a run repays nobody
        uint256 most = worth * pilot.MAX_COST_BPS() / 10_000;
        return most != 0 && most >= cost && uint256(rule.maxCostCents) * 1e6 >= cost;
    }

    /// @dev Whether poking a side would change its memory.
    function _pokes(IAutopilot pilot, IRuleBook book, uint256 id, bool upper) internal view returns (bool changed) {
        IAutopilot.Rule memory rule = pilot.ruleOf(id);
        if (rule.expiry != 0 && block.timestamp > rule.expiry) return false;
        // a rule that cannot run (its position is empty, or not its owner's any more) is not worth a keeper's gas
        bytes4 why = pilot.whyNot(id, upper);
        if (
            why == Steps.NothingToMove.selector || why == IAutopilot.OwnerChanged.selector
                || why == IAutopilot.NotApproved.selector
        ) return false;
        (,, changed) = book.poked(pilot.lookOf(id, upper), upper ? rule.armedUpper : rule.armedLower);
    }
}
