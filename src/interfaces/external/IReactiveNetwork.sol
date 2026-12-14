// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

/// @notice Who bills a contract on either side: the Reactive system contract there, the callback proxy here.
interface IReactivePayable {
    function debt(address account) external view returns (uint256);
}

/// @notice The part of Reactive Network's system contract the clock uses (https://dev.reactive.network).
interface IReactiveSystem is IReactivePayable {
    struct CallbackConfiguration_V_1_0 {
        uint256 chainId;
        address recipient;
        uint64 gasLimit;
        bytes payload;
    }

    function subscribe(uint256 chainId, address from, uint256 topic0, uint256 topic1, uint256 topic2, uint256 topic3)
        external;

    function unsubscribe(uint256 chainId, address from, uint256 topic0, uint256 topic1, uint256 topic2, uint256 topic3)
        external;

    function requestCallbackV_1_0(CallbackConfiguration_V_1_0 memory config) external;
}

/// @notice A log, as Reactive Network hands it to `react`
struct LogRecord {
    uint256 chainId;
    address contractAddress;
    uint256 topic0;
    uint256 topic1;
    uint256 topic2;
    uint256 topic3;
    bytes data;
    uint256 blockNumber;
    uint256 opCode;
    uint256 blockHash;
    uint256 txHash;
    uint256 logIndex;
}
