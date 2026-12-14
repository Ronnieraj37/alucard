// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";

import {PriceMath} from "../../src/libraries/PriceMath.sol";

/// @notice PriceMath never makes value up: amounts it reads out of a range never buy back more liquidity, conversions
/// never round in our favour, and a rebalance never sells more than is held.
contract PriceMathTest is Test {
    int24 constant MAX = 200_000;

    function _prices(int24 tick, int24 lower, int24 upper) internal pure returns (uint160 p, uint160 a, uint160 b) {
        tick = int24(bound(tick, -MAX, MAX));
        lower = int24(bound(lower, -MAX, MAX - 1));
        upper = int24(bound(upper, lower + 1, MAX));
        return
            (TickMath.getSqrtPriceAtTick(tick), TickMath.getSqrtPriceAtTick(lower), TickMath.getSqrtPriceAtTick(upper));
    }

    /// @notice What `amountsFor` says a position holds is at most what Uniswap would pay out, and at most 1 wei less.
    function testFuzz_amountsFor_matchesUniswapRoundingDown(int24 tick, int24 lower, int24 upper, uint128 liquidity)
        public
        pure
    {
        (uint160 p, uint160 a, uint160 b) = _prices(tick, lower, upper);
        liquidity = uint128(bound(liquidity, 0, 1e30));
        (uint256 amount0, uint256 amount1) = PriceMath.amountsFor(p, a, b, liquidity);
        uint160 mid = p < a ? a : p > b ? b : p;
        uint256 up0 = SqrtPriceMath.getAmount0Delta(mid, b, liquidity, true);
        uint256 up1 = SqrtPriceMath.getAmount1Delta(a, mid, liquidity, true);
        assertLe(amount0, up0);
        assertLe(amount1, up1);
        assertLe(up0 - amount0, 1);
        assertLe(up1 - amount1, 1);
    }

    /// @notice The amounts of a position never buy more liquidity than it had.
    function testFuzz_amountsFor_neverBuysMoreLiquidity(int24 tick, int24 lower, int24 upper, uint128 liquidity)
        public
        pure
    {
        (uint160 p, uint160 a, uint160 b) = _prices(tick, lower, upper);
        liquidity = uint128(bound(liquidity, 0, 1e30));
        (uint256 amount0, uint256 amount1) = PriceMath.amountsFor(p, a, b, liquidity);
        assertLe(LiquidityAmounts.getLiquidityForAmounts(p, a, b, amount0, amount1), liquidity);
    }

    /// @notice Converting there and back never gives more than went in.
    function testFuzz_conversions_roundDown(int24 tick, uint256 amount) public pure {
        uint160 p = TickMath.getSqrtPriceAtTick(int24(bound(tick, -MAX, MAX)));
        amount = bound(amount, 0, 1e30);
        assertLe(PriceMath.in0(PriceMath.in1(amount, p), p), amount);
        assertLe(PriceMath.in1(PriceMath.in0(amount, p), p), amount);
    }

    /// @notice A rebalance sells only what is held, and afterwards the holdings are in the range's mix (within 0.01%
    /// of their value, the rounding of the conversions).
    function testFuzz_sellForRange_sellsOnlyWhatIsHeldAndFits(
        int24 tick,
        int24 lower,
        int24 upper,
        uint256 h0,
        uint256 h1
    ) public pure {
        (uint160 p, uint160 a, uint160 b) = _prices(tick, lower, upper);
        h0 = bound(h0, 0, 1e30);
        h1 = bound(h1, 0, 1e30);
        (bool zeroForOne, uint256 amountIn) = PriceMath.sellForRange(p, a, b, h0, h1);
        assertLe(amountIn, zeroForOne ? h0 : h1, "sells more than it holds");
        if (p <= a || p >= b) return; // one-sided ranges: everything of the other token is sold
        // at the price, with no fee and no impact
        (uint256 after0, uint256 after1) = zeroForOne
            ? (h0 - amountIn, h1 + PriceMath.in1(amountIn, p))
            : (h0 + PriceMath.in0(amountIn, p), h1 - amountIn);
        (uint256 need0, uint256 need1) = PriceMath.amountsFor(p, a, b, 1e18);
        uint256 total = PriceMath.in1(after0, p) + after1;
        vm.assume(total > 1e9 && need0 > 1e6 && need1 > 1e6);
        uint256 want1 = total * need1 / (PriceMath.in1(need0, p) + need1);
        uint256 diff = want1 > after1 ? want1 - after1 : after1 - want1;
        // tokens come in whole units: the mix can be off by one unit of token0, valued in token1
        assertLe(diff, total / 10_000 + PriceMath.in1(1, p) + 2, "the holdings do not fit the range");
    }
}
