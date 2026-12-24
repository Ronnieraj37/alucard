// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FHE, ebool, euint32, externalEuint32} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IRuleBook} from "../interfaces/IRuleBook.sol";
import {IPrices} from "../interfaces/IPrices.sol";
import {ReentrancyLock} from "../base/ReentrancyLock.sol";
import {Steps} from "../libraries/Steps.sol";
import {Keepers} from "./Keepers.sol";
import {SealedLevels} from "./SealedLevels.sol";

/// @title HiddenOrders: limit and stop orders whose prices and sizes nobody can read (testnet work, not audited)
/// @notice A limit order made of liquidity sits in the pool at its exact tick, where everyone sees its price and size. This
/// one waits outside the pool: a deposit, and four hidden steps, each a price and a share of the deposit. Steps that are not
/// used have a share of 0, and together they may be less than all of it, so the deposit is only the most it can trade.
///
/// Anyone may ask about the market's price of now. The answer is one number: how much of the deposit should have traded by
/// this price, 0 before the first step. Whatever is not traded yet is then filled with one swap, by anyone.
///
/// A limit order (sell on a rise, buy on a fall) never trades at a worse price than its step, before the pool's fee: the
/// swap stops at the price that was asked about, which every counted step had reached. A swap moves the pool's price, so
/// the question is about a price a little behind the market: whoever asks says how much room it needs in this pool, at most
/// the owner's slippage. So it fills once the market is that far past its step, a large one later than a small one. A stop
/// order (sell on a fall, buy on a rise) cannot promise its price; it stays within the owner's slippage of Chainlink, or
/// waits. Both do that.
///
/// Hidden: the prices, the sizes, how many steps there are, and how much of the deposit is meant to trade at all. Public:
/// who, which pool, which token, the deposit, and whether it waits for a rise or a fall. Every answer tells something too
/// (see Keepers for who gets it): the next step lies past the last price that added nothing. A fill shows its own size. Once
/// the market is past a step, asking with different room can find its price: by then it is about to fill.
/// It fills after the answer is decrypted (seconds), not in the swap that crosses the price, and pays the pool's fee.
contract HiddenOrders is IUnlockCallback, ReentrancyLock, ZamaBscConfig {
    using SafeERC20 for IERC20;

    error NotOwner();
    error NoOrder();
    error Expired();
    error BadOrder();
    error NoPrice();
    error NotMet();
    error BadRoom();
    error NotAsked();
    error NotPaid();
    error WrongCaller();

    event Placed(uint256 indexed id, address indexed owner, uint24 pool, bool zeroForOne, bool rising, uint256 amount);
    event Asked(uint256 indexed id, uint32 at, bytes32 handle);
    event Answered(uint256 indexed id, uint32 at, uint32 parts);
    event Filled(uint256 indexed id, address indexed owner, uint256 sold, uint256 got, address payTo, uint256 tip);
    event Cancelled(uint256 indexed id, uint256 returned);
    event Shown(uint256 indexed id, uint32 at);
    event Shared(uint256 indexed id, address indexed with);

    enum Status {
        Open,
        Filled,
        Cancelled
    }

    struct Order {
        address owner;
        uint24 pool; // the RuleBook's table
        bool zeroForOne; // sells token0
        bool rising; // a step is due once the price of token0 is at or above it (false: at or below)
        uint8 slippage; // steps of 10 ticks, as in the Autopilot
        uint128 amount; // the deposit, with the tip
        uint128 tip; // to whoever fills it, in the token sold: of each fill its share
        uint32 expiry; // not filled after this (0 = none); the owner can take the money back any time
        Status status;
        uint32 filled; // of PARTS
        uint256 got; // what the owner received for it so far
    }

    struct Ladder {
        euint32[4] prices; // ticks plus TICK_BASE
        euint32[4] shares; // of PARTS
        uint32 dueAt; // the best answer, for whoever looks: at this price ...
        uint32 due; // ... this much of PARTS should have traded (0 = none)
        uint32 noneAt; // at this price, and all before it, no more than what is filled
    }

    /// @notice All of a deposit
    uint32 public constant PARTS = 1_000_000;
    uint256 public constant STEPS = 4;
    /// @dev Added to a tick so it is never 0 or negative. Levels are encrypted in this form.
    int24 public constant TICK_BASE = 887_273;

    IRuleBook public immutable book;
    IPrices public immutable prices;
    IPoolManager public immutable poolManager;
    IPositionManager public immutable posm;
    Keepers public immutable keepers;

    uint256 public count;
    mapping(address owner => uint256[]) internal _of;
    mapping(uint256 id => Order) public orders;
    mapping(uint256 id => Ladder) internal _steps;
    /// @notice Proven answers, plus 1 (0 = none). Each can be acted on by itself, so nobody can push out one that is of use.
    mapping(uint256 id => mapping(uint32 at => uint32)) public proven;
    mapping(uint256 id => mapping(uint32 at => bytes32 handle)) public asked;

    constructor(IRuleBook book_, IPositionManager posm_, Keepers keepers_) {
        keepers = keepers_;
        (book, prices, posm, poolManager) = (book_, book_.prices(), posm_, posm_.poolManager());
    }

    /// @dev BNB only arrives from the pool, during a fill.
    receive() external payable {
        if (msg.sender != address(poolManager)) revert WrongCaller();
    }

    // ---------------------------------------------------------------- the owner

    /// @param steps four prices (ticks plus TICK_BASE), then four shares of the deposit (of PARTS). A step not in use: share 0
    function place(
        PoolKey calldata key,
        bool zeroForOne,
        bool rising,
        uint8 slippage,
        uint128 amount,
        uint128 tip,
        uint32 expiry,
        externalEuint32[8] calldata steps,
        bytes calldata inputProof
    ) external payable lock returns (uint256 id) {
        if (tip >= amount || slippage == 0 || slippage > 100 || (expiry != 0 && expiry <= block.timestamp)) revert BadOrder();
        uint24 pool = book.registerPool(key);
        Currency c = zeroForOne ? key.currency0 : key.currency1;
        if (c.isAddressZero()) {
            if (msg.value != amount) revert BadOrder();
        } else {
            if (msg.value != 0) revert BadOrder();
            uint256 before = c.balanceOfSelf();
            IERC20(Currency.unwrap(c)).safeTransferFrom(msg.sender, address(this), amount);
            if (c.balanceOfSelf() - before != amount) revert BadOrder();
        }
        id = ++count;
        orders[id] = Order(msg.sender, pool, zeroForOne, rising, slippage, amount, tip, expiry, Status.Open, 0, 0);
        _of[msg.sender].push(id);
        for (uint256 i; i < 2 * STEPS; ++i) {
            euint32 x = FHE.fromExternal(steps[i], inputProof);
            FHE.allowThis(x);
            FHE.allow(x, msg.sender);
            if (i < STEPS) _steps[id].prices[i] = x;
            else _steps[id].shares[i - STEPS] = x;
        }
        emit Placed(id, msg.sender, pool, zeroForOne, rising, amount);
    }

    /// @notice Let one more address read an order's hidden steps. Its owner only; for good.
    function share(uint256 id, address with) external {
        if (msg.sender != orders[id].owner) revert NotOwner();
        euint32[8] memory all = stepsOf(id);
        for (uint256 i; i < all.length; ++i) {
            FHE.allow(all[i], with);
        }
        emit Shared(id, with);
    }

    /// @notice Take back what has not traded, any time.
    function cancel(uint256 id, address to) external lock {
        Order memory o = orders[id];
        if (msg.sender != o.owner) revert NotOwner();
        if (o.status != Status.Open) revert NoOrder();
        if (to == address(0) || to == address(this)) revert NotPaid();
        orders[id].status = Status.Cancelled;
        PoolKey memory key = book.poolKeyAt(o.pool);
        uint256 rest = o.amount - _upTo(o, o.filled);
        _pay(o.zeroForOne ? key.currency0 : key.currency1, to, rest);
        emit Cancelled(id, rest);
    }

    // ---------------------------------------------------------------- anyone

    /// @notice Ask how much of the deposit should have traded by the market's price of now. Asked before at this price: the
    /// same question again, so that one who asks and leaves holds nobody up.
    /// @param room for a limit order: how many ticks past a step the market must be, for the swap to end no worse than the
    /// step. At most the owner's slippage; 0 for a stop order.
    function ask(uint256 id, uint24 room) external returns (uint32 at, bytes32 handle) {
        Order memory o = _order(id);
        address reader = keepers.readerFor(o.owner, msg.sender);
        if (room > (o.rising == o.zeroForOne ? uint24(o.slippage) * 10 : 0)) revert BadRoom();
        at = _now(o.pool);
        at = o.rising ? at - room : at + room;
        Ladder storage s = _steps[id];
        handle = asked[id][at];
        if (handle == 0) {
            if (s.noneAt != 0 && _reached(s.noneAt, at, o.rising)) revert SealedLevels.AnswerKnown();
            asked[id][at] = handle = _count(s, at, o.rising);
        }
        _show(handle, reader);
        emit Asked(id, at, handle);
    }

    /// @notice Make an answer public that only its asker can read, so that it can be proven. Whoever may ask, may.
    function show(uint256 id, uint32 at) external {
        keepers.readerFor(_order(id).owner, msg.sender);
        bytes32 handle = asked[id][at];
        if (handle == 0) revert NotAsked();
        _show(handle, address(0));
        emit Shown(id, at);
    }

    /// @notice Bring the signed answer back. Harmless to send twice.
    /// @param parts how much of PARTS should have traded at `at`
    function prove(uint256 id, uint32 at, uint32 parts, bytes calldata proof) public {
        Order memory o = _order(id);
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = asked[id][at];
        if (handles[0] == 0) revert NotAsked();
        FHE.checkSignatures(handles, abi.encode(parts), proof);
        Ladder storage s = _steps[id];
        if (parts <= o.filled) {
            if (s.noneAt == 0 || _reached(at, s.noneAt, o.rising)) s.noneAt = at;
        } else {
            // one of use at the market's price comes before one that is not; then more, or as much at an easier price
            uint32 market = _now(o.pool);
            bool now_ = _reached(market, at, o.rising);
            bool old = s.due > o.filled && _reached(market, s.dueAt, o.rising);
            if (now_ == old ? parts > s.due || (parts == s.due && _reached(s.dueAt, at, o.rising)) : now_) {
                (s.dueAt, s.due) = (at, parts);
            }
        }
        proven[id][at] = parts + 1;
        emit Answered(id, at, parts);
    }

    /// @notice Trade what the best answer says is due.
    /// @param payTo who gets the tip
    function fill(uint256 id, address payTo) external returns (uint256) {
        return fillAt(id, _steps[id].dueAt, payTo);
    }

    /// @notice Trade what is due by a proven answer. One about a price further behind the market has more room to trade.
    function fillAt(uint256 id, uint32 at, address payTo) public lock returns (uint256 got) {
        Order memory o = _order(id);
        if (payTo == address(0) || payTo == address(this)) revert NotPaid();
        uint32 due = proven[id][at];
        // the price may have turned since the answer
        if (due <= o.filled + 1 || !_reached(_now(o.pool), at, o.rising)) revert NotMet();
        --due;
        uint256 part = _upTo(o, due) - _upTo(o, o.filled);
        // as a difference of totals: in however many fills, the tip adds up to the same
        uint256 tip = uint256(o.tip) * due / PARTS - uint256(o.tip) * o.filled / PARTS;
        if (part == tip) revert NotMet(); // a share too small to trade
        orders[id].filled = due;
        if (due == PARTS) orders[id].status = Status.Filled;
        Ladder storage s = _steps[id];
        if (s.due <= due) (s.dueAt, s.due) = (0, 0);
        if (s.noneAt == 0 || _reached(at, s.noneAt, o.rising)) s.noneAt = at;

        PoolKey memory key = book.poolKeyAt(o.pool);
        got = abi.decode(poolManager.unlock(abi.encode(key, o, part - tip, at)), (uint256));
        orders[id].got += got;
        (Currency sold, Currency bought) =
            o.zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        _pay(bought, o.owner, got);
        _pay(sold, payTo, tip);
        emit Filled(id, o.owner, part - tip, got, payTo, tip);
    }

    /// @notice An answer, and the trade it is for, in one transaction.
    function proveAndFill(uint256 id, uint32 at, uint32 parts, bytes calldata proof, address payTo)
        external
        returns (uint256)
    {
        prove(id, at, parts, proof);
        return fillAt(id, at, payTo);
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager) || !_locked) revert WrongCaller();
        (PoolKey memory key, Order memory o, uint256 sell, uint32 at) =
            abi.decode(data, (PoolKey, Order, uint256, uint32));
        book.checkPrice(key); // a pool pushed away from Chainlink fills nothing
        uint160 limit = book.swapLimit(key, o.zeroForOne, o.slippage);
        if (o.rising == o.zeroForOne) {
            uint160 proven = TickMath.getSqrtPriceAtTick(int24(uint24(at)) - TICK_BASE);
            if (o.zeroForOne ? proven > limit : proven < limit) limit = proven;
        }
        // all of it up to that price, or nothing
        return abi.encode(
            Steps.sell(Steps.Tools(poolManager, posm, book), key, o.zeroForOne, sell, limit, o.slippage)
        );
    }

    // ---------------------------------------------------------------- views

    /// @notice Every order an address placed, filled and cancelled ones too.
    function ordersOf(address owner) external view returns (uint256[] memory) {
        return _of[owner];
    }

    /// @notice The handles of an order's steps (prices, then shares): only its owner, and whom they shared them with, can
    /// decrypt them.
    function stepsOf(uint256 id) public view returns (euint32[8] memory all) {
        for (uint256 i; i < STEPS; ++i) {
            (all[i], all[i + STEPS]) = (_steps[id].prices[i], _steps[id].shares[i]);
        }
    }

    /// @notice How much (of PARTS) is known to be due now, what is known of the order, and the market it is compared with (0
    /// without a price, or when the order is over).
    function stateOf(uint256 id) external view returns (uint32 due, uint32 dueAt, uint32 noneAt, uint32 market) {
        Order memory o = orders[id];
        Ladder storage s = _steps[id];
        (dueAt, noneAt) = (s.dueAt, s.noneAt);
        if (o.owner == address(0) || o.status != Status.Open || (o.expiry != 0 && block.timestamp > o.expiry)) {
            return (0, dueAt, noneAt, 0);
        }
        PoolKey memory key = book.poolKeyAt(o.pool);
        (bool ok, int24 tick) = prices.pairTick(Currency.unwrap(key.currency0), Currency.unwrap(key.currency1));
        if (!ok) return (0, dueAt, noneAt, 0);
        market = uint32(uint24(tick + TICK_BASE));
        if (s.due > o.filled && _reached(market, dueAt, o.rising)) due = s.due - o.filled;
    }

    // ---------------------------------------------------------------- inside

    /// @dev Of every step reached at `at` its share, together at most all of the deposit.
    function _count(Ladder storage s, uint32 at, bool rising) internal returns (bytes32) {
        euint32[4] memory r;
        for (uint256 i; i < STEPS; ++i) {
            ebool reached = rising ? FHE.le(s.prices[i], at) : FHE.ge(s.prices[i], at);
            // cut to PARTS first, so that the sum cannot run over
            r[i] = FHE.select(reached, FHE.min(s.shares[i], PARTS), FHE.asEuint32(0));
        }
        euint32 sum = FHE.min(FHE.add(FHE.add(r[0], r[1]), FHE.add(r[2], r[3])), PARTS);
        FHE.allowThis(sum);
        return euint32.unwrap(sum);
    }

    function _show(bytes32 handle, address reader) internal {
        if (reader == address(0)) FHE.makePubliclyDecryptable(euint32.wrap(handle));
        else FHE.allow(euint32.wrap(handle), reader);
    }

    /// @dev Whether `price` is at `level` or past it.
    function _reached(uint32 price, uint32 level, bool rising) internal pure returns (bool) {
        return rising ? price >= level : price <= level;
    }

    /// @dev The first `parts` of the deposit, in units of the token.
    function _upTo(Order memory o, uint32 parts) internal pure returns (uint256) {
        return uint256(o.amount) * parts / PARTS;
    }

    function _order(uint256 id) internal view returns (Order memory o) {
        o = orders[id];
        if (o.owner == address(0) || o.status != Status.Open) revert NoOrder();
        if (o.expiry != 0 && block.timestamp > o.expiry) revert Expired();
    }

    /// @dev Chainlink's price of the pair, as a tick plus TICK_BASE.
    function _now(uint24 pool) internal view returns (uint32) {
        PoolKey memory key = book.poolKeyAt(pool);
        (bool ok, int24 tick) = prices.pairTick(Currency.unwrap(key.currency0), Currency.unwrap(key.currency1));
        if (!ok) revert NoPrice();
        return uint32(uint24(tick + TICK_BASE));
    }

    function _pay(Currency c, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (c.isAddressZero()) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert NotPaid();
        } else {
            IERC20(Currency.unwrap(c)).safeTransfer(to, amount);
        }
    }
}
