// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ebool, euint32, externalEuint32} from "encrypted-types/EncryptedTypes.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

import {AutopilotFixture} from "../shared/AutopilotFixture.sol";
import {Keepers} from "../../src/sealed/Keepers.sol";
import {SealedPlans} from "../../src/sealed/SealedPlans.sol";
import {SealedLevels} from "../../src/sealed/SealedLevels.sol";
import {PrivateLens} from "../../src/lens/PrivateLens.sol";
import {IAutopilot} from "../../src/interfaces/IAutopilot.sol";
import {OrderState} from "../../src/libraries/OrderState.sol";

/// @dev Alucard's own contracts, unchanged, running real Uniswap v4 positions on hidden conditions. c0 and c1 start at $1.
contract SealedPlansTest is AutopilotFixture, TestFhevm {
    uint256 constant L = 1_000e18;
    uint32 constant NEVER = type(uint32).max;
    // the meters
    uint256 constant PRICE = 0;
    uint256 constant PAST = 1;
    uint256 constant TRAIL = 2;
    uint256 constant FEES = 3;
    uint256 constant TIME = 4;
    uint256 constant AWAY = 5;
    uint256 constant SLOW = 6;
    // groups of a home leg, in the order `seal` takes them
    uint256 constant LOWER_A = 0;
    uint256 constant LOWER_B = 7;
    uint256 constant UPPER_A = 14;
    uint256 constant UPPER_B = 21;

    Keepers keepers;
    SealedPlans plans;
    int256 BASE;

    function setUp() public virtual override(AutopilotFixture, TestFhevm) {
        AutopilotFixture.setUp();
        keepers = new Keepers();
        plans = new SealedPlans(pilot, keepers);
        BASE = plans.TICK_BASE();
    }

    // ------------------------------------------------------------------ helpers

    /// @dev Levels nobody reaches: four groups per leg.
    function _none(uint256 n) internal pure returns (uint32[] memory v) {
        v = new uint32[](n);
        for (uint256 i; i < n; ++i) {
            v[i] = NEVER;
        }
    }

    /// @dev Switch a group on: all its conditions are reached, until one is set.
    function _on(uint32[] memory v, uint256 group) internal pure {
        for (uint256 i; i < 7; ++i) {
            v[group + i] = 0;
        }
    }

    function _lowerAt(int24 tick) internal view returns (uint32) {
        return uint32(uint256(BASE - tick + 1)); // the price is under `tick`, as in the RuleBook
    }

    function _upperAt(int24 tick) internal view returns (uint32) {
        return uint32(uint256(BASE + tick));
    }

    function _seal(address who, uint256 id, uint32[] memory v) internal {
        (externalEuint32[] memory h, bytes memory proof) = _encrypt(who, v);
        vm.prank(who);
        plans.seal(id, h, proof);
    }

    function _encrypt(address who, uint32[] memory v) internal returns (externalEuint32[] memory h, bytes memory) {
        TypedValue[] memory t = new TypedValue[](v.length);
        for (uint256 i; i < v.length; ++i) {
            t[i] = TypedValue(4, v[i]); // 4 = euint32
        }
        EncryptedInput memory e = encryptValues(t, address(plans), who);
        h = new externalEuint32[](v.length);
        for (uint256 i; i < v.length; ++i) {
            h[i] = e.externalEuint32At(i);
        }
        return (h, e.inputProof());
    }

    /// @dev Both sides ask the hidden plan, and take everything out into token1.
    function _hidden() internal view returns (IAutopilot.Config memory c) {
        OrderState.Side memory s = book.decode(_exitAt(0, true, true));
        (s.checker, s.value) = (OrderState.CHECK_EXTERNAL, 0);
        c = _config(book.encode(s), book.encode(s));
        c.condition = address(plans);
    }

    function _opened(address who) internal returns (uint256 id) {
        id = _open(who, home, -600, 600, L, _hidden());
        _seal(who, id, _twoPrices(-100, 200));
    }

    function _twoPrices(int24 lower, int24 upper) internal view returns (uint32[] memory v) {
        v = _none(28);
        _on(v, LOWER_A);
        v[LOWER_A + PRICE] = _lowerAt(lower);
        _on(v, UPPER_A);
        v[UPPER_A + PRICE] = _upperAt(upper);
    }

    function _ask(uint256 id, bool upper, uint24 room) internal returns (uint256, bool, bytes memory) {
        return _ask(id, upper, room, true);
    }

    function _ask(uint256 id, bool upper, uint24 room, bool rate)
        internal
        returns (uint256 at, bool yes, bytes memory proof)
    {
        bytes32 handle;
        (at, handle) = plans.ask(id, upper, room, rate);
        (yes, proof) = decryptPublicWithSignatures(ebool.wrap(handle));
    }

    function _answer(uint256 id, bool upper) internal returns (bool yes) {
        uint256 at;
        bytes memory proof;
        (at, yes, proof) = _ask(id, upper, 0);
        plans.prove(id, upper, at, yes, proof);
    }

    function _due(uint256 id, bool upper) internal view returns (bool) {
        return plans.stateOf(id, upper).due;
    }

    // ------------------------------------------------------------------ prices

    function test_aHiddenPrice_exitsARealPosition() public {
        uint256 id = _opened(alice);
        _go(home, -50);
        assertFalse(_answer(id, false));
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector);
        _go(home, -110);
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector, "waits for the proof");
        (uint256 at, bool yes, bytes memory proof) = _ask(id, false, 0);
        assertTrue(yes);
        uint256 had = c1.balanceOf(alice);
        plans.proveAndRun(id, false, at, proof, runner);
        assertEq(_liq(id), 0);
        assertGt(c1.balanceOf(alice), had);
        _holdsNothing();
    }

    function test_theUpperSide_isItsOwn() public {
        uint256 id = _opened(alice);
        _go(home, 150);
        assertFalse(_answer(id, true));
        _go(home, 210);
        assertTrue(_answer(id, true));
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        pilot.run(id, false, runner);
        pilot.run(id, true, runner); // an exit needs no wrapper
        assertEq(_liq(id), 0);
    }

    /// @dev The price comes back while the answer is on its way: nothing runs, until it falls again.
    function test_aYes_isWorthNothing_onceTheConditionIsNoLongerTrue() public {
        uint256 id = _opened(alice);
        _go(home, -110);
        (uint256 at, bool yes, bytes memory proof) = _ask(id, false, 0);
        assertTrue(yes);
        _go(home, -40);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        plans.proveAndRun(id, false, at, proof, runner);
        plans.prove(id, false, at, yes, proof);
        assertFalse(_due(id, false));
        _go(home, -120);
        assertTrue(_due(id, false));
    }

    /// @dev Asked with room, a yes survives a small bounce, and still never acts above the level.
    function test_room_survivesASmallBounce() public {
        uint256 id = _opened(alice);
        _go(home, -130);
        (uint256 at, bool yes, bytes memory proof) = _ask(id, false, 20);
        assertTrue(yes);
        plans.prove(id, false, at, yes, proof);
        _go(home, -112);
        assertTrue(_due(id, false), "came back by less than the room");
        _go(home, -105);
        assertFalse(_due(id, false), "came back by more");
        vm.expectRevert(SealedPlans.BadRoom.selector);
        plans.ask(id, false, 501, true);
    }

    // ------------------------------------------------------------------ every other condition

    function test_aHiddenTrailingStop() public {
        uint256 id = _open(alice, home, -600, 600, L, _hidden());
        uint32[] memory v = _none(28);
        _on(v, LOWER_A);
        v[LOWER_A + TRAIL] = 81; // turned back by more than 80 ticks
        _seal(alice, id, v);
        plans.note(id, false);
        _go(home, 300);
        assertEq(plans.stateOf(id, false).noted.best, 0);
        assertEq(plans.stateOf(id, false).next.best, _link());
        plans.note(id, false); // the high
        assertEq(plans.stateOf(id, false).noted.best, _link());
        _go(home, 230);
        assertFalse(_answer(id, false));
        _go(home, 215);
        assertTrue(_answer(id, false));
        pilot.run(id, false, runner);
    }

    function _link() internal view returns (int24 tick) {
        (, tick) = prices.pairTick(Currency.unwrap(c0), Currency.unwrap(c1));
    }

    function test_aHiddenTimer_needsNoPrice() public {
        uint256 id = _open(alice, home, -600, 600, L, _hidden());
        uint32[] memory v = _none(28);
        _on(v, UPPER_B); // either group will do
        v[UPPER_B + TIME] = 600;
        _seal(alice, id, v);
        _wait(599 minutes);
        assertFalse(_answer(id, true));
        _wait(1 minutes);
        (uint256 at, bool yes, bytes memory proof) = _ask(id, true, 10, false);
        assertTrue(yes);
        _go(home, 5); // prices move a little, and every trade pays fees: neither may lose a timer's answer
        plans.proveAndRun(id, true, at, proof, runner);
        assertEq(_liq(id), 0);
    }

    /// @dev Asked without the yearly rate, a plan that depends on it is never due: leaving it out is safe.
    function test_aHiddenFeeRate() public {
        IAutopilot.Config memory c = _hidden();
        uint256 id = _open(alice, home, -600, 600, L, c);
        uint32[] memory v = _none(28);
        _on(v, LOWER_A);
        v[LOWER_A + SLOW] = uint32(plans.SLOW_TOP()) - 500 + 1; // less than 5% a year
        _seal(alice, id, v);
        assertFalse(_answer(id, false)); // too young to tell
        _trade();
        _wait(1 hours);
        assertFalse(_answer(id, false)); // it earns more
        _wait(400 days);
        feedOf[c0].setAnswer(1e8);
        feedOf[c1].setAnswer(1e8);
        (,bool yes,) = _ask(id, false, 0, false);
        assertFalse(yes);
        assertTrue(_answer(id, false));
        assertTrue(_due(id, false));

        // just under the rate of now is a no, just over it a yes: without room, nothing is added
        uint32 slow = uint32(plans.stateOf(id, false).at >> (32 * SLOW));
        v[LOWER_A + SLOW] = slow + 1;
        _seal(alice, id, v);
        assertFalse(_answer(id, false));
        v[LOWER_A + SLOW] = slow;
        _seal(alice, id, v);
        assertTrue(_answer(id, false));
    }

    /// @dev Out of its range for an hour, not only for a moment: someone who sees it come back can say so.
    function test_hiddenTimeOutsideTheRange() public {
        uint256 id = _open(alice, home, -600, 600, L, _hidden());
        uint32[] memory v = _none(28);
        _on(v, LOWER_A);
        v[LOWER_A + AWAY] = 60;
        _seal(alice, id, v);
        _go(home, -650);
        plans.note(id, false);
        _wait(50 minutes);
        _go(home, -500);
        plans.note(id, false); // back inside: it starts again
        _go(home, -650);
        plans.note(id, false);
        _wait(50 minutes);
        assertFalse(_answer(id, false));
        _wait(10 minutes);
        assertTrue(_answer(id, false));
    }

    function test_andOr_areHiddenToo() public {
        uint256 id = _open(alice, home, -600, 600, L, _hidden());
        uint32[] memory v = _none(28);
        // (under -100 and a day old) or under -400
        _on(v, LOWER_A);
        (v[LOWER_A + PRICE], v[LOWER_A + TIME]) = (_lowerAt(-100), 1440);
        _on(v, LOWER_B);
        v[LOWER_B + PRICE] = _lowerAt(-400);
        _seal(alice, id, v);
        _go(home, -150);
        assertFalse(_answer(id, false));
        _wait(1 days);
        assertTrue(_answer(id, false));
        _go(home, -50);
        assertFalse(_due(id, false));
        uint256 snap = vm.snapshotState();
        _go(home, -401);
        assertTrue(_answer(id, false) || _due(id, false));
        vm.revertToState(snap);
    }

    // ------------------------------------------------------------------ the same answer as the public rule

    struct Cond {
        uint8 checker;
        int24 value;
    }

    /// @dev A public rule and a hidden one with the same two conditions, on twin positions, through the same market: the
    /// hidden one says yes exactly when the RuleBook does. Every condition of the app, "and" and "or", both sides.
    /// forge-config: default.fuzz.runs = 200
    function testFuzz_theHiddenRule_saysWhatThePublicOneSays(uint256 seed) public {
        bool upper = seed & 1 == 1;
        bool both = seed & 2 == 2;
        Cond[2] memory conds = [_cond(uint256(keccak256(abi.encode(seed, 1))), upper), _cond(uint256(keccak256(abi.encode(seed, 2))), upper)];
        bool two = seed & 4 == 4 && !(conds[0].checker == conds[1].checker && conds[0].checker == OrderState.CHECK_TRAIL);

        OrderState.Side memory s = book.decode(_exitAt(0, true, true));
        (s.checker, s.value) = (conds[0].checker, conds[0].value);
        if (two) (s.checker2, s.value2, s.combine) = (conds[1].checker, conds[1].value, both ? 1 : 2);
        uint256 word = book.encode(s);
        uint256 open_ = _open(alice, home, -600, 600, L, upper ? _config(0, word) : _config(word, 0));
        uint256 id = _open(alice, home, -600, 600, L, _hidden());
        uint32[] memory v = _none(28);
        uint256 a = upper ? UPPER_A : LOWER_A;
        _on(v, a);
        _set(v, a, conds[0], upper);
        if (two) {
            uint256 b = both ? a : a + 7;
            if (!both) _on(v, b);
            _set(v, b, conds[1], upper);
        }
        _seal(alice, id, v);
        plans.note(id, upper);

        uint256 compared;
        for (uint256 i; i < 5; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, 100 + i)));
            _go(home, _near(conds[(r >> 64) % (two ? 2 : 1)], upper, r));
            _wait((r >> 32) % 3 hours / 60 * 60);
            // the feed's 8 decimals round down, to the tick below: half a tick more, and both prices are the same tick
            (, int256 answer,,,) = feedOf[c0].latestRoundData();
            feedOf[c0].setAnswer(answer + answer / 20_000);
            (, int24 atPool) = book.tickOf(1);
            (, int24 link) = prices.pairTick(Currency.unwrap(c0), Currency.unwrap(c1));
            try pilot.poke(open_, upper) {} catch {}
            plans.note(id, upper);
            if (atPool != link) continue; // a pool that fell exactly onto a range's edge counts as one tick lower
            ++compared;
            bytes4 why = pilot.whyNot(open_, upper);
            assertTrue(why == 0 || why == IAutopilot.ConditionNotMet.selector);
            bool said;
            try this.askOut(id, upper) returns (bool yes) {
                said = yes;
            } catch {
                said = _due(id, upper); // followed from an earlier answer
            }
            assertEq(said, why == 0, "hidden and public differ");
            assertEq(_due(id, upper), said);
        }
        assertGt(compared, 2, "it hardly compared anything");
    }

    /// @dev Any price, or one within a tick of where a condition turns: that is where mistakes are.
    function _near(Cond memory c, bool upper, uint256 r) internal view returns (int24 t) {
        t = int24(int256(r % 1601)) - 800;
        if ((r >> 16) % 3 == 0) return t;
        int24 off = int24(int256((r >> 24) % 3)) - 1;
        if (c.checker == OrderState.CHECK_TICK || c.checker == OrderState.CHECK_LINK) return c.value + off;
        if (c.checker == OrderState.CHECK_EDGE) return (upper ? 600 + c.value : -600 - c.value) + off;
        if (c.checker == OrderState.CHECK_TRAIL) {
            (, int24 now_) = book.tickOf(1);
            t = (upper ? now_ + c.value : now_ - c.value) + off;
            if (t > 1000 || t < -1000) t = off;
        }
    }

    function askOut(uint256 id, bool upper) external returns (bool) {
        return _answer(id, upper);
    }

    function _cond(uint256 r, bool upper) internal pure returns (Cond memory c) {
        uint256 kind = r % (upper ? 6 : 7);
        int24 x = int24(int256((r >> 8) % 1401)) - 700;
        int24 y = int24(int256((r >> 8) % 500)) + 1;
        if (kind == 0) return Cond(OrderState.CHECK_TICK, x);
        if (kind == 1) return Cond(OrderState.CHECK_LINK, x);
        if (kind == 2) return Cond(OrderState.CHECK_EDGE, y - 1);
        if (kind == 3) return Cond(OrderState.CHECK_TRAIL, y);
        if (kind == 4) return Cond(OrderState.CHECK_TIME, y);
        if (kind == 5) return Cond(OrderState.CHECK_FEES, y % 8 + 1);
        return Cond(OrderState.CHECK_APR, int24(y) * 20);
    }

    /// @dev What the app does with a condition: its level on its meter.
    function _set(uint32[] memory v, uint256 group, Cond memory c, bool upper) internal view {
        uint32 n = uint32(uint24(c.value));
        if (c.checker == OrderState.CHECK_TICK || c.checker == OrderState.CHECK_LINK) {
            _max(v, group + PRICE, upper ? _upperAt(c.value) : _lowerAt(c.value));
        } else if (c.checker == OrderState.CHECK_EDGE) {
            _max(v, group + PAST, n + 1);
        } else if (c.checker == OrderState.CHECK_TRAIL) {
            _max(v, group + TRAIL, upper ? n : n + 1);
        } else if (c.checker == OrderState.CHECK_TIME) {
            _max(v, group + TIME, n);
        } else if (c.checker == OrderState.CHECK_FEES) {
            _max(v, group + FEES, n * 100);
        } else {
            _max(v, group + SLOW, uint32(plans.SLOW_TOP()) - n + 1);
        }
    }

    /// @dev Two of a kind joined by "and": the further one.
    function _max(uint32[] memory v, uint256 i, uint32 x) internal pure {
        if (x > v[i]) v[i] = x;
    }

    // ------------------------------------------------------------------ rules that go on

    function _hiddenTimed(uint256 word, int24 gapMinutes) internal view returns (uint256) {
        OrderState.Side memory s = book.decode(word);
        (s.checker, s.value) = (OrderState.CHECK_EXTERNAL, 0);
        (s.checker2, s.value2, s.combine) = (OrderState.CHECK_TIME, gapMinutes, OrderState.COMBINE_AND);
        return book.encode(s);
    }

    /// @dev Out of its range, it opens a new one around the price: another NFT, and the hidden plan goes with it.
    function test_followingThePrice_keepsThePlan() public {
        IAutopilot.Config memory c = _config(_hiddenTimed(_followPrice(5), 60), _hiddenTimed(_followPrice(5), 60));
        c.condition = address(plans);
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true); // for the positions it will open
        uint256 id = _open(alice, home, -300, 300, L, c);
        uint32[] memory v = _none(28);
        _on(v, LOWER_A);
        _on(v, UPPER_A);
        (v[LOWER_A + PAST], v[UPPER_A + PAST]) = (51, 51);
        _seal(alice, id, v);
        _wait(1 hours);
        _go(home, -340);
        assertFalse(_answer(id, false));
        _go(home, -360);
        (uint256 at, bool yes, bytes memory proof) = _ask(id, false, 0);
        assertTrue(yes);
        plans.prove(id, false, at, true, proof);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector); // straight at the Autopilot the plan would stay behind
        pilot.run(id, false, runner);

        uint256 next = positionManager.nextTokenId();
        plans.run(id, false, runner);
        assertEq(nft.ownerOf(next), alice);
        assertEq(plans.planOf(alice, next), plans.planOf(alice, id));
        assertFalse(_due(next, false), "a new range: not due");

        // and once more, up this time
        _wait(1 hours);
        _go(home, 0);
        assertFalse(_due(next, true));
        assertTrue(_answer(next, true));
        uint256 third = positionManager.nextTokenId();
        plans.run(next, true, runner);
        assertEq(plans.planOf(alice, third), plans.planOf(alice, id));
        _holdsNothing();
    }

    /// @dev Its last run: the new position is the owner's, without a rule. Nothing to carry.
    function test_followingForTheLastTime() public {
        OrderState.Side memory s = book.decode(_hiddenTimed(_followPrice(5), 60));
        s.runsLeft = 1;
        IAutopilot.Config memory c = _config(book.encode(s), 0);
        c.condition = address(plans);
        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true); // for the positions it will open
        uint256 id = _open(alice, home, -300, 300, L, c);
        uint32[] memory v = _none(28);
        _on(v, LOWER_A);
        v[LOWER_A + PAST] = 1;
        _seal(alice, id, v);
        _wait(1 hours);
        _go(home, -360);
        assertTrue(_answer(id, false));
        uint256 next = positionManager.nextTokenId();
        plans.run(id, false, runner);
        assertEq(nft.ownerOf(next), alice);
        assertFalse(_hasRule(next));
        assertEq(plans.planOf(alice, next), 0);
    }

    /// @dev Put the fees back at a hidden timer. A run starts the time again, so its answer waits as long as before.
    function test_compounding_oneAnswerIsGoodForEveryRound() public {
        uint256 id = _repeating(180);
        _wait(170 minutes);
        _trade();
        assertFalse(_answer(id, true));
        _wait(10 minutes);
        assertTrue(_answer(id, true));
        plans.run(id, true, runner);
        assertGt(_liq(id), L);
        _wait(65 minutes); // the public least time has passed, the hidden one has not
        _trade();
        assertFalse(_due(id, true));
        vm.expectRevert(SealedLevels.AnswerKnown.selector); // the no of last time already says so
        plans.ask(id, true, 0, true);
        _wait(120 minutes);
        assertTrue(_due(id, true)); // and so does its yes: levels do not change, so nobody has to ask again
        plans.run(id, true, runner);
    }

    function _repeating(uint32 mins) internal returns (uint256 id) {
        IAutopilot.Config memory c = _config(0, _hiddenTimed(_compound(1), 60));
        c.condition = address(plans);
        id = _open(alice, home, -600, 600, 100_000e18, c);
        uint32[] memory v = _none(28);
        _on(v, UPPER_A);
        v[UPPER_A + TIME] = mins;
        _seal(alice, id, v);
    }

    function _trade() internal {
        for (uint256 i; i < 6; ++i) {
            _push(home, 400);
            _push(home, -400);
        }
        _push(home, 0);
    }

    /// @dev Out into plain tokens and back: both ways hidden, each with levels of its own.
    function test_aRuleThatMoves_hidesTheWayBack() public {
        uint256 id = _moving(56);
        _go(home, -110);
        assertTrue(_answer(id, false));
        pilot.run(id, false, runner);
        assertTrue(pilot.planOf(id).away);
        _go(home, -60);
        assertFalse(_due(id, true));
        assertFalse(_answer(id, true));
        _go(home, 20);
        assertTrue(_answer(id, true));
        pilot.run(id, true, runner);
        assertFalse(pilot.planOf(id).away);
        assertGt(_liq(id), 0);
    }

    /// @dev Parked in another pool: the fees counted are those earned there.
    function test_whileParked_theFeesAreThoseOfTheOtherPosition() public {
        uint256 park = _parkNft(alice, other, -20, 20);
        IAutopilot.Config memory c = _config(_external(_moveAt(0, false, true, true)), 0);
        (c.awayLower, c.awayUpper) = (0, _external(_moveAt(1, false, true, false)));
        (c.legs, c.parkId, c.condition) = (pilot.LEGS_PARK(), park, address(plans));
        uint256 id = _open(alice, home, -600, 600, L, c);
        uint32[] memory v = _none(56);
        _on(v, LOWER_A);
        v[LOWER_A + PRICE] = _lowerAt(-100);
        _on(v, 28 + UPPER_A);
        v[28 + UPPER_A + FEES] = 1000; // 0.1%
        _seal(alice, id, v);
        _go(home, -110);
        assertTrue(_answer(id, false));
        pilot.run(id, false, runner);
        assertTrue(pilot.planOf(id).away);
        assertEq(uint32(plans.stateOf(id, true).at >> (32 * FEES)), 0);
        assertFalse(_answer(id, true));
        for (uint256 i; i < 150; ++i) {
            _push(other, 5);
            _push(other, -5);
        }
        _push(other, 0);
        _wait(5 minutes);
        (bool ok, uint256 bps) = book.feeBps(address(positionManager), park, pilot.ruleOf(id).pool, -20, 20);
        uint256 seen = uint32(plans.stateOf(id, true).at >> (32 * FEES));
        assertTrue(ok && bps > 10);
        assertEq(seen / 100, bps);
        assertTrue(_answer(id, true));
    }

    /// @dev An encrypted level that was never set counts as 0 in Zama's library, which every meter reaches.
    function test_aLegWithoutLevels_isNeverDue() public {
        uint256 id = _moving(28);
        _go(home, -110);
        assertTrue(_answer(id, false));
        pilot.run(id, false, runner);
        _go(home, 20);
        vm.expectRevert(SealedLevels.NotSealed.selector);
        plans.ask(id, true, 0, true);
        assertFalse(_due(id, true));
    }

    function _moving(uint256 n) internal returns (uint256 id) {
        IAutopilot.Config memory c = _config(_moveAt(0, false, true, true), _moveAt(1, false, true, false));
        c.legs = pilot.LEGS_WAIT();
        (c.awayLower, c.awayUpper) = (_moveAt(0, true, false, false), _moveAt(1, true, false, false));
        c.condition = address(plans);
        (c.lower, c.upper) = (_external(c.lower), _external(c.upper));
        (c.awayLower, c.awayUpper) = (_external(c.awayLower), _external(c.awayUpper));
        vm.prank(alice);
        poolManager.setOperator(address(pilot), true); // for the tokens that wait
        id = _open(alice, home, -600, 600, L, c);
        uint32[] memory v = _none(n);
        _on(v, LOWER_A);
        v[LOWER_A + PRICE] = _lowerAt(-100);
        if (n == 56) {
            _on(v, 28 + UPPER_A);
            v[28 + UPPER_A + PRICE] = _upperAt(0);
        }
        _seal(alice, id, v);
    }

    function _external(uint256 word) internal view returns (uint256) {
        OrderState.Side memory s = book.decode(word);
        (s.checker, s.value) = (OrderState.CHECK_EXTERNAL, 0);
        return book.encode(s);
    }

    // ------------------------------------------------------------------ whose, and which answer

    function test_forgedOrMisplacedAnswers_areRefused() public {
        uint256 a = _opened(alice);
        uint256 b = _opened(bob);
        _go(home, -50);
        (uint256 at, bool yes, bytes memory proof) = _ask(a, false, 0);
        plans.ask(b, false, 0, true);
        plans.ask(a, true, 0, true);
        assertFalse(yes);
        vm.expectRevert();
        plans.prove(a, false, at, true, proof); // the other answer
        vm.expectRevert();
        plans.prove(b, false, at, yes, proof); // another position
        vm.expectRevert(SealedPlans.NotAsked.selector);
        plans.prove(a, true, at, yes, proof); // the other side
        vm.expectRevert(SealedPlans.NotAsked.selector);
        plans.prove(a, false, at - 1, yes, proof); // other meters
    }

    function test_aNewPlan_forgetsOldAnswers() public {
        uint256 id = _opened(alice);
        _go(home, -110);
        (uint256 at, bool yes, bytes memory proof) = _ask(id, false, 0);
        plans.prove(id, false, at, yes, proof);
        assertTrue(_due(id, false));
        _seal(alice, id, _twoPrices(-400, 200));
        assertFalse(_due(id, false));
        vm.expectRevert(SealedPlans.NotAsked.selector);
        plans.prove(id, false, at, yes, proof);
        assertFalse(_answer(id, false));
    }

    /// @dev Sold with its position, a plan must not act on the seller's levels.
    function test_aNewOwner_doesNotGetTheOldPlan() public {
        uint256 id = _opened(alice);
        vm.prank(alice);
        nft.transferFrom(alice, bob, id);
        _attach(bob, id, _hidden());
        _go(home, -300);
        vm.expectRevert(SealedPlans.NoPlan.selector);
        plans.ask(id, false, 0, true);
        assertEq(pilot.whyNot(id, false), IAutopilot.ConditionNotMet.selector);
    }

    function test_onlyTheOwner_sealsAndShares() public {
        uint256 id = _opened(alice);
        (externalEuint32[] memory h, bytes memory proof) = _encrypt(bob, _none(28));
        vm.startPrank(bob);
        vm.expectRevert(SealedPlans.NotOwner.selector);
        plans.seal(id, h, proof);
        vm.expectRevert(SealedPlans.NoPlan.selector); // bob has none of his own for it
        plans.share(id, bob);
        vm.stopPrank();
        euint32 level = plans.levelsOf(alice, id)[LOWER_A];
        assertEq(this.read(level, "alice"), _lowerAt(-100));
        vm.expectRevert();
        this.read(level, "bob");
        vm.prank(alice);
        plans.share(id, bob);
        assertEq(this.read(level, "bob"), _lowerAt(-100));
    }

    function read(euint32 h, string memory who) external returns (uint32) {
        return decrypt(h, address(plans), who);
    }

    function readAnswer(bytes32 h, string memory who) external returns (bool) {
        return decrypt(ebool.wrap(h), address(plans), who);
    }

    function readPublic(bytes32 h) external returns (bool yes, bytes memory proof) {
        return decryptPublicWithSignatures(ebool.wrap(h));
    }

    /// @dev Of two answers that do not include each other, the useful one cannot be pushed out.
    function test_aUsefulYes_staysInPlace() public {
        uint256 id = _open(alice, home, -600, 600, L, _hidden());
        uint32[] memory v = _none(28);
        _on(v, LOWER_A);
        v[LOWER_A + TIME] = 60;
        _seal(alice, id, v);
        _wait(1 hours);
        _go(home, -300);
        (uint256 deep, bool y1, bytes memory p1) = _ask(id, false, 0);
        _go(home, 100);
        (uint256 now_, bool y2, bytes memory p2) = _ask(id, false, 0);
        assertTrue(y1 && y2);
        plans.prove(id, false, now_, true, p2);
        assertTrue(_due(id, false));
        plans.prove(id, false, deep, true, p1); // about a price that is not there now
        assertTrue(_due(id, false));
        _go(home, 60); // for a moment neither holds ...
        _go(home, -299);
        plans.prove(id, false, deep, true, p1);
        assertEq(plans.stateOf(id, false).yes, now_, "one that holds is never replaced");
    }

    function test_aPushedPool_stillWaits() public {
        uint256 id = _opened(alice);
        _go(home, -110);
        assertTrue(_answer(id, false));
        _push(home, -3000);
        assertEq(pilot.whyNot(id, false), IAutopilot.PriceMoved.selector);
    }

    // ------------------------------------------------------------------ an owner's own keeper

    function test_withAKeeper_nobodyElseLearnsANo() public {
        uint256 id = _opened(alice);
        address keeper = makeAddr("keeper");
        vm.prank(alice);
        keepers.choose(keeper);
        _go(home, -50);
        vm.prank(bob);
        vm.expectRevert(Keepers.NotYourKeeper.selector);
        plans.ask(id, false, 0, true);
        vm.prank(keeper);
        (uint256 at, bytes32 handle) = plans.ask(id, false, 0, true);
        assertFalse(this.readAnswer(handle, "keeper"));
        vm.expectRevert();
        this.readAnswer(handle, "bob");
        vm.expectRevert();
        this.readPublic(handle);
        vm.prank(bob);
        vm.expectRevert(Keepers.NotYourKeeper.selector);
        plans.show(id, false, at);

        // reached: only this answer becomes public, and the run follows
        _go(home, -110);
        vm.prank(keeper);
        (at, handle) = plans.ask(id, false, 0, true);
        assertTrue(this.readAnswer(handle, "keeper"));
        vm.prank(keeper);
        plans.show(id, false, at);
        (bool yes, bytes memory proof) = this.readPublic(handle);
        assertTrue(yes);
        plans.proveAndRun(id, false, at, proof, runner);
        assertEq(_liq(id), 0);
    }

    /// @dev Its keeper gone, the owner opens the questions to everyone again, or asks.
    function test_theOwner_isNeverStuckWithAKeeper() public {
        uint256 id = _opened(alice);
        vm.prank(alice);
        keepers.choose(makeAddr("keeper"));
        _go(home, -110);
        vm.prank(alice);
        (, bytes32 handle) = plans.ask(id, false, 0, true);
        assertTrue(this.readAnswer(handle, "alice"));
        vm.prank(alice);
        keepers.choose(address(0));
        assertTrue(_answer(id, false)); // the same question, now for all
    }

    // ------------------------------------------------------------------ costs, and the lens

    function test_cost() public {
        uint256 id = _open(alice, home, -600, 600, L, _hidden());
        (externalEuint32[] memory h, bytes memory proof) = _encrypt(alice, _twoPrices(-100, 200));
        vm.prank(alice);
        plans.seal(id, h, proof);
        emit log_named_uint("seal 28", vm.lastCallGas().gasTotalUsed);
        (h, proof) = _encrypt(alice, _none(56));
        vm.prank(alice);
        plans.seal(id, h, proof);
        emit log_named_uint("seal 56", vm.lastCallGas().gasTotalUsed);
        assertLt(vm.lastCallGas().gasTotalUsed, 16_777_216); // the most one transaction may use
        _seal(alice, id, _twoPrices(-100, 200));
        _go(home, -110);
        resetHCU();
        plans.ask(id, false, 0, true);
        emit log_named_uint("ask", vm.lastCallGas().gasTotalUsed);
        FhevmHCUMeter memory hcu = lastHCU();
        emit log_named_uint("ask, HCU of 20M", hcu.transaction);
        emit log_named_uint("deepest, of 5M", hcu.maxHandle);
        assertLt(hcu.transaction, 20_000_000);
        assertLt(hcu.maxHandle, 5_000_000);
        _wait(2 hours);
        _answer(id, false);
        uint256 most = 200_000; // what the RuleBook allows; here with nothing read before it, unlike in a run
        while (_metWith(id, most - 5_000)) most -= 5_000; // isolate = false, or the cheatcode below does nothing
        emit log_named_uint("isMet needs (of 200,000)", most);
        assertLt(most, 180_000);
    }

    function _metWith(uint256 id, uint256 most) internal returns (bool) {
        address[9] memory all = [
            address(plans),
            address(pilot),
            address(book),
            address(prices),
            address(poolManager),
            address(positionManager),
            address(feedOf[c0]),
            address(feedOf[c1]),
            Currency.unwrap(c0)
        ];
        for (uint256 i; i < 9; ++i) {
            vm.cool(all[i]);
        }
        (bool ok, bytes memory r) =
            address(plans).staticcall{gas: most}(abi.encodeCall(plans.isMet, (address(pilot), id, false)));
        return ok && abi.decode(r, (bool));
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
        assertTrue(v[1].priced && v[1].lower.noted.since == 0 && v[1].lower.next.since != 0);
        _answer(id, false);
        v = lens.plans(plans, 1, 1);
        assertEq(v[0].lower.no, v[0].lower.at);
        feedOf[c0].setAnswer(0); // no price: says so, does not fail
        v = lens.plans(plans, 0, 10);
        assertFalse(v[1].priced);
    }
}
