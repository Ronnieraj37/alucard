// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";

import {OrderState} from "./libraries/OrderState.sol";
import {PriceMath} from "./libraries/PriceMath.sol";
import {Steps} from "./libraries/Steps.sol";
import {IAlucardCondition} from "./interfaces/IAlucardCondition.sol";
import {IPrices} from "./interfaces/IPrices.sol";
import {IRuleBook} from "./interfaces/IRuleBook.sol";

/// @title RuleBook
/// @notice When a rule is due, which rules are allowed, and the numbers of a run. See IRuleBook.
///
/// Prices: pool conditions read a pool's price of the moment, but only while it is within the pair's band of its
/// Chainlink price. A run's swaps stop at the owner's slippage from the better of the pool's and Chainlink's price, and
/// a run that cannot sell within it waits.
///
/// Pools: a 24-bit table, filled by itself as rules are added. A pool needs two listed tokens and no hook, or a hook
/// the price list's owner allowed (only ever added to).
contract RuleBook is IRuleBook {
    using OrderState for OrderState.Side;
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using LPFeeLibrary for uint24;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant MIN_REMOVE = 100;
    /// @dev Highest fee of a pool (10%). It comes on top of an owner's slippage, and Uniswap allows up to 100%.
    uint24 internal constant MAX_POOL_FEE = 100_000;
    uint256 internal constant Q128 = 1 << 128;

    /// @inheritdoc IRuleBook
    uint16 public constant MAX_HOLD_MINUTES = 1440;
    /// @inheritdoc IRuleBook
    uint256 public constant MIN_APR_TIME = 1 hours;
    /// @inheritdoc IRuleBook
    uint256 public constant CONDITION_GAS = 200_000;

    /// @inheritdoc IRuleBook
    IPoolManager public immutable poolManager;
    /// @inheritdoc IRuleBook
    IPrices public immutable prices;
    /// @inheritdoc IRuleBook
    mapping(address hook => bool) public hookAllowed;

    /// @inheritdoc IRuleBook
    uint24 public poolCount;
    mapping(uint24 index => PoolKey) internal _pools;
    /// @inheritdoc IRuleBook
    mapping(PoolId poolId => uint24 index) public poolIndexOf;

    /// @dev One check, unpacked.
    struct Ctx {
        Look look;
        int24 low;
        int24 high;
        OrderState.Side side;
        uint8 mode; // pool price conditions: MODE_POOL reads the pool; MODE_ALL needs pool and Chainlink; MODE_ANY either
    }

    uint8 internal constant MODE_POOL = 0;
    uint8 internal constant MODE_ALL = 1;
    uint8 internal constant MODE_ANY = 2;

    constructor(IPoolManager _poolManager, IPrices priceList) {
        poolManager = _poolManager;
        prices = priceList;
        hookAllowed[address(0)] = true;
    }

    /// @inheritdoc IRuleBook
    function allowHook(address hook) external {
        if (msg.sender != prices.owner()) revert NotOwner();
        hookAllowed[hook] = true;
        emit HookAllowed(hook);
    }

    // ---------------------------------------------------------------
    // Pools
    // ---------------------------------------------------------------

    /// @inheritdoc IRuleBook
    function registerPool(PoolKey calldata key) public returns (uint24 index) {
        PoolId id = key.toId();
        index = poolIndexOf[id];
        if (index != 0) return index;
        if (!hookAllowed[address(key.hooks)]) revert PoolNotAllowed();
        if (key.fee > MAX_POOL_FEE && !key.fee.isDynamicFee()) revert PoolNotAllowed();
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(id);
        if (sqrtPriceX96 == 0) revert UnknownPool();
        if (!prices.isListed(Currency.unwrap(key.currency0)) || !prices.isListed(Currency.unwrap(key.currency1))) {
            revert TokenNotAllowed();
        }
        index = ++poolCount;
        _pools[index] = key;
        poolIndexOf[id] = index;
        emit PoolRegistered(index, id);
    }

    /// @inheritdoc IRuleBook
    function poolKeyAt(uint24 index) external view returns (PoolKey memory) {
        return _pools[index];
    }

    // ---------------------------------------------------------------
    // Prices
    // ---------------------------------------------------------------

    /// @inheritdoc IRuleBook
    function tickOf(uint24 poolIndex) public view returns (bool ok, int24 tick) {
        (ok, tick,,) = _prices(_pools[poolIndex]);
    }

    /// @inheritdoc IRuleBook
    function checkPrice(PoolKey calldata key) external view {
        (bool near,,,) = _prices(key);
        if (!near) revert PriceMoved();
    }

    /// @inheritdoc IRuleBook
    function checkDeposit(PoolKey calldata key, uint8 slippage) external view {
        (bool near, int24 tick,, int24 link) = _prices(key);
        uint256 gap = tick > link ? uint256(int256(tick) - link) : uint256(int256(link) - tick);
        if (!near || gap > uint256(slippage) * 10) revert PriceMoved();
    }

    /// @dev A pool's tick; the pair's Chainlink tick (`linked` false when Chainlink has no fresh price); whether the
    /// pool is within the band of it.
    function _prices(PoolKey memory key) internal view returns (bool near, int24 tick, bool linked, int24 link) {
        (, tick,,) = poolManager.getSlot0(key.toId());
        address t0 = Currency.unwrap(key.currency0);
        address t1 = Currency.unwrap(key.currency1);
        (linked, link) = prices.pairTick(t0, t1);
        if (!linked) return (false, tick, false, 0);
        near = (tick > link ? uint256(int256(tick) - link) : uint256(int256(link) - tick)) <= prices.bandOf(t0, t1);
    }

    // ---------------------------------------------------------------
    // Conditions
    // ---------------------------------------------------------------

    /// @inheritdoc IRuleBook
    function met(Look memory look) public view returns (bool) {
        return _met(look, MODE_POOL);
    }

    function _ctx(Look memory look, uint8 mode) internal pure returns (Ctx memory ctx) {
        ctx.look = look;
        ctx.mode = mode;
        ctx.low = OrderState.decodeSide(look.lower).edge;
        ctx.high = OrderState.decodeSide(look.upper).edge;
        ctx.side = OrderState.decodeSide(look.isUpper ? look.upper : look.lower);
    }

    function _met(Look memory look, uint8 mode) internal view returns (bool) {
        Ctx memory ctx = _ctx(look, mode);
        // a side that can run again (moves always can), or that puts the money back in: someone pushing the pool back and
        // forth would wear the owner down run by run, so Chainlink must agree; and at the end of a hold, which a push could
        // otherwise complete. An exit that runs once, at once, does not wait for it.
        if (
            mode == MODE_POOL
                && (ctx.side.repeat || ctx.side.holdMinutes != 0 || ctx.side.actions & OrderState.ACT_ADD != 0)
        ) ctx.mode = MODE_ALL;
        bool a = _cond(ctx, ctx.side.checker, ctx.side.value, ctx.side.checkPool);
        if (ctx.side.combine == OrderState.COMBINE_AND) {
            return a && _cond(ctx, ctx.side.checker2, ctx.side.value2, ctx.side.checkPool2);
        }
        if (ctx.side.combine == OrderState.COMBINE_OR) {
            return a || _cond(ctx, ctx.side.checker2, ctx.side.value2, ctx.side.checkPool2);
        }
        return a;
    }

    // ---------------------------------------------------------------
    // A rule's memory: pure bookkeeping on its packed sides, for Autopilot to store
    // ---------------------------------------------------------------

    /// @inheritdoc IRuleBook
    function start(uint24 pool, uint256 lower, uint256 upper, int24 low, int24 high)
        external
        view
        returns (uint256, uint256)
    {
        return (_started(pool, lower, low, false), _started(pool, upper, high, true));
    }

    function _started(uint24 pool, uint256 word, int24 edge, bool upper) internal view returns (uint256) {
        OrderState.Side memory side = OrderState.decodeSide(word);
        side.edge = edge;
        side.lastRun = uint32(block.timestamp);
        _startTrail(pool, side, upper);
        return OrderState.encodeSide(side);
    }

    /// @inheritdoc IRuleBook
    function withRange(uint256 lower, uint256 upper, int24 low, int24 high) external pure returns (uint256, uint256) {
        return (lower >> 24 << 24 | uint24(low), upper >> 24 << 24 | uint24(high));
    }

    /// @inheritdoc IRuleBook
    function afterRun(uint24 pool, uint256 word, bool upper) external view returns (uint256) {
        OrderState.Side memory side = OrderState.decodeSide(word);
        side.lastRun = uint32(block.timestamp);
        bool again = side.repeat;
        if (again && side.runsLeft != 0) {
            side.runsLeft -= 1; // a limited side switches off after its last run
            again = side.runsLeft != 0;
        }
        if (!again) {
            side.clear();
            return OrderState.encodeSide(side);
        }
        _startTrail(pool, side, upper); // a trailing side starts again from the price after this run
        // a repeating price level moves by `shape` (a side that follows the price keeps its widths there)
        if (side.actions & OrderState.ACT_ADD == 0 || side.addMode != OrderState.ADD_CENTERED) {
            int256 step = upper ? int256(uint256(side.shape)) : -int256(uint256(side.shape));
            if (_isLevel(side.checker)) side.value = _clampTick(int256(side.value) + step);
            if (side.combine != OrderState.COMBINE_NONE && _isLevel(side.checker2)) {
                side.value2 = _clampTick(int256(side.value2) + step);
            }
        }
        return OrderState.encodeSide(side);
    }

    /// @inheritdoc IRuleBook
    function afterMove(uint256 word) external view returns (uint256) {
        OrderState.Side memory side = OrderState.decodeSide(word);
        side.lastRun = uint32(block.timestamp);
        if (side.runsLeft != 0 && --side.runsLeft == 0) side.clear();
        return OrderState.encodeSide(side);
    }

    /// @inheritdoc IRuleBook
    /// @dev What a poke changes on a side: a better price for a trailing condition, and when a hold was first seen
    /// true (`armed`; 0 = not now).
    function poked(Look memory look, uint32 armed) external view returns (uint256 word, uint32, bool changed) {
        word = look.isUpper ? look.upper : look.lower;
        OrderState.Side memory side = OrderState.decodeSide(word);
        if (side.checker == OrderState.CHECK_OFF) return (word, armed, false);
        (bool trails, bool ok, int24 t, bool linked, int24 link) = _trail(look.pool, side, look.isUpper);
        // a side that only takes out runs by Chainlink's price while the pool is away from it, so it remembers that too
        if (!ok && linked && side.onlyTakesOut()) (ok, t) = (true, link);
        if (trails && ok && (look.isUpper ? t < side.best : t > side.best)) {
            side.best = t;
            word = OrderState.encodeSide(side);
            if (look.isUpper) look.upper = word;
            else look.lower = word;
            changed = true;
        }
        if (side.holdMinutes != 0) {
            // a hold starts only when the pool and Chainlink both say the condition is true, and is forgotten only when
            // both say it is not: a push inside the band can neither start nor reset it
            if (armed == 0 ? _met(look, MODE_ALL) : _surelyNot(look, side)) {
                armed = armed == 0 ? uint32(block.timestamp) : 0;
                changed = true;
            }
        }
        return (word, armed, changed);
    }

    /// @dev Start a trailing condition from the current price of the pool it reads: from Chainlink's when that pool is
    /// away from it, and from a price that can never fire when there is none (the next `poke` sets it). It never reverts:
    /// that would undo the run it belongs to, like a stop-loss moving to a leg that trails.
    function _startTrail(uint24 pool, OrderState.Side memory side, bool upper) internal view {
        side.best = 0;
        (bool trails, bool ok, int24 t, bool linked, int24 link) = _trail(pool, side, upper);
        if (trails) side.best = ok ? t : linked ? link : upper ? TickMath.MAX_TICK : TickMath.MIN_TICK;
    }

    /// @dev The price a side's trailing condition remembers now: the worse of the pool's and Chainlink's for the owner
    /// (the lower one under a stop that trails up, the higher one over a side that trails down), so a pushed pool never
    /// moves it. `trails` is false for a side without one; `ok` is false while the pool is too far from Chainlink.
    function _trail(uint24 own, OrderState.Side memory side, bool upper)
        internal
        view
        returns (bool trails, bool ok, int24 tick, bool linked, int24 link)
    {
        uint24 pool;
        if (side.checker == OrderState.CHECK_TRAIL) {
            (trails, pool) = (true, side.checkPool);
        } else if (side.combine != OrderState.COMBINE_NONE && side.checker2 == OrderState.CHECK_TRAIL) {
            (trails, pool) = (true, side.checkPool2);
        }
        if (!trails) return (false, false, 0, false, 0);
        (ok, tick, linked, link) = _prices(_pools[pool == 0 ? own : pool]);
        if (upper ? link > tick : link < tick) tick = link;
    }

    /// @dev Whether a side is false now at the pool's price and at Chainlink's, whatever a condition that cannot be judged
    /// now would say: with "and" one false condition is enough, with "or" both must be.
    function _surelyNot(Look memory look, OrderState.Side memory side) internal view returns (bool) {
        Ctx memory ctx = _ctx(look, MODE_ANY);
        bool a = _judgeable(side, side.checker, side.checkPool, look) && !_cond(ctx, side.checker, side.value, side.checkPool);
        if (side.combine == OrderState.COMBINE_NONE || a == (side.combine == OrderState.COMBINE_AND)) return a;
        return _judgeable(side, side.checker2, side.checkPool2, look)
            && !_cond(ctx, side.checker2, side.value2, side.checkPool2);
    }

    function _clampTick(int256 t) internal pure returns (int24) {
        if (t <= TickMath.MIN_TICK) return TickMath.MIN_TICK + 1;
        if (t >= TickMath.MAX_TICK) return TickMath.MAX_TICK - 1;
        return int24(t);
    }

    /// @inheritdoc IRuleBook
    function feeBps(address holder, uint256 live, uint24 pool, int24 low, int24 high)
        external
        view
        returns (bool ok, uint256 bps)
    {
        uint256 fees;
        uint256 base;
        (ok, fees, base) = _fees(holder, live, pool, low, high);
        if (ok) bps = FullMath.mulDiv(fees, BPS, base);
    }

    /// @dev The position's uncollected fees and its value, both in token1 at the pool's price, x 2^32: an hour's fees can
    /// be less than one unit of a token with few decimals.
    function _fees(address holder, uint256 live, uint24 pool, int24 low, int24 high)
        internal
        view
        returns (bool ok, uint256 fees, uint256 base)
    {
        PoolId id = _pools[pool].toId();
        (uint128 liq, uint256 g0Last, uint256 g1Last) =
            poolManager.getPositionInfo(id, holder, low, high, bytes32(live));
        if (liq == 0) return (false, 0, 0);
        (uint256 g0, uint256 g1) = poolManager.getFeeGrowthInside(id, low, high);
        unchecked {
            // fee growth counters wrap, like in Uniswap
            g0 = FullMath.mulDiv(g0 - g0Last, liq, Q128 >> 32);
            g1 = FullMath.mulDiv(g1 - g1Last, liq, Q128 >> 32);
        }
        int24 t;
        (ok, t) = tickOf(pool);
        if (!ok) return (false, 0, 0);
        uint160 p = TickMath.getSqrtPriceAtTick(t);
        (uint256 a0, uint256 a1) =
            PriceMath.amountsFor(p, TickMath.getSqrtPriceAtTick(low), TickMath.getSqrtPriceAtTick(high), liq);
        base = (PriceMath.in1(a0, p) + a1) << 32;
        if (base == 0) return (false, 0, 0);
        return (true, PriceMath.in1(g0, p) + g1, base);
    }

    /// @dev One condition (A or B) of a side.
    function _cond(Ctx memory ctx, uint8 checker, int24 value, uint24 pool) internal view returns (bool) {
        if (checker == OrderState.CHECK_TIME) {
            return block.timestamp >= uint256(ctx.side.lastRun) + uint256(uint24(value)) * 60;
        }
        if (checker == OrderState.CHECK_FEES || checker == OrderState.CHECK_APR) {
            (bool ok, uint256 fees, uint256 base) =
                _fees(ctx.look.holder, ctx.look.live, ctx.look.pool, ctx.low, ctx.high);
            if (!ok) return false;
            // fees / base >= value bps, compared without rounding
            if (checker == OrderState.CHECK_FEES) return fees * BPS >= base * uint256(uint24(value));
            // APR, lower side only: the fees as a yearly rate are below `value` bps. Compared exactly: rounding the
            // fees to whole bps first would read a young position as earning nothing.
            uint256 elapsed = block.timestamp - ctx.look.feesSince;
            return
                elapsed >= MIN_APR_TIME
                    && FullMath.mulDiv(fees, BPS * 365 days, elapsed) < base * uint256(uint24(value));
        }
        if (checker == OrderState.CHECK_EXTERNAL) return _askCondition(ctx);
        uint24 p = pool == 0 ? ctx.look.pool : pool;
        // the pair's Chainlink price against a level: no pool price involved
        if (checker == OrderState.CHECK_LINK) {
            (bool ok, int24 chain) = _link(p);
            return ok && (ctx.look.isUpper ? chain >= value : chain < value);
        }
        // the pool price conditions: EDGE, TICK, TRAIL. A price too far from Chainlink never makes them true: a side that
        // only takes out goes by Chainlink's then (see OrderState.onlyTakesOut), and any other waits
        (bool live, int24 tick, bool linked, int24 link) = _prices(_pools[p]);
        if (!live) return linked && ctx.side.onlyTakesOut() && _priceMet(ctx, checker, value, link);
        bool atPool = _priceMet(ctx, checker, value, tick);
        if (ctx.mode == MODE_POOL) return atPool;
        bool atLink = _priceMet(ctx, checker, value, link);
        return ctx.mode == MODE_ALL ? atPool && atLink : atPool || atLink;
    }

    function _priceMet(Ctx memory ctx, uint8 checker, int24 value, int256 t) internal pure returns (bool) {
        if (checker == OrderState.CHECK_EDGE) {
            return ctx.look.isUpper ? t >= int256(ctx.high) + value : t < int256(ctx.low) - value;
        }
        if (checker == OrderState.CHECK_TICK) return ctx.look.isUpper ? t >= value : t < value;
        if (checker == OrderState.CHECK_TRAIL) {
            return ctx.look.isUpper ? t >= int256(ctx.side.best) + value : t < int256(ctx.side.best) - value;
        }
        return false;
    }

    // ---------------------------------------------------------------
    // Views for apps and keepers
    // ---------------------------------------------------------------

    /// @inheritdoc IRuleBook
    function encode(OrderState.Side calldata side) external pure returns (uint256) {
        return OrderState.encodeSide(side);
    }

    /// @inheritdoc IRuleBook
    function decode(uint256 word) external pure returns (OrderState.Side memory) {
        return OrderState.decodeSide(word);
    }

    /// @inheritdoc IRuleBook
    function poolState(uint24 poolIndex) external view returns (uint160 sqrtPriceX96, int24 tick, uint128 liquidity) {
        PoolId id = _pools[poolIndex].toId();
        (sqrtPriceX96, tick,,) = poolManager.getSlot0(id);
        liquidity = poolManager.getLiquidity(id);
    }

    // ---------------------------------------------------------------
    // Price math for runs (the price of the moment: Autopilot checks it is near Chainlink first)
    // ---------------------------------------------------------------

    /// @inheritdoc IRuleBook
    function swapLimit(PoolKey calldata key, bool zeroForOne, uint8 slippage) external view returns (uint160) {
        (, int24 tick, bool linked, int24 link) = _prices(key);
        if (linked && (zeroForOne ? link > tick : link < tick)) tick = link;
        int256 slip = int256(uint256(slippage)) * 10;
        int256 t = zeroForOne ? int256(tick) - slip : int256(tick) + slip;
        if (t <= TickMath.MIN_TICK) t = TickMath.MIN_TICK + 1;
        if (t >= TickMath.MAX_TICK) t = TickMath.MAX_TICK - 1;
        return TickMath.getSqrtPriceAtTick(int24(t));
    }

    /// @inheritdoc IRuleBook
    function centeredRange(PoolKey calldata key, uint24 below, uint24 above) external view returns (int24, int24) {
        (, int24 tick,, int24 link) = _prices(key);
        int256 s = key.tickSpacing;
        int256 mid = _floor(tick, key.tickSpacing);
        // around a pushed price it would be out of range, and due again, as soon as the push is undone: the range holds
        // Chainlink's price as well, moved towards it as far as that takes, or the run waits
        int256 toLink = _floor(link, key.tickSpacing);
        if (toLink < mid - int256(uint256(below)) * s) mid = toLink + int256(uint256(below)) * s;
        else if (toLink >= mid + int256(uint256(above)) * s) mid = toLink - (int256(uint256(above)) - 1) * s;
        int24 low = _usable(mid - int256(uint256(below)) * s, key.tickSpacing);
        int24 high = _usable(mid + int256(uint256(above)) * s, key.tickSpacing);
        if (link < low || link >= high || tick < low || tick >= high) revert PriceMoved();
        return (low, high);
    }

    /// @inheritdoc IRuleBook
    /// @dev The same plan a run makes (MixPlanner): which token to sell, how much at most, and the price to stop at
    /// (0 = no stop of its own).
    function mixFor(PoolKey calldata key, int24 tickLower, int24 tickUpper, uint256 h0, uint256 h1)
        external
        view
        returns (bool, uint256, uint160)
    {
        return Steps.mixFor(poolManager, key, tickLower, tickUpper, h0, h1);
    }

    /// @inheritdoc IRuleBook
    function worth(PoolKey calldata key, int24 low, int24 high, uint128 liquidity) external view returns (uint256) {
        (uint160 p,,,) = poolManager.getSlot0(key.toId());
        (uint256 a0, uint256 a1) =
            PriceMath.amountsFor(p, TickMath.getSqrtPriceAtTick(low), TickMath.getSqrtPriceAtTick(high), liquidity);
        return valueOf(key, a0, a1);
    }

    /// @inheritdoc IRuleBook
    function valueOf(PoolKey calldata key, uint256 a0, uint256 a1) public view returns (uint256) {
        (bool ok0, uint256 v0) = prices.usd(Currency.unwrap(key.currency0), a0);
        (bool ok1, uint256 v1) = prices.usd(Currency.unwrap(key.currency1), a1);
        if (!ok0 || !ok1) revert NoPrice();
        return v0 + v1;
    }

    /// @inheritdoc IRuleBook
    function liquidityFor(PoolKey calldata key, int24 tickLower, int24 tickUpper, uint256 a0, uint256 a1)
        external
        view
        returns (uint128)
    {
        (uint160 p,,,) = poolManager.getSlot0(key.toId());
        return LiquidityAmounts.getLiquidityForAmounts(
            p,
            TickMath.getSqrtPriceAtTick(tickLower),
            TickMath.getSqrtPriceAtTick(tickUpper),
            a0 > 0 ? a0 - 1 : 0,
            a1 > 0 ? a1 - 1 : 0
        );
    }

    function _floor(int24 tick, int24 spacing) internal pure returns (int256) {
        int256 floored = int256(tick) / spacing;
        if (tick < 0 && int256(tick) % spacing != 0) floored--;
        return floored * spacing;
    }

    /// @dev A range edge kept inside the usable ticks of the spacing.
    function _usable(int256 t, int24 spacing) internal pure returns (int24) {
        int256 lo = TickMath.minUsableTick(spacing);
        int256 hi = TickMath.maxUsableTick(spacing);
        return int24(t < lo ? lo : t > hi ? hi : t);
    }

    // ---------------------------------------------------------------
    // Validation
    // ---------------------------------------------------------------

    /// @inheritdoc IRuleBook
    /// @dev Reverts (InvalidSide) unless `word` (a side packed by OrderState) is a rule the app's editor can build. The rules:
    ///  - off side: every field zero. Fields the contract keeps itself (edge, lastRun, best) must be zero too.
    ///  - move (to the rule's other leg): needs a second leg, takes everything (remove 100% with the fees, or all
    ///    held tokens), may swap first, never adds, and repeats: it is used again whenever the money comes back.
    ///    A waiting leg (LEG_IDLE) only moves.
    ///  - otherwise: without remove only "compound" (keep fees + add); remove 0% means "send fees out" (no keep, no
    ///    swap); swap needs a real withdrawal and no add; swapToToken1 only with swap; addMode only with add.
    ///  - repeat needs something left to run on: a side that removes everything and adds nothing cannot repeat.
    ///  - re-centre ("follow the price"): removes 100% and adds into a new range around the price; `shape` holds its
    ///    width below and above the price, in tick spacings (both at least one).
    ///  - `shape` is otherwise the step of a repeating price level, and zero when nothing steps.
    ///  - a repeating side must stop being true after a run, or it would fire again and again.
    ///  - APR only on the lower side ("earns less than"), and only to leave: move, or remove everything.
    function checkSide(uint256 word, bool upper, uint24 poolIndex, uint8 legKind, bool twoLegs) public view {
        OrderState.Side memory side = OrderState.decodeSide(word);
        if (side.edge != 0 || side.lastRun != 0 || side.best != 0) revert InvalidSide();
        if (side.checker == OrderState.CHECK_OFF) {
            if (
                side.value != 0 || side.checkPool != 0 || side.checker2 != 0 || side.value2 != 0 || side.checkPool2 != 0
                    || side.combine != 0 || side.holdMinutes != 0 || side.actions != 0 || side.removeBps != 0
                    || side.swapToToken1 || side.addMode != 0 || side.repeat || side.runsLeft != 0 || side.shape != 0
            ) revert InvalidSide();
            return;
        }
        bool idle = legKind == OrderState.LEG_IDLE;

        // ---- actions
        if (side.actions == 0 || side.actions > OrderState.MAX_ACTIONS || side.removeBps > BPS) revert InvalidSide();
        bool remove = side.actions & OrderState.ACT_REMOVE != 0;
        bool keep = side.actions & OrderState.ACT_KEEP_FEES != 0;
        bool swap = side.actions & OrderState.ACT_SWAP != 0;
        bool add = side.actions & OrderState.ACT_ADD != 0;
        bool move = side.actions & OrderState.ACT_MOVE != 0;
        bool leaves = move || (remove && side.removeBps == BPS && !add); // the side ends this leg
        if (move) {
            if (!twoLegs || add || !side.repeat || side.shape != 0) revert InvalidSide();
            if (idle
                    ? side.actions != OrderState.ACT_MOVE || side.removeBps != 0
                    : !remove || !keep || side.removeBps != BPS) {
                revert InvalidSide();
            }
        } else {
            if (idle) revert InvalidSide();
            if (!remove) {
                if (side.actions != (OrderState.ACT_KEEP_FEES | OrderState.ACT_ADD) || side.removeBps != 0) {
                    revert InvalidSide();
                }
            } else if (side.removeBps == 0 ? side.actions != OrderState.ACT_REMOVE : side.removeBps < MIN_REMOVE) {
                // removing nothing only sends the fees out: nothing to keep, swap or add. Less than 1% is the same, at an
                // exit's price
                revert InvalidSide();
            }
            if (swap && add) revert InvalidSide(); // swap-to-ratio is only done when moving
            // out and back into the same range changes nothing and costs a fee: to reinvest is to compound
            if (remove && add && side.addMode != OrderState.ADD_CENTERED) revert InvalidSide();
            if (side.repeat && leaves) revert InvalidSide(); // nothing would be left to run again
        }
        if (side.swapToToken1 && !swap) revert InvalidSide();
        if (side.addMode > (add ? OrderState.ADD_CENTERED : 0)) revert InvalidSide();
        bool recentre = add && side.addMode == OrderState.ADD_CENTERED; // the range moves after a run
        if (recentre && twoLegs) revert InvalidSide(); // both legs are fixed positions

        // ---- conditions
        _checkCond(side.checker, side.value, side.checkPool, poolIndex, upper, idle, leaves);
        bool hasB = side.combine != OrderState.COMBINE_NONE;
        if (!hasB) {
            if (side.checker2 != 0 || side.value2 != 0 || side.checkPool2 != 0) revert InvalidSide();
        } else {
            if (side.combine > OrderState.COMBINE_OR || side.checker2 == OrderState.CHECK_OFF) revert InvalidSide();
            _checkCond(side.checker2, side.value2, side.checkPool2, poolIndex, upper, idle, leaves);
        }
        // one remembered best price per side, and one paid question to the owner's condition contract
        if (
            hasB && side.checker == side.checker2
                && (side.checker == OrderState.CHECK_TRAIL || side.checker == OrderState.CHECK_EXTERNAL)
        ) {
            revert InvalidSide();
        }
        if (side.holdMinutes > MAX_HOLD_MINUTES) revert InvalidSide();
        // the owner's condition contract can do the waiting itself: one that flaps would have keepers note it for free
        if (
            side.holdMinutes != 0
                && (side.checker == OrderState.CHECK_EXTERNAL || side.checker2 == OrderState.CHECK_EXTERNAL)
        ) revert InvalidSide();
        if (side.runsLeft != 0 && !side.repeat) revert InvalidSide(); // a run limit only means something with repeat

        // ---- shape
        if (recentre) {
            // the whole position moves into a new range around the price: both widths, in spacings
            if (
                side.removeBps != BPS || side.shape & OrderState.MAX_WIDTH == 0
                    || (side.shape >> 11) & OrderState.MAX_WIDTH == 0
            ) {
                revert InvalidSide();
            }
        } else if (!move) {
            bool steps = side.repeat && (_isLevel(side.checker) || (hasB && _isLevel(side.checker2)));
            // a level steps when it was reached: with "or", the other condition would move it as well
            if (steps && side.combine == OrderState.COMBINE_OR) revert InvalidSide();
            if (steps ? (side.shape == 0 || side.shape > OrderState.MAX_SHAPE) : side.shape != 0) revert InvalidSide();
        }

        // ---- a repeating side must stop being true after it runs (a move side leaves the leg, so it stops)
        if (side.repeat && !move) {
            if (side.checker == OrderState.CHECK_EDGE && !recentre) revert InvalidSide(); // the range does not move
            if (_isLevel(side.checker) && recentre) revert InvalidSide(); // its level cannot step (shape holds widths)
            // nothing makes the owner's condition contract stop: it repeats only together with a condition that does, like
            // a timer (the least time between two runs)
            bool mine = side.checker == OrderState.CHECK_EXTERNAL;
            if (mine || (side.checker2 == OrderState.CHECK_EXTERNAL && side.combine == OrderState.COMBINE_OR)) {
                if (
                    !mine || side.combine != OrderState.COMBINE_AND
                        || (side.checker2 == OrderState.CHECK_EDGE && !recentre) || (_isLevel(side.checker2) && recentre)
                ) revert InvalidSide();
            }
            if (side.combine == OrderState.COMBINE_OR) {
                // either condition alone fires, so B must stop being true as well
                if (side.checker2 == OrderState.CHECK_EDGE && !recentre) revert InvalidSide();
                if (_isLevel(side.checker2) && recentre) revert InvalidSide();
            }
        }
    }

    /// @inheritdoc IRuleBook
    function checkRule(uint24 home, uint24 away, uint8 legs, uint256[4] calldata sides) external view {
        checkSide(sides[0], false, home, OrderState.LEG_RANGE, legs != 0);
        checkSide(sides[1], true, home, OrderState.LEG_RANGE, legs != 0);
        if (legs == 0) {
            if (OrderState.bothOff(sides[0], sides[1]) || sides[2] | sides[3] != 0) revert InvalidSide();
            return;
        }
        uint8 kind = legs == 1 ? OrderState.LEG_IDLE : OrderState.LEG_RANGE;
        checkSide(sides[2], false, away, kind, true);
        checkSide(sides[3], true, away, kind, true);
        _checkLegs(home, away, sides);
    }

    /// @notice Reverts (InvalidLeg) unless money can move both ways between a position in pool `home` and the other leg
    /// in pool `away` (waiting in plain tokens keeps the same pool). Two pools must share a token. When they differ in
    /// the other one, every move first swaps into the shared token, so nothing is carried into a pool that cannot take it.
    /// @param sides the packed sides of the home leg (lower, upper), then those of the other leg
    function _checkLegs(uint24 home, uint24 away, uint256[4] calldata sides) internal view {
        if (!(_moves(sides[0]) || _moves(sides[1])) || !(_moves(sides[2]) || _moves(sides[3]))) revert InvalidLeg();
        if (home == away) return;
        PoolKey memory a = _pools[home];
        PoolKey memory b = _pools[away];
        bool same0 = a.currency0 == b.currency0 || a.currency0 == b.currency1;
        bool same1 = a.currency1 == b.currency0 || a.currency1 == b.currency1;
        if (!same0 && !same1) revert InvalidLeg(); // nothing to carry across
        if (same0 && same1) return; // the same pair
        // a's shared token is token1 when same1; b's is token1 when b.currency1 is the shared one
        bool bShared1 = b.currency1 == (same1 ? a.currency1 : a.currency0);
        _checkSwapsInto(sides[0], same1);
        _checkSwapsInto(sides[1], same1);
        _checkSwapsInto(sides[2], bShared1);
        _checkSwapsInto(sides[3], bShared1);
    }

    function _moves(uint256 word) internal pure returns (bool) {
        return OrderState.decodeSide(word).actions & OrderState.ACT_MOVE != 0;
    }

    /// @dev A move side leaving a leg of a different pair must swap everything into the shared token.
    function _checkSwapsInto(uint256 word, bool token1) internal pure {
        OrderState.Side memory side = OrderState.decodeSide(word);
        if (side.actions & OrderState.ACT_MOVE == 0) return;
        if (side.actions & OrderState.ACT_SWAP == 0 || side.swapToToken1 != token1) revert InvalidLeg();
    }

    /// @dev Checks shared by condition A and condition B.
    function _checkCond(uint8 checker, int24 value, uint24 pool, uint24 own, bool upper, bool idle, bool leaves)
        internal
        view
    {
        if (checker == OrderState.CHECK_OFF || checker > OrderState.CHECK_EXTERNAL) revert InvalidSide();
        // the owner's own condition contract: it carries no number (Autopilot checks the contract)
        if (checker == OrderState.CHECK_EXTERNAL) {
            if (value != 0 || pool != 0) revert InvalidSide();
            return;
        }
        if (_isLevel(checker) && (value <= TickMath.MIN_TICK || value >= TickMath.MAX_TICK)) revert InvalidSide();
        if (checker == OrderState.CHECK_TIME && value <= 0) revert InvalidSide();
        // a trailing distance is a fall of less than 99.99% (or the same number of ticks up)
        if (checker == OrderState.CHECK_TRAIL && (value <= 0 || value > OrderState.MAX_TRAIL)) revert InvalidSide();
        // conditions on the position itself: a waiting leg has none
        if (checker == OrderState.CHECK_EDGE && (value < 0 || value > OrderState.MAX_TRAIL || idle)) revert InvalidSide();
        if (checker == OrderState.CHECK_FEES && (value <= 0 || uint24(value) > BPS || idle)) revert InvalidSide();
        if (checker == OrderState.CHECK_APR && (value <= 0 || idle || upper || !leaves)) revert InvalidSide();

        if (_isLevel(checker) || checker == OrderState.CHECK_TRAIL) {
            // 0 = the leg's own pool; another pool is named by its index (never by the own pool's index)
            if (pool == own || (pool != 0 && !_known(pool))) revert InvalidSide();
        } else if (pool != 0) {
            revert InvalidSide(); // the other conditions read the leg's own pool
        }
    }

    /// @dev Ask the owner's own condition contract, read-only and with CONDITION_GAS at most. Only a clean `true`
    /// (exactly one word, 1) counts; a revert, running out of gas or any other answer is "not now". At most 32 bytes of
    /// the answer are copied. The caller must leave enough gas for the whole allowance, or a keeper could starve the
    /// contract into "false".
    function _askCondition(Ctx memory ctx) internal view returns (bool) {
        if (gasleft() < CONDITION_GAS + CONDITION_GAS / 63 + 10_000) revert LowGas();
        address card = ctx.look.condition;
        if (card == address(0)) return false;
        bytes memory data = abi.encodeCall(IAlucardCondition.isMet, (ctx.look.pilot, ctx.look.id, ctx.look.isUpper));
        bool ok;
        uint256 size;
        uint256 answer;
        assembly ("memory-safe") {
            ok := staticcall(CONDITION_GAS, card, add(data, 32), mload(data), 0, 32)
            size := returndatasize()
            answer := mload(0)
        }
        return ok && size == 32 && answer == 1;
    }

    /// @dev A price level: the pool's or Chainlink's price against a fixed tick. A repeating level steps.
    function _isLevel(uint8 checker) internal pure returns (bool) {
        return checker == OrderState.CHECK_TICK || checker == OrderState.CHECK_LINK;
    }

    /// @dev The Chainlink price of a pool's pair, as a tick of that pool.
    function _link(uint24 poolIndex) internal view returns (bool, int24) {
        PoolKey memory k = _pools[poolIndex];
        return prices.pairTick(Currency.unwrap(k.currency0), Currency.unwrap(k.currency1));
    }

    function _near(uint24 pool) internal view returns (bool near, bool linked) {
        (near,, linked,) = _prices(_pools[pool]);
    }

    /// @dev Whether one condition can be judged now: its price is one to believe (a pool near Chainlink, or a fresh
    /// Chainlink price). Fees are valued at the own pool's price, and a yearly rate needs MIN_APR_TIME. A timer always can.
    function _judgeable(OrderState.Side memory side, uint8 checker, uint24 pool, Look memory look)
        internal
        view
        returns (bool ok)
    {
        if (checker == OrderState.CHECK_APR && block.timestamp < look.feesSince + MIN_APR_TIME) return false;
        bool linked;
        uint24 own = look.pool;
        uint24 p = pool == 0 ? own : pool;
        if (checker == OrderState.CHECK_LINK) (ok,) = _link(p);
        else if (checker == OrderState.CHECK_TIME || checker == OrderState.CHECK_EXTERNAL) ok = true;
        else if (checker == OrderState.CHECK_FEES || checker == OrderState.CHECK_APR) (ok,) = tickOf(own);
        else (ok, linked) = _near(p);
        ok = ok || (linked && side.onlyTakesOut());
    }

    /// @dev A pool in the table.
    function _known(uint24 index) internal view returns (bool) {
        return index != 0 && index <= poolCount;
    }
}
