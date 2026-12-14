// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IL1FeeOracle} from "../../src/interfaces/external/IL1FeeOracle.sol";

/// @notice The OP Stack L1 fee oracle, with a fixed fee.
contract MockL1FeeOracle is IL1FeeOracle {
    uint256 fee;

    constructor(uint256 f) {
        fee = f;
    }

    function getL1FeeUpperBound(uint256) external view returns (uint256) {
        return fee;
    }
}
