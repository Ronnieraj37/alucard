// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

/// @notice The OP Stack's GasPriceOracle predeploy: what a transaction pays to post its data to Ethereum.
interface IL1FeeOracle {
    /// @notice An upper bound of the L1 fee of a transaction of `txSize` bytes.
    function getL1FeeUpperBound(uint256 txSize) external view returns (uint256);
}
