// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

import {IAlucardCondition} from "../interfaces/IAlucardCondition.sol";
import {IAutopilot} from "../interfaces/IAutopilot.sol";
import {LoanDesk} from "../loans/LoanDesk.sol";
import {Keepers} from "./Keepers.sol";
import {SealedLevels} from "./SealedLevels.sol";

/// @title SealedHealth: the loan health at which a desk protects itself, encrypted (testnet work, not audited)
/// @notice One contract for all desks. A desk's rule names it as its condition. The loan and its health are public at
/// Venus; what this hides is how close to the edge its owner lets it go, until it does.
/// Every no says the level is lower than the health then, to everyone unless the owner named a keeper (see Keepers). Someone can push for more noes near it only by giving the desk
/// money (which raises its health) or by moving the market.
///
/// Decryption takes seconds and can fail. So each desk also has a public `floor`, a health at which its rule is due with no
/// decryption at all. Choose it above 1 and below the hidden level.
contract SealedHealth is IAlucardCondition, ZamaBscConfig {
    using SealedLevels for SealedLevels.Level;

    error NotOwner();
    error BadFloor();
    error NotAsked();

    event LevelSealed(address indexed desk, uint256 floor, uint256 round);
    event Asked(address indexed desk, uint64 health, bytes32 handle);
    event Shown(address indexed desk, uint64 health);
    event Shared(address indexed desk, address indexed with);
    event Answered(address indexed desk, uint64 health, bool yes);

    struct Guard {
        SealedLevels.Level level;
        uint64 floor;
        uint64 round; // counts new levels, so an answer about an old one is worth nothing
    }

    Keepers public immutable keepers;

    mapping(address desk => Guard) internal _guards;
    mapping(address desk => mapping(uint64 round => mapping(uint64 health => bytes32))) public asked;

    constructor(Keepers keepers_) {
        keepers = keepers_;
    }

    /// @notice Set or replace a desk's hidden level. Its owner only.
    /// @param floor the public health (18 decimals) at which the rule is due whatever the hidden level says
    function seal(LoanDesk desk, externalEuint64 level, bytes calldata inputProof, uint64 floor) external {
        if (msg.sender != desk.owner()) revert NotOwner();
        if (floor <= 1e18) revert BadFloor();
        Guard storage g = _guards[address(desk)];
        g.level.store(FHE.fromExternal(level, inputProof), msg.sender);
        (g.floor, g.round) = (floor, g.round + 1);
        emit LevelSealed(address(desk), floor, g.round);
    }

    /// @notice Let one more address read a desk's hidden level. Its owner only; for good, for this level.
    function share(LoanDesk desk, address with) external {
        if (msg.sender != desk.owner()) revert NotOwner();
        _guards[address(desk)].level.share(with);
        emit Shared(address(desk), with);
    }

    /// @notice Ask whether a desk's health now is at or under its hidden level. Anyone, or only the owner's keeper.
    function ask(LoanDesk desk) external returns (uint64 at, bytes32 handle) {
        address reader = keepers.readerFor(desk.owner(), msg.sender);
        Guard storage g = _guards[address(desk)];
        at = _healthOf(desk);
        handle = asked[address(desk)][g.round][at]; // asked before: the same question again
        if (handle == 0) asked[address(desk)][g.round][at] = handle = g.level.ask(at, false);
        SealedLevels.show(handle, reader);
        emit Asked(address(desk), at, handle);
    }

    /// @notice Make an answer public that only its asker can read, so that it can be proven. Whoever may ask, may.
    function show(LoanDesk desk, uint64 at) external {
        keepers.readerFor(desk.owner(), msg.sender);
        bytes32 handle = asked[address(desk)][_guards[address(desk)].round][at];
        if (handle == 0) revert NotAsked();
        SealedLevels.show(handle, address(0));
        emit Shown(address(desk), at);
    }

    /// @notice Bring the signed answer back. Anyone; harmless to send twice.
    function prove(address desk, uint64 at, bool yes, bytes calldata proof) public {
        Guard storage g = _guards[desk];
        bytes32 handle = asked[desk][g.round][at];
        if (handle == 0) revert NotAsked();
        g.level.learn(at, false, handle, yes, proof);
        emit Answered(desk, at, yes);
    }

    /// @notice A yes, and the protection it is for, in one transaction: nobody can step in between.
    function proveAndProtect(LoanDesk desk, uint64 at, bytes calldata proof, bool upper, address payTo) external {
        prove(address(desk), at, true, proof);
        desk.protect(upper, payTo);
    }

    /// @inheritdoc IAlucardCondition
    /// @dev The desk is the position's owner, as the Autopilot has it.
    function isMet(address autopilot, uint256 positionId, bool) external view returns (bool) {
        address desk = IAutopilot(autopilot).ruleOf(positionId).owner;
        return isDue(LoanDesk(payable(desk)));
    }

    function isDue(LoanDesk desk) public view returns (bool) {
        Guard storage g = _guards[address(desk)];
        uint64 at = _healthOf(desk);
        // the desk's own public level counts as well, so that a rule which names this contract before a level is sealed
        // is never without one
        return at <= g.floor || at <= desk.protectBelow() || g.level.met(at, false);
    }

    /// @notice What the public knows, and the handle only the desk's owner can decrypt.
    function guardOf(address desk)
        external
        view
        returns (bytes32 level, uint64 yesAt, uint64 noAt, uint64 floor, uint64 round)
    {
        Guard storage g = _guards[desk];
        return (euint64.unwrap(g.level.value), g.level.yesAt, g.level.noAt, g.floor, g.round);
    }

    /// @dev No debt, or a health over 18, reads as the largest value.
    function _healthOf(LoanDesk desk) internal view returns (uint64) {
        uint256 h = desk.health();
        return h > type(uint64).max ? type(uint64).max : uint64(h);
    }
}
