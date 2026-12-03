// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {CurrencySettler} from "@openzeppelin/uniswap-hooks/src/utils/CurrencySettler.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {TickBitmap} from "@uniswap/v4-core/src/libraries/TickBitmap.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";

import {ISharedPositions} from "./interfaces/ISharedPositions.sol";
import {RuleHook} from "./RuleHook.sol";
import {PriceFeeds} from "./PriceFeeds.sol";
import {Rules} from "./Rules.sol";

/// @title SharedPositions: one LP position for everyone with the same simple strategy, withdrawn inside the swap
/// @notice LPs who choose the same pool, range and exit levels share one position (a "bucket"). When a swap takes the
/// price across a level, the hook calls `onSwap` and the whole bucket is withdrawn in one call; the tokens are kept
/// here as ERC-6909 claims and each LP claims their share. The cost is per bucket, not per LP.
///
/// The strategy: withdraw everything once the price is below `lowerLevel` (stop) or at or above `upperLevel` (take
/// profit). Each side may be off. Levels are multiples of the tick spacing; a level on the range's own edge means "when
/// the price leaves my range". Nothing is sold, so a run never moves the price and one run can never cause another.
///
/// Swappers only get their gas back, so their cost is bounded: a bucket is run inside swaps only if it is worth MIN_LIST_USD at
/// Chainlink prices (liquidity is no measure: far from the price it costs nothing), and a swap runs at most
/// RuleHook.MAX_FILLS_PER_SWAP buckets (limit orders included), the oldest at a level first. A swap sent with too little gas for the runs it owes fails (NotEnoughGas), so wallets'
/// estimates include them and nobody skips them on purpose. What is left waits for the next swaps, and anyone can run
/// any crossed bucket with `run`. Whoever pays a run's gas gets it back from the bucket (`refundFor`), never more: a reward
/// would be a reason to keep swaps from doing it, or to push a price to a level.
/// Nothing runs, and nobody joins, while the pool's price is away from Chainlink (Rules.checkPrice). Leaving is always
/// possible before the run, claiming always after it.
///
/// No code of an LP or a token runs inside `onSwap`: it only removes liquidity and mints claims.
contract SharedPositions is IUnlockCallback, ISharedPositions {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using CurrencySettler for Currency;
    using TickBitmap for mapping(int16 => uint256);

    error NotPoolManager();
    error WrongHook();
    error NotHook();
    error WrongPool();
    error BadRange();
    error BadLevels();
    error AlreadyCrossed();
    error NotCrossed();
    error ZeroLiquidity();
    error UnknownBucket();
    error AlreadyRun();
    error NotRun();
    error NothingHere();
    error TooMuchIn();
    error BadMsgValue();
    error RefundFailed();

    uint256 internal constant Q128 = 1 << 128;

    /// @notice A level that is off.
    int24 public constant NO_LOWER = type(int24).min;
    int24 public constant NO_UPPER = type(int24).max;
    /// @notice Gas a swap must still have for each bucket it runs, and for asking Chainlink; with less it fails.
    uint256 public constant MIN_RUN_GAS = 250_000;
    uint256 public constant MIN_PRICE_GAS = 200_000;
    /// @notice What a bucket must be worth, in whole dollars at Chainlink prices, for swaps to run it.
    uint256 public constant MIN_LIST_USD = 100;
    /// @notice The most a refund may take of what a bucket withdrew, in bps (0.1%).
    uint256 public constant MAX_REFUND_BPS = 10;
    /// @dev Gas for working a refund out; a feed that needs more pays none. Too little gas left does not skip it: what is
    /// left then is not enough for the rest of the run.
    uint256 internal constant REFUND_PRICE_GAS = 200_000;
    /// @dev Bitmap words one swap looks through per direction (a word is 256 tick spacings).
    uint256 internal constant MAX_WORDS = 4;
    /// @dev How far behind the price, in words, a swap that stopped looking is remembered. Without a limit, a swap to the
    /// end of the tick range and back would keep the next ones busy there, far from the levels they cross.
    int256 internal constant MAX_WORDS_BEHIND = 8;

    /// @dev Five storage slots. A run rewrites the first two.
    struct Bucket {
        // slot 0
        uint128 liquidity; // shares; frozen once run
        uint128 proceeds0; // taken out by the run (fees since the last join or leave included)
        // slot 1
        uint128 proceeds1;
        uint24 pool; // RuleHook's index
        int24 tickLower;
        int24 tickUpper;
        int24 lowerLevel;
        bool ran;
        bool listed; // in the lists below, so swaps run it
        // slot 2
        int24 upperLevel;
        uint48 lowPrev; // the first bucket of a level keeps the last one here
        uint48 lowNext;
        uint48 upPrev;
        uint48 upNext;
        // slots 3-4: fees per unit of liquidity collected at joins and leaves, scaled by 2^128
        uint256 feePerLiq0;
        uint256 feePerLiq1;
    }

    /// @dev An LP's part of a bucket. debt = fees already accounted for when they joined, rounded up.
    struct Share {
        uint128 liquidity;
        uint256 debt0; // a donation to a nearly empty bucket can make these large: no smaller type is safe
        uint256 debt1;
    }

    /// @dev Per pool, one slot.
    struct PoolState {
        uint32 listed; // buckets in the lists
        // crossed levels a swap left over: lower levels in (price, downFrom], upper levels in (upFrom, price]
        int24 downFrom;
        int24 upFrom;
        bool downLeft;
        bool upLeft;
    }

    /// @dev One swap's walk through the levels.
    struct Scan {
        uint24 pool;
        bool upper;
        uint256 budget; // runs left
        bool priceOk; // Chainlink agrees (asked once, and only if there is something to run)
    }

    struct JoinParams {
        PoolKey key;
        int24 tickLower;
        int24 tickUpper;
        int24 lowerLevel; // withdraw below this price (NO_LOWER = off)
        int24 upperLevel; // withdraw at or above this price (NO_UPPER = off)
        uint128 liquidity;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    enum Op {
        Join,
        Leave,
        Claim,
        Run,
        Refund
    }

    IPoolManager public immutable poolManager;
    RuleHook public immutable hook;
    Rules public immutable rules;
    PriceFeeds public immutable feeds;

    uint48 public nextBucketId = 1;
    mapping(uint256 bucketId => Bucket) public buckets;
    mapping(uint256 bucketId => mapping(address owner => Share)) public shares;
    /// @notice The bucket collecting LPs for a strategy now (see `strategyKey`); 0 = none.
    mapping(bytes32 strategy => uint256 bucketId) public openBucket;
    /// @dev Every bucket an address joined (ones it left included; its share there is zero).
    mapping(address owner => uint256[]) internal _bucketsOf;
    mapping(uint256 bucketId => mapping(address owner => bool)) internal _noted;

    /// @notice Gas refunds kept for whoever paid for runs (`claimRefund`).
    mapping(address payer => mapping(Currency => uint256)) public refunds;

    mapping(uint24 pool => PoolState) public poolState;
    /// @dev First bucket waiting at a level, and which levels have one.
    mapping(uint24 pool => mapping(bool upper => mapping(int24 level => uint48))) internal _head;
    mapping(uint24 pool => mapping(bool upper => mapping(int16 => uint256))) internal _bitmap;

    event Joined(
        uint256 indexed bucketId,
        address indexed owner,
        uint24 indexed pool,
        int24 tickLower,
        int24 tickUpper,
        int24 lowerLevel,
        int24 upperLevel,
        uint128 liquidity
    );
    event Left(uint256 indexed bucketId, address indexed owner, uint128 liquidity, uint256 amount0, uint256 amount1);
    event BucketRun(uint256 indexed bucketId, bool upper, bool inSwap, uint256 amount0, uint256 amount1);
    event Claimed(uint256 indexed bucketId, address indexed owner, uint256 amount0, uint256 amount1);

    event GasRefunded(uint256 indexed bucketId, address indexed payer, Currency currency, uint256 amount);
    event RefundClaimed(address indexed payer, Currency currency, uint256 amount);

    constructor(IPoolManager _poolManager, RuleHook _hook, Rules _rules) {
        poolManager = _poolManager;
        hook = _hook;
        rules = _rules;
        feeds = _rules.feeds();
        if (address(_hook.sharedPositions()) != address(this)) revert WrongHook();
    }

    // ---------------------------------------------------------------- LPs

    /// @notice Add liquidity to the shared position of a strategy. Approve this contract for both tokens first (native
    /// ETH as currency0 is sent as msg.value; extra is refunded). The price must be between the levels now.
    function join(JoinParams calldata p) external payable returns (uint256 bucketId) {
        if (address(p.key.hooks) != address(hook)) revert WrongPool();
        rules.registerPool(p.key); // listed tokens only: their Chainlink prices guard every run
        rules.checkPrice(p.key); // no deposit, and no listing, at a price someone pushed
        uint24 pool = hook.poolIndexOf(p.key.toId());
        if (!p.key.currency0.isAddressZero() && msg.value != 0) revert BadMsgValue();
        if (p.liquidity == 0) revert ZeroLiquidity();

        bytes32 strategy = strategyKey(pool, p.tickLower, p.tickUpper, p.lowerLevel, p.upperLevel);
        bucketId = openBucket[strategy];
        if (bucketId == 0) {
            _checkStrategy(p);
            bucketId = nextBucketId++;
            openBucket[strategy] = bucketId;
            Bucket storage b = buckets[bucketId];
            b.pool = pool;
            b.tickLower = p.tickLower;
            b.tickUpper = p.tickUpper;
            b.lowerLevel = p.lowerLevel;
            b.upperLevel = p.upperLevel;
        }
        (, int24 tick,,) = poolManager.getSlot0(p.key.toId());
        if (tick < p.lowerLevel || tick >= p.upperLevel) revert AlreadyCrossed();

        if (!_noted[bucketId][msg.sender]) {
            _noted[bucketId][msg.sender] = true;
            _bucketsOf[msg.sender].push(bucketId);
        }
        (uint256 paid0,) = abi.decode(
            poolManager.unlock(
                abi.encode(
                    Op.Join, abi.encode(bucketId, p.key, p.liquidity, p.amount0Max, p.amount1Max, msg.sender, msg.value)
                )
            ),
            (uint256, uint256)
        );
        emit Joined(bucketId, msg.sender, pool, p.tickLower, p.tickUpper, p.lowerLevel, p.upperLevel, p.liquidity);
        if (p.key.currency0.isAddressZero() && msg.value > paid0) {
            (bool ok,) = msg.sender.call{value: msg.value - paid0}("");
            if (!ok) revert RefundFailed();
        }
    }

    /// @notice Take the caller's whole share out of a bucket that has not run, with the fees it earned, to `to`.
    function leave(uint256 bucketId, address to) external returns (uint256 amount0, uint256 amount1) {
        Bucket storage b = buckets[bucketId];
        if (b.pool == 0) revert UnknownBucket();
        if (b.ran) revert AlreadyRun();
        if (shares[bucketId][msg.sender].liquidity == 0) revert NothingHere();
        (amount0, amount1) = abi.decode(
            poolManager.unlock(abi.encode(Op.Leave, abi.encode(bucketId, msg.sender, to))), (uint256, uint256)
        );
    }

    /// @notice Collect the caller's share of a bucket that has run, to `to`.
    function claim(uint256 bucketId, address to) external returns (uint256 amount0, uint256 amount1) {
        Bucket storage b = buckets[bucketId];
        if (!b.ran) revert NotRun();
        Share memory sh = shares[bucketId][msg.sender];
        if (sh.liquidity == 0) revert NothingHere();
        delete shares[bucketId][msg.sender];
        (amount0, amount1) = _claimAmounts(b, sh);
        emit Claimed(bucketId, msg.sender, amount0, amount1);
        poolManager.unlock(abi.encode(Op.Claim, abi.encode(bucketId, to, amount0, amount1)));
    }

    /// @notice Run a bucket whose level is crossed (too small for swaps, or still waiting). Anyone can; its gas is refunded.
    function run(uint256 bucketId) external {
        Bucket storage b = buckets[bucketId];
        if (b.pool == 0) revert UnknownBucket();
        if (b.ran) revert AlreadyRun();
        if (b.liquidity == 0) revert NothingHere();
        PoolKey memory key = hook.poolKeyAt(b.pool);
        (, int24 tick,,) = poolManager.getSlot0(key.toId());
        bool upper = tick >= b.upperLevel;
        if (!upper && tick >= b.lowerLevel) revert NotCrossed();
        rules.checkPrice(key);
        poolManager.unlock(abi.encode(Op.Run, abi.encode(bucketId, key, upper)));
    }

    /// @notice List a bucket for swaps if it is worth enough now, or unlist it if it is not (prices have changed).
    function refresh(uint256 bucketId) external {
        Bucket storage b = buckets[bucketId];
        if (b.pool == 0) revert UnknownBucket();
        PoolKey memory key = hook.poolKeyAt(b.pool);
        (, int24 tick,,) = poolManager.getSlot0(key.toId());
        if (tick < b.lowerLevel || tick >= b.upperLevel) revert AlreadyCrossed(); // `run` is for those
        rules.checkPrice(key);
        _list(bucketId, b, key);
        _unlistIfSmall(bucketId, b, key);
    }

    /// @notice Collect the caller's gas refunds in one token, to `to`.
    function claimRefund(Currency currency, address to) external returns (uint256 amount) {
        amount = refunds[msg.sender][currency];
        if (amount == 0) revert NothingHere();
        delete refunds[msg.sender][currency];
        emit RefundClaimed(msg.sender, currency, amount);
        poolManager.unlock(abi.encode(Op.Refund, abi.encode(currency, to, amount)));
    }

    // ---------------------------------------------------------------- inside swaps

    /// @inheritdoc ISharedPositions
    /// @dev Works in the swapper's unlock. Only the hook calls it, so the price has been moved by that swap alone; runs
    /// never move it, so `to` stays true throughout.
    function onSwap(PoolKey calldata key, uint24 pool, int24 from, int24 to, uint256 budget) external {
        if (msg.sender != address(hook)) revert NotHook();
        PoolState memory s = poolState[pool];
        bool before = s.downLeft || s.upLeft;
        Scan memory c = Scan({pool: pool, upper: false, budget: budget, priceOk: false});
        if (to < from || s.downLeft) (s.downLeft, s.downFrom) = _side(key, c, s.downLeft, s.downFrom, from, to);
        c.upper = true;
        if (to > from || s.upLeft) (s.upLeft, s.upFrom) = _side(key, c, s.upLeft, s.upFrom, from, to);
        if (before || s.downLeft || s.upLeft) {
            PoolState storage st = poolState[pool]; // `listed` has changed with every run
            bool any = st.listed != 0;
            (st.downFrom, st.upFrom, st.downLeft, st.upLeft) =
            (s.downFrom, s.upFrom, any && s.downLeft, any && s.upLeft);
        }
    }

    /// @dev One direction: first the levels this swap crossed, then what earlier swaps left over, so leftovers (however
    /// far) never keep a swap from its own levels. A level the price has come back over waits for the next crossing.
    function _side(PoolKey calldata key, Scan memory c, bool left, int24 leftFrom, int24 from, int24 to)
        internal
        returns (bool more, int24 cursor)
    {
        bool up = c.upper;
        bool crossed = up ? to > from : to < from;
        if (crossed) (more, cursor) = _walk(key, c, from, to);
        int24 end = crossed ? from : to;
        if (left && (up ? leftFrom < end : leftFrom > end)) {
            if (more) return (true, leftFrom); // both are left over
            return _walk(key, c, leftFrom, end);
        }
    }

    /// @dev Run the buckets at the levels in (to, from], from the top down, or for upper levels in (from, to], from the
    /// bottom up. Returns whether it stopped early, and where to go on.
    function _walk(PoolKey calldata key, Scan memory c, int24 from, int24 to)
        internal
        returns (bool more, int24 cursor)
    {
        int24 spacing = key.tickSpacing;
        bool upper = c.upper;
        cursor = from;
        for (uint256 w; upper ? cursor < to : cursor > to; ++w) {
            if (w == MAX_WORDS) {
                int256 far = int256(to) + (upper ? -MAX_WORDS_BEHIND : MAX_WORDS_BEHIND) * 256 * int256(spacing);
                if (upper ? cursor < far : cursor > far) cursor = int24(far);
                return (true, cursor);
            }
            (int24 level, bool hit) = _bitmap[c.pool][upper].nextInitializedTickWithinOneWord(cursor, spacing, !upper);
            if (upper ? level > to : level <= to) break;
            if (hit) {
                _runLevel(key, c, level);
                if (_head[c.pool][upper][level] != 0) {
                    return (true, upper ? level - 1 : level); // the next swap starts with this level again
                }
                w = 0; // the limit is on empty words only
            }
            cursor = upper ? level : level - 1;
        }
    }

    /// @dev Run the buckets waiting at one level, as far as the budget and the price allow.
    function _runLevel(PoolKey calldata key, Scan memory c, int24 level) internal {
        while (c.budget != 0) {
            uint256 id = _head[c.pool][c.upper][level];
            if (id == 0) return;
            uint256 gasBefore = gasleft();
            if (!c.priceOk) {
                if (gasleft() < MIN_PRICE_GAS) revert NotEnoughGas(); // or a failed check would pass for a push
                try rules.checkPrice(key) {
                    c.priceOk = true;
                } catch {
                    c.budget = 0; // pushed, or no Chainlink price: nothing runs in this swap
                    return;
                }
            }
            if (gasleft() < MIN_RUN_GAS) revert NotEnoughGas();
            _runBucket(key, id, c.upper, true, gasBefore);
            --c.budget;
        }
    }

    /// @dev Withdraw a bucket and keep the proceeds as claims, less the gas since `gasBefore` (gasleft then, in this call
    /// frame). The PoolManager must be unlocked.
    function _runBucket(PoolKey memory key, uint256 id, bool upper, bool inSwap, uint256 gasBefore) internal {
        Bucket storage b = buckets[id];
        _unlist(id, b, key.tickSpacing);
        (BalanceDelta d,) = _modify(key, id, b, -int256(uint256(b.liquidity)));
        uint256 a0 = _pos(d.amount0());
        uint256 a1 = _pos(d.amount1());
        if (a0 > 0) poolManager.mint(address(this), key.currency0.toId(), a0);
        if (a1 > 0) poolManager.mint(address(this), key.currency1.toId(), a1);
        b.ran = true;
        delete openBucket[strategyKey(b.pool, b.tickLower, b.tickUpper, b.lowerLevel, b.upperLevel)];
        (a0, a1) = _refundGas(key, id, a0, a1, gasBefore);
        b.proceeds0 = uint128(a0);
        b.proceeds1 = uint128(a1);
        emit BucketRun(id, upper, inSwap, a0, a1);
    }

    /// @dev Set the gas used aside for whoever pays it: tx.origin, the only one a contract can know (the hook sees a
    /// router). It is a payee and nothing else. Returns what is left for the LPs.
    function _refundGas(PoolKey memory key, uint256 id, uint256 a0, uint256 a1, uint256 gasBefore)
        internal
        returns (uint256, uint256)
    {
        try this.refundFor{gas: REFUND_PRICE_GAS}(key.currency0, key.currency1, a0, a1, gasBefore - gasleft()) returns (
            uint256 r0, uint256 r1
        ) {
            uint256 r = r0 + r1; // one of them is zero
            if (r != 0) {
                Currency currency = r0 != 0 ? key.currency0 : key.currency1;
                refunds[tx.origin][currency] += r;
                emit GasRefunded(id, tx.origin, currency, r);
                return (a0 - r0, a1 - r1);
            }
        } catch {}
        return (a0, a1);
    }

    /// @inheritdoc ISharedPositions
    /// @dev The smaller of the gas at the block's base fee (not the sender's price, which a builder could set at will) and
    /// MAX_REFUND_BPS, in the token there is more of. At least one unit, so a wallet's estimate (made at a base fee of
    /// zero) writes the same storage. Nothing without fresh Chainlink prices.
    function refundFor(Currency currency0, Currency currency1, uint256 amount0, uint256 amount1, uint256 gasUsed)
        external
        view
        returns (uint256 refund0, uint256 refund1)
    {
        gasUsed += gasleft(); // and what this takes
        (bool ok0, uint256 usd0) = _usd(currency0, amount0);
        (bool ok1, uint256 usd1) = _usd(currency1, amount1);
        (bool ok, uint256 ethPrice, uint8 ethDecimals) = feeds.priceOf(address(0));
        if (!ok || !ok0 || !ok1) return (0, 0);
        bool one = usd1 > usd0;
        Currency currency = one ? currency1 : currency0;
        uint256 most = ((one ? amount1 : amount0) * MAX_REFUND_BPS) / 10_000;
        (, uint256 price, uint8 feedDecimals) = feeds.priceOf(Currency.unwrap(currency));
        (,,, uint8 tokenDecimals) = feeds.feeds(Currency.unwrap(currency));
        uint256 refund = FullMath.mulDiv(
            (gasUsed - gasleft()) * block.basefee,
            ethPrice * 10 ** (uint256(feedDecimals) + tokenDecimals),
            price * 10 ** (uint256(ethDecimals) + 18)
        );
        if (refund == 0) refund = 1;
        if (refund > most) refund = most;
        return one ? (uint256(0), refund) : (refund, uint256(0));
    }

    // ---------------------------------------------------------------- unlock

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        (Op op, bytes memory args) = abi.decode(data, (Op, bytes));
        if (op == Op.Join) return _join(args);
        if (op == Op.Leave) return _leave(args);
        if (op == Op.Refund) {
            (Currency currency, address payee, uint256 amount) = abi.decode(args, (Currency, address, uint256));
            _payFromClaims(currency, payee, amount);
            return "";
        }
        if (op == Op.Claim) {
            (uint256 bucketId, address to, uint256 a0, uint256 a1) =
                abi.decode(args, (uint256, address, uint256, uint256));
            PoolKey memory key = hook.poolKeyAt(buckets[bucketId].pool);
            _payFromClaims(key.currency0, to, a0);
            _payFromClaims(key.currency1, to, a1);
            return "";
        }
        (uint256 id, PoolKey memory k, bool upper) = abi.decode(args, (uint256, PoolKey, bool));
        _runBucket(k, id, upper, false, gasleft());
        return "";
    }

    function _join(bytes memory args) internal returns (bytes memory) {
        (uint256 id, PoolKey memory key, uint128 liquidity, uint128 max0, uint128 max1, address payer, uint256 value) =
            abi.decode(args, (uint256, PoolKey, uint128, uint128, uint128, address, uint256));
        Bucket storage b = buckets[id];
        (BalanceDelta d, BalanceDelta fees) = _modify(key, id, b, int256(uint256(liquidity)));
        // fees collected here belong to the LPs who were in until now
        _collectFees(key, b, fees);
        Share storage sh = shares[id][payer];
        (uint256 owed0, uint256 owed1) = _feesOwed(b, sh.liquidity, sh.debt0, sh.debt1);
        uint128 l = sh.liquidity + liquidity;
        sh.liquidity = l;
        // debts are rounded up, so an LP never gets more than their part; what was owed already stays owed
        sh.debt0 = FullMath.mulDivRoundingUp(l, b.feePerLiq0, Q128) - owed0;
        sh.debt1 = FullMath.mulDivRoundingUp(l, b.feePerLiq1, Q128) - owed1;
        b.liquidity += liquidity;
        _list(id, b, key);

        // the tokens last: everything above is booked before any outside code runs
        uint256 pay0 = _neg(d.amount0() - fees.amount0());
        uint256 pay1 = _neg(d.amount1() - fees.amount1());
        if (pay0 > max0 || pay1 > max1) revert TooMuchIn();
        bool native = key.currency0.isAddressZero();
        if (native && pay0 > value) revert BadMsgValue();
        key.currency0.settle(poolManager, native ? address(this) : payer, pay0, false);
        key.currency1.settle(poolManager, payer, pay1, false);
        return abi.encode(pay0, pay1);
    }

    function _leave(bytes memory args) internal returns (bytes memory) {
        (uint256 id, address owner, address to) = abi.decode(args, (uint256, address, address));
        Bucket storage b = buckets[id];
        PoolKey memory key = hook.poolKeyAt(b.pool);
        Share memory sh = shares[id][owner];
        (BalanceDelta d, BalanceDelta fees) = _modify(key, id, b, -int256(uint256(sh.liquidity)));
        _collectFees(key, b, fees); // for everyone in until now, this LP included
        (uint256 owed0, uint256 owed1) = _feesOwed(b, sh.liquidity, sh.debt0, sh.debt1);
        delete shares[id][owner];
        b.liquidity -= sh.liquidity;
        if (b.liquidity == 0) {
            // the next LP starts with a clean bucket: this one's fee counter could be anything
            _unlist(id, b, key.tickSpacing);
            delete openBucket[strategyKey(b.pool, b.tickLower, b.tickUpper, b.lowerLevel, b.upperLevel)];
        } else {
            _unlistIfSmall(id, b, key);
        }
        uint256 a0 = _pos(d.amount0() - fees.amount0());
        uint256 a1 = _pos(d.amount1() - fees.amount1());
        emit Left(id, owner, sh.liquidity, a0 + owed0, a1 + owed1);

        key.currency0.take(poolManager, to, a0, false);
        key.currency1.take(poolManager, to, a1, false);
        _payFromClaims(key.currency0, to, owed0);
        _payFromClaims(key.currency1, to, owed1);
        return abi.encode(a0 + owed0, a1 + owed1);
    }

    // ---------------------------------------------------------------- lists

    /// @dev Put a bucket in its levels' lists if it is worth MIN_LIST_USD. Needs a checked price.
    function _list(uint256 id, Bucket storage b, PoolKey memory key) internal {
        if (b.listed || b.ran) return;
        (bool known, uint256 usd) = _usdValue(b, key);
        if (!known || usd < MIN_LIST_USD) return;
        b.listed = true;
        if (b.lowerLevel != NO_LOWER) _insert(id, b, false, b.lowerLevel, key.tickSpacing);
        if (b.upperLevel != NO_UPPER) _insert(id, b, true, b.upperLevel, key.tickSpacing);
        if (poolState[b.pool].listed++ == 0) hook.setShared(b.pool, true);
    }

    function _unlistIfSmall(uint256 id, Bucket storage b, PoolKey memory key) internal {
        if (!b.listed) return;
        (bool known, uint256 usd) = _usdValue(b, key);
        if (known && usd < MIN_LIST_USD) _unlist(id, b, key.tickSpacing);
    }

    /// @dev A bucket's principal at the pool's price, in whole dollars at Chainlink prices. At a pushed price it is never
    /// less than at the true one (arbitrage only ever takes value out of a position), so a push cannot unlist a bucket;
    /// `_list` checks the price, so a push cannot list one.
    function _usdValue(Bucket storage b, PoolKey memory key) internal view returns (bool known, uint256 usd) {
        (uint160 p,,,) = poolManager.getSlot0(key.toId());
        uint160 lo = TickMath.getSqrtPriceAtTick(b.tickLower);
        uint160 hi = TickMath.getSqrtPriceAtTick(b.tickUpper);
        if (p < lo) p = lo;
        if (p > hi) p = hi;
        (bool ok0, uint256 u0) = _usd(key.currency0, SqrtPriceMath.getAmount0Delta(p, hi, b.liquidity, false));
        (bool ok1, uint256 u1) = _usd(key.currency1, SqrtPriceMath.getAmount1Delta(lo, p, b.liquidity, false));
        return (ok0 && ok1, (u0 + u1) / 1e6);
    }

    /// @dev An amount in millionths of a dollar.
    function _usd(Currency currency, uint256 amount) internal view returns (bool ok, uint256 usd) {
        uint256 price;
        uint8 feedDecimals;
        // a feed that fails in any way must never stop an LP from leaving
        try feeds.priceOf(Currency.unwrap(currency)) returns (bool known, uint256 p, uint8 d) {
            (ok, price, feedDecimals) = (known, p, d);
        } catch {}
        if (!ok) return (false, 0);
        (,,, uint8 tokenDecimals) = feeds.feeds(Currency.unwrap(currency));
        usd = FullMath.mulDiv(amount, price * 1e6, 10 ** (uint256(feedDecimals) + tokenDecimals));
    }

    function _unlist(uint256 id, Bucket storage b, int24 spacing) internal {
        if (!b.listed) return;
        b.listed = false;
        if (b.lowerLevel != NO_LOWER) _remove(id, b, false, b.lowerLevel, spacing);
        if (b.upperLevel != NO_UPPER) _remove(id, b, true, b.upperLevel, spacing);
        PoolState storage s = poolState[b.pool];
        if (--s.listed == 0) {
            // nothing waits here any more: leftovers of old swaps mean nothing to buckets that come later
            (s.downLeft, s.upLeft) = (false, false);
            hook.setShared(b.pool, false);
        }
    }

    /// @dev At the end of the level's list: the bucket that came first is run first.
    function _insert(uint256 id, Bucket storage b, bool upper, int24 level, int24 spacing) internal {
        uint48 head = _head[b.pool][upper][level];
        uint48 last = uint48(id);
        if (head == 0) {
            _head[b.pool][upper][level] = uint48(id);
            _bitmap[b.pool][upper].flipTick(level, spacing);
        } else {
            last = _prev(head, upper);
            _setNext(last, upper, uint48(id));
            _setPrev(head, upper, uint48(id));
        }
        // for the first bucket, "previous" is the last one (itself here)
        if (upper) (b.upPrev, b.upNext) = (last, 0);
        else (b.lowPrev, b.lowNext) = (last, 0);
    }

    function _remove(uint256 id, Bucket storage b, bool upper, int24 level, int24 spacing) internal {
        uint48 head = _head[b.pool][upper][level];
        (uint48 prev, uint48 next) = upper ? (b.upPrev, b.upNext) : (b.lowPrev, b.lowNext);
        if (head == id) {
            _head[b.pool][upper][level] = next;
            if (next == 0) _bitmap[b.pool][upper].flipTick(level, spacing);
            else _setPrev(next, upper, prev); // the new first keeps the last
        } else {
            _setNext(prev, upper, next);
            _setPrev(next == 0 ? head : next, upper, prev);
        }
    }

    function _prev(uint48 id, bool upper) internal view returns (uint48) {
        return upper ? buckets[id].upPrev : buckets[id].lowPrev;
    }

    function _setPrev(uint48 id, bool upper, uint48 prev) internal {
        if (upper) buckets[id].upPrev = prev;
        else buckets[id].lowPrev = prev;
    }

    function _setNext(uint48 id, bool upper, uint48 next) internal {
        if (upper) buckets[id].upNext = next;
        else buckets[id].lowNext = next;
    }

    // ---------------------------------------------------------------- views

    function strategyKey(uint24 pool, int24 tickLower, int24 tickUpper, int24 lowerLevel, int24 upperLevel)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(pool, tickLower, tickUpper, lowerLevel, upperLevel));
    }

    function bucketsOf(address owner) external view returns (uint256[] memory) {
        return _bucketsOf[owner];
    }

    function bucketInfo(uint256 bucketId) external view returns (Bucket memory) {
        return buckets[bucketId];
    }

    /// @notice What `claim` would pay `owner` (zero before the bucket has run).
    function claimable(uint256 bucketId, address owner) external view returns (uint256, uint256) {
        Bucket storage b = buckets[bucketId];
        if (!b.ran) return (0, 0);
        return _claimAmounts(b, shares[bucketId][owner]);
    }

    /// @notice Whether `run` would work now.
    function canRun(uint256 bucketId) external view returns (bool) {
        Bucket storage b = buckets[bucketId];
        if (b.pool == 0 || b.ran || b.liquidity == 0) return false;
        PoolKey memory key = hook.poolKeyAt(b.pool);
        (, int24 tick,,) = poolManager.getSlot0(key.toId());
        if (tick >= b.lowerLevel && tick < b.upperLevel) return false;
        try rules.checkPrice(key) {
            return true;
        } catch {
            return false;
        }
    }

    // ---------------------------------------------------------------- helpers

    function _checkStrategy(JoinParams calldata p) internal pure {
        int24 s = p.key.tickSpacing;
        if (
            p.tickLower >= p.tickUpper || p.tickLower % s != 0 || p.tickUpper % s != 0
                || p.tickLower < TickMath.MIN_TICK || p.tickUpper > TickMath.MAX_TICK
        ) revert BadRange();
        bool low = p.lowerLevel != NO_LOWER;
        bool up = p.upperLevel != NO_UPPER;
        if (!low && !up) revert BadLevels();
        if (low && (p.lowerLevel % s != 0 || p.lowerLevel <= TickMath.MIN_TICK || p.lowerLevel > TickMath.MAX_TICK)) {
            revert BadLevels();
        }
        if (up && (p.upperLevel % s != 0 || p.upperLevel <= TickMath.MIN_TICK || p.upperLevel >= TickMath.MAX_TICK)) {
            revert BadLevels();
        }
        if (p.lowerLevel >= p.upperLevel) revert BadLevels();
    }

    function _modify(PoolKey memory key, uint256 id, Bucket storage b, int256 delta)
        internal
        returns (BalanceDelta, BalanceDelta)
    {
        return poolManager.modifyLiquidity(
            key,
            ModifyLiquidityParams({
                tickLower: b.tickLower, tickUpper: b.tickUpper, liquidityDelta: delta, salt: bytes32(id)
            }),
            ""
        );
    }

    /// @dev Keep fees collected at a join or leave as claims, owed to the liquidity that earned them.
    function _collectFees(PoolKey memory key, Bucket storage b, BalanceDelta fees) internal {
        uint256 f0 = _pos(fees.amount0());
        uint256 f1 = _pos(fees.amount1());
        uint128 holders = b.liquidity; // a position without holders has no fees
        if (f0 > 0) {
            poolManager.mint(address(this), key.currency0.toId(), f0);
            if (holders > 0) b.feePerLiq0 += FullMath.mulDiv(f0, Q128, holders);
        }
        if (f1 > 0) {
            poolManager.mint(address(this), key.currency1.toId(), f1);
            if (holders > 0) b.feePerLiq1 += FullMath.mulDiv(f1, Q128, holders);
        }
    }

    function _feesOwed(Bucket storage b, uint128 liquidity, uint256 debt0, uint256 debt1)
        internal
        view
        returns (uint256 owed0, uint256 owed1)
    {
        if (liquidity == 0) return (0, 0);
        owed0 = _sub(FullMath.mulDiv(liquidity, b.feePerLiq0, Q128), debt0);
        owed1 = _sub(FullMath.mulDiv(liquidity, b.feePerLiq1, Q128), debt1);
    }

    function _claimAmounts(Bucket storage b, Share memory sh) internal view returns (uint256 amount0, uint256 amount1) {
        if (sh.liquidity == 0) return (0, 0);
        (uint256 owed0, uint256 owed1) = _feesOwed(b, sh.liquidity, sh.debt0, sh.debt1);
        amount0 = FullMath.mulDiv(b.proceeds0, sh.liquidity, b.liquidity) + owed0;
        amount1 = FullMath.mulDiv(b.proceeds1, sh.liquidity, b.liquidity) + owed1;
    }

    /// @dev Burn this contract's claims and send the tokens.
    function _payFromClaims(Currency currency, address to, uint256 amount) internal {
        if (amount == 0) return;
        poolManager.burn(address(this), currency.toId(), amount);
        currency.take(poolManager, to, amount, false);
    }

    function _sub(uint256 a, uint256 b) internal pure returns (uint256) {
        return a > b ? a - b : 0;
    }

    function _pos(int128 x) internal pure returns (uint256) {
        return x > 0 ? uint256(uint128(x)) : 0;
    }

    function _neg(int128 x) internal pure returns (uint256) {
        return x < 0 ? uint256(uint128(-x)) : 0;
    }
}
