// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {LoanDesk} from "./LoanDesk.sol";

/// @title LoanDesks: makes loan desks, at addresses known beforehand
/// @notice A desk's address follows from its owner and a number, so money can be on its way before the desk exists.
contract LoanDesks {
    event DeskMade(address indexed owner, address indexed desk, uint256 number);

    address public immutable template;
    mapping(address desk => bool) public isDesk;
    address[] internal _all;
    mapping(address owner => address[]) internal _of;

    constructor(LoanDesk template_) {
        template = address(template_);
    }

    /// @notice Make the caller's desk with this number.
    function make(uint256 number) external returns (LoanDesk desk) {
        desk = LoanDesk(payable(Clones.cloneDeterministic(template, _salt(msg.sender, number))));
        desk.initialize(msg.sender);
        isDesk[address(desk)] = true;
        _all.push(address(desk));
        _of[msg.sender].push(address(desk));
        emit DeskMade(msg.sender, address(desk), number);
    }

    function count() external view returns (uint256) {
        return _all.length;
    }

    /// @notice A page of all desks, for keepers.
    function desks(uint256 from, uint256 size) external view returns (address[] memory page) {
        uint256 end = from + size < _all.length ? from + size : _all.length;
        if (from >= end) return page;
        page = new address[](end - from);
        for (uint256 i = from; i < end; ++i) {
            page[i - from] = _all[i];
        }
    }

    function desksOf(address owner) external view returns (address[] memory) {
        return _of[owner];
    }

    function deskOf(address owner, uint256 number) external view returns (address) {
        return Clones.predictDeterministicAddress(template, _salt(owner, number), address(this));
    }

    function _salt(address owner, uint256 number) internal pure returns (bytes32) {
        return keccak256(abi.encode(owner, number));
    }
}
