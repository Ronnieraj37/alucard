// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TransientStateLibrary} from "@uniswap/v4-core/src/libraries/TransientStateLibrary.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {INotifier} from "@uniswap/v4-periphery/src/interfaces/INotifier.sol";
import {PositionInfo} from "@uniswap/v4-periphery/src/libraries/PositionInfoLibrary.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IAutopilot} from "../interfaces/IAutopilot.sol";
import {IRuleBook} from "../interfaces/IRuleBook.sol";
import {OrderState} from "./OrderState.sol";
import {MixPlanner} from "./MixPlanner.sol";

/// @title Steps: what a run does with tokens and liquidity
/// @notice A library Autopilot calls inside an unlock of the PoolManager, acting as Autopilot (delegatecall). It decides
/// nothing: Autopilot has checked the rule, and says which position, how much, and the owner's slippage. Positions are
/// changed only through Uniswap's PositionManager, which checks the owner's approval each time.
library Steps {
    using CurrencyLibrary for Currency;
    using LPFeeLibrary for uint24;
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using TransientStateLibrary for IPoolManager;

    uint8 internal constant MAX_SLIPPAGE = 100; // as Autopilot's
    uint256 internal constant PAYOUT_GAS = 30_000; // for sending ETH: enough for a smart wallet's receive

    error SlippageLimit();
    error NothingToMove();
    error NotApproved();
    error NotClean();
    error BadSide();
    error FeesNotCollected();
    error NotPaid();
    error WouldLeaveAgain();

    struct Tools {
        IPoolManager pm;
        IPositionManager posm;
        IRuleBook book;
    }

    /// @notice Take `shareBps` of a position's liquidity and all its fees out, to this contract (0 = just the fees).
    /// @param burn burn the position as well (all of it is taken out)
    function takeOut(IPositionManager posm, PoolKey memory key, uint256 id, uint256 shareBps, bool burn) external {
        uint256 liq = posm.getPositionLiquidity(id);
        if (liq == 0) revert NothingToMove();
        _take(posm, key, id, liq * shareBps / 10_000, burn);
    }

    /// @notice Put (h0, h1) into an existing position, swapped to the mix its range needs. Returns what did not fit.
    function putIn(Tools memory t, PoolKey memory key, uint256 id, uint256 h0, uint256 h1, uint8 slippage)
        external
        returns (uint256, uint256)
    {
        (, PositionInfo info) = t.posm.getPoolAndPositionInfo(id);
        (int24 low, int24 high) = (info.tickLower(), info.tickUpper());
        uint256 f0;
        uint256 f1;
        if (t.posm.getPositionLiquidity(id) > 0) {
            // collect first: fees the position already has would otherwise be owed to us in the middle of paying
            (f0, f1) = _collect(t.posm, key, id);
            (h0, h1) = (h0 + f0, h1 + f1);
        }
        uint128 liq;
        f0 = h0;
        (h0, h1, liq) = _fit(t, key, low, high, h0, h1, slippage);
        t.book.checkDeposit(key, slippage);
        (f0, f1) = f0 != h0 && t.posm.getPositionLiquidity(id) > 0 ? _collect(t.posm, key, id) : (0, 0);
        bytes memory args = abi.encode(id, uint256(liq), _cap(h0), _cap(h1), bytes(""));
        (h0, h1) = _deposit(t.posm, key, Actions.INCREASE_LIQUIDITY, args, h0, h1);
        return (h0 + f0, h1 + f1);
    }

    /// @dev Our own swap pays fees to the position too. Adding to it would hand them to us mid-payment, which the
    /// PositionManager refuses (it is owed, not owing), so they come out first and go back with what did not fit.
    function _collect(IPositionManager posm, PoolKey memory key, uint256 id) internal returns (uint256, uint256) {
        uint256 b0 = key.currency0.balanceOfSelf();
        uint256 b1 = key.currency1.balanceOfSelf();
        _take(posm, key, id, 0, false);
        return (key.currency0.balanceOfSelf() - b0, key.currency1.balanceOfSelf() - b1);
    }

    /// @notice How a swap turns (h0, h1) into the mix a range needs, as `putIn` and `open` plan it (RuleBook.mixFor).
    function mixFor(IPoolManager pm, PoolKey memory key, int24 low, int24 high, uint256 h0, uint256 h1)
        external
        view
        returns (bool zeroForOne, uint256 amountIn, uint160 stopAt)
    {
        return MixPlanner.plan(pm, key, low, high, h0, h1);
    }

    /// @notice Open a new position around the price, `below` to `above` tick spacings wide, minted to `owner`. Returns
    /// it, its range, and what did not fit.
    function open(
        Tools memory t,
        PoolKey memory key,
        uint24 below,
        uint24 above,
        uint256 h0,
        uint256 h1,
        uint8 slippage,
        address owner
    ) external returns (uint256 id, int24 low, int24 high, uint256, uint256) {
        (low, high) = t.book.centeredRange(key, below, above);
        uint128 liq;
        (h0, h1, liq) = _fit(t, key, low, high, h0, h1, slippage);
        t.book.checkDeposit(key, slippage);
        id = t.posm.nextTokenId();
        bytes memory args = abi.encode(key, low, high, uint256(liq), _cap(h0), _cap(h1), owner, bytes(""));
        (h0, h1) = _deposit(t.posm, key, Actions.MINT_POSITION, args, h0, h1);
        return (id, low, high, h0, h1);
    }

    /// @notice Sell all of `amount`, or revert. It stops at `limit`, or at the owner's `slippage` when `limit` is 0.
    function sell(Tools memory t, PoolKey memory key, bool zeroForOne, uint256 amount, uint160 limit, uint8 slippage)
        public
        returns (uint256 got)
    {
        if (limit == 0) limit = t.book.swapLimit(key, zeroForOne, slippage);
        uint256 spent;
        (spent, got) = _swap(t.pm, key, zeroForOne, amount, limit);
        if (spent < amount) revert SlippageLimit();
    }

    /// @notice Sell what the members of a group sell, in one swap. Each gets its share by size, counted along the members
    /// so they add up to exactly what the sale got: one that sold nothing gets nothing of it, not even a rounding wei.
    function sellTogether(
        Tools memory t,
        PoolKey memory key,
        bool zeroForOne,
        uint256[] memory sells,
        uint256 total,
        uint160 limit
    ) external returns (uint256[] memory gets) {
        uint256 got = sell(t, key, zeroForOne, total, limit, 0);
        // the runner chose the members, and code of theirs may have run since the price was checked: together they may
        // not sell past the band (alone, each still may, within its owner's slippage)
        t.book.checkPrice(key);
        gets = new uint256[](sells.length);
        uint256 sold;
        uint256 paid;
        for (uint256 i; i < sells.length; ++i) {
            sold += sells[i];
            uint256 upTo = FullMath.mulDiv(got, sold, total);
            gets[i] = upTo - paid;
            paid = upTo;
        }
    }

    /// @notice Take the fee and the runner's gas, both in USD like `value`, out of `w` (what the actions use) and `x`
    /// (fees that go to the owner as they are), in proportion.
    function cut(uint256 w, uint256 x, uint256 fee, uint256 cost, uint256 value)
        external
        pure
        returns (uint256, uint256, uint256 toUs, uint256 toRunner)
    {
        toUs = FullMath.mulDiv(w + x, fee, value);
        toRunner = FullMath.mulDiv(w + x, cost, value);
        uint256 both = toUs + toRunner;
        if (both == 0) return (w, x, 0, 0);
        uint256 fromX = FullMath.mulDiv(both, x, w + x);
        uint256 fromW = both - fromX < w ? both - fromX : w;
        return (w - fromW, x - (both - fromW), toUs, toRunner);
    }

    /// @notice Send `amount` to `to`, or revert. Someone paid in ETH gets to run code while the PoolManager is unlocked:
    /// anything they leave open there would undo the whole run (and everyone else's in a group), so that is not a payment.
    function pay(IPoolManager pm, Currency c, address to, uint256 amount) external {
        uint256 open_ = pm.getNonzeroDeltaCount();
        bool ok;
        if (c.isAddressZero()) {
            uint256 g = PAYOUT_GAS;
            assembly ("memory-safe") {
                ok := call(g, to, amount, 0, 0, 0, 0)
            }
        } else {
            bytes memory ret;
            (ok, ret) = Currency.unwrap(c).call(abi.encodeCall(IERC20.transfer, (to, amount)));
            ok = ok && (ret.length == 0 || (ret.length == 32 && abi.decode(ret, (uint256)) == 1));
        }
        if (!ok || pm.getNonzeroDeltaCount() != open_) revert NotPaid();
    }

    /// @notice Put tokens into the PoolManager as the owner's own balance, and count them among the ones the owner's rules
    /// are `waiting` with. Only when this contract may bring them back.
    function hold(
        IPoolManager pm,
        mapping(Currency => uint256) storage waiting,
        address owner,
        PoolKey memory key,
        uint256 amount0,
        uint256 amount1
    ) external returns (uint128, uint128) {
        _hold(pm, waiting, owner, key.currency0, amount0);
        _hold(pm, waiting, owner, key.currency1, amount1);
        return (_cap(amount0), _cap(amount1));
    }

    function _hold(
        IPoolManager pm,
        mapping(Currency => uint256) storage waiting,
        address owner,
        Currency c,
        uint256 amount
    ) private {
        if (amount == 0) return;
        if (!pm.isOperator(owner, address(this)) && pm.allowance(owner, address(this), c.toId()) != type(uint256).max) {
            revert NotApproved();
        }
        _settle(pm, c, amount);
        pm.mint(owner, c.toId(), amount);
        waiting[c] += amount;
    }

    /// @notice Take what a rule waits with out again, to this contract (the owner may have used some of it). The
    /// PoolManager checks that the owner approved this contract for it.
    function release(
        IPoolManager pm,
        mapping(Currency => uint256) storage waiting,
        address owner,
        PoolKey memory key,
        IAutopilot.Plan memory plan
    ) external {
        free(waiting, key, plan);
        _release(pm, owner, key.currency0, plan.held0, address(this));
        _release(pm, owner, key.currency1, plan.held1, address(this));
    }

    function _release(IPoolManager pm, address owner, Currency c, uint256 amount, address to) private {
        uint256 has = pm.balanceOf(owner, c.toId());
        if (amount > has) amount = has;
        if (amount == 0) return;
        pm.burn(owner, c.toId(), amount);
        pm.take(c, to, amount);
    }

    /// @notice Stop counting what a rule waits with: the owner may cash it out.
    function free(mapping(Currency => uint256) storage waiting, PoolKey memory key, IAutopilot.Plan memory plan)
        public
    {
        waiting[key.currency0] -= plan.held0;
        waiting[key.currency1] -= plan.held1;
    }

    /// @notice Pay an owner their balance in the PoolManager, less what their live rules wait with: a rule would
    /// otherwise come back with another rule's tokens.
    /// @param args the owner, then the currencies
    function cashOut(
        IPoolManager pm,
        mapping(Currency => uint256) storage waiting,
        uint256[] memory args,
        address to
    ) external {
        address owner = address(uint160(args[0]));
        bool paid;
        for (uint256 i = 1; i < args.length; ++i) {
            Currency c = Currency.wrap(address(uint160(args[i])));
            uint256 has = pm.balanceOf(owner, c.toId());
            uint256 kept = waiting[c];
            if (has <= kept) continue;
            _release(pm, owner, c, has - kept, to);
            paid = true;
        }
        // all of it waits for rules of the owner's (an expired one too, until the owner removes it)
        if (!paid) revert NothingToMove();
    }

    // ------------------------------------------------------------------ internal

    /// @notice Reverts unless a rule is valid (RuleBook.checkRule) and everything its runs need is in place when it is
    /// set (Autopilot, acting as itself):
    ///  - Autopilot is approved for the position, and for the second one if the rule has one (`legs` 2);
    ///  - nobody else is approved for the position alone, or for the second one: they could attach a rule themselves
    ///    (Uniswap does not tell us who subscribed), and it would go on acting after the owner took that approval back.
    ///    (Someone approved for all of an owner's positions can do anything with them, this included: that is the owner's.)
    ///  - no other contract is subscribed to the second position: it could stop a run;
    ///  - a rule that waits in plain tokens (`legs` 1) may put each token a move can leave there in the PoolManager in
    ///    the owner's name and bring it back, each time: an allowance that runs out would strand the next move;
    ///  - the sides of a second position keep the fees with the money and do not read the fee rate: that position is
    ///    not subscribed here, so Uniswap does not tell us its fees or when they were collected;
    ///  - a side that reads the fee rate starts on a position whose fees were collected: older ones would count as new. And
    ///    the other side does not collect them more often than the rate can be measured;
    ///  - its pools charge no more than the band around Chainlink's price: nobody would earn anything by bringing a pushed
    ///    pool with a higher fee back into it, and the rule would wait;
    ///  - a side that asks the owner's own condition contract has one;
    ///  - a distance past the range's edge is a price that exists;
    ///  - of a rule with two legs, the way out and the way back are not both true at one price (see _checkWays);
    ///  - following the price mints new positions, which no approval of a single position can cover;
    ///  - the position is worth `minPosition`: running a smaller one would cost more than it is worth to anyone.
    function checkNeeds(
        Tools memory t,
        address owner,
        uint256 id,
        uint24 home,
        uint24 away,
        uint256 minPosition,
        IAutopilot.Config memory config
    ) external view {
        (uint8 legs, uint256 parkId) = (config.legs, config.parkId);
        if (
            config.slippage == 0 || config.slippage > MAX_SLIPPAGE || config.maxCostCents == 0 || legs > 2
                || (legs != 2 && parkId != 0) || (config.expiry != 0 && config.expiry <= block.timestamp)
        ) revert IAutopilot.BadRule();
        uint256[4] memory sides = [config.lower, config.upper, config.awayLower, config.awayUpper];
        if (t.book.prices().stopped(false)) revert IAutopilot.Stopped();
        t.book.checkRule(home, away, legs, sides);
        if (!_approved(t.posm, owner, id) || (legs == 2 && !_approved(t.posm, owner, parkId))) revert NotApproved();
        if (_othersMay(t.posm, id)) revert NotApproved();
        if (legs == 2) {
            if (_othersMay(t.posm, parkId)) revert NotApproved();
            if (address(INotifier(address(t.posm)).subscriber(parkId)) != address(0)) revert BadSide();
        }
        (PoolKey memory key, PositionInfo info) = t.posm.getPoolAndPositionInfo(id);
        uint128 liq = t.posm.getPositionLiquidity(id);
        if (t.book.worth(key, info.tickLower(), info.tickUpper(), liq) < minPosition) revert IAutopilot.TooSmall();
        _checkWays(t, info, parkId, home, away, legs, sides);
        _checkFee(t.book, key);
        if (away != home) _checkFee(t.book, t.book.poolKeyAt(away));
        bool asks;
        for (uint256 i; i < 4; ++i) {
            OrderState.Side memory sd = OrderState.decodeSide(sides[i]);
            if (
                sd.actions & OrderState.ACT_ADD != 0 && sd.addMode == OrderState.ADD_CENTERED
                    && !IERC721(address(t.posm)).isApprovedForAll(owner, address(this))
            ) revert NotApproved();
            asks = asks || _reads(sd, OrderState.CHECK_EXTERNAL);
            bool apr = _reads(sd, OrderState.CHECK_APR);
            if (i < 2) {
                if (!apr) continue;
                (bool ok, uint256 old) =
                    t.book.feeBps(address(t.posm), id, home, info.tickLower(), info.tickUpper());
                if (!ok || old != 0) revert FeesNotCollected();
                uint256 rate = uint24(sd.checker == OrderState.CHECK_APR ? sd.value : sd.value2);
                _checkOften(OrderState.decodeSide(sides[1 - i]), rate, t.book.MIN_APR_TIME());
            } else if (legs == 2) {
                bool feesApart = sd.actions & OrderState.ACT_REMOVE != 0 && sd.actions & OrderState.ACT_KEEP_FEES == 0;
                if (apr || feesApart) revert BadSide();
            }
        }
        if (config.condition == address(0) ? asks : config.condition.code.length == 0) revert IAutopilot.BadRule();
        if (legs != 1 || t.pm.isOperator(owner, address(this))) return;
        bool need0;
        bool need1;
        for (uint256 i; i < 2; ++i) {
            OrderState.Side memory sd = OrderState.decodeSide(sides[i]);
            if (sd.actions & OrderState.ACT_MOVE == 0) continue;
            bool swaps = sd.actions & OrderState.ACT_SWAP != 0;
            if (!swaps || !sd.swapToToken1) need0 = true;
            if (!swaps || sd.swapToToken1) need1 = true;
        }
        if (
            (need0 && t.pm.allowance(owner, address(this), key.currency0.toId()) != type(uint256).max)
                || (need1 && t.pm.allowance(owner, address(this), key.currency1.toId()) != type(uint256).max)
        ) revert NotApproved();
    }

    /// @dev A side that runs again and again and collects the fees each time must leave the other one time to measure
    /// their rate (`apr`, in bps a year). With "and", one slow condition is enough.
    function _checkOften(OrderState.Side memory sd, uint256 apr, uint256 minTime) private pure {
        if (!sd.repeat || sd.actions & OrderState.ACT_MOVE != 0) return;
        (bool fast, bool slow) = _pace(sd.checker, uint24(sd.value), apr, minTime);
        if (sd.combine != OrderState.COMBINE_NONE) {
            (bool fast2, bool slow2) = _pace(sd.checker2, uint24(sd.value2), apr, minTime);
            fast = (fast || fast2) && !(sd.combine == OrderState.COMBINE_AND && (slow || slow2));
        }
        if (fast) revert BadSide();
    }

    /// @dev Whether a condition can come true again within twice `minTime`: a timer, or fees that add up to `value` bps
    /// while they earn less than `apr` a year. (The others need the price to move: neither.)
    function _pace(uint8 checker, uint256 value, uint256 apr, uint256 minTime) private pure returns (bool fast, bool slow) {
        if (checker == OrderState.CHECK_TIME) slow = value * 60 >= 2 * minTime;
        else if (checker == OrderState.CHECK_FEES) slow = value * 365 days >= apr * 2 * minTime;
        else return (false, false);
        fast = !slow;
    }

    /// @dev One tick is 0.01%, 100 units of a pool's fee.
    function _checkFee(IRuleBook book, PoolKey memory key) private view {
        uint256 band = book.prices().bandOf(Currency.unwrap(key.currency0), Currency.unwrap(key.currency1));
        if (!key.fee.isDynamicFee() && key.fee > band * 100) revert IRuleBook.PoolNotAllowed();
    }

    /// @dev A price a side waits for, as a tick of a pool: the side is true on one side of it.
    struct Level {
        bool is_;
        bool above; // true from the tick up (an upper side), else below it
        uint24 pool;
        int256 tick;
    }

    /// @dev Reverts (BadSide) when a distance past an edge is beyond every price, and when a rule's way out and way back
    /// are both true at one price: anyone could then move the money back and forth, a fee and a swap each time, while the
    /// price stands still. Ways with two joined conditions ("and") are not judged: both may never hold together.
    function _checkWays(
        Tools memory t,
        PositionInfo info,
        uint256 parkId,
        uint24 home,
        uint24 away,
        uint8 legs,
        uint256[4] memory sides
    ) private view {
        Level[2][4] memory levels;
        for (uint256 i; i < 4; ++i) {
            if (i == 2 && legs == 2) (, info) = t.posm.getPoolAndPositionInfo(parkId);
            OrderState.Side memory sd = OrderState.decodeSide(sides[i]);
            if (sd.checker == OrderState.CHECK_OFF) continue;
            uint24 own = i < 2 ? home : away;
            levels[i][0] = _level(sd.checker, sd.value, sd.checkPool, own, info, i % 2 == 1);
            if (sd.combine != OrderState.COMBINE_NONE) {
                levels[i][1] = _level(sd.checker2, sd.value2, sd.checkPool2, own, info, i % 2 == 1);
            }
            bool judged = sd.actions & OrderState.ACT_MOVE != 0 && sd.combine != OrderState.COMBINE_AND;
            if (!judged) (levels[i][0].is_, levels[i][1].is_) = (false, false);
        }
        for (uint256 k; k < 16; ++k) {
            (Level memory a, Level memory b) = (levels[k & 1][(k >> 1) & 1], levels[2 + ((k >> 2) & 1)][k >> 3]);
            if (!a.is_ || !b.is_ || !_samePrice(t.book, a.pool, b.pool)) continue;
            if (a.above == b.above || (a.above ? a.tick < b.tick : b.tick < a.tick)) revert BadSide();
        }
    }

    /// @dev Whether the ticks of two pools are the same price: one pool, or two of the same pair.
    function _samePrice(IRuleBook book, uint24 a, uint24 b) private view returns (bool) {
        if (a == b) return true;
        (PoolKey memory x, PoolKey memory y) = (book.poolKeyAt(a), book.poolKeyAt(b));
        return x.currency0 == y.currency0 && x.currency1 == y.currency1;
    }

    function _level(uint8 checker, int24 value, uint24 pool, uint24 own, PositionInfo info, bool upper)
        private
        pure
        returns (Level memory l)
    {
        l.above = upper;
        l.pool = pool == 0 ? own : pool;
        l.tick = value;
        if (checker == OrderState.CHECK_EDGE) {
            l.tick = upper ? int256(info.tickUpper()) + value : int256(info.tickLower()) - value;
            if (l.tick <= int256(TickMath.MIN_TICK) + 1000 || l.tick >= int256(TickMath.MAX_TICK) - 1000) revert BadSide();
        }
        l.is_ = checker == OrderState.CHECK_EDGE || checker == OrderState.CHECK_TICK || checker == OrderState.CHECK_LINK;
    }

    /// @dev Whether a side has a condition of this kind.
    function _reads(OrderState.Side memory sd, uint8 checker) internal pure returns (bool) {
        return sd.checker == checker || (sd.combine != OrderState.COMBINE_NONE && sd.checker2 == checker);
    }

    /// @notice Why a run may not touch the position(s) it needs now, as an error's selector (0 = it may). They must still be
    /// the owner's, approved, and the rule's one still subscribed here: Uniswap tells us when that ends, and this does not
    /// rely on it.
    /// @param parkId the second position, if this run uses it (else 0)
    /// @param mints the run opens a new position, which no approval of a single one can cover
    function notReady(IPositionManager posm, address owner, uint256 id, uint256 parkId, bool mints)
        external
        view
        returns (bytes4)
    {
        if (_ownerOf(posm, id) != owner || _subscriber(posm, id) != address(this)) {
            return IAutopilot.OwnerChanged.selector;
        }
        bool all = IERC721(address(posm)).isApprovedForAll(owner, address(this));
        if (!all && (mints || IERC721(address(posm)).getApproved(id) != address(this))) return NotApproved.selector;
        if (parkId == 0) return 0;
        // a contract subscribed to the second one would run in the middle of ours, on the runner's gas
        if (_ownerOf(posm, parkId) != owner || _subscriber(posm, parkId) != address(0)) {
            return IAutopilot.OwnerChanged.selector;
        }
        // whoever is approved for one of the two could take what the run brings into it (when the rule was set, nobody was)
        if (_othersMay(posm, id) || _othersMay(posm, parkId)) return NotApproved.selector;
        return all || IERC721(address(posm)).getApproved(parkId) == address(this) ? bytes4(0) : NotApproved.selector;
    }

    /// @notice Once a move has brought the money home: revert if a side there would move it out again now. Anyone could
    /// otherwise send it back and forth, a fee and a swap each time, when both ways are true at once (two pairs whose
    /// prices go together, or two that have nothing to do with each other: `_checkWays` cannot compare those).
    function checkStays(IRuleBook book, uint256 id) external view {
        for (uint256 i; i < 2; ++i) {
            IRuleBook.Look memory look = IAutopilot(address(this)).lookOf(id, i == 1);
            uint8 actions = OrderState.decodeSide(i == 1 ? look.upper : look.lower).actions;
            if (actions & OrderState.ACT_MOVE != 0 && book.met(look)) revert WouldLeaveAgain();
        }
    }

    /// @notice Whether a run may go by the price now: the pool is near Chainlink, or (`takesOut`, for a side that only takes
    /// liquidity out) Chainlink has a price at all.
    function priced(IRuleBook book, uint24 pool, bool takesOut) external view returns (bool ok) {
        (ok,) = book.tickOf(pool);
        if (ok || !takesOut) return ok;
        PoolKey memory key = book.poolKeyAt(pool);
        (ok,) = book.prices().pairTick(Currency.unwrap(key.currency0), Currency.unwrap(key.currency1));
    }

    /// @dev Zero for a position that does not exist, like a burned one.
    function _ownerOf(IPositionManager posm, uint256 id) private view returns (address) {
        try IERC721(address(posm)).ownerOf(id) returns (address owner) {
            return owner;
        } catch {
            return address(0);
        }
    }

    function _subscriber(IPositionManager posm, uint256 id) private view returns (address) {
        return address(INotifier(address(posm)).subscriber(id));
    }

    /// @dev Whether someone other than Autopilot is approved for this one position.
    function _othersMay(IPositionManager posm, uint256 id) internal view returns (bool) {
        address other = IERC721(address(posm)).getApproved(id);
        return other != address(0) && other != address(this);
    }

    function _approved(IPositionManager posm, address owner, uint256 id) internal view returns (bool) {
        return IERC721(address(posm)).getApproved(id) == address(this)
            || IERC721(address(posm)).isApprovedForAll(owner, address(this));
    }

    /// @dev Take liquidity and fees out. No minimum: Autopilot checked the price against Chainlink, and every swap has
    /// its own limit.
    function _take(IPositionManager posm, PoolKey memory key, uint256 id, uint256 liquidity, bool burn) internal {
        _clean(posm, key);
        bytes[] memory p = new bytes[](2);
        p[0] = burn
            ? abi.encode(id, uint128(0), uint128(0), bytes(""))
            : abi.encode(id, liquidity, uint128(0), uint128(0), bytes(""));
        p[1] = abi.encode(key.currency0, key.currency1, address(this));
        uint8 action = uint8(burn ? Actions.BURN_POSITION : Actions.DECREASE_LIQUIDITY);
        posm.modifyLiquiditiesWithoutUnlock(abi.encodePacked(action, uint8(Actions.TAKE_PAIR)), p);
    }

    /// @dev Swap holdings to the mix a range needs, never more than the owner's slippage past the price. Returns them
    /// and the liquidity they buy. The stop is planned along the pool's liquidity as the swap will meet it (MixPlanner),
    /// so a cliff on the way does not leave money out (test/autopilot/Autopilot.utilization.t.sol).
    function _fit(Tools memory t, PoolKey memory key, int24 low, int24 high, uint256 h0, uint256 h1, uint8 slippage)
        internal
        returns (uint256, uint256, uint128 liq)
    {
        (bool zeroForOne, uint256 amount, uint160 stopAt) = MixPlanner.plan(t.pm, key, low, high, h0, h1);
        if (amount > 0) {
            uint160 limit = t.book.swapLimit(key, zeroForOne, slippage);
            bool toMix = stopAt != 0 && (zeroForOne ? stopAt > limit : stopAt < limit);
            if (toMix) limit = stopAt;
            (uint256 spent, uint256 got) = _swap(t.pm, key, zeroForOne, amount, limit);
            if (!toMix && spent < amount) revert SlippageLimit();
            (h0, h1) = zeroForOne ? (h0 - spent, h1 + got) : (h0 + got, h1 - spent);
        }
        liq = t.book.liquidityFor(key, low, high, h0, h1);
        if (liq == 0) revert NothingToMove();
        return (h0, h1, liq);
    }

    /// @dev Pay for a liquidity action out of the PositionManager's hands, and take back what it did not use.
    function _deposit(
        IPositionManager posm,
        PoolKey memory key,
        uint256 action,
        bytes memory args,
        uint256 h0,
        uint256 h1
    ) internal returns (uint256, uint256) {
        _clean(posm, key);
        (Currency c0, Currency c1) = (key.currency0, key.currency1);
        uint256 b0 = c0.balanceOfSelf() - h0;
        uint256 b1 = c1.balanceOfSelf() - h1;
        uint256 eth;
        if (c0.isAddressZero()) eth = h0;
        else if (h0 > 0) c0.transfer(address(posm), h0);
        if (h1 > 0) c1.transfer(address(posm), h1);
        bytes[] memory p = new bytes[](5);
        p[0] = args;
        p[1] = abi.encode(c0, uint256(0), false); // 0 = all that is owed; false = from the PositionManager itself
        p[2] = abi.encode(c1, uint256(0), false);
        p[3] = abi.encode(c0, address(this));
        p[4] = abi.encode(c1, address(this));
        bytes memory actions = abi.encodePacked(
            uint8(action), uint8(Actions.SETTLE), uint8(Actions.SETTLE), uint8(Actions.SWEEP), uint8(Actions.SWEEP)
        );
        posm.modifyLiquiditiesWithoutUnlock{value: eth}(actions, p);
        return (c0.balanceOfSelf() - b0, c1.balanceOfSelf() - b1);
    }

    /// @dev The PositionManager keeps one running balance per currency for everyone in this unlock, and our calls take
    /// all it is owed and pay all it owes. So it must owe and be owed nothing before each of them: otherwise a debt
    /// someone else left (a payee's callback, say) would be paid out of an owner's money.
    function _clean(IPositionManager posm, PoolKey memory key) internal view {
        IPoolManager pm = posm.poolManager();
        if (pm.currencyDelta(address(posm), key.currency0) != 0 || pm.currencyDelta(address(posm), key.currency1) != 0)
        {
            revert NotClean();
        }
    }

    function _swap(IPoolManager pm, PoolKey memory key, bool zeroForOne, uint256 amount, uint160 limit)
        internal
        returns (uint256 spent, uint256 got)
    {
        (uint160 current,,,) = pm.getSlot0(key.toId());
        if (zeroForOne ? limit >= current : limit <= current) return (0, 0);
        BalanceDelta d = pm.swap(
            key, SwapParams({zeroForOne: zeroForOne, amountSpecified: -int256(amount), sqrtPriceLimitX96: limit}), ""
        );
        spent = _positive(-(zeroForOne ? d.amount0() : d.amount1()));
        got = _positive(zeroForOne ? d.amount1() : d.amount0());
        _settle(pm, zeroForOne ? key.currency0 : key.currency1, spent);
        if (got > 0) pm.take(zeroForOne ? key.currency1 : key.currency0, address(this), got);
    }

    function _settle(IPoolManager pm, Currency c, uint256 amount) internal {
        if (amount == 0) return;
        pm.sync(c); // also for ETH: a token synced and not settled would otherwise take the payment
        if (c.isAddressZero()) {
            pm.settle{value: amount}();
        } else {
            c.transfer(address(pm), amount);
            pm.settle();
        }
    }

    function _positive(int128 x) internal pure returns (uint256) {
        return x > 0 ? uint256(uint128(x)) : 0;
    }

    function _cap(uint256 x) internal pure returns (uint128) {
        return x > type(uint128).max ? type(uint128).max : uint128(x);
    }
}
