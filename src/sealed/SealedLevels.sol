// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";

/// @title SealedLevels: one encrypted level, and what the public has learned about it
/// @notice A question compares the level with a value everyone can see and gives only the yes/no.
///
/// Why an answer never goes stale: for a falling level, "yes at 95" also means yes at every value below 95, and "no at 100"
/// no at every value above 100 (mirrored for a rising one). So two values are enough to remember, and nobody can search for
/// the level by naming values: the contract that uses this reads the value itself.
library SealedLevels {
    error NotSealed();
    error AnswerKnown();

    struct Level {
        euint64 value;
        uint64 yesAt; // proven met here: the value that says the most (0 = none)
        uint64 noAt; // proven not met here (0 = none)
    }

    /// @dev `reader` can decrypt it, nobody else.
    function store(Level storage l, euint64 value, address reader) internal {
        FHE.allowThis(value);
        FHE.allow(value, reader);
        (l.value, l.yesAt, l.noAt) = (value, 0, 0);
    }

    /// @notice Let one more address decrypt it. The caller of the contract that uses this must be its owner.
    function share(Level storage l, address with) internal {
        if (euint64.unwrap(l.value) == 0) revert NotSealed();
        FHE.allow(l.value, with);
    }

    /// @notice Compare with `at` (not 0). Refused when the answer already follows from an earlier one. Nobody can read it
    /// until `show`.
    function ask(Level storage l, uint64 at, bool rising) internal returns (bytes32) {
        if (euint64.unwrap(l.value) == 0) revert NotSealed();
        // 0 stands for "nothing known": an answer about it could not be kept
        if (at == 0 || met(l, at, rising) || refuted(l, at, rising)) revert AnswerKnown();
        ebool answer = rising ? FHE.le(l.value, at) : FHE.ge(l.value, at);
        FHE.allowThis(answer);
        return ebool.unwrap(answer);
    }

    /// @notice Let `reader` decrypt an answer, or everyone (0). Only a public answer can be proven to a contract.
    function show(bytes32 answer, address reader) internal {
        if (reader == address(0)) FHE.makePubliclyDecryptable(ebool.wrap(answer));
        else FHE.allow(ebool.wrap(answer), reader);
    }

    /// @notice Reverts unless Zama's key holders signed `yes` as the answer behind `handle`.
    function check(bytes32 handle, bool yes, bytes calldata proof) internal {
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = handle;
        FHE.checkSignatures(handles, abi.encode(yes), proof);
    }

    /// @notice Take in a signed answer. They may arrive in any order: the one that says the most stays.
    function learn(Level storage l, uint64 at, bool rising, bytes32 handle, bool yes, bytes calldata proof) internal {
        check(handle, yes, proof);
        if (yes) {
            if (!met(l, at, rising)) l.yesAt = at;
        } else {
            if (!refuted(l, at, rising)) l.noAt = at;
        }
    }

    function met(Level storage l, uint64 at, bool rising) internal view returns (bool) {
        uint64 y = l.yesAt;
        return y != 0 && (rising ? at >= y : at <= y);
    }

    function refuted(Level storage l, uint64 at, bool rising) internal view returns (bool) {
        uint64 n = l.noAt;
        return n != 0 && (rising ? at <= n : at >= n);
    }
}
