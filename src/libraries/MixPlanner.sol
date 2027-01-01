// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {TickBitmap} from "@uniswap/v4-core/src/libraries/TickBitmap.sol";
import {BitMath} from "@uniswap/v4-core/src/libraries/BitMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {ProtocolFeeLibrary} from "@uniswap/v4-core/src/libraries/ProtocolFeeLibrary.sol";
import {PriceMath} from "./PriceMath.sol";

/// @title MixPlanner: where a swap must stop for holdings to fit a range
/// @notice A deposit into a range around the price needs both tokens in the range's mix. Selling one token for the
/// other moves the price, and the mix the range needs moves with it. This finds the price where the two meet, walking
/// the pool's liquidity tick by tick as the swap itself will, so liquidity that changes on the way (a cliff, or one
/// placed there on purpose) does not leave money out of the range.
library MixPlanner {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using ProtocolFeeLibrary for uint16;
    using ProtocolFeeLibrary for uint24;

    /// @notice Most liquidity steps (initialized ticks, or bitmap words without one) walked. The swap stops there if the
    /// mix is not met by then, and what does not fit goes to the owner: guessing on from there could aim past the owner's
    /// limit, and the run would fail for as long as someone keeps dust on that many ticks.
    uint256 internal constant MAX_STEPS = 32;

    /// @dev The swap so far: price, tick and liquidity reached, what is held there, the range, the swap fee.
    struct Walk {
        uint160 p;
        int24 tick;
        uint128 liquidity;
        uint256 h0;
        uint256 h1;
        uint160 a;
        uint160 b;
        uint24 fee;
    }

    /// @notice Which token to sell, and the price to stop at, for (h0, h1) to fit [low, high].
    /// @return zeroForOne true to sell token0 for token1
    /// @return amountIn all of the token sold (the stop decides how much goes); 0 = it fits already
    /// @return stopAt the price to stop at; 0 = all of amountIn is sold before the price gets into the range
    function plan(IPoolManager pm, PoolKey memory key, int24 low, int24 high, uint256 h0, uint256 h1)
        internal
        view
        returns (bool zeroForOne, uint256 amountIn, uint160 stopAt)
    {
        PoolId id = key.toId();
        (uint160 p, int24 tick, uint24 protocolFee, uint24 lpFee) = pm.getSlot0(id);
        Walk memory w = Walk({
            p: p,
            tick: tick,
            liquidity: pm.getLiquidity(id),
            h0: h0,
            h1: h1,
            a: TickMath.getSqrtPriceAtTick(low),
            b: TickMath.getSqrtPriceAtTick(high),
            fee: 0
        });
        (zeroForOne, amountIn) = PriceMath.sellForRange(p, w.a, w.b, h0, h1);
        if (amountIn == 0) return (zeroForOne, 0, 0);
        amountIn = zeroForOne ? h0 : h1;
        uint16 cut = zeroForOne ? protocolFee.getZeroForOneFee() : protocolFee.getOneForZeroFee();
        w.fee = cut == 0 ? lpFee : cut.calculateSwapFee(lpFee);
        if (w.fee >= 1e6) return (zeroForOne, amountIn, 0);
        bool cut_;
        (stopAt, cut_) = _walk(pm, id, w, key.tickSpacing, zeroForOne, zeroForOne ? low : high);
        // it started outside, and all of it is sold before the price gets into the range: nothing to stop for. (Not when
        // the walk ran out of steps there: selling on would carry one token alone into the range, where it does not fit.)
        if (!cut_ && (zeroForOne ? stopAt >= w.b : stopAt <= w.a)) stopAt = 0;
    }

    /// @dev The price where the mix fits, going towards `edge` (the range's far edge), and whether MAX_STEPS cut it short.
    function _walk(IPoolManager pm, PoolId id, Walk memory w, int24 spacing, bool zeroForOne, int24 edge)
        private
        view
        returns (uint160, bool)
    {
        for (uint256 i; i < MAX_STEPS; ++i) {
            (int24 next, bool initialized) = _next(pm, id, w.tick, spacing, zeroForOne);
            if (zeroForOne ? next <= edge : next >= edge) (next, initialized) = (edge, false);
            uint160 s = TickMath.getSqrtPriceAtTick(next);
            // the mix is met before s: it is in this stretch, where the liquidity does not change
            if (_tooMuchToken1(w, s) == zeroForOne) return (_search(w, s, zeroForOne), false);
            if (next == edge) return (s, false); // not even at the range's edge: go all the way
            (w.h0, w.h1) = _after(w, s);
            w.p = s;
            if (initialized) {
                (, int128 net) = pm.getTickLiquidity(id, next);
                // crossing down takes the tick's liquidity away, crossing up adds it (as the PoolManager does)
                if (zeroForOne) net = -net;
                w.liquidity = net < 0 ? w.liquidity - uint128(-net) : w.liquidity + uint128(net);
            }
            w.tick = zeroForOne ? next - 1 : next;
        }
        return (w.p, true);
    }

    /// @dev Bisect between w.p and s (liquidity constant) for the price where the mix fits, as RuleBook.mixFor.
    function _search(Walk memory w, uint160 s, bool zeroForOne) private pure returns (uint160) {
        (uint160 lo, uint160 hi) = zeroForOne ? (s, w.p) : (w.p, s);
        // to a 2^48th of the price: the stretch can be much longer than the price itself
        while (hi - lo > 1 && hi - lo > lo >> 48) {
            uint160 q = lo + (hi - lo) / 2;
            if (_tooMuchToken1(w, q)) lo = q; // the price has to go higher still
            else hi = q;
        }
        return zeroForOne ? hi : lo;
    }

    /// @dev If the swap went on from w.p to q, would what is left hold more token1 than the range needs at q?
    function _tooMuchToken1(Walk memory w, uint160 q) private pure returns (bool) {
        (uint256 have0, uint256 have1) = _after(w, q);
        if (have0 == type(uint256).max) return q < w.p; // more than we hold: the price cannot get to q
        (uint256 need0, uint256 need1) = PriceMath.amountsFor(q, w.a, w.b, 1e18);
        return FullMath.mulDiv(have1, need0, 1) > FullMath.mulDiv(have0, need1, 1);
    }

    /// @dev Holdings after swapping from w.p to q at w.liquidity, the fee paid on top of what goes in; both
    /// type(uint256).max if that is more than is held.
    function _after(Walk memory w, uint160 q) private pure returns (uint256 have0, uint256 have1) {
        (have0, have1) = (w.h0, w.h1);
        if (q == w.p) return (have0, have1);
        if (q > w.p) {
            uint256 spent = _withFee(SqrtPriceMath.getAmount1Delta(w.p, q, w.liquidity, true), w.fee);
            if (spent > have1) return (type(uint256).max, type(uint256).max);
            have1 -= spent;
            have0 += SqrtPriceMath.getAmount0Delta(w.p, q, w.liquidity, false);
        } else {
            uint256 spent = _withFee(SqrtPriceMath.getAmount0Delta(q, w.p, w.liquidity, true), w.fee);
            if (spent > have0) return (type(uint256).max, type(uint256).max);
            have0 -= spent;
            have1 += SqrtPriceMath.getAmount1Delta(q, w.p, w.liquidity, false);
        }
    }

    function _withFee(uint256 amount, uint24 fee) private pure returns (uint256) {
        return amount + FullMath.mulDivRoundingUp(amount, fee, 1e6 - fee);
    }

    /// @dev The next tick a swap from `tick` stops at: an initialized one, or the end of this bitmap word. As
    /// TickBitmap.nextInitializedTickWithinOneWord, reading the PoolManager's bitmap.
    function _next(IPoolManager pm, PoolId id, int24 tick, int24 spacing, bool lte)
        private
        view
        returns (int24 next, bool initialized)
    {
        unchecked {
            int24 compressed = TickBitmap.compress(tick, spacing);
            if (lte) {
                (int16 wordPos, uint8 bitPos) = TickBitmap.position(compressed);
                uint256 masked =
                    pm.getTickBitmap(id, wordPos) & (type(uint256).max >> (uint256(type(uint8).max) - bitPos));
                initialized = masked != 0;
                next = initialized
                    ? (compressed - int24(uint24(bitPos - BitMath.mostSignificantBit(masked)))) * spacing
                    : (compressed - int24(uint24(bitPos))) * spacing;
            } else {
                (int16 wordPos, uint8 bitPos) = TickBitmap.position(++compressed);
                uint256 masked = pm.getTickBitmap(id, wordPos) & ~((1 << bitPos) - 1);
                initialized = masked != 0;
                next = initialized
                    ? (compressed + int24(uint24(BitMath.leastSignificantBit(masked) - bitPos))) * spacing
                    : (compressed + int24(uint24(type(uint8).max - bitPos))) * spacing;
            }
        }
    }
}
