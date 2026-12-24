// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title Keepers: who may ask about an owner's hidden levels (testnet work, not audited)
/// @notice By default anyone may ask, and every answer is public: "not yet at this price" is a small hint each time, and
/// someone who asks often collects many. An owner who names a keeper here closes that: only the keeper and the owner may
/// ask, and only the one who asked can read the answer. The public sees that a question was asked, not what came back,
/// until one of the two makes a yes public so that it can be acted on.
///
/// The price of it: that keeper learns every no, and nobody else can step in when it is off. It never gets more than that:
/// it cannot read a level, move money, or act without an answer signed by Zama's key holders. One choice for everything
/// hidden of an owner; it can be changed or taken back at any time.
contract Keepers {
    error NotYourKeeper();

    event KeeperChosen(address indexed owner, address indexed keeper);

    /// @notice An owner's keeper (0 = anyone may ask, answers are public)
    mapping(address owner => address) public keeperOf;

    function choose(address keeper) external {
        keeperOf[msg.sender] = keeper;
        emit KeeperChosen(msg.sender, keeper);
    }

    /// @notice Who may read an answer about `owner`'s levels that `who` asks for: 0 = everyone. Reverts when `who` may not ask.
    function readerFor(address owner, address who) external view returns (address) {
        address keeper = keeperOf[owner];
        if (keeper == address(0)) return address(0);
        if (who != keeper && who != owner) revert NotYourKeeper();
        return who;
    }
}
