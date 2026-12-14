// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IReactivePayable} from "../interfaces/external/IReactiveNetwork.sol";

/// @notice Pays Reactive Network for its deliveries out of this contract's own balance, and lets the owner take the
/// rest back. Holds nothing of anyone else.
abstract contract ReactivePayer {
    error NotOwner();
    error NotProvider();
    error TransferFailed();

    /// @notice Who delivers the calls and bills for them
    address public immutable provider;
    /// @notice Funds this contract and may empty it. It has no say over rules or positions.
    address public immutable owner;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (msg.sender != provider) revert NotProvider();
        _;
    }

    constructor(address _provider, address _owner) {
        provider = _provider;
        owner = _owner;
    }

    receive() external payable {}

    /// @notice The provider asks for what it is owed
    function pay(uint256 amount) external onlyProvider {
        _send(provider, amount);
    }

    /// @notice Pay what is owed, after running dry (deliveries stop while anything is owed)
    function coverDebt() external {
        _send(provider, IReactivePayable(provider).debt(address(this)));
    }

    /// @notice Take the balance back
    function withdraw() external onlyOwner {
        _send(owner, address(this).balance);
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
