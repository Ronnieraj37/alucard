// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

import {IAlucardCondition} from "../interfaces/IAlucardCondition.sol";
import {IAutopilot} from "../interfaces/IAutopilot.sol";
import {SealedLevels} from "./SealedLevels.sol";

/// @title SealedPlans: exit prices nobody can read, for any Alucard position (testnet work, not audited)
/// @notice A position's owner stores one or two encrypted price levels, and its rule names this contract as its condition.
/// The lower side is due at or under the lower level, the upper side at or over the upper one. The price is Chainlink's for
/// the pair, as a tick, so it works for every pool of the RuleBook.
///
/// Hidden: the levels, until the market is there. Public: that the rule has a hidden condition, what a run does, and what
/// each answer tells (the level lies past the last no). Alucard's own guards still stand behind every answer.
contract SealedPlans is IAlucardCondition, ZamaBscConfig {
    using SealedLevels for SealedLevels.Level;

    error NotOwner();
    error NoPrice();
    error NotAsked();

    event PlanSealed(uint256 indexed positionId, address indexed owner, uint64 round);
    event Asked(uint256 indexed positionId, bool indexed upper, uint64 at, bytes32 handle);
    event Answered(uint256 indexed positionId, bool indexed upper, uint64 at, bool yes);
    event Shared(uint256 indexed positionId, address indexed with);

    /// @dev Added to a tick so it is never 0 or negative. Levels are encrypted in this form.
    int24 public constant TICK_BASE = 887_273;

    IAutopilot public immutable pilot;

    /// @dev Kept per owner: a position that changes hands does not keep the last owner's levels.
    mapping(address owner => mapping(uint256 id => mapping(bool upper => SealedLevels.Level))) internal _levels;
    /// @notice Counts an owner's new levels for a position, so an answer about old ones is worth nothing.
    mapping(address owner => mapping(uint256 id => uint64)) public rounds;
    mapping(bytes32 question => bytes32 handle) public asked;

    constructor(IAutopilot pilot_) {
        pilot = pilot_;
    }

    // ---------------------------------------------------------------- the owner

    /// @notice Set or replace both levels of a position of yours. For a side you do not use, encrypt a level that cannot be
    /// reached (1 for the lower side, the largest value for the upper): an observer cannot tell.
    /// @param lower the encrypted tick plus TICK_BASE
    function seal(uint256 id, externalEuint64 lower, externalEuint64 upper, bytes calldata inputProof) external {
        if (IERC721(address(pilot.positionManager())).ownerOf(id) != msg.sender) revert NotOwner();
        _levels[msg.sender][id][false].store(FHE.fromExternal(lower, inputProof), msg.sender);
        _levels[msg.sender][id][true].store(FHE.fromExternal(upper, inputProof), msg.sender);
        emit PlanSealed(id, msg.sender, ++rounds[msg.sender][id]);
    }

    /// @notice Let one more address read your levels (an adviser, an auditor). For good, for these levels.
    function share(uint256 id, address with) external {
        _levels[msg.sender][id][false].share(with);
        _levels[msg.sender][id][true].share(with);
        emit Shared(id, with);
    }

    // ---------------------------------------------------------------- anyone

    /// @notice Ask whether a side's level is reached at Chainlink's price now.
    function ask(uint256 id, bool upper) external returns (uint64 at, bytes32 handle) {
        IAutopilot.Rule memory rule = pilot.ruleOf(id);
        at = _now(rule.pool);
        bytes32 q = _question(rule.owner, id, upper, at);
        handle = asked[q]; // asked before at this price: the same question again, so one who asks and leaves holds nobody up
        if (handle == 0) asked[q] = handle = _levels[rule.owner][id][upper].ask(at, upper);
        emit Asked(id, upper, at, handle);
    }

    /// @notice Bring the signed answer back. Harmless to send twice.
    function prove(uint256 id, bool upper, uint64 at, bool yes, bytes calldata proof) external {
        address owner = pilot.ruleOf(id).owner;
        bytes32 handle = asked[_question(owner, id, upper, at)];
        if (handle == 0) revert NotAsked();
        _levels[owner][id][upper].learn(at, upper, handle, yes, proof);
        emit Answered(id, upper, at, yes);
    }

    // ---------------------------------------------------------------- views

    /// @inheritdoc IAlucardCondition
    function isMet(address autopilot, uint256 id, bool upper) external view returns (bool) {
        IAutopilot.Rule memory rule = IAutopilot(autopilot).ruleOf(id);
        return _levels[rule.owner][id][upper].met(_now(rule.pool), upper);
    }

    /// @notice What the public knows about a side, whether asking now would tell something new, and the handle only the
    /// owner (and whom they shared it with) can decrypt.
    function stateOf(uint256 id, bool upper)
        external
        view
        returns (bytes32 level, uint64 yesAt, uint64 noAt, uint64 at, bool due, bool worthAsking)
    {
        IAutopilot.Rule memory rule = pilot.ruleOf(id);
        SealedLevels.Level storage l = _levels[rule.owner][id][upper];
        (level, yesAt, noAt) = (euint64.unwrap(l.value), l.yesAt, l.noAt);
        at = _now(rule.pool);
        due = l.met(at, upper);
        worthAsking = level != 0 && !due && !l.refuted(at, upper);
    }

    function _question(address owner, uint256 id, bool upper, uint64 at) internal view returns (bytes32) {
        return keccak256(abi.encode(owner, id, rounds[owner][id], upper, at));
    }

    function _now(uint24 pool) internal view returns (uint64) {
        PoolKey memory key = pilot.book().poolKeyAt(pool);
        (bool ok, int24 tick) = pilot.prices().pairTick(Currency.unwrap(key.currency0), Currency.unwrap(key.currency1));
        if (!ok) revert NoPrice();
        return uint64(uint24(tick + TICK_BASE));
    }
}
