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

/// @title HiddenOrders: a stop-loss and take-profits in one order that nobody can read (testnet work, not audited)
/// @notice A limit order made of liquidity sits in the pool at its exact tick, where everyone sees its price and size. This
/// one waits outside the pool: a deposit, and four hidden steps. Each step has a price, a share of the deposit, and a side:
/// it is due on a rise to its price, or on a fall to it. The side is part of the encrypted price, so nobody can tell a stop
/// from a take-profit, nor whether an order has both. A ninth number, `most`, says how much may trade in all: with a stop
/// for everything and a take-profit for everything, whichever comes first leaves nothing for the other. Steps that are not
/// used have a share of 0, and `most` may be less than the deposit, which is only the most an order can trade.
///
/// Anyone may ask about one side at the market's price of now. The answer is one number: how much of the deposit should
/// trade now, 0 for nothing. It is then traded with one swap, by anyone. Both sides are always asked, so asking tells nothing.
///
/// Selling on a rise, or buying on a fall, never trades at a worse price than the step, before the pool's fee: the swap
/// stops at the price that was asked about, which every counted step had reached. A swap moves the pool's price, so the
/// question is about a price a little behind the market: whoever asks says how much room it needs in this pool, at most the
/// owner's slippage. So it trades once the market is that far past its step, a large one later than a small one. A stop
/// cannot promise its price; it stays within the owner's slippage of Chainlink, or waits. Both do that.
///
/// Hidden: the prices, the sizes, which steps are stops, how many there are, and how much of the deposit is meant to trade.
/// Public: who, which pool, which token, and the deposit. Every answer tells something too (see Keepers for who gets it):
/// the next step lies past the last price that added nothing. A trade shows its own size and which side it was. Once the
/// market is past a step, asking with different room can find its price: by then it is about to trade.
/// It trades after the answer is decrypted (seconds), not in the swap that crosses the price, and pays the pool's fee.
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

    event Placed(uint256 indexed id, address indexed owner, uint24 pool, bool zeroForOne, uint256 amount);
    event Asked(uint256 indexed id, bool indexed rise, uint32 at, bytes32 handle);
    event Answered(uint256 indexed id, bool indexed rise, uint32 at, uint32 parts);
    event Filled(uint256 indexed id, address indexed owner, bool rise, uint256 sold, uint256 got, address payTo, uint256 tip);
    event Cancelled(uint256 indexed id, uint256 returned);
    event Shown(uint256 indexed id, bool indexed rise, uint32 at);

    enum Status {
        Open,
        Filled,
        Cancelled
    }

    struct Order {
        address owner;
        uint24 pool; // the RuleBook's table
        bool zeroForOne; // sells token0
        uint8 slippage; // steps of 10 ticks, as in the Autopilot
        uint128 amount; // the deposit, with the tip
        uint128 tip; // to whoever fills it, in the token sold: of each fill its share
        uint32 expiry; // not filled after this (0 = none); the owner can take the money back any time
        Status status;
        uint32 filled; // of PARTS, in all
        uint16 fills; // an answer is about what is left after so many
        uint256 got; // what the owner received for it so far
    }

    /// @dev What is known of one side of an order.
    struct Known {
        uint32 filled; // of PARTS, by this side
        uint32 dueAt; // the best answer, for whoever looks: at this price ...
        uint32 due; // ... this much more of PARTS should trade (0 = none)
        uint32 noneAt; // at this price, and all before it, nothing more
    }

    struct Hidden {
        euint32[4] prices; // ticks plus TICK_BASE; plus FALL for a step that is due on a fall
        euint32[4] shares; // of PARTS
        euint32 most; // of PARTS, over both sides
    }

    /// @notice All of a deposit
    uint32 public constant PARTS = 1_000_000;
    uint256 public constant STEPS = 4;
    /// @dev Added to a tick so it is never 0 or negative. Levels are encrypted in this form.
    int24 public constant TICK_BASE = 887_273;
    /// @notice Added to the price of a step that is due on a fall. Compared with prices of the other kind it is never due.
    uint32 public constant FALL = 1 << 31;

    IRuleBook public immutable book;
    IPrices public immutable prices;
    IPoolManager public immutable poolManager;
    IPositionManager public immutable posm;
    Keepers public immutable keepers;

    uint256 public count;
    mapping(address owner => uint256[]) internal _of;
    mapping(uint256 id => Order) public orders;
    mapping(uint256 id => Hidden) internal _hidden;
    mapping(uint256 id => mapping(bool rise => Known)) public known;
    /// @notice Proven answers, plus 1 (0 = none), by question. Each can be acted on by itself, so nobody can push out one that
    /// is of use.
    mapping(bytes32 question => uint32) public proven;
    mapping(bytes32 question => bytes32 handle) public asked;

    constructor(IRuleBook book_, IPositionManager posm_, Keepers keepers_) {
        keepers = keepers_;
        (book, prices, posm, poolManager) = (book_, book_.prices(), posm_, posm_.poolManager());
    }

    /// @dev BNB only arrives from the pool, during a fill.
    receive() external payable {
        if (msg.sender != address(poolManager)) revert WrongCaller();
    }

    // ---------------------------------------------------------------- the owner

    /// @param steps four prices (ticks plus TICK_BASE, and plus FALL where due on a fall), four shares of the deposit (of
    /// PARTS; 0 = not in use), and the most that may trade in all
    function place(
        PoolKey calldata key,
        bool zeroForOne,
        uint8 slippage,
        uint128 amount,
        uint128 tip,
        uint32 expiry,
        externalEuint32[9] calldata steps,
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
        orders[id] = Order(msg.sender, pool, zeroForOne, slippage, amount, tip, expiry, Status.Open, 0, 0, 0);
        _of[msg.sender].push(id);
        Hidden storage h = _hidden[id];
        for (uint256 i; i < 9; ++i) {
            euint32 x = FHE.fromExternal(steps[i], inputProof);
            FHE.allowThis(x);
            FHE.allow(x, msg.sender);
            if (i < STEPS) h.prices[i] = x;
            else if (i < 2 * STEPS) h.shares[i - STEPS] = x;
            else h.most = x;
        }
        emit Placed(id, msg.sender, pool, zeroForOne, amount);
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

    /// @notice Ask how much more of the deposit should trade by the market's price of now. Asked before at this price: the
    /// same question again, so that one who asks and leaves holds nobody up.
    /// @param rise about the steps that are due on a rise, or those on a fall
    /// @param room where a step promises its price (sold on a rise, bought on a fall): how many ticks past it the market must
    /// be, for the swap to end no worse than the step. At most the owner's slippage; 0 on the other side.
    function ask(uint256 id, bool rise, uint24 room) external returns (uint32 at, bytes32 handle) {
        Order memory o = _order(id);
        address reader = keepers.readerFor(o.owner, msg.sender);
        if (room > (rise == o.zeroForOne ? uint24(o.slippage) * 10 : 0)) revert BadRoom();
        at = _now(o.pool);
        at = rise ? at - room : at + room;
        Known memory k = known[id][rise];
        bytes32 q = _question(id, o.fills, rise, at);
        handle = asked[q];
        if (handle == 0) {
            if (k.noneAt != 0 && _reached(k.noneAt, at, rise)) revert SealedLevels.AnswerKnown();
            asked[q] = handle = _count(_hidden[id], at, rise, k.filled, o.filled);
        }
        _show(handle, reader);
        emit Asked(id, rise, at, handle);
    }

    /// @notice Make an answer public that only its asker can read, so that it can be proven. Whoever may ask, may.
    function show(uint256 id, bool rise, uint32 at) external {
        Order memory o = _order(id);
        keepers.readerFor(o.owner, msg.sender);
        bytes32 handle = asked[_question(id, o.fills, rise, at)];
        if (handle == 0) revert NotAsked();
        _show(handle, address(0));
        emit Shown(id, rise, at);
    }

    /// @notice Bring the signed answer back. Harmless to send twice.
    /// @param parts how much more of PARTS should trade at `at`
    function prove(uint256 id, bool rise, uint32 at, uint32 parts, bytes calldata proof) public {
        Order memory o = _order(id);
        bytes32 q = _question(id, o.fills, rise, at);
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = asked[q];
        if (handles[0] == 0) revert NotAsked();
        FHE.checkSignatures(handles, abi.encode(parts), proof);
        Known storage k = known[id][rise];
        if (parts == 0) {
            if (k.noneAt == 0 || _reached(at, k.noneAt, rise)) k.noneAt = at;
        } else {
            // one of use at the market's price comes before one that is not; then more, or as much at an easier price
            uint32 market = _now(o.pool);
            bool now_ = _reached(market, at, rise);
            bool old = k.due != 0 && _reached(market, k.dueAt, rise);
            if (now_ == old ? parts > k.due || (parts == k.due && _reached(k.dueAt, at, rise)) : now_) {
                (k.dueAt, k.due) = (at, parts);
            }
        }
        proven[q] = parts + 1;
        emit Answered(id, rise, at, parts);
    }

    /// @notice Trade what the best answer about a side says is due.
    /// @param payTo who gets the tip
    function fill(uint256 id, bool rise, address payTo) external returns (uint256) {
        return fillAt(id, rise, known[id][rise].dueAt, payTo);
    }

    /// @notice Trade what is due by a proven answer. One about a price further behind the market has more room to trade.
    function fillAt(uint256 id, bool rise, uint32 at, address payTo) public lock returns (uint256 got) {
        Order memory o = _order(id);
        if (payTo == address(0) || payTo == address(this)) revert NotPaid();
        uint32 due = proven[_question(id, o.fills, rise, at)];
        // the price may have turned since the answer
        if (due < 2 || !_reached(_now(o.pool), at, rise)) revert NotMet();
        --due;
        uint32 to = o.filled + due;
        uint256 part = _upTo(o, to) - _upTo(o, o.filled);
        // as a difference of totals: in however many fills, the tip adds up to the same
        uint256 tip = uint256(o.tip) * to / PARTS - uint256(o.tip) * o.filled / PARTS;
        if (part <= tip) revert NotMet(); // a share too small to trade
        (orders[id].filled, orders[id].fills) = (to, o.fills + 1);
        if (to == PARTS) orders[id].status = Status.Filled;
        // less is left: what was due on either side has to be asked again. A price that added nothing still adds nothing
        Known storage k = known[id][rise];
        k.filled += due;
        (k.dueAt, k.due) = (0, 0);
        if (k.noneAt == 0 || _reached(at, k.noneAt, rise)) k.noneAt = at;
        (known[id][!rise].dueAt, known[id][!rise].due) = (0, 0);

        PoolKey memory key = book.poolKeyAt(o.pool);
        got = abi.decode(poolManager.unlock(abi.encode(key, o, rise, part - tip, at)), (uint256));
        orders[id].got += got;
        (Currency sold, Currency bought) =
            o.zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        _pay(bought, o.owner, got);
        _pay(sold, payTo, tip);
        emit Filled(id, o.owner, rise, part - tip, got, payTo, tip);
    }

    /// @notice An answer, and the trade it is for, in one transaction.
    function proveAndFill(uint256 id, bool rise, uint32 at, uint32 parts, bytes calldata proof, address payTo)
        external
        returns (uint256)
    {
        prove(id, rise, at, parts, proof);
        return fillAt(id, rise, at, payTo);
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager) || !_locked) revert WrongCaller();
        (PoolKey memory key, Order memory o, bool rise, uint256 sell, uint32 at) =
            abi.decode(data, (PoolKey, Order, bool, uint256, uint32));
        book.checkPrice(key); // a pool pushed away from Chainlink fills nothing
        uint160 limit = book.swapLimit(key, o.zeroForOne, o.slippage);
        if (rise == o.zeroForOne) {
            uint160 reached = TickMath.getSqrtPriceAtTick(int24(uint24(at)) - TICK_BASE);
            if (o.zeroForOne ? reached > limit : reached < limit) limit = reached;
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

    /// @notice The handles of an order's hidden numbers, as `place` takes them. Only its owner can decrypt them, and
    /// for a time whom they allow to at Zama's access list (`delegateForUserDecryption`).
    function stepsOf(uint256 id) public view returns (euint32[9] memory all) {
        Hidden storage h = _hidden[id];
        for (uint256 i; i < STEPS; ++i) {
            (all[i], all[i + STEPS]) = (h.prices[i], h.shares[i]);
        }
        all[8] = h.most;
    }

    /// @notice How much (of PARTS) is known to be due now, what is known of a side, and the market it is compared with (0
    /// without a price, or when the order is over).
    function stateOf(uint256 id, bool rise) external view returns (uint32 due, Known memory k, uint32 market) {
        Order memory o = orders[id];
        k = known[id][rise];
        if (o.owner == address(0) || o.status != Status.Open || (o.expiry != 0 && block.timestamp > o.expiry)) {
            return (0, k, 0);
        }
        PoolKey memory key = book.poolKeyAt(o.pool);
        (bool ok, int24 tick) = prices.pairTick(Currency.unwrap(key.currency0), Currency.unwrap(key.currency1));
        if (!ok) return (0, k, 0);
        market = uint32(uint24(tick + TICK_BASE));
        if (k.due != 0 && _reached(market, k.dueAt, rise)) due = k.due;
    }

    // ---------------------------------------------------------------- inside

    /// @dev What should trade now: the shares of all steps of this side reached at `at`, less what this side traded before,
    /// and at most what `most` leaves. All of it on encrypted numbers but the public counts.
    function _count(Hidden storage h, uint32 at, bool rise, uint32 bySide, uint32 inAll) internal returns (bytes32) {
        euint32[4] memory r;
        euint32 none = FHE.asEuint32(0);
        for (uint256 i; i < STEPS; ++i) {
            // a price of the other side is above every rise, and under every fall
            ebool reached = rise ? FHE.le(h.prices[i], at) : FHE.ge(h.prices[i], at | FALL);
            // cut to PARTS first, so that the sum cannot run over
            r[i] = FHE.select(reached, FHE.min(h.shares[i], PARTS), none);
        }
        euint32 sum = FHE.add(FHE.add(r[0], r[1]), FHE.add(r[2], r[3]));
        euint32 more = FHE.sub(FHE.max(sum, bySide), bySide);
        euint32 left = FHE.sub(FHE.max(FHE.min(h.most, PARTS), inAll), inAll);
        euint32 due = FHE.min(more, left);
        FHE.allowThis(due);
        return euint32.unwrap(due);
    }

    function _show(bytes32 handle, address reader) internal {
        if (reader == address(0)) FHE.makePubliclyDecryptable(euint32.wrap(handle));
        else FHE.allow(euint32.wrap(handle), reader);
    }

    /// @dev Whether `price` is at `level` or past it.
    function _reached(uint32 price, uint32 level, bool rising) internal pure returns (bool) {
        return rising ? price >= level : price <= level;
    }

    /// @dev An answer is about one side, one price, and what was left when it was asked.
    function _question(uint256 id, uint16 fills, bool rise, uint32 at) internal pure returns (bytes32) {
        return keccak256(abi.encode(id, fills, rise, at));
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
