// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";

interface ISharedPositions {
    /// @notice The swap has too little gas for the runs it owes. The only failure of `onSwap` that stops the swap.
    error NotEnoughGas();

    /// @notice Called by the hook after a swap in a pool with waiting buckets: run the ones the swap crossed, at most
    /// `budget` of them.
    function onSwap(PoolKey calldata key, uint24 poolIndex, int24 from, int24 to, uint256 budget) external;

    /// @notice What whoever spent `gasUsed` on withdrawing (amount0, amount1) is refunded, in one of the two tokens.
    function refundFor(Currency currency0, Currency currency1, uint256 amount0, uint256 amount1, uint256 gasUsed)
        external
        view
        returns (uint256 refund0, uint256 refund1);
}
