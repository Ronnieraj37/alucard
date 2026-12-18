// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TransientStateLibrary} from "@uniswap/v4-core/src/libraries/TransientStateLibrary.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {PositionInfo} from "@uniswap/v4-periphery/src/libraries/PositionInfoLibrary.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IRuleBook} from "../interfaces/IRuleBook.sol";
import {OrderState} from "./OrderState.sol";
import {MixPlanner} from "./MixPlanner.sol";

/// @title Steps: what a run does with tokens and liquidity
/// @notice A library Autopilot calls inside an unlock of the PoolManager, acting as Autopilot (delegatecall). It decides
/// nothing: Autopilot has checked the rule, and says which position, how much, and the owner's slippage. Positions are
/// changed only through Uniswap's PositionManager, which checks the owner's approval each time.
library Steps {
    using CurrencyLibrary for Currency;
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using TransientStateLibrary for IPoolManager;

    error SlippageLimit();
    error NothingToMove();
    error NotApproved();
    error NotClean();
    error BadSide();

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
        external
        returns (uint256 got)
    {
        if (limit == 0) limit = t.book.swapLimit(key, zeroForOne, slippage);
        uint256 spent;
        (spent, got) = _swap(t.pm, key, zeroForOne, amount, limit);
        if (spent < amount) revert SlippageLimit();
    }

    /// @notice Put tokens into the PoolManager as the owner's own balance (a rule waits in them). Only when this
    /// contract may bring them back.
    function hold(IPoolManager pm, address owner, Currency c, uint256 amount) external returns (uint128) {
        if (amount == 0) return 0;
        if (!pm.isOperator(owner, address(this)) && pm.allowance(owner, address(this), c.toId()) < amount) {
            revert NotApproved();
        }
        _settle(pm, c, amount);
        pm.mint(owner, c.toId(), amount);
        return _cap(amount);
    }

    /// @notice Take up to `amount` of an owner's balance in the PoolManager out again (they may have used some of it).
    /// The PoolManager checks that the owner approved this contract for it.
    function release(IPoolManager pm, address owner, Currency c, uint256 amount, address to) external {
        uint256 has = pm.balanceOf(owner, c.toId());
        if (amount > has) amount = has;
        if (amount == 0) return;
        pm.burn(owner, c.toId(), amount);
        pm.take(c, to, amount);
    }

    // ------------------------------------------------------------------ internal

    /// @notice Reverts unless a rule is valid (RuleBook.checkRule) and everything its runs need is in place when it is
    /// set (Autopilot, acting as itself):
    ///  - Autopilot is approved for the position, and for the second one if the rule has one (`legs` 2);
    ///  - with a second position, nobody else is approved for the first one alone: they could attach this rule, which
    ///    brings the second position's money into the one they control. Uniswap does not tell us who subscribed, but it
    ///    keeps one approved address per position, so without another there it was the owner, or an operator for all;
    ///  - a rule that waits in plain tokens (`legs` 1) may put each token a move can leave there in the PoolManager in
    ///    the owner's name and bring it back;
    ///  - the sides of a second position keep the fees with the money and do not read the fee rate: that position is
    ///    not subscribed here, so Uniswap does not tell us its fees or when they were collected.
    /// @param sides the home leg's lower and upper side, then the other leg's
    function checkNeeds(
        Tools memory t,
        address owner,
        uint256 id,
        uint24 home,
        uint24 away,
        uint8 legs,
        uint256 parkId,
        uint256[4] memory sides
    ) external view {
        t.book.checkRule(home, away, legs, sides);
        if (!_approved(t.posm, owner, id) || (legs == 2 && !_approved(t.posm, owner, parkId))) revert NotApproved();
        if (legs == 2) {
            address other = IERC721(address(t.posm)).getApproved(id);
            if (other != address(0) && other != address(this)) revert NotApproved();
            for (uint256 i = 2; i < 4; ++i) {
                OrderState.Side memory sd = OrderState.decodeSide(sides[i]);
                bool apr = sd.checker == OrderState.CHECK_APR
                    || (sd.combine != OrderState.COMBINE_NONE && sd.checker2 == OrderState.CHECK_APR);
                bool feesApart = sd.actions & OrderState.ACT_REMOVE != 0 && sd.actions & OrderState.ACT_KEEP_FEES == 0;
                if (apr || feesApart) revert BadSide();
            }
        }
        if (legs != 1 || t.pm.isOperator(owner, address(this))) return;
        (PoolKey memory key,) = t.posm.getPoolAndPositionInfo(id);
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
            (need0 && t.pm.allowance(owner, address(this), key.currency0.toId()) == 0)
                || (need1 && t.pm.allowance(owner, address(this), key.currency1.toId()) == 0)
        ) revert NotApproved();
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
