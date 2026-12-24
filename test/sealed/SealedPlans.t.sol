// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ebool, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";

import {AutopilotFixture} from "../shared/AutopilotFixture.sol";
import {SealedPlans} from "../../src/sealed/SealedPlans.sol";
import {SealedLevels} from "../../src/sealed/SealedLevels.sol";
import {PrivateLens} from "../../src/lens/PrivateLens.sol";
import {IAutopilot} from "../../src/interfaces/IAutopilot.sol";
import {OrderState} from "../../src/libraries/OrderState.sol";

/// @dev Alucard's own contracts, unchanged, running real Uniswap v4 positions on hidden levels. c0 and c1 start at $1.
contract SealedPlansTest is AutopilotFixture, TestFhevm {
    uint256 constant L = 1_000e18;
    int24 constant LOWER = -100;
    int24 constant UPPER = 200;
    SealedPlans plans;

    function setUp() public virtual override(AutopilotFixture, TestFhevm) {
        AutopilotFixture.setUp();
        plans = new SealedPlans(pilot);
    }

    function _seal(address who, uint256 id, int24 lower, int24 upper) internal {
        (externalEuint64 a, externalEuint64 b, bytes memory proof) = _encrypt(who, lower, upper);
        vm.prank(who);
        plans.seal(id, a, b, proof);
    }

    function _encrypt(address who, int24 lower, int24 upper)
        internal
        returns (externalEuint64, externalEuint64, bytes memory)
    {
        uint256 base = uint256(int256(plans.TICK_BASE()));
        EncryptedInput memory e = encryptValues(
            TypedValue(5, uint256(int256(lower) + int256(base))),
            TypedValue(5, uint256(int256(upper) + int256(base))),
            address(plans),
            who
        );
        return (e.externalEuint64At(0), e.externalEuint64At(1), e.inputProof());
    }

    /// @dev Both sides: take everything out into token1 when the hidden level is reached.
    function _hidden() internal view returns (IAutopilot.Config memory c) {
        OrderState.Side memory s = book.decode(_exitAt(0, true, true));
        (s.checker, s.value) = (OrderState.CHECK_EXTERNAL, 0);
        c = _config(book.encode(s), book.encode(s));
        c.condition = address(plans);
    }

    function _opened(address who) internal returns (uint256 id) {
        id = _open(who, home, -600, 600, L, _hidden());
        _seal(who, id, LOWER, UPPER);
    }

    function _answer(uint256 id, bool upper) internal returns (bool yes) {
        (uint64 at, bytes32 handle) = plans.ask(id, upper);
        bytes memory proof;
        (yes, proof) = decryptPublicWithSignatures(ebool.wrap(handle));
        plans.prove(id, upper, at, yes, proof);
    }

    function test_theLowerLevel_exitsARealPosition() public {
        uint256 id = _opened(alice);
        _go(home, -50);
        assertFalse(_answer(id, false));
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector);
        _go(home, -110);
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector, "waits for the proof");
        assertTrue(_answer(id, false));
        uint256 had = c1.balanceOf(alice);
        pilot.run(id, false, runner);
        assertEq(_liq(id), 0);
        assertGt(c1.balanceOf(alice), had);
        _holdsNothing();
    }

    function test_theUpperLevel_too() public {
        uint256 id = _opened(alice);
        _go(home, 150);
        assertFalse(_answer(id, true));
        _go(home, 210);
        assertTrue(_answer(id, true));
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        pilot.run(id, false, runner);
        pilot.run(id, true, runner);
        assertEq(_liq(id), 0);
    }

    function testFuzz_neverActsBeforeTheLevel(int24 lower, int24 a, int24 b) public {
        lower = int24(bound(lower, -550, 550));
        uint256 id = _open(alice, home, -600, 600, L, _hidden());
        _seal(alice, id, lower, 10_000);
        int24[2] memory path = [int24(bound(a, -550, 550)), int24(bound(b, -550, 550))];
        for (uint256 i; i < 2; ++i) {
            _go(home, path[i]);
            (,,, uint64 at, bool due, bool worth) = plans.stateOf(id, false);
            bool reached = at <= uint64(uint24(lower + plans.TICK_BASE()));
            if (due) assertTrue(reached, "acted before the level");
            if (worth) assertEq(_answer(id, false), reached);
            (,,,, due,) = plans.stateOf(id, false);
            assertEq(due, reached, "after an answer it is exact");
        }
    }

    /// @dev The price bounces back while the proof is on its way: nothing runs, until it falls again.
    function test_aLateYes_waitsForThePrice() public {
        uint256 id = _opened(alice);
        _go(home, -110);
        (uint64 at, bytes32 handle) = plans.ask(id, false);
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(ebool.wrap(handle));
        _go(home, -40);
        plans.prove(id, false, at, yes, proof);
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector);
        _go(home, -120);
        assertEq(pilot.whyNot(id, false), 0);
    }

    function test_answersInAnyOrder_keepTheStrongest() public {
        uint256 id = _opened(alice);
        _go(home, -110);
        (uint64 at1, bytes32 h1) = plans.ask(id, false);
        _go(home, -130);
        (uint64 at2, bytes32 h2) = plans.ask(id, false);
        (bool y1, bytes memory p1) = decryptPublicWithSignatures(ebool.wrap(h1));
        (bool y2, bytes memory p2) = decryptPublicWithSignatures(ebool.wrap(h2));
        plans.prove(id, false, at1, y1, p1);
        plans.prove(id, false, at2, y2, p2);
        (, uint64 yesAt,,,,) = plans.stateOf(id, false);
        assertEq(yesAt, at1);
    }

    function test_forgedOrMisplacedAnswers_areRefused() public {
        uint256 a = _opened(alice);
        uint256 b = _opened(bob);
        _go(home, -50);
        (uint64 at, bytes32 handle) = plans.ask(a, false);
        plans.ask(b, false);
        plans.ask(a, true);
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(ebool.wrap(handle));
        assertFalse(yes);
        vm.expectRevert();
        plans.prove(a, false, at, true, proof); // the other answer
        vm.expectRevert();
        plans.prove(b, false, at, yes, proof); // another position
        vm.expectRevert();
        plans.prove(a, true, at, yes, proof); // the other side
        vm.expectRevert(SealedPlans.NotAsked.selector);
        plans.prove(a, false, at - 1, yes, proof); // another price
    }

    function test_newLevels_forgetOldAnswers() public {
        uint256 id = _opened(alice);
        _go(home, -110);
        (uint64 at, bytes32 handle) = plans.ask(id, false);
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(ebool.wrap(handle));
        _seal(alice, id, -400, UPPER);
        vm.expectRevert(SealedPlans.NotAsked.selector);
        plans.prove(id, false, at, yes, proof);
        assertFalse(_answer(id, false));
    }

    /// @dev Sold with its position, a plan must not act on the seller's levels.
    function test_aNewOwner_doesNotGetTheOldLevels() public {
        uint256 id = _opened(alice);
        vm.prank(alice);
        nft.transferFrom(alice, bob, id);
        IAutopilot.Config memory c = _hidden();
        _attach(bob, id, c);
        _go(home, -300);
        (bytes32 level,,,, bool due, bool worth) = plans.stateOf(id, false);
        assertEq(level, 0);
        assertFalse(due || worth);
        vm.expectRevert(SealedLevels.NotSealed.selector);
        plans.ask(id, false);
    }

    function test_onlyTheOwner_sealsAndShares() public {
        uint256 id = _opened(alice);
        (externalEuint64 a, externalEuint64 b, bytes memory proof) = _encrypt(bob, 0, 0);
        vm.startPrank(bob);
        vm.expectRevert(SealedPlans.NotOwner.selector);
        plans.seal(id, a, b, proof);
        vm.expectRevert(SealedLevels.NotSealed.selector); // bob has no levels of his own for it
        plans.share(id, bob);
        vm.stopPrank();
        vm.prank(alice);
        plans.share(id, bob);
    }

    function test_aPushedPool_stillWaits() public {
        uint256 id = _opened(alice);
        _go(home, -110);
        assertTrue(_answer(id, false));
        _push(home, -3000);
        assertEq(pilot.whyNot(id, false), IAutopilot.PriceMoved.selector);
    }

    function test_cost() public {
        uint256 id = _opened(alice);
        _go(home, -110);
        plans.ask(id, false);
        emit log_named_uint("ask", vm.lastCallGas().gasTotalUsed);
        uint256 g = gasleft();
        plans.isMet(address(pilot), id, false);
        g -= gasleft();
        emit log_named_uint("isMet (may use 200,000)", g);
        assertLt(g, 200_000);
    }

    function test_theLens_listsWhatToAsk() public {
        PrivateLens lens = new PrivateLens();
        uint256 plain = _open(bob, home, -600, 600, L, _config(_exitAt(-300, true, true), 0));
        uint256 id = _opened(alice);
        _go(home, -50);
        PrivateLens.PlanView[] memory v = lens.plans(plans, 0, 10);
        assertEq(v.length, 2);
        assertEq(v[0].id, plain);
        assertEq(v[0].owner, address(0));
        assertEq(v[1].owner, alice);
        assertTrue(v[1].askLower && v[1].askUpper);
        _answer(id, false);
        v = lens.plans(plans, 1, 1);
        assertFalse(v[0].askLower);
        assertEq(v[0].noLower, v[0].at);
        feedOf[c0].setAnswer(0); // no price: says so, does not fail
        v = lens.plans(plans, 0, 10);
        assertFalse(v[1].priced);
    }
}
