// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @dev Stands where Zama's KMSVerifier is, on a local fork only (frontend/scripts/bot/e2e-bnb.ts): takes every answer as
/// signed. Everything else goes to the real implementation, as its proxy does.
contract AnyAnswer {
    function verifyDecryptionEIP712KMSSignatures(bytes32[] calldata, bytes calldata, bytes calldata)
        external
        pure
        returns (bool)
    {
        return true;
    }

    fallback() external payable {
        assembly {
            // ERC-1967: the implementation of the proxy this code replaced
            let to := sload(0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc)
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), to, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch ok
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }
}
