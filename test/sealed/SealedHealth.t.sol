// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ebool, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";

import {AutopilotFixture} from "../shared/AutopilotFixture.sol";
import {LoanDeskTest} from "../loans/LoanDesk.t.sol";
import {LoanDesk} from "../../src/loans/LoanDesk.sol";
import {Keepers} from "../../src/sealed/Keepers.sol";
import {SealedHealth} from "../../src/sealed/SealedHealth.sol";
import {IAutopilot} from "../../src/interfaces/IAutopilot.sol";

/// @dev The desk's own tests run again here, with Zama's test network in place, next to the hidden level.
contract SealedHealthTest is LoanDeskTest, TestFhevm {
    Keepers keepers;
    SealedHealth guard;

    function setUp() public override(LoanDeskTest, TestFhevm) {
        LoanDeskTest.setUp();
        keepers = new Keepers();
        guard = new SealedHealth(keepers);
    }

    function _seal(uint64 level, uint64 floor) internal {
        TypedValue[] memory v = new TypedValue[](1);
        v[0] = TypedValue(5, level);
        EncryptedInput memory e = encryptValues(v, address(guard), alice);
        externalEuint64 h = e.externalEuint64At(0);
        bytes memory proof = e.inputProof();
        vm.prank(alice);
        guard.seal(desk, h, proof, floor);
    }

    function _openSealed(uint64 level, uint64 floor) internal returns (uint256 id) {
        _seal(level, floor);
        LoanDesk.Open memory p = _params();
        p.config.condition = address(guard);
        vm.prank(alice);
        id = desk.open(p);
    }

    function _answer() internal returns (bool yes) {
        (uint64 at, bytes32 handle) = guard.ask(desk);
        bytes memory proof;
        (yes, proof) = decryptPublicWithSignatures(ebool.wrap(handle));
        guard.prove(address(desk), at, yes, proof);
    }

    function test_aHiddenLevel_protectsTheLoan() public {
        uint256 id = _openSealed(1.15e18, 1.02e18);
        _go(eth, START + 300); // health 1.19
        assertFalse(_answer());
        assertEq(pilot.whyNot(id, true), IAutopilot.ConditionNotMet.selector);
        _go(eth, START + 800); // 1.14
        assertEq(pilot.whyNot(id, true), IAutopilot.ConditionNotMet.selector, "waits for the answer");
        assertTrue(_answer());
        desk.protect(true, runner);
        assertGt(desk.health(), 1.5e18);
    }

    /// @dev Nobody decrypts anything: the public floor still protects the loan.
    function test_theFloor_needsNoDecryption() public {
        _openSealed(1.15e18, 1.09e18);
        _go(eth, START + 1_250);
        desk.protect(true, runner);
        assertGt(desk.health(), 2e18);
    }

    function test_aNewLevel_forgetsOldAnswers() public {
        uint256 id = _openSealed(1.15e18, 1.02e18);
        _go(eth, START + 800);
        (uint64 at, bytes32 handle) = guard.ask(desk);
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(ebool.wrap(handle));
        _seal(1.05e18, 1.02e18);
        vm.expectRevert(SealedHealth.NotAsked.selector);
        guard.prove(address(desk), at, yes, proof);
        assertEq(pilot.whyNot(id, true), IAutopilot.ConditionNotMet.selector);
    }

    function test_onlyTheDesksOwner_seals() public {
        TypedValue[] memory v = new TypedValue[](1);
        v[0] = TypedValue(5, 1.1e18);
        EncryptedInput memory e = encryptValues(v, address(guard), bob);
        externalEuint64 h = e.externalEuint64At(0);
        bytes memory proof = e.inputProof();
        vm.prank(bob);
        vm.expectRevert(SealedHealth.NotOwner.selector);
        guard.seal(desk, h, proof, 1.02e18);
        vm.prank(alice);
        vm.expectRevert(SealedHealth.BadFloor.selector);
        guard.seal(desk, h, proof, 1e18);
    }

    /// @dev Only the keeper learns that the loan is not at its level yet; the yes and the protection are one transaction.
    function test_withAKeeper_andInOneTransaction() public {
        _openSealed(1.15e18, 1.02e18);
        address keeper = makeAddr("keeper");
        vm.prank(alice);
        keepers.choose(keeper);
        _go(eth, START + 300);
        vm.expectRevert(Keepers.NotYourKeeper.selector);
        guard.ask(desk);
        vm.prank(keeper);
        (uint64 at, bytes32 handle) = guard.ask(desk);
        assertFalse(this.readAnswer(handle, "keeper"));
        vm.expectRevert();
        this.readPublic(handle);
        vm.expectRevert(Keepers.NotYourKeeper.selector);
        guard.show(desk, at);

        _go(eth, START + 800);
        vm.startPrank(keeper);
        (at, handle) = guard.ask(desk);
        assertTrue(this.readAnswer(handle, "keeper"));
        vm.expectRevert(SealedHealth.NotAsked.selector);
        guard.show(desk, at + 1);
        guard.show(desk, at);
        vm.stopPrank();
        (, bytes memory proof) = this.readPublic(handle);
        guard.proveAndProtect(desk, at, proof, true, runner);
        assertGt(desk.health(), 1.5e18);
    }

    function readAnswer(bytes32 h, string memory who) external returns (bool) {
        return decrypt(ebool.wrap(h), address(guard), who);
    }

    function readPublic(bytes32 h) external returns (bool yes, bytes memory proof) {
        return decryptPublicWithSignatures(ebool.wrap(h));
    }
}
