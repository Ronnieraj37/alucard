// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";

interface ISharedPositions {
    /// @notice The swap has too little gas for the runs it owes. The only failure of `onSwap` that stops the swap.
    error NotEnoughGas();

    /// @notice Called by the hook after a swap in a pool with waiting buckets: run the ones the swap crossed, at most
    /// `budget` of them.
    function onSwap(PoolKey calldata key, uint24 poolIndex, int24 from, int24 to, uint256 budget) external;
}
