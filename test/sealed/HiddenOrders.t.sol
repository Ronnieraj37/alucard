// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {euint32, externalEuint32} from "encrypted-types/EncryptedTypes.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {AutopilotFixture} from "../shared/AutopilotFixture.sol";
import {Keepers} from "../../src/sealed/Keepers.sol";
import {HiddenOrders} from "../../src/sealed/HiddenOrders.sol";
import {SealedLevels} from "../../src/sealed/SealedLevels.sol";
import {Steps} from "../../src/libraries/Steps.sol";
import {IRuleBook} from "../../src/interfaces/IRuleBook.sol";

contract HiddenOrdersTest is AutopilotFixture, TestFhevm {
    int24 constant START = 76_013; // ETH at $2,000
    uint24 constant ROOM = 10;
    Keepers keepers;
    HiddenOrders orders;
    IERC20 usdt;

    function setUp() public override(AutopilotFixture, TestFhevm) {
        AutopilotFixture.setUp();
        keepers = new Keepers();
        orders = new HiddenOrders(book, positionManager, keepers);
        usdt = IERC20(Currency.unwrap(c1));
        vm.prank(alice);
        usdt.approve(address(orders), type(uint256).max);
    }

    /// @dev All of the deposit at one price.
    function _place(bool sellEth, bool rising, int24 level, uint128 amount, uint128 tip) internal returns (uint256) {
        return _place(sellEth, rising, [level, 0, 0, 0], [uint32(1_000_000), 0, 0, 0], amount, tip, 0);
    }

    function _place(
        bool sellEth,
        bool rising,
        int24[4] memory levels,
        uint32[4] memory shares,
        uint128 amount,
        uint128 tip,
        uint32 expiry
    ) internal returns (uint256) {
        (externalEuint32[8] memory h, bytes memory proof) = _encrypt(levels, shares);
        vm.prank(alice);
        return orders.place{value: sellEth ? amount : 0}(eth, sellEth, rising, 10, amount, tip, expiry, h, proof);
    }

    function _encrypt(int24[4] memory levels, uint32[4] memory shares)
        internal
        returns (externalEuint32[8] memory h, bytes memory)
    {
        TypedValue[] memory v = new TypedValue[](8);
        for (uint256 i; i < 4; ++i) {
            v[i] = TypedValue(4, uint256(int256(levels[i] + orders.TICK_BASE()))); // 4 = euint32
            v[4 + i] = TypedValue(4, shares[i]);
        }
        EncryptedInput memory e = encryptValues(v, address(orders), alice);
        for (uint256 i; i < 8; ++i) {
            h[i] = e.externalEuint32At(i);
        }
        return (h, e.inputProof());
    }

    function _answer(uint256 id) internal returns (bool) {
        (,, bool sellsFirst, bool rising,,,,,,,) = orders.orders(id);
        return _answer(id, rising == sellsFirst ? ROOM : 0);
    }

    function _answer(uint256 id, uint24 room) internal returns (bool more) {
        return _parts(id, room) > _filled(id);
    }

    function _parts(uint256 id, uint24 room) internal returns (uint32 parts) {
        (uint32 at, bytes32 handle) = orders.ask(id, room);
        bytes memory proof;
        (parts, proof) = decryptPublicWithSignatures(euint32.wrap(handle));
        orders.prove(id, at, parts, proof);
    }

    function _filled(uint256 id) internal view returns (uint32 f) {
        (,,,,,,,,, f,) = orders.orders(id);
    }

    /// @dev token1 for `amount` of token0 at a tick
    function _at(int24 tick, uint256 amount) internal pure returns (uint256) {
        uint160 p = TickMath.getSqrtPriceAtTick(tick);
        return FullMath.mulDiv(FullMath.mulDiv(amount, p, 1 << 96), p, 1 << 96);
    }

    // ------------------------------------------------------------------ a limit order

    function test_sellOnARise_neverUnderTheLevel() public {
        int24 level = START + 500;
        uint256 id = _place(true, true, level, 1.01 ether, 0.01 ether);

        _go(eth, START + 300);
        assertFalse(_answer(id));
        vm.expectRevert(HiddenOrders.NotMet.selector);
        orders.fill(id, runner);

        _go(eth, START + 505);
        assertFalse(_answer(id), "not yet far enough past it to fill at it");
        _go(eth, START + 520);
        assertTrue(_answer(id));
        uint256 had = usdt.balanceOf(alice); // and it fills right there
        uint256 tip = runner.balance;
        orders.fill(id, runner);
        uint256 got = usdt.balanceOf(alice) - had;
        assertGt(got, _at(level, 1 ether) * 997 / 1000, "the level, less the pool's 0.3%");
        assertEq(runner.balance - tip, 0.01 ether);
        assertEq(address(orders).balance, 0);
        (,,,,,,,, HiddenOrders.Status status,, uint256 noted) = orders.orders(id);
        assertTrue(status == HiddenOrders.Status.Filled);
        assertEq(noted, got);
        vm.expectRevert(HiddenOrders.NoOrder.selector);
        orders.fill(id, runner);
    }

    function test_buyOnAFall_neverOverTheLevel() public {
        int24 level = START - 500;
        uint256 id = _place(false, false, level, 1_000e18, 0);
        _go(eth, START - 520);
        assertTrue(_answer(id));
        uint256 had = alice.balance;
        orders.fill(id, runner);
        uint256 got = alice.balance - had;
        assertLt(_at(level, got) * 997 / 1000, 1_000e18);
        assertGt(_at(level, got), 1_000e18 * 996 / 1000);
        assertEq(usdt.balanceOf(address(orders)), 0);
    }

    /// @dev Chainlink says the level is reached, the pool is still under it: a limit order waits for the pool.
    function test_thePoolIsBehind_aLimitOrderWaits() public {
        uint256 id = _place(true, true, START + 100, 1 ether, 0);
        _go(eth, START + 150);
        assertTrue(_answer(id));
        _push(eth, START + 60); // within Chainlink's band and the owner's slippage, but under the level
        vm.expectRevert(Steps.SlippageLimit.selector);
        orders.fill(id, runner);
        _push(eth, START + 190);
        orders.fill(id, runner);
    }

    /// @dev A large order moves the pool further than the room of a small question; asked again with enough room, it fills,
    /// still no worse than its level.
    function test_aLargeOrder_asksForMoreRoom() public {
        int24 level = START + 500;
        uint256 id = _place(true, true, level, 5 ether, 0);
        _go(eth, START + 590);
        assertTrue(_answer(id));
        vm.expectRevert(Steps.SlippageLimit.selector);
        orders.fill(id, runner);
        assertTrue(_answer(id, 80));
        uint256 had = usdt.balanceOf(alice);
        orders.fill(id, runner);
        assertGt(usdt.balanceOf(alice) - had, _at(level, 5 ether) * 997 / 1000);
    }

    function test_room_isWithinTheOwnersSlippage_andNoneForAStop() public {
        uint256 limit = _place(true, true, START + 500, 1 ether, 0);
        uint256 stop = _place(true, false, START - 500, 1 ether, 0);
        vm.expectRevert(HiddenOrders.BadRoom.selector);
        orders.ask(limit, 101); // slippage is 10 steps of 10 ticks
        vm.expectRevert(HiddenOrders.BadRoom.selector);
        orders.ask(stop, 1);
        orders.ask(limit, 100);
        orders.ask(stop, 0);
    }

    function test_thePriceTurns_afterTheAnswer() public {
        uint256 id = _place(true, true, START + 500, 1 ether, 0);
        _go(eth, START + 520);
        assertTrue(_answer(id));
        _go(eth, START + 400);
        vm.expectRevert(HiddenOrders.NotMet.selector);
        orders.fill(id, runner);
    }

    // ------------------------------------------------------------------ a stop order

    function test_aStop_sellsWithinTheSlippage() public {
        uint256 id = _place(true, false, START - 300, 1 ether, 0);
        _go(eth, START - 400);
        assertTrue(_answer(id));
        uint256 had = usdt.balanceOf(alice);
        orders.fill(id, runner);
        assertGt(usdt.balanceOf(alice) - had, _at(START - 500, 1 ether) * 997 / 1000);
    }

    function test_aPushedPool_fillsNothing() public {
        uint256 id = _place(true, false, START - 300, 1 ether, 0);
        _go(eth, START - 400);
        assertTrue(_answer(id));
        _push(eth, START - 2_000);
        vm.expectRevert(IRuleBook.PriceMoved.selector);
        orders.fill(id, runner);
    }

    // ------------------------------------------------------------------ who can do what

    function test_cancel_returnsEverything_onlyToTheOwner() public {
        uint256 had = usdt.balanceOf(alice);
        uint256 id = _place(false, false, START - 500, 2_000e18, 5e18);
        vm.prank(bob);
        vm.expectRevert(HiddenOrders.NotOwner.selector);
        orders.cancel(id, bob);
        vm.prank(alice);
        vm.expectRevert(HiddenOrders.NotPaid.selector);
        orders.cancel(id, address(orders)); // it would stay here for good
        vm.prank(alice);
        orders.cancel(id, alice);
        assertEq(usdt.balanceOf(alice), had);
        vm.expectRevert(HiddenOrders.NoOrder.selector);
        orders.ask(id, ROOM);
        vm.prank(alice);
        vm.expectRevert(HiddenOrders.NoOrder.selector); // and only once
        orders.cancel(id, alice);
    }

    function test_twoOrders_doNotTouchEachOther() public {
        uint256 a = _place(true, true, START + 500, 1 ether, 0);
        uint256 b = _place(true, true, START + 900, 2 ether, 0);
        _go(eth, START + 520);
        assertTrue(_answer(a));
        assertFalse(_answer(b));
        vm.expectRevert(HiddenOrders.NotMet.selector);
        orders.fill(b, runner);
        orders.fill(a, runner);
        assertEq(address(orders).balance, 2 ether);
    }

    function test_anAnswerForOneOrder_isNoneForAnother() public {
        uint256 a = _place(true, true, START + 100, 1 ether, 0);
        uint256 b = _place(true, true, START + 900, 1 ether, 0);
        _go(eth, START + 520);
        (uint32 at, bytes32 handle) = orders.ask(a, ROOM);
        orders.ask(b, ROOM);
        (uint32 parts, bytes memory proof) = decryptPublicWithSignatures(euint32.wrap(handle));
        assertEq(parts, 1_000_000);
        vm.expectRevert();
        orders.prove(b, at, parts, proof);
        vm.expectRevert();
        orders.prove(a, at, parts / 2, proof); // nor for another number
    }

    function test_questions_areOnlyAskedWhenTheySaySomething() public {
        uint256 id = _place(true, true, START + 500, 1 ether, 0);
        _go(eth, START + 300);
        (, bytes32 first) = orders.ask(id, ROOM);
        vm.prank(bob);
        (, bytes32 again) = orders.ask(id, ROOM);
        assertEq(first, again, "one who asks and leaves holds nobody up");
        _go(eth, START + 310);
        assertFalse(_answer(id));
        (uint32 due, uint32 dueAt, uint32 noneAt, uint32 market) = orders.stateOf(id);
        assertEq(due + dueAt, 0);
        assertEq(noneAt, market - ROOM);
        _go(eth, START + 200); // lower than a known no
        vm.expectRevert(SealedLevels.AnswerKnown.selector);
        orders.ask(id, ROOM);
    }

    function test_badOrders() public {
        (externalEuint32[8] memory h, bytes memory proof) = _encrypt([int24(1), 0, 0, 0], [uint32(1), 0, 0, 0]);
        vm.startPrank(alice);
        vm.expectRevert(HiddenOrders.BadOrder.selector);
        orders.place(eth, true, true, 10, 1 ether, 0, 0, h, proof); // no ETH sent
        vm.expectRevert(HiddenOrders.BadOrder.selector);
        orders.place{value: 1}(eth, false, true, 10, 1e18, 0, 0, h, proof); // ETH sent for a token
        vm.expectRevert(HiddenOrders.BadOrder.selector);
        orders.place{value: 1}(eth, true, true, 10, 1, 1, 0, h, proof); // all tip
        vm.expectRevert(HiddenOrders.BadOrder.selector);
        orders.place{value: 1}(eth, true, true, 0, 1, 0, 0, h, proof);
        vm.stopPrank();
    }

    function test_anExpiredOrder_isOnlyReturned() public {
        uint32 end = uint32(block.timestamp + 1 hours);
        uint256 id = _place(true, true, [START + 100, 0, 0, 0], [uint32(1_000_000), 0, 0, 0], 1 ether, 0, end);
        _go(eth, START + 200);
        assertTrue(_answer(id));
        _wait(1 hours);
        vm.expectRevert(HiddenOrders.Expired.selector);
        orders.fill(id, runner);
        uint256 had = alice.balance;
        vm.prank(alice);
        orders.cancel(id, alice);
        assertEq(alice.balance - had, 1 ether);
    }

    /// @dev Only whom the owner names can read the price.
    function test_share() public {
        uint256 id = _place(true, true, START + 100, 1 ether, 0);
        vm.prank(bob);
        vm.expectRevert(HiddenOrders.NotOwner.selector);
        orders.share(id, bob);
        vm.prank(alice);
        orders.share(id, bob);
        assertEq(orders.ordersOf(alice).length, 1);
        assertEq(this.readAnswer(euint32.unwrap(orders.stepsOf(id)[0]), "bob"), uint32(uint24(START + 100 + orders.TICK_BASE())));
    }

    function testFuzz_aLimitOrder_isNeverFilledPastItsLevel(int24 level, int24 market) public {
        level = int24(bound(level, START - 900, START + 900));
        market = int24(bound(market, START - 900, START + 900));
        uint256 id = _place(true, true, level, 1 ether, 0);
        _go(eth, market);
        bool yes = _answer(id);
        assertEq(yes, _linkTick() >= level + int24(ROOM));
        if (!yes) return;
        uint256 had = usdt.balanceOf(alice);
        try orders.fill(id, runner) {
            assertGe(usdt.balanceOf(alice) - had, _at(level, 1 ether) * 996 / 1000);
        } catch {}
    }

    function _linkTick() internal view returns (int24 t) {
        (, t) = prices.pairTick(address(0), Currency.unwrap(c1));
    }

    function test_withAKeeper_nobodyElseLearnsANo() public {
        uint256 id = _place(true, true, START + 300, 1 ether, 0.001 ether);
        address keeper = makeAddr("keeper");
        vm.prank(alice);
        keepers.choose(keeper);
        vm.expectRevert(Keepers.NotYourKeeper.selector);
        orders.ask(id, ROOM);
        vm.prank(keeper);
        (uint32 at, bytes32 handle) = orders.ask(id, ROOM);
        assertEq(this.readAnswer(handle, "keeper"), 0);
        vm.expectRevert();
        this.readPublic(handle);
        vm.expectRevert(Keepers.NotYourKeeper.selector);
        orders.show(id, at);

        _go(eth, START + 320);
        vm.startPrank(keeper);
        (at, handle) = orders.ask(id, ROOM);
        vm.expectRevert(HiddenOrders.NotAsked.selector);
        orders.show(id, at + 1);
        orders.show(id, at);
        vm.stopPrank();
        (uint32 parts, bytes memory proof) = this.readPublic(handle);
        orders.proveAndFill(id, at, parts, proof, runner);
    }

    function readAnswer(bytes32 h, string memory who) external returns (uint32) {
        return decrypt(euint32.wrap(h), address(orders), who);
    }

    function readPublic(bytes32 h) external returns (uint32 parts, bytes memory proof) {
        return decryptPublicWithSignatures(euint32.wrap(h));
    }

    // ------------------------------------------------------------------ several steps from one deposit

    /// @dev 30% at one price, 20% higher, half of it never: from outside there is only the deposit of 4 ETH.
    function test_steps_areFilledOneByOne_andTheRestComesBack() public {
        uint256 id = _place(
            true, true, [START + 200, START + 600, 0, 0], [uint32(300_000), 200_000, 0, 0], 4 ether, 0.04 ether, 0
        );
        assertEq(_parts(id, ROOM), 0);
        _go(eth, START + 230);
        assertEq(_parts(id, ROOM), 300_000);
        uint256 had = usdt.balanceOf(alice);
        orders.fill(id, runner);
        assertGt(usdt.balanceOf(alice) - had, _at(START + 200, 1.188 ether) * 997 / 1000);
        assertEq(runner.balance, 0.012 ether, "the tip, by share");
        vm.expectRevert(HiddenOrders.NotMet.selector);
        orders.fill(id, runner);

        _go(eth, START + 400);
        assertEq(_parts(id, ROOM), 300_000, "nothing new yet");
        _go(eth, START + 640);
        assertEq(_parts(id, ROOM), 500_000);
        orders.fill(id, runner);
        _go(eth, START + 900);
        assertFalse(_answer(id));
        (,,,,,,,, HiddenOrders.Status status,,) = orders.orders(id);
        assertTrue(status == HiddenOrders.Status.Open, "that this was all of it is not public");

        had = alice.balance;
        vm.prank(alice);
        orders.cancel(id, alice);
        assertEq(alice.balance - had, 2 ether);
        assertEq(address(orders).balance, 0);
    }

    /// @dev The market jumps over several steps: one fill for all of them.
    function test_aJump_fillsSeveralStepsAtOnce() public {
        uint256 id = _place(
            true, true, [START + 100, START + 200, START + 300, START + 800], [uint32(250_000), 250_000, 250_000, 250_000], 1 ether, 0, 0
        );
        _go(eth, START + 400);
        assertEq(_parts(id, ROOM), 750_000);
        orders.fill(id, runner);
        assertEq(_filled(id), 750_000);
        assertEq(address(orders).balance, 0.25 ether);
    }

    /// @dev Encrypted, nobody can check that shares add up to all of it. More than that counts as all of it.
    function test_sharesOverAll_areAllOfIt_notMore() public {
        uint256 other = _place(true, true, START + 5_000, 7 ether, 0); // someone else's money in the same contract
        uint256 id = _place(
            true, true, [START + 100, START + 100, START + 100, START + 100], [type(uint32).max, type(uint32).max, 900_000, 1], 1 ether, 0, 0
        );
        _go(eth, START + 120);
        assertEq(_parts(id, ROOM), 1_000_000);
        orders.fill(id, runner);
        assertEq(address(orders).balance, 7 ether);
        assertEq(_filled(other), 0);
    }

    /// @dev The second step is only just reached. Asked with hardly any room it is due as well, but cannot trade there; the
    /// first one still can, by its own answer.
    function test_anAnswerWithoutRoom_holdsNobodyUp() public {
        uint256 id = _place(
            true, true, [START + 100, START + 398, 0, 0], [uint32(500_000), 500_000, 0, 0], 10 ether, 0, 0
        );
        _go(eth, START + 400);
        (uint32 at, bytes32 handle) = orders.ask(id, 90);
        (uint32 parts, bytes memory proof) = decryptPublicWithSignatures(euint32.wrap(handle));
        assertEq(parts, 500_000);
        assertEq(_parts(id, 0), 1_000_000); // someone else's question
        vm.expectRevert(Steps.SlippageLimit.selector);
        orders.fill(id, runner);
        orders.proveAndFill(id, at, parts, proof, runner);
        assertEq(_filled(id), 500_000);
        vm.expectRevert(HiddenOrders.NotMet.selector); // not twice
        orders.fillAt(id, at, runner);
    }

    /// @dev The market was higher for a while. Someone brings that old answer back again and again: what can trade now stays.
    function test_anOldAnswer_doesNotHideOneOfUse() public {
        uint256 id = _place(
            true, true, [START + 100, START + 600, 0, 0], [uint32(300_000), 400_000, 0, 0], 1 ether, 0, 0
        );
        _go(eth, START + 700);
        (uint32 high, bytes32 h) = orders.ask(id, ROOM);
        (uint32 parts, bytes memory proof) = decryptPublicWithSignatures(euint32.wrap(h));
        orders.prove(id, high, parts, proof);
        _go(eth, START + 200);
        (uint32 due,,,) = orders.stateOf(id);
        assertEq(due, 0);
        assertEq(_parts(id, ROOM), 300_000);
        orders.prove(id, high, parts, proof);
        (due,,,) = orders.stateOf(id);
        assertEq(due, 300_000);
        orders.fill(id, runner);
        assertEq(_filled(id), 300_000);
    }

    /// @dev 3 wei of tip over four fills: still 3, whoever splits it.
    function test_theTip_addsUp() public {
        uint256 id = _place(
            true, true, [START + 100, START + 200, START + 300, START + 400], [uint32(250_000), 250_000, 250_000, 250_000], 1 ether, 3, 0
        );
        for (uint256 i = 1; i <= 4; ++i) {
            _go(eth, START + 100 * int24(int256(i)) + 30);
            assertTrue(_answer(id));
            orders.fill(id, runner);
        }
        assertEq(runner.balance, 3);
        assertEq(address(orders).balance, 0);
    }

    function test_anUnusedStep_atPriceZero_countsNothing() public {
        // a stop's unused steps have a price that every fall has passed: their share is 0
        uint256 id = _place(true, false, [START - 300, 0, 0, 0], [uint32(1_000_000), 0, 0, 0], 1 ether, 0, 0);
        assertEq(_parts(id, 0), 0);
        uint256 up = _place(true, true, [START + 300, int24(0), 0, 0], [uint32(1_000_000), 0, 0, 0], 1 ether, 0, 0);
        assertEq(_parts(up, ROOM), 0);
    }

    /// @dev Any steps, any path: each fill is what the plain steps say, never worse than the furthest step in it, and what
    /// went out plus what came back is the deposit.
    /// forge-config: default.fuzz.runs = 100
    function testFuzz_steps(uint256 seed) public {
        int24[4] memory levels;
        uint32[4] memory shares;
        for (uint256 i; i < 4; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            levels[i] = START + int24(int256(r % 1200)) - 300;
            shares[i] = uint32((r >> 32) % 500_000);
        }
        uint256 eth0 = alice.balance;
        uint256 id = _place(true, true, levels, shares, 1 ether, 0.001 ether, 0);
        for (uint256 k; k < 4; ++k) {
            _go(eth, START + int24(int256(uint256(keccak256(abi.encode(seed, 10 + k))) % 1200)) - 300);
            int24 at = _linkTick() - int24(ROOM);
            uint32 want;
            for (uint256 i; i < 4; ++i) {
                if (levels[i] <= at) want += shares[i];
            }
            if (want > 1_000_000) want = 1_000_000;
            uint32 before = _filled(id);
            if (before == 1_000_000) break;
            try this.partsOut(id) returns (uint32 parts) {
                assertEq(parts, want);
            } catch {
                assertLe(want, before, "only what is known is not asked");
            }
            uint256 had = usdt.balanceOf(alice);
            try orders.fill(id, runner) {
                assertEq(_filled(id), want);
                uint256 sold = uint256(want - before) * 0.999 ether / 1_000_000;
                assertGe(usdt.balanceOf(alice) - had, _at(at, sold) * 996 / 1000);
            } catch {}
        }
        if (_filled(id) < 1_000_000) {
            vm.prank(alice);
            orders.cancel(id, alice);
        }
        assertEq(address(orders).balance, 0);
        assertEq(eth0 - alice.balance, uint256(_filled(id)) * 1 ether / 1_000_000);
    }

    function partsOut(uint256 id) external returns (uint32) {
        return _parts(id, ROOM);
    }

    function test_cost() public {
        uint256 id = _place(true, true, START + 100, 1 ether, 0);
        emit log_named_uint("place", vm.lastCallGas().gasTotalUsed);
        orders.ask(id, ROOM);
        emit log_named_uint("ask", vm.lastCallGas().gasTotalUsed);
        assertLt(vm.lastCallGas().gasTotalUsed, 1_500_000);
    }
}
