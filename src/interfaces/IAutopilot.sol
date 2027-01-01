// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";

import {IRuleBook} from "./IRuleBook.sol";
import {IPrices} from "./IPrices.sol";

/// @title IAutopilot
/// @notice Rules on Uniswap v4 positions that stay in their owners' wallets. A position is an ordinary PositionManager
/// NFT: its owner approves the Autopilot for it and attaches a rule with Uniswap's own `subscribe`, the rule being an
/// encoded `Config`. When a rule is due, anyone can run it, and is paid the run's gas from what the run moves.
///
/// A rule ends when its owner unsubscribes, transfers or burns the position; none of those needs anything from this
/// contract. It cannot run after its expiry, nor while the approval is taken away (approved again, it can).
interface IAutopilot {
    // ---------------------------------------------------------------- why a side cannot run now (see `whyNot`)

    /// @notice Thrown when the position has no rule
    error NoRule();
    /// @notice Thrown when the rule is past its expiry
    error Expired();
    /// @notice Thrown when the side is switched off
    error SideOff();
    /// @notice Thrown when the position (or the rule's second position) is no longer the owner's, or is not subscribed
    error OwnerChanged();
    /// @notice Thrown when the Autopilot is not approved for a position the run needs
    error NotApproved();
    /// @notice Thrown when the side ran less than MIN_GAP ago
    error TooSoon();
    /// @notice Thrown when the side's condition is not true now
    error ConditionNotMet();
    /// @notice Thrown when the side's condition has not been true for its whole hold yet
    error NotHeldLongEnough();
    /// @notice Thrown when the pool's price is too far from Chainlink to act on
    error PriceMoved();
    /// @notice Thrown while the price list's owner has stopped runs like this one (IPrices.stop), or new rules
    error Stopped();

    // ---------------------------------------------------------------- runs

    /// @notice Thrown when a run that only moves fees would cost more than FEES_COST_BPS of them
    error NotWorthIt();
    /// @notice Thrown when a token of the position has no fresh price
    error NoPrice();
    /// @notice Thrown when a group mixes pools or swap directions, or has a member that does more than take money out
    error BadGroup();
    /// @notice Thrown when no member of a group could run
    error NothingRan();
    /// @notice Thrown when a poke would change nothing
    error NothingToPoke();

    // ---------------------------------------------------------------- setting a rule

    /// @notice Thrown when someone other than the position's owner changes its rule, or the second position is not theirs
    error NotOwner();
    /// @notice Thrown when a Config is out of bounds
    error BadRule();
    /// @notice Thrown when the position is worth less than `minPosition`
    error TooSmall();
    /// @notice Thrown when a position is already the second leg of a rule, or has a rule of its own
    error InUse();
    /// @notice Thrown when changing a rule while its money is in the second leg
    error WhileAway();
    /// @notice Thrown when changing the rule of a position that is not subscribed here
    error NotSubscribed();
    /// @notice Thrown when a callback or ETH comes from a contract other than Uniswap's
    error WrongCaller();

    /// @notice What an owner signs: the `data` of `subscribe` and `setRule`, ABI-encoded
    struct Config {
        uint256 lower; // the sides, each packed in one word (IRuleBook.encode)
        uint256 upper;
        uint8 slippage; // swaps stop this far past the price, in steps of 10 ticks (~0.1%)
        uint24 maxCostCents; // the most a run may charge for gas, in US cents
        uint32 expiry; // 0 = none
        address condition; // the owner's own condition contract (IAlucardCondition); 0 = none
        uint8 legs; // LEGS_ONE, LEGS_WAIT or LEGS_PARK
        uint256 parkId; // LEGS_PARK: the second position
        uint256 awayLower; // the sides while the money is in the other leg
        uint256 awayUpper;
    }

    /// @notice A rule as stored
    struct Rule {
        address owner;
        uint24 pool; // where the money is now (an index of the RuleBook's table)
        uint8 slippage;
        uint32 expiry;
        uint32 feesSince; // when the position's fees were last collected
        uint256 lower; // the live leg's sides
        uint256 upper;
        address condition;
        uint32 armedLower; // when a side with a hold was first seen true (0 = not now)
        uint32 armedUpper;
        uint24 maxCostCents;
        uint8 legs;
    }

    /// @notice The second leg of a rule that moves
    struct Plan {
        uint256 parkId;
        uint256 otherLower; // the sides of the leg that is not live
        uint256 otherUpper;
        uint128 held0; // while waiting: the owner's tokens in the PoolManager that belong to this rule
        uint128 held1;
        uint24 otherPool;
        bool away; // the money is in the second leg
    }

