// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

import {OrderState} from "../libraries/OrderState.sol";
import {IPrices} from "./IPrices.sol";

/// @title IRuleBook
/// @notice When a rule is due, which rules are allowed, and the numbers of a run. It holds no money and no rules: the
/// Autopilot asks it whether a side's condition is true now, whether a pool's price can be acted on, whether a new rule
/// is valid, and for swap limits, ranges and amounts.
///
/// Pool conditions read a pool's price of the moment, but only while it is within the pair's band of its Chainlink
/// price (`IPrices.bandOf`): a price pushed further never makes a condition true and never lets a run happen.
interface IRuleBook {
    /// @notice Thrown when a packed side is not one the app's editor can build (see `checkSide`)
    error InvalidSide();
    /// @notice Thrown when money could not move both ways between a rule's two legs
    error InvalidLeg();
    /// @notice Thrown when registering a pool that is not initialized
    error UnknownPool();
    /// @notice Thrown when registering a pool with a hook that is not allowed
    error PoolNotAllowed();
    /// @notice Thrown when registering a pool with a token that has no price feed
    error TokenNotAllowed();
    /// @notice Thrown when a value or a trailing start needs a price that Chainlink does not have now
    error NoPrice();
    /// @notice Thrown when a pool's price is too far from Chainlink (or from it by more than the owner's slippage)
    error PriceMoved();
    /// @notice Thrown when a call leaves too little gas to ask an owner's condition contract with its whole allowance
    error LowGas();
    /// @notice Thrown when someone other than the price list's owner allows a hook
    error NotOwner();

    /// @notice What a condition needs to know about a position and its rule
    struct Look {
        address pilot; // the Autopilot (for the owner's own condition contract)
        address holder; // the position's owner inside the PoolManager: Uniswap's PositionManager
        uint256 id; // the position NFT the rule is on
        uint256 live; // the position NFT that holds the money now (its salt in the PoolManager)
        uint24 pool;
        uint256 lower; // the two sides (their edges are the range)
        uint256 upper;
        bool isUpper; // which side is checked
        uint32 feesSince; // when the position's fees were last collected
        address condition; // the owner's own condition contract (0 = none)
    }

    /// @notice Emitted when a pool is added to the table
    event PoolRegistered(uint24 indexed index, PoolId indexed poolId);
    /// @notice Emitted when pools with a hook may be used
    event HookAllowed(address indexed hook);

    /// @notice The longest hold ("only if it lasts"), in minutes: a day
    function MAX_HOLD_MINUTES() external view returns (uint16);

    /// @notice The APR condition needs at least this much time since the fees were last collected
    function MIN_APR_TIME() external view returns (uint256);

    /// @notice The gas an owner's own condition contract (IAlucardCondition) may use per answer
    function CONDITION_GAS() external view returns (uint256);

    function poolManager() external view returns (IPoolManager);

    function prices() external view returns (IPrices);

    /// @notice Whether pools with this hook may be used (address 0, no hook, always may)
    function hookAllowed(address hook) external view returns (bool);

    /// @notice How many pools are in the table; their indexes run from 1
    function poolCount() external view returns (uint24);

    /// @notice A pool's index in the table (0 = not in it)
    function poolIndexOf(PoolId poolId) external view returns (uint24);

    // ---------------------------------------------------------------- pools

    /// @notice Let pools with this hook be used, for good. The price list's owner only.
    function allowHook(address hook) external;

    /// @notice Add a pool to the table, or return its index if it is in already. Anyone can.
    /// @dev The pool must be initialized, have two listed tokens, and no hook or an allowed one.
    function registerPool(PoolKey calldata key) external returns (uint24 index);

    /// @notice The pool at an index of the table
    function poolKeyAt(uint24 index) external view returns (PoolKey memory);

    /// @notice A pool's current price and active liquidity
    function poolState(uint24 poolIndex) external view returns (uint160 sqrtPriceX96, int24 tick, uint128 liquidity);

    // ---------------------------------------------------------------- prices

    /// @notice A pool's tick now, and whether it can be believed: within the pair's band of Chainlink
    function tickOf(uint24 poolIndex) external view returns (bool ok, int24 tick);

    /// @notice Reverts with PriceMoved unless the pool's price is within the pair's band of Chainlink (no Chainlink
    /// price counts as too far)
    function checkPrice(PoolKey calldata key) external view;

    /// @notice Reverts with PriceMoved unless the pool is within the band, and within the owner's slippage (steps of 10
    /// ticks) of Chainlink. Liquidity goes in only then: tokens that already fit a range at a pushed price meet no swap
    /// limit, and the push back would trade through the new liquidity.
    function checkDeposit(PoolKey calldata key, uint8 slippage) external view;

