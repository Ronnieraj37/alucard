// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FHE, ebool, euint32, externalEuint32} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

import {IAlucardCondition} from "../interfaces/IAlucardCondition.sol";
import {IAutopilot} from "../interfaces/IAutopilot.sol";
import {IRuleBook} from "../interfaces/IRuleBook.sol";
import {IPrices} from "../interfaces/IPrices.sol";
import {ReentrancyLock} from "../base/ReentrancyLock.sol";
import {OrderState} from "../libraries/OrderState.sol";
import {PriceMath} from "../libraries/PriceMath.sol";
import {Keepers} from "./Keepers.sol";
import {SealedLevels} from "./SealedLevels.sol";

/// @title SealedPlans: when a position acts, encrypted (testnet work, not audited)
/// @notice An Alucard rule whose conditions nobody can read: not the numbers, not which conditions it uses, not whether they
/// are joined by "and" or "or", not whether a side is used at all. The rule names this contract as its condition.
///
/// Seven meters. For each side of a rule this contract reads seven public numbers, each made so that more means nearer:
/// the price, how far it is outside the range, how far it turned back from its best, fees earned, time, time outside the
/// range, and how little the fees earn. Every side has two encrypted groups of seven levels and is due when all seven
/// meters reach the levels of one group. A condition that is not used has level 0 (always reached), a group that is not
/// used a level that cannot be reached. So every side of every plan looks the same.
///
/// One question compares all of it and gives one yes or no. A yes is kept with the meters it was about, and holds
/// whenever every meter is at least there again: the levels do not change, so it is true then as well. Nothing here ever
/// acts on a condition that is no longer true.
///
/// Public all the same: that the position has a hidden rule, what a run does, a repeating rule's least time between runs,
/// the meters, and (unless the owner names a keeper, see Keepers) each no. Alucard's guards stand behind every yes.
contract SealedPlans is IAlucardCondition, ReentrancyLock, ZamaBscConfig {
    using StateLibrary for IPoolManager;

    error NotOwner();
    error NoPrice();
    error NoPlan();
    error NotAsked();
    error BadLevels();
    error BadRoom();

    event PlanSealed(uint256 indexed positionId, address indexed owner, uint256 plan);
    event PlanCarried(uint256 indexed positionId, uint256 indexed newId, uint256 plan);
    event Asked(uint256 indexed positionId, bool indexed upper, uint256 at, bytes32 handle);
    event Shown(uint256 indexed positionId, bool indexed upper, uint256 at);
    event Answered(uint256 indexed positionId, bool indexed upper, uint256 at, bool yes);
    event Shared(uint256 indexed positionId, address indexed with);

    // The meters, 32 bits each in one word, the first in the lowest bits. More = nearer, on both sides.
    uint256 public constant METERS = 7;
    uint256 internal constant PRICE = 0; // upper side: Chainlink's tick + TICK_BASE; lower side: TICK_BASE - tick
    uint256 internal constant PAST = 1; // ticks outside the range on this side: 0 inside, 1 at the first tick outside
    uint256 internal constant TRAIL = 2; // ticks back from the best price noted since the side last ran
    uint256 internal constant FEES = 3; // fees earned since they were last collected, in millionths of the position
    uint256 internal constant TIME = 4; // minutes since the side last ran or started
    uint256 internal constant AWAY = 5; // minutes in a row outside the range on this side, as noted
    uint256 internal constant SLOW = 6; // SLOW_TOP minus the fees as a yearly rate in bps; 0 in the first hour

    int24 public constant TICK_BASE = 887_273;
    uint256 public constant SLOW_TOP = 1_000_000_000;
    /// @notice A level no meter reaches
    uint32 public constant NEVER = type(uint32).max;
    /// @notice The most ticks a question may stay behind the market (see `ask`)
    uint24 public constant MAX_ROOM = 500;

    /// @dev What a side remembers between questions. Nothing here is secret.
    struct Memory {
        uint32 since; // the run (or start) it counts from: the rule's own `lastRun`. Another one = all of this is old
        int24 best; // the best tick noted: the highest for the lower side, the lowest for the upper one
        uint32 awaySince; // first seen outside the range, and not seen inside since (0 = inside)
    }

    struct SealedSide {
        euint32[14] levels; // two groups of seven
        uint256 yes; // meters proven to be enough (0 = none)
        uint256 no; // meters proven not to be
        Memory noted;
    }

    IAutopilot public immutable pilot;
    IRuleBook public immutable book;
    IPrices public immutable prices;
    IPoolManager public immutable poolManager;
    IPositionManager public immutable posm;
    Keepers public immutable keepers;

    uint256 public count;
    /// @notice Kept per owner: a position that changes hands does not bring the last owner's plan.
    mapping(address owner => mapping(uint256 id => uint256 plan)) public planOf;
    /// @dev Sides 0 and 1: lower and upper where the position is; 2 and 3: while the money is in the rule's other leg.
    mapping(uint256 plan => mapping(uint256 side => SealedSide)) internal _sides;
    mapping(bytes32 question => bytes32 handle) public asked;

    /// @dev The position whose run is going through this contract.
    uint256 transient _running;

    constructor(IAutopilot pilot_, Keepers keepers_) {
        (pilot, keepers) = (pilot_, keepers_);
        (book, prices, poolManager, posm) =
            (pilot_.book(), pilot_.prices(), pilot_.poolManager(), pilot_.positionManager());
    }

    // ---------------------------------------------------------------- the owner

    /// @notice Hide, or replace, all conditions of a position of yours.
    /// @param levels for the lower side two groups of METERS levels, then the same for the upper side (28); and once more
    /// both sides for a rule that moves its money, for while it is away (56)
    function seal(uint256 id, externalEuint32[] calldata levels, bytes calldata inputProof) external {
        if (IERC721(address(posm)).ownerOf(id) != msg.sender) revert NotOwner();
        if (levels.length != 28 && levels.length != 56) revert BadLevels();
        uint256 plan = ++count;
        planOf[msg.sender][id] = plan;
        for (uint256 i; i < levels.length; ++i) {
            euint32 level = FHE.fromExternal(levels[i], inputProof);
            FHE.allowThis(level);
            FHE.allow(level, msg.sender);
            _sides[plan][i / 14].levels[i % 14] = level;
        }
        emit PlanSealed(id, msg.sender, plan);
    }

    /// @notice Let one more address read your levels (an adviser, an auditor). For good, for these levels.
    function share(uint256 id, address with) external {
        euint32[] memory all = _levelsOf(planOf[msg.sender][id]);
        for (uint256 i; i < all.length; ++i) {
            FHE.allow(all[i], with);
        }
        emit Shared(id, with);
    }

    // ---------------------------------------------------------------- questions

    /// @notice Ask whether a side is due at the meters of now.
    /// @param room stay this many ticks behind the market (and a little behind on fees). A yes then still holds after the
    /// price came back by less than that, which it does while an answer is on its way. The side acts that much later.
    /// @param rate count the fees' yearly rate. It jumps with every trade, and takes a yes with it. Asked without it, a yes
    /// is one for a plan that does not depend on it, and stays; a no may only mean that the plan does
    /// @return at the meters the question is about
    function ask(uint256 id, bool upper, uint24 room, bool rate) external returns (uint256 at, bytes32 handle) {
        if (room > MAX_ROOM) revert BadRoom();
        Ctx memory c = _ctx(id, upper);
        address reader = keepers.readerFor(c.owner, msg.sender);
        SealedSide storage s = _sides[c.plan][c.side];
        _note(s, c);
        at = _behind(_meters(c, _notedNow(s, c)), room, rate);
        handle = asked[_question(c, at)]; // asked before about the same: the same question again, nobody holds anybody up
        if (handle == 0) {
            if ((s.yes != 0 && _covers(at, s.yes)) || (s.no != 0 && _covers(s.no, at))) {
                revert SealedLevels.AnswerKnown();
            }
            asked[_question(c, at)] = handle = _compare(s, at);
        }
        SealedLevels.show(handle, reader);
        emit Asked(id, upper, at, handle);
    }

    /// @notice Make an answer public that only its asker can read, so that it can be proven. Whoever may ask, may.
    function show(uint256 id, bool upper, uint256 at) external {
        Ctx memory c = _ctx(id, upper);
        keepers.readerFor(c.owner, msg.sender);
        bytes32 handle = asked[_question(c, at)];
        if (handle == 0) revert NotAsked();
        SealedLevels.show(handle, address(0));
        emit Shown(id, upper, at);
    }

    /// @notice Bring the signed answer back. Anyone; harmless to send twice.
    function prove(uint256 id, bool upper, uint256 at, bool yes, bytes calldata proof) public {
        Ctx memory c = _ctx(id, upper);
        bytes32 handle = asked[_question(c, at)];
        if (handle == 0) revert NotAsked();
        SealedLevels.check(handle, yes, proof);
        SealedSide storage s = _sides[c.plan][c.side];
        if (yes) {
            // one that asks less replaces one that asks more; of two that do not include each other, one of use now replaces
            // one that is not. So nobody can push out a yes, not even while the price is away from it
            uint256 market = _meters(c, _notedNow(s, c));
            if (s.yes == 0 || _covers(s.yes, at) || (_covers(market, at) && !_covers(market, s.yes))) s.yes = at;
        } else if (s.no == 0 || !_covers(s.no, at)) {
            s.no = at;
        }
        emit Answered(id, upper, at, yes);
    }

    /// @notice Note a better price, or that the price left the range or came back. Moves no money; anyone.
    function note(uint256 id, bool upper) external {
        Ctx memory c = _ctx(id, upper);
        _note(_sides[c.plan][c.side], c);
    }

    // ---------------------------------------------------------------- runs

    /// @notice Run a side that is due, through here. A rule that follows the price runs only this way: its position is
    /// replaced by a new one, and the plan has to go with it in the same transaction.
    function run(uint256 id, bool upper, address payTo) public lock {
        IAutopilot.Rule memory rule = pilot.ruleOf(id);
        uint256 next = posm.nextTokenId();
        _running = id;
        pilot.run(id, upper, payTo);
        _running = 0;
        if (!_follows(upper ? rule.upper : rule.lower)) return;
        // the new position is among those minted meanwhile. None has the rule when this was its last run
        for (uint256 end = posm.nextTokenId(); next < end; ++next) {
            IAutopilot.Rule memory now_ = pilot.ruleOf(next);
            if (now_.owner != rule.owner || now_.condition != address(this)) continue;
            uint256 plan = planOf[rule.owner][id];
            planOf[rule.owner][next] = plan;
            for (uint256 side; side < 2; ++side) {
                delete _sides[plan][side].noted; // both sides start again, in a new range
                Ctx memory c = _ctx(next, side == 1);
                _note(_sides[plan][side], c);
            }
            emit PlanCarried(id, next, plan);
            return;
        }
    }

    /// @notice A yes, and the run it is for, in one transaction: nobody can step in between.
    function proveAndRun(uint256 id, bool upper, uint256 at, bytes calldata proof, address payTo) external {
        prove(id, upper, at, true, proof);
        run(id, upper, payTo);
    }

    /// @inheritdoc IAlucardCondition
    function isMet(address autopilot, uint256 id, bool upper) external view returns (bool) {
        if (autopilot != address(pilot)) return false;
        Ctx memory c = _ctx(id, upper);
        if (_follows(c.word) && _running != id) return false; // see `run`
        return _due(_sides[c.plan][c.side], c);
    }

    // ---------------------------------------------------------------- views

    struct State {
        uint256 at; // the meters now
        uint256 yes; // what is known (see SealedSide)
        uint256 no;
        bool due; // its condition is known to be true now
        bool follows; // runs only through `run` here
        Memory noted; // what a side remembers, and what it would after `note`
        Memory next;
    }

    /// @notice What the public knows about a side. Reverts without a plan or a fresh price.
    function stateOf(uint256 id, bool upper) external view returns (State memory v) {
        Ctx memory c = _ctx(id, upper);
        SealedSide storage s = _sides[c.plan][c.side];
        Memory memory m = _notedNow(s, c);
        v.at = _meters(c, m);
        (v.yes, v.no, v.follows) = (s.yes, s.no, _follows(c.word));
        v.due = v.yes != 0 && _covers(v.at, v.yes);
        (v.noted, v.next) = (s.noted, m);
    }

    /// @notice The handles of an owner's levels, for whom they let read them. Empty without a plan.
    function levelsOf(address owner, uint256 id) external view returns (euint32[] memory) {
        uint256 plan = planOf[owner][id];
        return plan == 0 ? new euint32[](0) : _levelsOf(plan);
    }

    // ---------------------------------------------------------------- inside

    /// @dev Everything about one side now that is read once.
    struct Ctx {
        address owner;
        uint256 id;
        uint256 plan;
        uint256 side; // in _sides
        bool upper;
        bool away;
        uint8 legs;
        uint24 pool; // where the money is
        uint256 word; // this side of the rule
        int24 low;
        int24 high;
        uint32 lastRun;
        uint32 feesSince;
        int24 tick; // Chainlink's, of the pool the position is in (also while its money is away)
    }

    function _ctx(uint256 id, bool upper) internal view returns (Ctx memory c) {
        IAutopilot.Rule memory rule = pilot.ruleOf(id);
        (c.owner, c.id, c.upper, c.legs, c.pool) = (rule.owner, id, upper, rule.legs, rule.pool);
        c.plan = planOf[rule.owner][id];
        if (c.plan == 0 || rule.condition != address(this)) revert NoPlan();
        uint24 home = rule.pool;
        if (rule.legs != 0) {
            IAutopilot.Plan memory p = pilot.planOf(id);
            if (p.away) (c.away, home) = (true, p.otherPool);
        }
        c.side = (c.away ? 2 : 0) + (upper ? 1 : 0);
        c.word = upper ? rule.upper : rule.lower;
        (c.low, c.high) = (int24(uint24(rule.lower)), int24(uint24(rule.upper)));
        c.lastRun = OrderState.decodeSide(c.word).lastRun;
        c.feesSince = rule.feesSince;
        PoolKey memory key = book.poolKeyAt(home);
        bool ok;
        (ok, c.tick) = prices.pairTick(Currency.unwrap(key.currency0), Currency.unwrap(key.currency1));
        if (!ok) revert NoPrice();
    }

    function _past(Ctx memory c) internal pure returns (uint256) {
        if (c.away) return 0; // while the money is elsewhere there is no range to leave
        if (c.upper) return c.tick >= c.high ? uint256(int256(c.tick) - c.high) + 1 : 0;
        return c.tick < c.low ? uint256(int256(c.low) - c.tick) : 0;
    }

    /// @dev A side's memory with today's price taken in.
    function _notedNow(SealedSide storage s, Ctx memory c) internal view returns (Memory memory m) {
        m = s.noted;
        if (m.since != c.lastRun) m = Memory(c.lastRun, c.tick, 0);
        else if (c.upper ? c.tick < m.best : c.tick > m.best) m.best = c.tick;
        if (_past(c) == 0) m.awaySince = 0;
        else if (m.awaySince == 0) m.awaySince = uint32(block.timestamp);
    }

    function _note(SealedSide storage s, Ctx memory c) internal {
        Memory memory m = _notedNow(s, c);
        if (_differs(s.noted, m)) s.noted = m;
    }

    function _differs(Memory memory a, Memory memory b) internal pure returns (bool) {
        return a.since != b.since || a.best != b.best || a.awaySince != b.awaySince;
    }

    function _meters(Ctx memory c, Memory memory m) internal view returns (uint256 v) {
        int256 t = c.tick;
        v = _put(PRICE, uint256(c.upper ? t + TICK_BASE : TICK_BASE - t));
        v |= _put(PAST, _past(c));
        v |= _put(TRAIL, uint256(c.upper ? t - m.best : m.best - t));
        v |= _put(TIME, block.timestamp > c.lastRun ? (block.timestamp - c.lastRun) / 60 : 0);
        if (m.awaySince != 0) v |= _put(AWAY, (block.timestamp - m.awaySince) / 60);
        (uint256 fees, uint256 base) = _fees(c);
        if (base == 0) return v;
        v |= _put(FEES, FullMath.mulDiv(fees, 1e6, base));
        uint256 elapsed = block.timestamp - c.feesSince;
        if (elapsed >= 1 hours) {
            uint256 rate = FullMath.mulDiv(fees, 10_000 * 365 days, elapsed) / base;
            v |= _put(SLOW, rate < SLOW_TOP ? SLOW_TOP - rate : 0);
        }
    }

    /// @dev Uncollected fees and the position's value in token1, both x 2^32, as the RuleBook counts them. Zero while the
    /// pool is away from Chainlink, or there is no position.
    function _fees(Ctx memory c) internal view returns (uint256 fees, uint256 base) {
        if (c.away && c.legs == 1) return (0, 0); // waiting in plain tokens
        uint256 live = c.away ? pilot.planOf(c.id).parkId : c.id;
        PoolKey memory key = book.poolKeyAt(c.pool);
        PoolId pool = key.toId();
        (uint128 liq, uint256 g0, uint256 g1) =
            poolManager.getPositionInfo(pool, address(posm), c.low, c.high, bytes32(live));
        (bool ok, int24 tick) = book.tickOf(c.pool);
        if (liq == 0 || !ok) return (0, 0);
        (uint256 n0, uint256 n1) = poolManager.getFeeGrowthInside(pool, c.low, c.high);
        unchecked {
            // fee growth counters wrap, like in Uniswap
            n0 = FullMath.mulDiv(n0 - g0, liq, 1 << 96);
            n1 = FullMath.mulDiv(n1 - g1, liq, 1 << 96);
        }
        uint160 p = TickMath.getSqrtPriceAtTick(tick);
        (uint256 a0, uint256 a1) =
            PriceMath.amountsFor(p, TickMath.getSqrtPriceAtTick(c.low), TickMath.getSqrtPriceAtTick(c.high), liq);
        return (PriceMath.in1(n0, p) + n1, (PriceMath.in1(a0, p) + a1) << 32);
    }

    function _put(uint256 meter, uint256 x) internal pure returns (uint256) {
        return (x < NEVER ? x : NEVER - 1) << (32 * meter); // NEVER stays out of reach
    }

    function _get(uint256 v, uint256 meter) internal pure returns (uint256) {
        return (v >> (32 * meter)) & type(uint32).max;
    }

    /// @dev Every meter of `a` is at least that of `b`.
    function _covers(uint256 a, uint256 b) internal pure returns (bool) {
        for (uint256 i; i < METERS; ++i) {
            if (_get(a, i) < _get(b, i)) return false;
        }
        return true;
    }

    /// @dev The meters that can fall back, a little lower. Lower is always safe: a yes then needs less to hold, and says more.
    function _behind(uint256 v, uint256 room, bool rate) internal pure returns (uint256 to) {
        for (uint256 i; i < SLOW; ++i) {
            uint256 x = _get(v, i);
            // ticks by `room`, fees by room/1000 of them (their value moves with the price). Time only grows
            uint256 less = i <= TRAIL ? room : i == FEES ? FullMath.mulDivRoundingUp(x, room, 1000) : 0;
            to |= (x > less ? x - less : 0) << (32 * i);
        }
        uint256 slow = _get(v, SLOW);
        if (!rate || slow == 0) return to;
        uint256 more = room == 0 ? 0 : (SLOW_TOP - slow) / 20 + room; // with room: the rate as if 5% and `room` bps higher
        to |= (slow > more ? slow - more : 0) << (32 * SLOW);
    }

    function _due(SealedSide storage s, Ctx memory c) internal view returns (bool) {
        uint256 yes = s.yes;
        return yes != 0 && _covers(_meters(c, _notedNow(s, c)), yes);
    }

    /// @dev All seven of the first group, or all seven of the second.
    function _compare(SealedSide storage s, uint256 at) internal returns (bytes32) {
        // an empty level would count as 0, which is always reached
        if (euint32.unwrap(s.levels[0]) == 0) revert SealedLevels.NotSealed();
        ebool due = FHE.or(_group(s, 0, at), _group(s, METERS, at));
        FHE.allowThis(due);
        return ebool.unwrap(due);
    }

    function _group(SealedSide storage s, uint256 from, uint256 at) internal returns (ebool) {
        ebool[8] memory r;
        for (uint256 i; i < METERS; ++i) {
            r[i] = FHE.le(s.levels[from + i], uint32(_get(at, i)));
        }
        // in pairs, so that the chain of operations stays short
        return FHE.and(FHE.and(FHE.and(r[0], r[1]), FHE.and(r[2], r[3])), FHE.and(FHE.and(r[4], r[5]), r[6]));
    }

    function _question(Ctx memory c, uint256 at) internal pure returns (bytes32) {
        return keccak256(abi.encode(c.plan, c.side, at));
    }

    function _levelsOf(uint256 plan) internal view returns (euint32[] memory all) {
        if (plan == 0) revert NoPlan();
        uint256 sides = euint32.unwrap(_sides[plan][2].levels[0]) == 0 ? 2 : 4;
        all = new euint32[](sides * 14);
        for (uint256 i; i < all.length; ++i) {
            all[i] = _sides[plan][i / 14].levels[i % 14];
        }
    }

    function _follows(uint256 word) internal pure returns (bool) {
        OrderState.Side memory side = OrderState.decodeSide(word);
        return side.actions & OrderState.ACT_ADD != 0 && side.addMode == OrderState.ADD_CENTERED;
    }
}
