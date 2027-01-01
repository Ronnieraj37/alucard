// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {TransientStateLibrary} from "@uniswap/v4-core/src/libraries/TransientStateLibrary.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {ISubscriber} from "@uniswap/v4-periphery/src/interfaces/ISubscriber.sol";
import {INotifier} from "@uniswap/v4-periphery/src/interfaces/INotifier.sol";
import {PositionInfo} from "@uniswap/v4-periphery/src/libraries/PositionInfoLibrary.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

import {IAutopilot} from "./interfaces/IAutopilot.sol";
import {IRuleBook} from "./interfaces/IRuleBook.sol";
import {IPrices} from "./interfaces/IPrices.sol";
import {ReentrancyLock} from "./base/ReentrancyLock.sol";
import {OrderState} from "./libraries/OrderState.sol";
import {Steps} from "./libraries/Steps.sol";

/// @title Autopilot: rules on Uniswap v4 positions that stay in their owners' wallets
/// @notice A position is an ordinary Uniswap NFT. Its owner approves this contract for that one NFT and attaches a rule
/// to it with Uniswap's own `subscribe` (new positions: mint, approve and subscribe in one transaction). When the rule
/// is due, anyone can run it here. Between runs this contract holds nothing of the owner's.
///
/// What ends a rule: `unsubscribe`, transferring or burning the NFT. Those are the owner's, work at Uniswap's contract,
/// and need nothing from this one. It cannot run after its expiry, nor while the approval is taken away.
///
/// A rule has two sides (price falling, price rising), each with one or two conditions and actions: take out, swap, put
/// back, follow the price, or move. A move takes everything to the rule's other leg and back again: a second position
/// NFT the owner also holds and approved, or waiting in plain tokens, kept inside the PoolManager in the owner's name.
///
/// What a run costs its owner: the protocol's fee, and the run's gas to whoever runs it, up to the limit the owner signed.
/// The fee is EXIT_FEE_BPS of what an exit or a move to plain tokens takes out, FEE_BPS of what goes into another range or
/// pool, FEES_FEE_BPS of the fees when only fees are moved, and never over FEE_CAP. All of it is taken from what the run moves and fixed in the code.
contract Autopilot is IAutopilot, ReentrancyLock, ISubscriber, IUnlockCallback {
    using CurrencyLibrary for Currency;
    using OrderState for OrderState.Side;
    using TransientStateLibrary for IPoolManager;

    uint256 internal constant BPS = 10_000;
    /// @inheritdoc IAutopilot
    uint256 public constant FEE_BPS = 5;
    /// @inheritdoc IAutopilot
    uint256 public constant EXIT_FEE_BPS = 15;
    /// @inheritdoc IAutopilot
    uint256 public constant FEES_FEE_BPS = 200;
    /// @inheritdoc IAutopilot
    uint256 public constant FEE_CAP = 100e8;
    /// @inheritdoc IAutopilot
    uint256 public constant MAX_COST_BPS = 1000;
    /// @inheritdoc IAutopilot
    uint256 public constant FEES_COST_BPS = 200;
    /// @inheritdoc IAutopilot
    uint256 public constant MIN_GAP = 60;
    /// @inheritdoc IAutopilot
    uint8 public constant MAX_SLIPPAGE = 100; // ~10%, in steps of 10 ticks

    /// @inheritdoc IAutopilot
    uint8 public constant LEGS_ONE = 0;
    /// @inheritdoc IAutopilot
    uint8 public constant LEGS_WAIT = 1; // the other leg is waiting in plain tokens
    /// @inheritdoc IAutopilot
    uint8 public constant LEGS_PARK = 2; // the other leg is a second position

    /// @dev One run's working data.
    struct Job {
        uint256 id;
        bool upper;
        address payTo;
        Rule rule;
        Plan plan;
        PoolKey key;
        uint256 live; // the position NFT the money is in (0 while waiting)
        OrderState.Side side; // the one that runs
        uint256 amount0; // tokens the actions may use
        uint256 amount1;
        uint256 fees0; // fees the rule does not reinvest: they go to the owner as they are
        uint256 fees1;
    }

    /// @inheritdoc IAutopilot
    IPoolManager public immutable poolManager;
    /// @inheritdoc IAutopilot
    IPositionManager public immutable positionManager;
    /// @inheritdoc IAutopilot
    IRuleBook public immutable book;
    /// @inheritdoc IAutopilot
    IPrices public immutable prices;
    /// @inheritdoc IAutopilot
    address public immutable treasury;
    /// @inheritdoc IAutopilot
    uint256 public immutable minPosition;

    /// @inheritdoc IAutopilot
    mapping(Currency currency => uint256) public earned; // protocol fees not sent to the treasury yet

    mapping(uint256 id => Rule) internal _rules;
    mapping(uint256 id => Plan) internal _plans;
    /// @inheritdoc IAutopilot
    mapping(uint256 parkId => uint256 id) public parkedFor;
    uint256[] internal _ids; // every position with a rule
    mapping(uint256 id => uint256) internal _at; // its place in _ids, from 1
    /// @inheritdoc IAutopilot
    mapping(address owner => mapping(Currency currency => uint256)) public owed;
    /// @dev What an owner's live rules wait with, of their balance in the PoolManager.
    mapping(address owner => mapping(Currency currency => uint256)) internal _waiting;

    uint256 transient _adopting; // the rule a new position takes over (see `_adopt`)
    uint256 transient _newId;
    uint256 transient _taking; // the position a run is taking out of
    int128 transient _fee0; // fees Uniswap reported for that withdrawal
    int128 transient _fee1;

    constructor(IPositionManager _positionManager, IRuleBook _book, address _treasury, uint256 _minPosition) {
        positionManager = _positionManager;
        poolManager = _positionManager.poolManager();
        book = _book;
        prices = _book.prices();
        treasury = _treasury;
        minPosition = _minPosition;
    }

    /// @dev ETH only arrives from Uniswap, during a run.
    receive() external payable {
        if (msg.sender != address(poolManager) && msg.sender != address(positionManager)) revert WrongCaller();
    }

    modifier onlyPositionManager() {
        if (msg.sender != address(positionManager)) revert WrongCaller();
        _;
    }

    // ---------------------------------------------------------------
    // Attaching a rule (called by Uniswap's PositionManager)
    // ---------------------------------------------------------------

    /// @inheritdoc ISubscriber
    /// @dev The owner (or someone they approved) subscribed a position: `data` is its rule, an encoded Config.
    function notifySubscribe(uint256 id, bytes memory data) external onlyPositionManager {
        if (_adopting != 0) return _adopt(_adopting, id);
        _end(id); // a rule still written down here is an earlier owner's: Uniswap has one subscriber at a time
        _set(id, _ownerOf(id), data);
    }

    /// @inheritdoc ISubscriber
    /// @dev The position was unsubscribed or transferred: its rule ends.
    function notifyUnsubscribe(uint256 id) external onlyPositionManager {
        _end(id);
    }

    /// @inheritdoc ISubscriber
    /// @dev The position was burned: its rule ends (a run that follows the price burns the old position itself).
    function notifyBurn(uint256 id, address, PositionInfo, uint256, BalanceDelta fees) external onlyPositionManager {
        if (_taking == id) (_fee0, _fee1) = (fees.amount0(), fees.amount1());
        else _end(id);
    }

    /// @inheritdoc ISubscriber
    /// @dev Liquidity was added or taken out, which collects the fees. Never reverts: the owner can always do it.
    function notifyModifyLiquidity(uint256 id, int256, BalanceDelta fees) external onlyPositionManager {
        if (_taking == id) (_fee0, _fee1) = (fees.amount0(), fees.amount1());
        else if (_rules[id].owner != address(0)) _rules[id].feesSince = uint32(block.timestamp);
    }

    /// @inheritdoc IAutopilot
    function setRule(uint256 id, bytes memory data) external lock {
        if (msg.sender != _ownerOf(id)) revert NotOwner();
        if (address(INotifier(address(positionManager)).subscriber(id)) != address(this)) revert NotSubscribed();
        if (_plans[id].away) revert WhileAway();
        _end(id);
        _set(id, msg.sender, data);
    }

    function _set(uint256 id, address owner, bytes memory data) internal {
        Config memory config = abi.decode(data, (Config));
        if (_isParking(id, owner)) revert InUse();

        (PoolKey memory key, PositionInfo info) = positionManager.getPoolAndPositionInfo(id);
        uint24 pool = book.registerPool(key);
        Rule memory rule;
        rule.owner = owner;
        rule.pool = pool;
        rule.slippage = config.slippage;
        rule.expiry = config.expiry;
        rule.feesSince = uint32(block.timestamp);
        rule.condition = config.condition;
        rule.maxCostCents = config.maxCostCents;
        rule.legs = config.legs;

        uint24 other = pool;
        if (config.legs == LEGS_PARK) {
            if (config.parkId == id || _ownerOf(config.parkId) != owner) revert NotOwner();
            if (_isParking(config.parkId, owner) || _rules[config.parkId].owner == owner) revert InUse();
            (key,) = positionManager.getPoolAndPositionInfo(config.parkId);
            other = book.registerPool(key);
            parkedFor[config.parkId] = id;
        }
        // the rule is valid, and everything its runs will need is in place now: a rule that can never run is worse than
        // none (the owner would think they are covered)
        Steps.checkNeeds(_tools(), owner, id, pool, other, minPosition, config);
        if (config.legs != LEGS_ONE) {
            _plans[id] = Plan(config.parkId, config.awayLower, config.awayUpper, 0, 0, other, false);
        }

        (rule.lower, rule.upper) = book.start(pool, config.lower, config.upper, info.tickLower(), info.tickUpper());
        _rules[id] = rule;
        _ids.push(id);
        _at[id] = _ids.length;
        emit RuleSet(id, owner, pool, data);
    }

    /// @dev Whether a position is the second leg of a rule of this same owner. (One that changed hands is free again.)
    function _isParking(uint256 id, address owner) internal view returns (bool) {
        return _rules[parkedFor[id]].owner == owner;
    }

    /// @dev Forget a rule. The position and the tokens are the owner's and are not touched.
    function _end(uint256 id) internal {
        address owner = _rules[id].owner;
        if (owner == address(0)) return;
        uint256 parkId = _plans[id].parkId;
        if (parkId != 0 && parkedFor[parkId] == id) delete parkedFor[parkId];
        if (_rules[id].legs != LEGS_ONE) {
            Steps.free(_waiting[owner], book.poolKeyAt(_rules[id].pool), _plans[id]);
            delete _plans[id];
        }
        delete _rules[id];
        uint256 at = _at[id];
        uint256 last = _ids[_ids.length - 1];
        _ids[at - 1] = last;
        _at[last] = at;
        _ids.pop();
        delete _at[id];
        emit RuleEnded(id, owner);
    }

    // ---------------------------------------------------------------
    // Running rules (anyone)
    // ---------------------------------------------------------------

    /// @inheritdoc IAutopilot
    function run(uint256 id, bool upper, address payTo) external lock {
        poolManager.unlock(abi.encode(id, upper, payTo, new uint256[](0)));
        uint256 newId = _newId;
        if (newId != 0) {
            // the rule followed the price into a new position, already in the owner's wallet: attach it there
            _adopting = id;
            INotifier(address(positionManager)).subscribe(newId, address(this), "");
            (_adopting, _newId) = (0, 0);
        }
    }

    /// @inheritdoc IAutopilot
    /// @dev Run the same side of many rules that take money out of one pool: all their tokens are sold in one swap,
    /// so everyone gets the same price. Rules that cannot run now are skipped. Only in its own unlock of the PoolManager:
    /// inside someone else's, what they owe Uniswap's PositionManager would be paid out of the members' money.
    function runTogether(uint256[] calldata group, bool upper, address payTo) external lock {
        poolManager.unlock(abi.encode(uint256(0), upper, payTo, group));
    }

    /// @inheritdoc IAutopilot
    /// @dev Keep a side's memory up to date; moves no money. A trailing side remembers the best price, and a side with
    /// a hold remembers when its condition was first seen true (and forgets it once it is not).
    function poke(uint256 id, bool upper) external lock {
        Rule memory rule = _rules[id];
        if (rule.owner == address(0)) revert NoRule();
        (uint256 word, uint32 armed, bool changed) =
            book.poked(lookOf(id, upper), upper ? rule.armedUpper : rule.armedLower);
        if (!changed || (rule.expiry != 0 && block.timestamp > rule.expiry)) revert NothingToPoke();
        if (upper) (_rules[id].upper, _rules[id].armedUpper) = (word, armed);
        else (_rules[id].lower, _rules[id].armedLower) = (word, armed);
        emit Poked(id, upper);
    }

    /// @inheritdoc IUnlockCallback
    /// @dev Only during this contract's own unlock: a run, a group, or a cash-out.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager) || !_locked) revert WrongCaller();
        (uint256 id, bool upper, address payTo, uint256[] memory args) =
            abi.decode(data, (uint256, bool, address, uint256[]));
        if (id == type(uint256).max) _cashOut(args, payTo);
        else if (args.length == 0) _runOne(id, upper, payTo);
        else _together(args, upper, payTo);
        return "";
    }

    function _runOne(uint256 id, bool upper, address payTo) internal {
        bytes4 why = whyNot(id, upper);
        if (why != 0) _revertWith(why);
        Job memory job = _load(id, upper, payTo);
        uint8 actions = job.side.actions;
        _takeOut(job);
        _charge(job, _kindOf(job), 1);
        if (actions & OrderState.ACT_SWAP != 0) _sellAll(job);
        if (actions & OrderState.ACT_MOVE != 0) return _move(job);
        if (actions & OrderState.ACT_ADD != 0) {
            if (job.side.addMode == OrderState.ADD_CENTERED) {
                _follow(job);
            } else {
                (job.amount0, job.amount1) =
                    Steps.putIn(_tools(), job.key, job.live, job.amount0, job.amount1, job.rule.slippage);
            }
        }
        _finish(job);
    }

    /// @dev Book the run, at the price it left, and send the owner what is left.
    function _finish(Job memory job) internal {
        _afterRun(job);
        _send(job.key.currency0, job.rule.owner, job.amount0 + job.fees0);
        _send(job.key.currency1, job.rule.owner, job.amount1 + job.fees1);
    }

    function _together(uint256[] memory group, bool upper, address payTo) internal {
        Job[] memory jobs = new Job[](group.length);
        uint256[] memory sells = new uint256[](group.length);
        uint256 n;
        uint256 total;
        PoolKey memory key;
        uint24 pool;
        bool zeroForOne;
        uint160 limit;
        for (uint256 i; i < group.length; ++i) {
            if (whyNot(group[i], upper) != 0) continue;
            for (uint256 j; j < n; ++j) {
                if (jobs[j].id == group[i]) revert BadGroup();
            }
            Job memory job = _load(group[i], upper, payTo);
            uint8 actions = job.side.actions;
            if (actions & OrderState.ACT_REMOVE == 0 || actions & (OrderState.ACT_ADD | OrderState.ACT_MOVE) != 0) {
                revert BadGroup();
            }
            if (n == 0) (key, pool) = (job.key, job.rule.pool);
            else if (job.rule.pool != pool) revert BadGroup();
            _takeOut(job);
            _charge(job, IPrices.Run.Member, group.length);
            jobs[n] = job;
            bool dir = job.side.swapToToken1;
            uint256 amount = actions & OrderState.ACT_SWAP == 0 ? 0 : dir ? job.amount0 : job.amount1;
            if (amount > 0) {
                uint160 own = book.swapLimit(key, dir, job.rule.slippage);
                if (total == 0) (zeroForOne, limit) = (dir, own);
                else if (dir != zeroForOne) revert BadGroup();
                else if (dir ? own > limit : own < limit) limit = own; // the strictest member's limit holds for all
                sells[n] = amount;
                total += amount;
                if (dir) job.amount0 = 0;
                else job.amount1 = 0;
            }
            ++n;
        }
        if (n == 0) revert NothingRan();
        if (total > 0) {
            uint256[] memory gets = Steps.sellTogether(_tools(), key, zeroForOne, sells, total, limit);
            for (uint256 i; i < n; ++i) {
                if (zeroForOne) jobs[i].amount1 += gets[i];
                else jobs[i].amount0 += gets[i];
            }
        }
        for (uint256 i; i < n; ++i) {
            _finish(jobs[i]);
        }
    }

    // ---------------------------------------------------------------
    // The steps of a run
    // ---------------------------------------------------------------

    function _load(uint256 id, bool upper, address payTo) internal view returns (Job memory job) {
        job.id = id;
        job.upper = upper;
        job.payTo = payTo;
        job.rule = _rules[id];
        if (job.rule.legs != LEGS_ONE) job.plan = _plans[id];
        job.live = job.plan.away ? job.plan.parkId : id;
        job.key = book.poolKeyAt(job.rule.pool);
        job.side = OrderState.decodeSide(upper ? job.rule.upper : job.rule.lower);
    }

    /// @dev Take out what the side says (or just the fees), to this contract.
    function _takeOut(Job memory job) internal {
        (Currency c0, Currency c1) = (job.key.currency0, job.key.currency1);
        uint256 b0 = c0.balanceOfSelf();
        uint256 b1 = c1.balanceOfSelf();
        uint8 actions = job.side.actions;
        if (job.live == 0) {
            Steps.release(poolManager, _waiting[job.rule.owner], job.rule.owner, job.key, job.plan);
            (job.plan.held0, job.plan.held1) = (0, 0);
        } else {
            (_fee0, _fee1) = (0, 0);
            uint256 share = actions & OrderState.ACT_REMOVE != 0 ? job.side.removeBps : 0;
            _taking = job.live;
            Steps.takeOut(positionManager, job.key, job.live, share, _follows(job.side));
            _taking = 0;
        }
        job.amount0 = c0.balanceOfSelf() - b0;
        job.amount1 = c1.balanceOfSelf() - b1;
        if (job.amount0 == 0 && job.amount1 == 0) revert Steps.NothingToMove();
        if (job.live != 0 && actions & OrderState.ACT_KEEP_FEES == 0) {
            job.fees0 = _min(_positive(_fee0), job.amount0);
            job.fees1 = _min(_positive(_fee1), job.amount1);
            job.amount0 -= job.fees0;
            job.amount1 -= job.fees1;
        }
    }

    /// @dev Take the protocol's fee and the gas out of what was taken out, the same share of both tokens.
    /// @param members how many runs share this transaction (1 = it is alone)
    function _charge(Job memory job, IPrices.Run kind, uint256 members) internal {
        (Currency c0, Currency c1) = (job.key.currency0, job.key.currency1);
        uint256 value = book.valueOf(job.key, job.amount0 + job.fees0, job.amount1 + job.fees1);
        uint8 actions = job.side.actions;
        // 0 without a price for gas: the owner's exit does not wait for the runner's refund
        (, uint256 cost) = prices.runCost(kind, _asks(job.side), members);
        uint256 feeBps = EXIT_FEE_BPS;
        if (actions & OrderState.ACT_MOVE == 0 && (actions & OrderState.ACT_REMOVE == 0 || job.side.removeBps == 0)) {
            // only fees are moved: wait until there are enough of them
            if (cost * BPS > value * FEES_COST_BPS) revert NotWorthIt();
            feeBps = FEES_FEE_BPS;
        } else if (actions & (OrderState.ACT_MOVE | OrderState.ACT_ADD) != 0 && (job.rule.legs != LEGS_WAIT || job.plan.away)) {
            feeBps = FEE_BPS;
        }
        uint256 fee = _min(value * feeBps / BPS, FEE_CAP);
        cost = _min(_min(cost, uint256(job.rule.maxCostCents) * 1e6), value * MAX_COST_BPS / BPS);
        if (value != 0) {
            (job.amount0, job.fees0) = _cut(c0, job.amount0, job.fees0, fee, cost, value, job.payTo);
            (job.amount1, job.fees1) = _cut(c1, job.amount1, job.fees1, fee, cost, value, job.payTo);
        }
        emit Ran(job.id, job.rule.owner, job.upper, actions, job.payTo, value, fee, cost, _liveAfter(job));
    }

    function _cut(Currency c, uint256 w, uint256 x, uint256 fee, uint256 cost, uint256 value, address payTo)
        internal
        returns (uint256, uint256)
    {
        uint256 toUs;
        uint256 toRunner;
        (w, x, toUs, toRunner) = Steps.cut(w, x, fee, cost, value);
        earned[c] += toUs;
        _send(c, payTo, toRunner);
        return (w, x);
    }

    /// @dev Sell all of one token within the owner's slippage, or wait.
    function _sellAll(Job memory job) internal {
        bool zeroForOne = job.side.swapToToken1;
        uint256 amount = zeroForOne ? job.amount0 : job.amount1;
        if (amount == 0) return;
        uint256 got = Steps.sell(_tools(), job.key, zeroForOne, amount, 0, job.rule.slippage);
        if (zeroForOne) (job.amount0, job.amount1) = (0, job.amount1 + got);
        else (job.amount0, job.amount1) = (job.amount0 + got, 0);
    }

    /// @dev Put the money into a new position around the price, minted to the owner. The rule moves to it once the
    /// PoolManager is locked again (see `run`).
    function _follow(Job memory job) internal {
        int24 low;
        int24 high;
        (job.live, low, high, job.amount0, job.amount1) = Steps.open(
            _tools(),
            job.key,
            job.side.widthBelow(),
            job.side.widthAbove(),
            job.amount0,
            job.amount1,
            job.rule.slippage,
            job.rule.owner
        );
        _newId = job.live;
        (job.rule.lower, job.rule.upper) = book.withRange(job.rule.lower, job.rule.upper, low, high);
    }

    /// @dev Take everything to the rule's other leg, which becomes the live one.
    function _move(Job memory job) internal {
        Plan memory plan = job.plan;
        uint256 lo = plan.otherLower;
        uint256 up = plan.otherUpper;
        // the side that ran is booked and waits with its leg for the way back
        (plan.otherLower, plan.otherUpper) = (job.rule.lower, job.rule.upper);
        if (job.upper) plan.otherUpper = book.afterMove(job.rule.upper);
        else plan.otherLower = book.afterMove(job.rule.lower);
        uint24 from = job.rule.pool;
        (job.rule.pool, plan.otherPool) = (plan.otherPool, from);
        plan.away = !plan.away;

        uint256 target = plan.away ? plan.parkId : job.id; // 0 = wait in plain tokens
        PoolKey memory to = job.key;
        int24 low;
        int24 high;
        uint256 amount0 = job.amount0;
        uint256 amount1 = job.amount1;
        if (target == 0) {
            (plan.held0, plan.held1) =
                Steps.hold(poolManager, _waiting[job.rule.owner], job.rule.owner, to, amount0, amount1);
            (amount0, amount1) = (0, 0);
        } else {
            if (job.rule.pool != from) {
                to = book.poolKeyAt(job.rule.pool);
                book.checkPrice(to);
                (amount0, amount1) = (_amountOf(job, to.currency0), _amountOf(job, to.currency1));
                // a token the new pool does not take (what a move could not swap: nothing, normally) goes to the owner
                if (!_inPair(job.key.currency0, to)) _send(job.key.currency0, job.rule.owner, job.amount0);
                if (!_inPair(job.key.currency1, to)) _send(job.key.currency1, job.rule.owner, job.amount1);
            }
            (, PositionInfo info) = positionManager.getPoolAndPositionInfo(target);
            (low, high) = (info.tickLower(), info.tickUpper());
            (amount0, amount1) = Steps.putIn(_tools(), to, target, amount0, amount1, job.rule.slippage);
        }

        (job.rule.lower, job.rule.upper) = book.start(job.rule.pool, lo, up, low, high);
        job.rule.feesSince = uint32(block.timestamp);
        (job.rule.armedLower, job.rule.armedUpper) = (0, 0);
        (_rules[job.id], _plans[job.id]) = (job.rule, plan);
        if (!plan.away) Steps.checkStays(book, job.id);
        // all its runs are used up: the money stays where it is, in the owner's name
        if (OrderState.bothOff(job.rule.lower, job.rule.upper)) _end(job.id);
        _send(to.currency0, job.rule.owner, amount0);
        _send(to.currency1, job.rule.owner, amount1);
    }

    /// @dev Update a side that ran (moves do it themselves), or end the rule when nothing is left for it to do.
    function _afterRun(Job memory job) internal {
        // `rule` holds the sides as they were, with the new range if the run opened one
        if (job.upper) job.rule.upper = book.afterRun(job.rule.pool, job.rule.upper, true);
        else job.rule.lower = book.afterRun(job.rule.pool, job.rule.lower, false);
        if (OrderState.bothOff(job.rule.lower, job.rule.upper) || positionManager.getPositionLiquidity(job.live) == 0) {
            // a position the run just opened stays the owner's, without a rule
            _newId = 0;
            return _end(job.id);
        }
        Rule storage rule = _rules[job.id];
        (rule.lower, rule.upper, rule.feesSince) = (job.rule.lower, job.rule.upper, uint32(block.timestamp));
        // a repeating side waits its hold again, and both do on a new range
        if (job.upper || _newId != 0) rule.armedUpper = 0;
        if (!job.upper || _newId != 0) rule.armedLower = 0;
    }

    /// @dev Move a rule from the position it burned to the one it opened.
    function _adopt(uint256 from, uint256 to) internal {
        _rules[to] = _rules[from];
        delete _rules[from];
        uint256 at = _at[from];
        _ids[at - 1] = to;
        _at[to] = at;
        delete _at[from];
        emit Followed(from, to, _rules[to].owner);
    }

    // ---------------------------------------------------------------
    // Waiting in plain tokens: balances in the PoolManager, in the owner's name
    // ---------------------------------------------------------------

    /// @inheritdoc IAutopilot
    function cashOut(uint256[] calldata currencies, address to) external lock {
        uint256[] memory args = new uint256[](currencies.length + 1);
        args[0] = uint256(uint160(msg.sender));
        for (uint256 i; i < currencies.length; ++i) {
            args[i + 1] = currencies[i];
        }
        poolManager.unlock(abi.encode(type(uint256).max, false, to, args));
    }

    function _cashOut(uint256[] memory args, address to) internal {
        Steps.cashOut(poolManager, _waiting[address(uint160(args[0]))], args, to);
    }

    // ---------------------------------------------------------------
    // Payouts and protocol fees
    // ---------------------------------------------------------------

    /// @inheritdoc IAutopilot
    function withdraw(Currency currency, address to) external lock returns (uint256 amount) {
        amount = owed[msg.sender][currency];
        owed[msg.sender][currency] = 0;
        currency.transfer(to, amount);
    }

    /// @inheritdoc IAutopilot
    function collect(Currency currency) external lock returns (uint256 amount) {
        amount = earned[currency];
        earned[currency] = 0;
        currency.transfer(treasury, amount);
    }

    /// @dev Send without ever blocking a run: what cannot be delivered is kept as `owed`.
    function _send(Currency c, address to, uint256 amount) internal {
        if (amount == 0) return;
        try Steps.pay(poolManager, c, to, amount) {}
        catch {
            owed[to][c] += amount;
            emit PayoutHeld(to, c, amount);
        }
    }

    // ---------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------

    /// @inheritdoc IAutopilot
    function ruleOf(uint256 id) external view returns (Rule memory) {
        return _rules[id];
    }

    /// @inheritdoc IAutopilot
    function planOf(uint256 id) external view returns (Plan memory) {
        return _plans[id];
    }

    /// @inheritdoc IAutopilot
    function count() external view returns (uint256) {
        return _ids.length;
    }

    /// @inheritdoc IAutopilot
    function ids(uint256 from, uint256 size) external view returns (uint256[] memory page) {
        uint256 end = _min(from + size, _ids.length);
        if (from >= end) return page;
        page = new uint256[](end - from);
        for (uint256 i = from; i < end; ++i) {
            page[i - from] = _ids[i];
        }
    }

    /// @inheritdoc IAutopilot
    /// @dev Why a side cannot run now, as the selector of the error `run` would give (0 = it can).
    function whyNot(uint256 id, bool upper) public view returns (bytes4) {
        Rule memory rule = _rules[id];
        if (rule.owner == address(0)) return NoRule.selector;
        if (rule.expiry != 0 && block.timestamp > rule.expiry) return Expired.selector;
        OrderState.Side memory side = OrderState.decodeSide(upper ? rule.upper : rule.lower);
        if (side.checker == OrderState.CHECK_OFF) return SideOff.selector;
        if (prices.stopped(side.actions & (OrderState.ACT_ADD | OrderState.ACT_MOVE) == 0)) return Stopped.selector;
        // the second position matters only to a side that uses it: whoever may touch that one cannot hold up an exit here
        uint256 parkId = rule.legs == LEGS_PARK && (_plans[id].away || side.actions & OrderState.ACT_MOVE != 0)
            ? _plans[id].parkId
            : 0;
        if (parkId != 0 && parkedFor[parkId] != id) return OwnerChanged.selector; // another owner's rule claimed it since
        bytes4 why = Steps.notReady(positionManager, rule.owner, id, parkId, _follows(side));
        if (why != 0) return why;
        IRuleBook.Look memory look = lookOf(id, upper);
        if (
            !(rule.legs == LEGS_WAIT && _plans[id].away) && positionManager.getPositionLiquidity(look.live) == 0
        ) return Steps.NothingToMove.selector;
        // a side that follows the price also waits after the other one did: its range is new too
        if (
            block.timestamp < uint256(side.lastRun) + MIN_GAP
                || (_follows(side) && block.timestamp < uint256(rule.feesSince) + MIN_GAP)
        ) return TooSoon.selector;
        if (side.holdMinutes != 0) {
            uint32 armed = upper ? rule.armedUpper : rule.armedLower;
            if (armed == 0 || block.timestamp < uint256(armed) + uint256(side.holdMinutes) * 60) {
                return NotHeldLongEnough.selector;
            }
        }
        if (!Steps.priced(book, rule.pool, side.onlyTakesOut())) return PriceMoved.selector;
        return book.met(look) ? bytes4(0) : ConditionNotMet.selector;
    }

    /// @inheritdoc IAutopilot
    function lookOf(uint256 id, bool upper) public view returns (IRuleBook.Look memory l) {
        Rule storage rule = _rules[id];
        l.pilot = address(this);
        l.holder = address(positionManager);
        l.id = id;
        l.live = rule.legs == LEGS_PARK && _plans[id].away ? _plans[id].parkId : id;
        l.pool = rule.pool;
        l.lower = rule.lower;
        l.upper = rule.upper;
        l.isUpper = upper;
        l.feesSince = rule.feesSince;
        l.condition = rule.condition;
    }

    // ---------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------

    function _tools() internal view returns (Steps.Tools memory) {
        return Steps.Tools(poolManager, positionManager, book);
    }

    /// @dev What a run is, for its gas
    function _kindOf(Job memory job) internal pure returns (IPrices.Run) {
        uint8 actions = job.side.actions;
        if (_follows(job.side)) return IPrices.Run.Follow;
        if (actions & OrderState.ACT_MOVE != 0) {
            return job.rule.legs == LEGS_WAIT && !job.plan.away ? IPrices.Run.Wait : IPrices.Run.Move;
        }
        if (actions & OrderState.ACT_ADD != 0) return IPrices.Run.Reinvest;
        return actions & OrderState.ACT_SWAP != 0 ? IPrices.Run.ExitAndSell : IPrices.Run.Exit;
    }

    /// @dev The owner's own condition contract may use up to IRuleBook.CONDITION_GAS: the runner is paid for it.
    function _asks(OrderState.Side memory side) internal pure returns (bool) {
        return side.checker == OrderState.CHECK_EXTERNAL
            || (side.combine != OrderState.COMBINE_NONE && side.checker2 == OrderState.CHECK_EXTERNAL);
    }

    /// @dev Zero for a position that does not exist, like a burned one.
    function _ownerOf(uint256 id) internal view returns (address) {
        try IERC721(address(positionManager)).ownerOf(id) returns (address owner) {
            return owner;
        } catch {
            return address(0);
        }
    }

    /// @dev The position the money will be in after this run (0 = waiting, or a new one named by `Followed`).
    function _liveAfter(Job memory job) internal pure returns (uint256) {
        if (job.side.actions & OrderState.ACT_MOVE == 0) return job.live;
        return job.plan.away ? job.id : job.plan.parkId;
    }

    /// @dev A side that follows the price: takes everything out and opens a new range around it.
    function _follows(OrderState.Side memory side) internal pure returns (bool) {
        return side.actions & OrderState.ACT_ADD != 0 && side.addMode == OrderState.ADD_CENTERED;
    }

    function _amountOf(Job memory job, Currency c) internal pure returns (uint256) {
        if (c == job.key.currency0) return job.amount0;
        if (c == job.key.currency1) return job.amount1;
        return 0;
    }

    function _inPair(Currency c, PoolKey memory key) internal pure returns (bool) {
        return c == key.currency0 || c == key.currency1;
    }

    function _positive(int128 x) internal pure returns (uint256) {
        return x > 0 ? uint256(uint128(x)) : 0;
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    function _revertWith(bytes4 why) internal pure {
        assembly ("memory-safe") {
            mstore(0, why)
            revert(0, 4)
        }
    }
}
