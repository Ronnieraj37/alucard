// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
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

/// @title HiddenOrders: limit orders whose price nobody can read (testnet work, not audited)
/// @notice A limit order made of liquidity sits in the pool at its exact tick, where everyone sees its price and size. This
/// one waits outside the pool. Its price is an encrypted tick; anyone may ask whether the market is there yet, and only the
/// yes/no is published. Once it is, anyone fills the order with one swap.
///
/// A limit order (sell on a rise, buy on a fall) never trades at a worse price than its level, before the pool's fee: the
/// swap stops at the price that was proven to be at the level or past it. A swap moves the pool's price, so the question is
/// asked about a price a little behind the market: whoever asks says how much room this order needs in this pool, at most
/// the owner's slippage. An order therefore fills once the market is that far past its level, a large one later than a
/// small one. A stop order (sell on a fall, buy on a rise) cannot promise its level; it stays within the owner's slippage
/// of Chainlink, or waits. Both do that.
///
/// Hidden: the price, until the market is there. Public: who, which pool, which token, how much, and whether it waits for a
/// rise or a fall. Every answer also tells something: the level lies past the last no, and once there is a yes, between
/// the two (when they are one tick apart, that is the level). Once the market is past the level, asking with different room
/// can find the level exactly: by then it is an order at the market, about to fill.
/// It fills after the answer is decrypted (seconds), not in the swap that crosses the price, and pays the pool's fee.
contract HiddenOrders is IUnlockCallback, ReentrancyLock, ZamaBscConfig {
    using SealedLevels for SealedLevels.Level;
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
    event Asked(uint256 indexed id, uint64 at, bytes32 handle);
    event Answered(uint256 indexed id, uint64 at, bool yes);
    event Filled(uint256 indexed id, address indexed owner, uint256 sold, uint256 got, address payTo, uint256 tip);
    event Cancelled(uint256 indexed id);
    event Shown(uint256 indexed id, uint64 at);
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
        bool rising; // due once the price of token0 is at or above the level (false: at or below)
        uint8 slippage; // steps of 10 ticks, as in the Autopilot
        uint128 amount; // with the tip
        uint128 tip; // to whoever fills it, in the token sold
        uint32 expiry; // not filled after this (0 = none); the owner can take the money back any time
        Status status;
        uint128 got; // what the owner received for it
    }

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
    mapping(uint256 id => SealedLevels.Level) internal _levels;
    mapping(uint256 id => mapping(uint64 at => bytes32 handle)) public asked;

    constructor(IRuleBook book_, IPositionManager posm_, Keepers keepers_) {
        keepers = keepers_;
        (book, prices, posm, poolManager) = (book_, book_.prices(), posm_, posm_.poolManager());
    }

    /// @dev BNB only arrives from the pool, during a fill.
    receive() external payable {
        if (msg.sender != address(poolManager)) revert WrongCaller();
    }

    // ---------------------------------------------------------------- the owner

    /// @param level the encrypted tick plus TICK_BASE
    function place(
        PoolKey calldata key,
        bool zeroForOne,
        bool rising,
        uint8 slippage,
        uint128 amount,
        uint128 tip,
        uint32 expiry,
        externalEuint64 level,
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
        orders[id] = Order(msg.sender, pool, zeroForOne, rising, slippage, amount, tip, expiry, Status.Open, 0);
        _of[msg.sender].push(id);
        _levels[id].store(FHE.fromExternal(level, inputProof), msg.sender);
        emit Placed(id, msg.sender, pool, zeroForOne, rising, amount);
    }

    /// @notice Let one more address read an order's hidden price. Its owner only; for good.
    function share(uint256 id, address with) external {
        if (msg.sender != orders[id].owner) revert NotOwner();
        _levels[id].share(with);
        emit Shared(id, with);
    }

    /// @notice Take the money back, any time before it fills.
    function cancel(uint256 id, address to) external lock {
        Order memory o = orders[id];
        if (msg.sender != o.owner) revert NotOwner();
        if (o.status != Status.Open) revert NoOrder();
        if (to == address(0) || to == address(this)) revert NotPaid();
        orders[id].status = Status.Cancelled;
        PoolKey memory key = book.poolKeyAt(o.pool);
        _pay(o.zeroForOne ? key.currency0 : key.currency1, to, o.amount);
        emit Cancelled(id);
    }

    // ---------------------------------------------------------------- anyone

    /// @notice Ask whether the market is at the order's price now. Asked before at this price: the same question again, so
    /// that one who asks and leaves holds nobody up.
    /// @param room for a limit order: how many ticks past the level the market must be, for the swap to end no worse than
    /// the level. At most the owner's slippage; 0 for a stop order.
    function ask(uint256 id, uint24 room) external returns (uint64 at, bytes32 handle) {
        Order memory o = _order(id);
        address reader = keepers.readerFor(o.owner, msg.sender);
        if (room > (o.rising == o.zeroForOne ? uint24(o.slippage) * 10 : 0)) revert BadRoom();
        at = _now(o.pool);
        at = o.rising ? at - room : at + room;
        handle = asked[id][at];
        if (handle == 0) asked[id][at] = handle = _levels[id].ask(at, o.rising);
        SealedLevels.show(handle, reader);
        emit Asked(id, at, handle);
    }

    /// @notice Make an answer public that only its asker can read, so that it can be proven. Whoever may ask, may.
    function show(uint256 id, uint64 at) external {
        keepers.readerFor(_order(id).owner, msg.sender);
        bytes32 handle = asked[id][at];
        if (handle == 0) revert NotAsked();
        SealedLevels.show(handle, address(0));
        emit Shown(id, at);
    }

    /// @notice Bring the signed answer back. Harmless to send twice.
    function prove(uint256 id, uint64 at, bool yes, bytes calldata proof) public {
        Order memory o = _order(id);
        bytes32 handle = asked[id][at];
        if (handle == 0) revert NotAsked();
        _levels[id].learn(at, o.rising, handle, yes, proof);
        emit Answered(id, at, yes);
    }

    /// @notice Fill an order that is due.
    /// @param payTo who gets the tip
    function fill(uint256 id, address payTo) public lock returns (uint256 got) {
        Order memory o = _order(id);
        if (payTo == address(0) || payTo == address(this)) revert NotPaid();
        // the price may have turned since the answer
        if (!_levels[id].met(_now(o.pool), o.rising)) revert NotMet();
        orders[id].status = Status.Filled;
        PoolKey memory key = book.poolKeyAt(o.pool);
        got = abi.decode(poolManager.unlock(abi.encode(key, o, _levels[id].yesAt)), (uint256));
        orders[id].got = uint128(got);
        (Currency sold, Currency bought) =
            o.zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        _pay(bought, o.owner, got);
        _pay(sold, payTo, o.tip);
        emit Filled(id, o.owner, o.amount - o.tip, got, payTo, o.tip);
    }

    function proveAndFill(uint256 id, uint64 at, bytes calldata proof, address payTo) external returns (uint256) {
        prove(id, at, true, proof);
        return fill(id, payTo);
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager) || !_locked) revert WrongCaller();
        (PoolKey memory key, Order memory o, uint64 yesAt) = abi.decode(data, (PoolKey, Order, uint64));
        book.checkPrice(key); // a pool pushed away from Chainlink fills nothing
        uint160 limit = book.swapLimit(key, o.zeroForOne, o.slippage);
        if (o.rising == o.zeroForOne) {
            uint160 proven = TickMath.getSqrtPriceAtTick(int24(uint24(yesAt)) - TICK_BASE);
            if (o.zeroForOne ? proven > limit : proven < limit) limit = proven;
        }
        // all of it up to that price, or nothing
        return abi.encode(
            Steps.sell(Steps.Tools(poolManager, posm, book), key, o.zeroForOne, o.amount - o.tip, limit, o.slippage)
        );
    }

    // ---------------------------------------------------------------- views

    /// @notice Every order an address placed, filled and cancelled ones too.
    function ordersOf(address owner) external view returns (uint256[] memory) {
        return _of[owner];
    }

    /// @notice The handle of an order's price: only its owner, and whom they shared it with, can decrypt it.
    function levelOf(uint256 id) external view returns (bytes32) {
        return euint64.unwrap(_levels[id].value);
    }

    /// @notice Whether an order's level is known to be reached now, what is known of it, and the market it is compared with
    /// (0 without a price, or when the order is over).
    function stateOf(uint256 id) external view returns (bool due, uint64 yesAt, uint64 noAt, uint64 market) {
        Order memory o = orders[id];
        SealedLevels.Level storage l = _levels[id];
        (yesAt, noAt) = (l.yesAt, l.noAt);
        if (o.owner == address(0) || o.status != Status.Open || (o.expiry != 0 && block.timestamp > o.expiry)) {
            return (false, yesAt, noAt, 0);
        }
        PoolKey memory key = book.poolKeyAt(o.pool);
        (bool ok, int24 tick) = prices.pairTick(Currency.unwrap(key.currency0), Currency.unwrap(key.currency1));
        if (!ok) return (false, yesAt, noAt, 0);
        market = uint64(uint24(tick + TICK_BASE));
        due = l.met(market, o.rising);
    }

    // ---------------------------------------------------------------- inside

    function _order(uint256 id) internal view returns (Order memory o) {
        o = orders[id];
        if (o.owner == address(0) || o.status != Status.Open) revert NoOrder();
        if (o.expiry != 0 && block.timestamp > o.expiry) revert Expired();
    }

    /// @dev Chainlink's price of the pair, as a tick plus TICK_BASE.
    function _now(uint24 pool) internal view returns (uint64) {
        PoolKey memory key = book.poolKeyAt(pool);
        (bool ok, int24 tick) = prices.pairTick(Currency.unwrap(key.currency0), Currency.unwrap(key.currency1));
        if (!ok) revert NoPrice();
        return uint64(uint24(tick + TICK_BASE));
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
