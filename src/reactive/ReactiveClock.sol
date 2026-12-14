// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IReactiveSystem, LogRecord} from "../interfaces/external/IReactiveNetwork.sol";
import {ReactivePayer} from "./ReactivePayer.sol";

/// @title ReactiveClock
/// @notice Lives on Reactive Network. On every tick of its clock it asks for one call to `ReactiveKeeper.tick` on the
/// chain where the rules are. A backup for the keepers: it knows nothing about rules and decides nothing.
contract ReactiveClock is ReactivePayer {
    error NoKeeper();

    IReactiveSystem internal constant SYSTEM = IReactiveSystem(0x8888888888888888888888888888888888888888);
    /// @dev Emits the Cron events
    address internal constant CRON = 0x0000000000000000000000000000000000fffFfF;
    uint256 internal constant ANY = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;

    /// @notice The chain the rules are on
    uint256 public immutable chainId;
    /// @notice Gas for one call there, the proxy's own share included
    uint64 public immutable gasLimit;

    /// @notice The ReactiveKeeper on that chain
    address public keeper;
    /// @notice The Cron event it wakes on (0 = stopped)
    uint256 public cron;

    constructor(uint256 _chainId, uint64 _gasLimit) payable ReactivePayer(address(SYSTEM), msg.sender) {
        chainId = _chainId;
        gasLimit = _gasLimit;
    }

    /// @notice Start, change or stop (`_cron` = 0) the clock. Every tick is billed, so a backup should be slow.
    function set(address _keeper, uint256 _cron) external onlyOwner {
        if (_keeper == address(0) && _cron != 0) revert NoKeeper();
        if (cron != 0) SYSTEM.unsubscribe(block.chainid, CRON, cron, ANY, ANY, ANY);
        if (_cron != 0) SYSTEM.subscribe(block.chainid, CRON, _cron, ANY, ANY, ANY);
        (keeper, cron) = (_keeper, _cron);
    }

    /// @notice Called by Reactive Network with each tick
    function react(LogRecord calldata log) external onlyProvider {
        if (cron == 0 || log.contractAddress != CRON || log.topic0 != cron) return;
        // Reactive writes this contract's address over the first argument
        bytes memory payload = abi.encodeWithSignature("tick(address)", address(0));
        SYSTEM.requestCallbackV_1_0(IReactiveSystem.CallbackConfiguration_V_1_0(chainId, keeper, gasLimit, payload));
    }
}
