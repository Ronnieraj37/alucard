// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, console} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {INotifier} from "@uniswap/v4-periphery/src/interfaces/INotifier.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

import {Autopilot} from "../../src/Autopilot.sol";
import {RuleBook} from "../../src/RuleBook.sol";
import {Prices} from "../../src/Prices.sol";
import {IAutopilot} from "../../src/interfaces/IAutopilot.sol";
import {AutopilotHandler} from "./handlers/AutopilotHandler.sol";

/// @notice What must hold after any sequence of anything anyone can do (see AutopilotHandler for the actions).
/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 50
/// forge-config: default.invariant.fail-on-revert = false
/// forge-config: deep.invariant.runs = 500
/// forge-config: deep.invariant.depth = 100
contract AutopilotInvariantTest is Test {
    using CurrencyLibrary for Currency;

    AutopilotHandler handler;
    Autopilot pilot;
    RuleBook book;
    Prices prices;
    IPositionManager posm;
    IPoolManager pm;
    address treasury;
    Currency[4] currencies;

    function setUp() public {
        handler = new AutopilotHandler();
        handler.populate();
        (pilot, book, prices, posm, pm, treasury, currencies) = handler.world();

        bytes4[] memory selectors = new bytes4[](15);
        selectors[0] = AutopilotHandler.open.selector;
        selectors[1] = AutopilotHandler.unsubscribe.selector;
        selectors[2] = AutopilotHandler.transfer.selector;
        selectors[3] = AutopilotHandler.revoke.selector;
        selectors[4] = AutopilotHandler.move.selector;
        selectors[5] = AutopilotHandler.push.selector;
        selectors[6] = AutopilotHandler.pushBack.selector;
        selectors[7] = AutopilotHandler.wait.selector;
        selectors[8] = AutopilotHandler.runDue.selector;
        selectors[9] = AutopilotHandler.runGroup.selector;
        selectors[10] = AutopilotHandler.poke.selector;
        selectors[11] = AutopilotHandler.collect.selector;
        selectors[12] = AutopilotHandler.openEth.selector;
        selectors[13] = AutopilotHandler.moveEth.selector;
        selectors[14] = AutopilotHandler.cashOut.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        // the fuzzer gives a sender ETH for gas; these contracts never send transactions themselves
        excludeSender(address(pilot));
        excludeSender(address(book));
        excludeSender(address(prices));
        excludeSender(address(posm));
        excludeSender(address(pm));
        excludeSender(address(handler));
        targetContract(address(handler));
    }

    /// @notice Nothing the handler checks on the way went wrong: rules end with unsubscribe and transfer, a rule never
    /// runs without its approval, a run `whyNot` cleared only ever waits for the market or for its gas to be worth it,
    /// no owner loses more in a run than its fee, gas and slippage, and cashOut empties the owner's balances.
    function invariant_nothingBroke() public view {
        if (bytes(handler.broken()).length > 0) {
            console.log("lost, allowed (USD 1e8), run id", handler.lostUsd(), handler.allowedUsd(), handler.lastId());
            console.logBytes4(handler.oddError());
        }
        assertEq(handler.broken(), "");
    }

    /// @notice Between transactions the Autopilot holds only the protocol's fees and payouts it could not deliver.
    function invariant_autopilotHoldsOnlyItsOwn() public view {
        address[3] memory owners = handler.owners();
        address[3] memory keepers = handler.keepers();
        for (uint256 i; i < currencies.length; ++i) {
            Currency c = currencies[i];
            uint256 due = pilot.earned(c);
            for (uint256 j; j < 3; ++j) {
                due += pilot.owed(owners[j], c) + pilot.owed(keepers[j], c);
            }
            assertEq(c.balanceOf(address(pilot)), due, "the Autopilot holds something of a user's");
            assertEq(pm.balanceOf(address(pilot), c.toId()), 0, "the Autopilot holds claims in the PoolManager");
        }
    }

    /// @notice Runs never leave tokens in Uniswap's PositionManager (they would be anyone's to take).
    function invariant_positionManagerHoldsNothing() public view {
        for (uint256 i; i < currencies.length; ++i) {
            assertEq(currencies[i].balanceOf(address(posm)), 0, "left in the PositionManager");
        }
    }

    /// @notice Positions are only ever their owners': never the Autopilot's, a keeper's or anyone else's. Rules open new
    /// positions straight into their owners' wallets.
    function invariant_positionsStayWithTheirOwners() public view {
        address[3] memory owners = handler.owners();
        address lp = address(handler); // the fixture's deep liquidity
        uint256 next = posm.nextTokenId();
        for (uint256 id = 1; id < next; ++id) {
            try IERC721(address(posm)).ownerOf(id) returns (address who) {
                assertTrue(
                    who == owners[0] || who == owners[1] || who == owners[2] || who == lp, "a position changed hands"
                );
            } catch {} // burned: a rule that followed the price burns the old position, empty
        }
    }

    /// @notice Positions without a rule are never touched.
    function invariant_plainPositionsUntouched() public view {
        uint256 n = handler.plainCount();
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.plains(i);
            assertEq(posm.getPositionLiquidity(id), handler.plainLiquidity(id), "a position without a rule changed");
            assertEq(IERC721(address(posm)).ownerOf(id), handler.plainOwner(id));
        }
    }

    /// @notice The list of rules is consistent: every listed position has a rule, is its owner's, and is subscribed to
    /// the Autopilot; a second leg points back at its rule.
    function invariant_rulesAreConsistent() public view {
        uint256 n = pilot.count();
        uint256[] memory ids = pilot.ids(0, n);
        assertEq(ids.length, n);
        for (uint256 i; i < n; ++i) {
            IAutopilot.Rule memory rule = pilot.ruleOf(ids[i]);
            assertTrue(rule.owner != address(0), "a listed position without a rule");
            assertEq(IERC721(address(posm)).ownerOf(ids[i]), rule.owner, "a rule on someone else's position");
            assertEq(address(INotifier(address(posm)).subscriber(ids[i])), address(pilot), "a rule not subscribed");
            for (uint256 j; j < i; ++j) {
                assertTrue(ids[j] != ids[i], "a position listed twice");
            }
            if (rule.legs == pilot.LEGS_PARK()) {
                assertEq(pilot.parkedFor(pilot.planOf(ids[i]).parkId), ids[i], "a second leg lost its rule");
            }
        }
    }

    /// @notice What an owner's rules wait in, summed over all of them, is in the owner's own balances in the
    /// PoolManager, unless the owner took them out (cashOut is theirs to call; a rule then comes back with what is left).
    function invariant_waitingRulesAddUp() public view {
        address[3] memory owners = handler.owners();
        uint256 n = pilot.count();
        uint256[] memory ids = pilot.ids(0, n);
        for (uint256 o; o < 3; ++o) {
            if (handler.cashedOut(owners[o])) continue;
            uint256 sum0;
            uint256 sum1;
            for (uint256 i; i < n; ++i) {
                IAutopilot.Rule memory rule = pilot.ruleOf(ids[i]);
                if (rule.owner != owners[o] || rule.legs != pilot.LEGS_WAIT() || !pilot.planOf(ids[i]).away) continue;
                // waiting rules are all in the c0 / c1 pool
                sum0 += pilot.planOf(ids[i]).held0;
                sum1 += pilot.planOf(ids[i]).held1;
            }
            assertLe(sum0, pm.balanceOf(owners[o], currencies[1].toId()), "rules wait in more than the owner has");
            assertLe(sum1, pm.balanceOf(owners[o], currencies[2].toId()), "rules wait in more than the owner has");
        }
    }

    /// @notice Keepers are paid no more than owners signed for: at most MAX_COST_CENTS a run.
    function invariant_keepersPaidWithinTheCap() public view {
        assertLe(handler.runnerPaidUsd(), handler.runs() * handler.MAX_COST_CENTS() * 1e6 + 1e6, "a keeper overpaid");
    }

    /// @notice The protocol takes at most FEE_CAP a run.
    function invariant_protocolFeeWithinTheCap() public view {
        uint256 fees;
        for (uint256 i = 1; i < currencies.length; ++i) {
            (, uint256 v) = prices.usd(
                Currency.unwrap(currencies[i]), pilot.earned(currencies[i]) + currencies[i].balanceOf(treasury)
            );
            fees += v;
        }
        assertLe(fees, handler.runs() * pilot.FEE_CAP() + 1e6, "the protocol took more than its cap");
    }

    /// @dev The handler's own counts, so a sequence that did nothing is seen (a vacuous pass is no pass).
    function afterInvariant() external view {
        console.log("rules at start / now:", handler.opened(), pilot.count());
        console.log("runs that went through:", handler.runs());
        assertGt(handler.opened(), 10, "the world started without rules");
    }
}
