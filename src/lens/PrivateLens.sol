// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PositionInfo} from "@uniswap/v4-periphery/src/libraries/PositionInfoLibrary.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";

import {IAutopilot} from "../interfaces/IAutopilot.sol";
import {LoanDesk} from "../loans/LoanDesk.sol";
import {LoanDesks} from "../loans/LoanDesks.sol";
import {SealedHealth} from "../sealed/SealedHealth.sol";
import {SealedPlans} from "../sealed/SealedPlans.sol";
import {HiddenOrders} from "../sealed/HiddenOrders.sol";

/// @title PrivateLens: loan desks, hidden orders and hidden plans, a page at a time (read-only)
/// @notice For the app and for keepers: no index and no event history needed. A part that cannot be read now (no fresh
/// price, say) says so and does not stop the rest.
contract PrivateLens {
    struct Desk {
        address desk;
        address owner;
        address keeper; // the only one who may ask about its hidden level, besides the owner (0 = anyone)
        uint256 id; // its position (0 = none)
        uint128 liquidity;
        int24 tickLower;
        int24 tickUpper;
        uint256 collateral; // of the stablecoin at Venus
        uint256 debt; // of the borrowed token
        uint256 idleStable;
        uint256 idleBorrowed;
        bool priced; // the next two are known
        uint256 health; // 18 decimals, max without a debt
        uint256 debtUsd; // 8 decimals
        uint256 venusHealth; // 0 when Venus gives no price now
        uint256 protectBelow; // the public level
        bool sealedLevel; // its rule asks SealedHealth
        uint64 round; // counts new levels: an answer is about one of them
        uint64 floor;
        uint64 yesAt;
        uint64 noAt;
        bytes4 whyLower; // why a side does not run now (0 = it can); see IAutopilot.whyNot
        bytes4 whyUpper;
    }

    struct OrderView {
        uint256 id;
        address owner;
        address keeper; // as for a desk
        uint24 pool;
        bool zeroForOne;
        uint8 slippage;
        uint128 amount;
        uint128 tip;
        uint32 expiry;
        uint32 filled; // of HiddenOrders.PARTS
        uint16 fills;
        uint32 dueRise; // how much more can trade now, by each side
        uint32 dueFall;
        HiddenOrders.Known rise; // what is known of each side
        HiddenOrders.Known fall;
        uint32 market; // what the steps are compared with now
        uint8 status; // 0 open, 1 filled, 2 taken back
        uint256 got;
    }

    struct PlanView {
        uint256 id;
        address owner; // 0 = its rule is not a hidden one
        address keeper; // the only one who may ask, besides the owner (0 = anyone)
        uint256 plan; // its number: another one with every new plan (0 = nothing stored yet)
        bool priced; // the two sides are known
        uint256 lowerWord; // the rule's sides, as the Autopilot has them
        uint256 upperWord;
        SealedPlans.State lower;
        SealedPlans.State upper;
    }

    function desk(LoanDesk d, SealedHealth guard) public view returns (Desk memory v) {
        (v.desk, v.owner, v.id, v.protectBelow) = (address(d), d.owner(), d.id(), d.protectBelow());
        v.keeper = guard.keepers().keeperOf(v.owner);
        IAutopilot pilot = d.pilot();
        IPositionManager posm = d.posm();
        v.collateral = d.vStable().balanceOf(address(d)) * d.vStable().exchangeRateStored() / 1e18;
        v.debt = d.vDebt().borrowBalanceStored(address(d));
        v.idleStable = d.stable().balanceOf(address(d));
        address token = d.borrowed();
        v.idleBorrowed = token == address(0) ? address(d).balance : _balance(token, address(d));
        try d.account() returns (uint256, uint256 debtUsd, uint256 health) {
            (v.priced, v.debtUsd, v.health) = (true, debtUsd, health);
        } catch {}
        try d.venusHealth() returns (uint256 h) {
            v.venusHealth = h;
        } catch {}
        if (v.id != 0) {
            v.liquidity = posm.getPositionLiquidity(v.id);
            (, PositionInfo info) = posm.getPoolAndPositionInfo(v.id);
            (v.tickLower, v.tickUpper) = (info.tickLower(), info.tickUpper());
            (v.whyLower, v.whyUpper) = (pilot.whyNot(v.id, false), pilot.whyNot(v.id, true));
            v.sealedLevel = pilot.ruleOf(v.id).condition == address(guard);
        }
        (, v.yesAt, v.noAt, v.floor, v.round) = guard.guardOf(address(d));
    }

    function desks(LoanDesks all, SealedHealth guard, uint256 from, uint256 size)
        external
        view
        returns (Desk[] memory)
    {
        return _desks(all.desks(from, size), guard);
    }

    function desksOf(LoanDesks all, SealedHealth guard, address owner) external view returns (Desk[] memory) {
        return _desks(all.desksOf(owner), guard);
    }

    /// @notice Orders `from` to `from + size` (ids start at 1), closed ones too.
    function orders(HiddenOrders all, uint256 from, uint256 size) external view returns (OrderView[] memory page) {
        if (from == 0) from = 1;
        uint256 end = from + size <= all.count() + 1 ? from + size : all.count() + 1;
        if (from >= end) return page;
        page = new OrderView[](end - from);
        for (uint256 i = from; i < end; ++i) {
            page[i - from] = _order(all, i);
        }
    }

    function ordersOf(HiddenOrders all, address owner) external view returns (OrderView[] memory page) {
        uint256[] memory ids = all.ordersOf(owner);
        page = new OrderView[](ids.length);
        for (uint256 i; i < ids.length; ++i) {
            page[i] = _order(all, ids[i]);
        }
    }

    /// @notice Rules among `size` of the Autopilot's from `from` that ask SealedPlans; others come back with owner 0.
    function plans(SealedPlans all, uint256 from, uint256 size) external view returns (PlanView[] memory page) {
        uint256[] memory ids = all.pilot().ids(from, size);
        page = new PlanView[](ids.length);
        for (uint256 i; i < ids.length; ++i) {
            page[i] = plan(all, ids[i]);
        }
    }

    function plan(SealedPlans all, uint256 id) public view returns (PlanView memory v) {
        v.id = id;
        IAutopilot.Rule memory rule = all.pilot().ruleOf(id);
        if (rule.condition != address(all)) return v;
        (v.owner, v.keeper) = (rule.owner, all.keepers().keeperOf(rule.owner));
        v.plan = all.planOf(rule.owner, id);
        (v.lowerWord, v.upperWord) = (rule.lower, rule.upper);
        try all.stateOf(id, false) returns (SealedPlans.State memory lower) {
            (v.lower, v.upper, v.priced) = (lower, all.stateOf(id, true), true);
        } catch {}
    }

    function _desks(address[] memory list, SealedHealth guard) internal view returns (Desk[] memory page) {
        page = new Desk[](list.length);
        for (uint256 i; i < list.length; ++i) {
            page[i] = desk(LoanDesk(payable(list[i])), guard);
        }
    }

    function _order(HiddenOrders all, uint256 id) internal view returns (OrderView memory v) {
        v.id = id;
        HiddenOrders.Status status;
        (v.owner, v.pool, v.zeroForOne, v.slippage, v.amount, v.tip, v.expiry, status, v.filled, v.fills, v.got) =
            all.orders(id);
        v.status = uint8(status);
        v.keeper = all.keepers().keeperOf(v.owner);
        (v.dueRise, v.rise, v.market) = all.stateOf(id, true);
        (v.dueFall, v.fall,) = all.stateOf(id, false);
    }

    function _balance(address token, address who) internal view returns (uint256 amount) {
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", who));
        if (ok && ret.length == 32) amount = abi.decode(ret, (uint256));
    }
}