    /// @notice Emitted when a rule is attached or changed
    event RuleSet(uint256 indexed id, address indexed owner, uint24 indexed pool, bytes config);
    /// @notice Emitted when a rule ends
    event RuleEnded(uint256 indexed id, address indexed owner);
    /// @notice Emitted when a side runs. `value`, `fee` and `cost` are USD with 8 decimals.
    /// @param live the position the money is in after the run (0 = waiting in tokens)
    event Ran(
        uint256 indexed id,
        address indexed owner,
        bool upper,
        uint8 actions,
        address payTo,
        uint256 value,
        uint256 fee,
        uint256 cost,
        uint256 live
    );
    /// @notice Emitted when a rule that follows the price continues on the position it just opened
    event Followed(uint256 indexed id, uint256 indexed newId, address indexed owner);
    /// @notice Emitted when a poke updates a side's memory
    event Poked(uint256 indexed id, bool upper);
    /// @notice Emitted when a payout could not be sent and is kept for its owner (see `withdraw`)
    event PayoutHeld(address indexed to, Currency indexed currency, uint256 amount);

    // ---------------------------------------------------------------- constants

    /// @notice The protocol's fee for moving the money into another range or pool, or back, in bps of what moves
    function FEE_BPS() external view returns (uint256);

    /// @notice The protocol's fee for an exit (stop loss, take profit, a move to plain tokens), in bps of what it takes out
    function EXIT_FEE_BPS() external view returns (uint256);

    /// @notice The protocol's fee when only fees are moved (reinvested or sent out), in bps of those fees
    function FEES_FEE_BPS() external view returns (uint256);

    /// @notice The most the protocol's fee can be per run, in USD with 8 decimals
    function FEE_CAP() external view returns (uint256);

    /// @notice A run's gas is never paid with more than this share (bps) of what it moves
    function MAX_COST_BPS() external view returns (uint256);

    /// @notice Collecting or compounding fees waits until their gas is at most this share (bps) of them
    function FEES_COST_BPS() external view returns (uint256);

    /// @notice A side runs at most once in this many seconds
    function MIN_GAP() external view returns (uint256);

    /// @notice The largest slippage a rule can have, in steps of 10 ticks (~10%)
    function MAX_SLIPPAGE() external view returns (uint8);

    /// @notice A rule with one leg: the position itself
    function LEGS_ONE() external view returns (uint8);

    /// @notice A rule whose other leg waits in plain tokens, in the PoolManager, in the owner's name
    function LEGS_WAIT() external view returns (uint8);

    /// @notice A rule whose other leg is a second position of the owner's
    function LEGS_PARK() external view returns (uint8);

    // ---------------------------------------------------------------- immutables and state

    function poolManager() external view returns (IPoolManager);

    function positionManager() external view returns (IPositionManager);

    function book() external view returns (IRuleBook);

    function prices() external view returns (IPrices);

    /// @notice Where the protocol's fees go. Fixed: the Autopilot has no admin.
    function treasury() external view returns (address);

    /// @notice The smallest position a rule can be attached to, in USD with 8 decimals
    function minPosition() external view returns (uint256);

    /// @notice Protocol fees not sent to the treasury yet
    function earned(Currency currency) external view returns (uint256);

    /// @notice Payouts that could not be sent, waiting for their owner
    function owed(address owner, Currency currency) external view returns (uint256);

    /// @notice The rule that uses a position as its second leg (0 = none)
    function parkedFor(uint256 parkId) external view returns (uint256 id);

    // ---------------------------------------------------------------- owners

    /// @notice Change the rule of a position subscribed here. Its owner only, and not while its money is away.
    /// @param data an encoded Config
    function setRule(uint256 id, bytes memory data) external;

    /// @notice Turn your own balances in the PoolManager (what a rule was waiting in) into tokens
    /// @param currencies the tokens, each address as a number
    /// @param to who gets them
    function cashOut(uint256[] calldata currencies, address to) external;

    /// @notice Take payouts that could not be sent to you
    function withdraw(Currency currency, address to) external returns (uint256 amount);

    // ---------------------------------------------------------------- anyone

    /// @notice Run one side of a rule
    /// @param payTo who gets the gas payment
    function run(uint256 id, bool upper, address payTo) external;

    /// @notice Run the same side of many rules that take money out of one pool. Their tokens are sold in one swap, so
    /// everyone gets the same price; members that cannot run now are skipped. Always in its own unlock of the
    /// PoolManager.
    function runTogether(uint256[] calldata group, bool upper, address payTo) external;

    /// @notice Bring a side's memory up to date (a trailing price, or when a hold started). Moves no money.
    function poke(uint256 id, bool upper) external;

    /// @notice Send collected protocol fees to the treasury
    function collect(Currency currency) external returns (uint256 amount);

    // ---------------------------------------------------------------- views

    function ruleOf(uint256 id) external view returns (Rule memory);

    function planOf(uint256 id) external view returns (Plan memory);

    /// @notice How many positions have a rule
    function count() external view returns (uint256);

    /// @notice A page of the positions with a rule: `size` of them from place `from`
    function ids(uint256 from, uint256 size) external view returns (uint256[] memory page);

    /// @notice Why a side cannot run now, as the selector of the error `run` would revert with (0 = it can)
    function whyNot(uint256 id, bool upper) external view returns (bytes4);

    /// @notice What the RuleBook needs to judge a side
    function lookOf(uint256 id, bool upper) external view returns (IRuleBook.Look memory);
}