    // ---------------------------------------------------------------- conditions

    /// @notice Whether a side's condition is true now, at the pool's price. A hold is checked by the Autopilot.
    function met(Look calldata look) external view returns (bool);

    /// @notice Fees a position has earned since they were last collected, in bps of its value, both at the pool's price
    /// @return ok false without liquidity, or with a price too far from Chainlink
    /// @return bps the fees
    function feeBps(address holder, uint256 live, uint24 pool, int24 low, int24 high)
        external
        view
        returns (bool ok, uint256 bps);

    // ---------------------------------------------------------------- a rule's memory

    /// @notice Both sides of a leg as it starts: its range, the time, and trailing prices from now
    function start(uint24 pool, uint256 lower, uint256 upper, int24 low, int24 high)
        external
        view
        returns (uint256, uint256);

    /// @notice Both sides with a new range (a rule that followed the price)
    function withRange(uint256 lower, uint256 upper, int24 low, int24 high) external pure returns (uint256, uint256);

    /// @notice A side after it ran: switched off, or ready for its next run (levels step, trails restart)
    function afterRun(uint24 pool, uint256 word, bool upper) external view returns (uint256);

    /// @notice A side after it moved the money to the rule's other leg: it waits there for the way back
    function afterMove(uint256 word) external view returns (uint256);

    /// @notice What a poke changes on a side: a better price for a trailing condition, and when a hold was first seen
    /// true. A trailing price is the worse of the pool's and Chainlink's for the owner; a hold starts only when both say
    /// its condition is true and ends only when both say it is not.
    /// @param armed when the hold was first seen true (0 = not now)
    /// @return word the side
    /// @return armed the new value
    /// @return changed whether anything changed
    function poked(Look calldata look, uint32 armed) external view returns (uint256 word, uint32, bool changed);

    // ---------------------------------------------------------------- runs

    /// @notice A swap's price limit: `slippage` steps of 10 ticks past the better of the pool's and Chainlink's price
    /// for the seller
    function swapLimit(PoolKey calldata key, bool zeroForOne, uint8 slippage) external view returns (uint160);

    /// @notice A range around the price: `below` tick spacings under it to `above` spacings over it
    function centeredRange(PoolKey calldata key, uint24 below, uint24 above) external view returns (int24, int24);

    /// @notice The swap that turns holdings into the mix a range needs
    /// @return zeroForOne which token to sell
    /// @return amountIn how much at most
    /// @return stopAt the price at which what is left fits the range (0 = no stop of its own)
    function mixFor(PoolKey calldata key, int24 tickLower, int24 tickUpper, uint256 h0, uint256 h1)
        external
        view
        returns (bool zeroForOne, uint256 amountIn, uint160 stopAt);

    /// @notice What liquidity in a range is worth now, in USD with 8 decimals (fees not included)
    function worth(PoolKey calldata key, int24 low, int24 high, uint128 liquidity) external view returns (uint256);

    /// @notice What amounts of a pool's two tokens are worth at Chainlink's prices, in USD with 8 decimals
    function valueOf(PoolKey calldata key, uint256 a0, uint256 a1) external view returns (uint256);

    /// @notice The liquidity amounts buy in a range at the pool's price, keeping 1 wei of each back
    function liquidityFor(PoolKey calldata key, int24 tickLower, int24 tickUpper, uint256 a0, uint256 a1)
        external
        view
        returns (uint128);

    // ---------------------------------------------------------------- validation

    /// @notice Reverts with InvalidSide unless a packed side is one the app's editor can build
    /// @param word the side, packed by OrderState
    /// @param upper whether it is the upper side
    /// @param poolIndex the pool of the leg it belongs to
    /// @param legKind that leg's kind (OrderState.LEG_IDLE has no position)
    /// @param twoLegs whether the rule has a second leg to move to
    function checkSide(uint256 word, bool upper, uint24 poolIndex, uint8 legKind, bool twoLegs) external view;

    /// @notice Reverts unless a whole rule is valid: its sides, and the way between its legs if it has two
    /// @param legs the Autopilot's LEGS_ONE (0), LEGS_WAIT (1) or LEGS_PARK (2)
    /// @param sides the home leg's lower and upper side, then the other leg's (zero without one)
    function checkRule(uint24 home, uint24 away, uint8 legs, uint256[4] calldata sides) external view;

    // ---------------------------------------------------------------- for apps

    /// @notice Pack a side into the word the Autopilot takes and stores
    function encode(OrderState.Side calldata side) external pure returns (uint256);

    /// @notice Unpack a stored side
    function decode(uint256 word) external pure returns (OrderState.Side memory);
}
