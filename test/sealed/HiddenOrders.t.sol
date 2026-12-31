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

import {IACL} from "@fhevm/solidity/lib/Impl.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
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

    /// @dev Several steps on one side.
    function _place(
        bool sellEth,
        bool rising,
        int24[4] memory levels,
        uint32[4] memory shares,
        uint128 amount,
        uint128 tip,
        uint32 expiry
    ) internal returns (uint256 id) {
        id = _placeBoth(sellEth, [rising, rising, rising, rising], levels, shares, 1_000_000, amount, tip, expiry);
        side[id] = rising;
    }

    mapping(uint256 id => bool) side; // the one `_answer`, `_parts` and `_fill` are about

    function _placeBoth(
        bool sellEth,
        bool[4] memory rises,
        int24[4] memory levels,
        uint32[4] memory shares,
        uint32 most,
        uint128 amount,
        uint128 tip,
        uint32 expiry
    ) internal returns (uint256) {
        (externalEuint32[9] memory h, bytes memory proof) = _encrypt(rises, levels, shares, most);
        vm.prank(alice);
        return orders.place{value: sellEth ? amount : 0}(eth, sellEth, 10, amount, tip, expiry, h, proof);
    }

    function _encrypt(bool[4] memory rises, int24[4] memory levels, uint32[4] memory shares, uint32 most)
        internal
        returns (externalEuint32[9] memory h, bytes memory)
    {
        TypedValue[] memory v = new TypedValue[](9);
        for (uint256 i; i < 4; ++i) {
            uint256 price = uint256(int256(levels[i] + orders.TICK_BASE()));
            v[i] = TypedValue(4, rises[i] ? price : price + orders.FALL()); // 4 = euint32
            v[4 + i] = TypedValue(4, shares[i]);
        }
        v[8] = TypedValue(4, most);
        EncryptedInput memory e = encryptValues(v, address(orders), alice);
        for (uint256 i; i < 9; ++i) {
            h[i] = e.externalEuint32At(i);
        }
        return (h, e.inputProof());
    }

    function _answer(uint256 id) internal returns (bool) {
        (,, bool sellsFirst,,,,,,,,) = orders.orders(id);
        return _answer(id, side[id] == sellsFirst ? ROOM : 0);
    }

    function _answer(uint256 id, uint24 room) internal returns (bool more) {
        return _parts(id, room) > 0;
    }

    function _parts(uint256 id, uint24 room) internal returns (uint32) {
        return _more(id, side[id], room);
    }

    function _more(uint256 id, bool rise, uint24 room) internal returns (uint32 parts) {
        (uint32 at, bytes32 handle) = orders.ask(id, rise, room);
        bytes memory proof;
        (parts, proof) = decryptPublicWithSignatures(euint32.wrap(handle));
        orders.prove(id, rise, at, parts, proof);
    }

    function _filled(uint256 id) internal view returns (uint32 f) {
        (,,,,,,,, f,,) = orders.orders(id);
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
        orders.fill(id, side[id], runner);

        _go(eth, START + 505);
        assertFalse(_answer(id), "not yet far enough past it to fill at it");
        _go(eth, START + 520);
        assertTrue(_answer(id));
        uint256 had = usdt.balanceOf(alice); // and it fills right there
        uint256 tip = runner.balance;
        orders.fill(id, side[id], runner);
        uint256 got = usdt.balanceOf(alice) - had;
        assertGt(got, _at(level, 1 ether) * 997 / 1000, "the level, less the pool's 0.3%");
        assertEq(runner.balance - tip, 0.01 ether);
        assertEq(address(orders).balance, 0);
        (,,,,,,, HiddenOrders.Status status,,, uint256 noted) = orders.orders(id);
        assertTrue(status == HiddenOrders.Status.Filled);
        assertEq(noted, got);
        vm.expectRevert(HiddenOrders.NoOrder.selector);
        orders.fill(id, side[id], runner);
    }

    function test_buyOnAFall_neverOverTheLevel() public {
        int24 level = START - 500;
        uint256 id = _place(false, false, level, 1_000e18, 0);
        _go(eth, START - 520);
        assertTrue(_answer(id));
        uint256 had = alice.balance;
        orders.fill(id, side[id], runner);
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
        orders.fill(id, side[id], runner);
        _push(eth, START + 190);
        orders.fill(id, side[id], runner);
    }

    /// @dev A large order moves the pool further than the room of a small question; asked again with enough room, it fills,
    /// still no worse than its level.
    function test_aLargeOrder_asksForMoreRoom() public {
        int24 level = START + 500;
        uint256 id = _place(true, true, level, 5 ether, 0);
        _go(eth, START + 590);
        assertTrue(_answer(id));
        vm.expectRevert(Steps.SlippageLimit.selector);
        orders.fill(id, side[id], runner);
        assertTrue(_answer(id, 80));
        uint256 had = usdt.balanceOf(alice);
        orders.fill(id, side[id], runner);
        assertGt(usdt.balanceOf(alice) - had, _at(level, 5 ether) * 997 / 1000);
    }

    function test_room_isWithinTheOwnersSlippage_andNoneForAStop() public {
        uint256 limit = _place(true, true, START + 500, 1 ether, 0);
        uint256 stop = _place(true, false, START - 500, 1 ether, 0);
        vm.expectRevert(HiddenOrders.BadRoom.selector);
        orders.ask(limit, side[limit], 101); // slippage is 10 steps of 10 ticks
        vm.expectRevert(HiddenOrders.BadRoom.selector);
        orders.ask(stop, side[stop], 1);
        orders.ask(limit, side[limit], 100);
        orders.ask(stop, side[stop], 0);
    }

    function test_thePriceTurns_afterTheAnswer() public {
        uint256 id = _place(true, true, START + 500, 1 ether, 0);
        _go(eth, START + 520);
        assertTrue(_answer(id));
        _go(eth, START + 400);
        vm.expectRevert(HiddenOrders.NotMet.selector);
        orders.fill(id, side[id], runner);
    }

    // ------------------------------------------------------------------ a stop order

    function test_aStop_sellsWithinTheSlippage() public {
        uint256 id = _place(true, false, START - 300, 1 ether, 0);
        _go(eth, START - 400);
        assertTrue(_answer(id));
        uint256 had = usdt.balanceOf(alice);
        orders.fill(id, side[id], runner);
        assertGt(usdt.balanceOf(alice) - had, _at(START - 500, 1 ether) * 997 / 1000);
    }

    function test_aPushedPool_fillsNothing() public {
        uint256 id = _place(true, false, START - 300, 1 ether, 0);
        _go(eth, START - 400);
        assertTrue(_answer(id));
        _push(eth, START - 2_000);
        vm.expectRevert(IRuleBook.PriceMoved.selector);
        orders.fill(id, side[id], runner);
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
        orders.ask(id, side[id], ROOM);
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
        orders.fill(b, side[b], runner);
        orders.fill(a, side[a], runner);
        assertEq(address(orders).balance, 2 ether);
    }

    function test_anAnswerForOneOrder_isNoneForAnother() public {
        uint256 a = _place(true, true, START + 100, 1 ether, 0);
        uint256 b = _place(true, true, START + 900, 1 ether, 0);
        _go(eth, START + 520);
        (uint32 at, bytes32 handle) = orders.ask(a, side[a], ROOM);
        orders.ask(b, side[b], ROOM);
        (uint32 parts, bytes memory proof) = decryptPublicWithSignatures(euint32.wrap(handle));
        assertEq(parts, 1_000_000);
        vm.expectRevert();
        orders.prove(b, side[b], at, parts, proof);
        vm.expectRevert();
        orders.prove(a, side[a], at, parts / 2, proof); // nor for another number
    }

    function test_questions_areOnlyAskedWhenTheySaySomething() public {
        uint256 id = _place(true, true, START + 500, 1 ether, 0);
        _go(eth, START + 300);
        (, bytes32 first) = orders.ask(id, side[id], ROOM);
        vm.prank(bob);
        (, bytes32 again) = orders.ask(id, side[id], ROOM);
        assertEq(first, again, "one who asks and leaves holds nobody up");
        _go(eth, START + 310);
        assertFalse(_answer(id));
        (uint32 due, HiddenOrders.Known memory k, uint32 market) = orders.stateOf(id, true);
        assertEq(due + k.dueAt, 0);
        assertEq(k.noneAt, market - ROOM);
        _go(eth, START + 200); // lower than a known no
        vm.expectRevert(SealedLevels.AnswerKnown.selector);
        orders.ask(id, side[id], ROOM);
    }

    function test_badOrders() public {
        (externalEuint32[9] memory h, bytes memory proof) =
            _encrypt([true, true, true, true], [int24(1), 0, 0, 0], [uint32(1), 0, 0, 0], 1_000_000);
        vm.startPrank(alice);
        vm.expectRevert(HiddenOrders.BadOrder.selector);
        orders.place(eth, true, 10, 1 ether, 0, 0, h, proof); // no ETH sent
        vm.expectRevert(HiddenOrders.BadOrder.selector);
        orders.place{value: 1}(eth, false, 10, 1e18, 0, 0, h, proof); // ETH sent for a token
        vm.expectRevert(HiddenOrders.BadOrder.selector);
        orders.place{value: 1}(eth, true, 10, 1, 1, 0, h, proof); // all tip
        vm.expectRevert(HiddenOrders.BadOrder.selector);
        orders.place{value: 1}(eth, true, 0, 1, 0, 0, h, proof);
        vm.stopPrank();
    }

    function test_anExpiredOrder_isOnlyReturned() public {
        uint32 end = uint32(block.timestamp + 1 hours);
        uint256 id = _place(true, true, [START + 100, 0, 0, 0], [uint32(1_000_000), 0, 0, 0], 1 ether, 0, end);
        _go(eth, START + 200);
        assertTrue(_answer(id));
        _wait(1 hours);
        vm.expectRevert(HiddenOrders.Expired.selector);
        orders.fill(id, side[id], runner);
        uint256 had = alice.balance;
        vm.prank(alice);
        orders.cancel(id, alice);
        assertEq(alice.balance - had, 1 ether);
    }

    /// @dev The owner reads the hidden numbers, nobody else. For a time, whom they allow to at Zama's access list.
    function test_onlyTheOwner_readsAnOrder_andForATimeWhomTheyAllow() public {
        uint256 id = _place(true, true, START + 100, 1 ether, 0);
        bytes32 price = euint32.unwrap(orders.stepsOf(id)[0]);
        assertEq(this.readAnswer(price, "alice"), uint32(uint24(START + 100 + orders.TICK_BASE())));
        vm.expectRevert();
        this.readAnswer(price, "bob");
        IACL acl = IACL(ZamaConfig.getBscCoprocessorConfig().ACLAddress);
        vm.roll(block.number + 1);
        vm.prank(alice);
        acl.delegateForUserDecryption(bob, address(orders), uint64(block.timestamp + 7 days));
        assertTrue(acl.isHandleDelegatedForUserDecryption(alice, bob, address(orders), price));
        vm.warp(block.timestamp + 7 days + 1);
        assertFalse(acl.isHandleDelegatedForUserDecryption(alice, bob, address(orders), price));
        vm.roll(block.number + 1);
        vm.startPrank(alice);
        acl.delegateForUserDecryption(bob, address(orders), uint64(block.timestamp + 7 days));
        vm.roll(block.number + 1);
        acl.revokeDelegationForUserDecryption(bob, address(orders));
        vm.stopPrank();
        assertFalse(acl.isHandleDelegatedForUserDecryption(alice, bob, address(orders), price));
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
        try orders.fill(id, side[id], runner) {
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
        orders.ask(id, side[id], ROOM);
        vm.prank(keeper);
        (uint32 at, bytes32 handle) = orders.ask(id, side[id], ROOM);
        assertEq(this.readAnswer(handle, "keeper"), 0);
        vm.expectRevert();
        this.readPublic(handle);
        vm.expectRevert(Keepers.NotYourKeeper.selector);
        orders.show(id, side[id], at);

        _go(eth, START + 320);
        vm.startPrank(keeper);
        (at, handle) = orders.ask(id, side[id], ROOM);
        vm.expectRevert(HiddenOrders.NotAsked.selector);
        orders.show(id, side[id], at + 1);
        orders.show(id, side[id], at);
        vm.stopPrank();
        (uint32 parts, bytes memory proof) = this.readPublic(handle);
        orders.proveAndFill(id, side[id], at, parts, proof, runner);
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
        orders.fill(id, side[id], runner);
        assertGt(usdt.balanceOf(alice) - had, _at(START + 200, 1.188 ether) * 997 / 1000);
        assertEq(runner.balance, 0.012 ether, "the tip, by share");
        vm.expectRevert(HiddenOrders.NotMet.selector);
        orders.fill(id, side[id], runner);

        _go(eth, START + 400);
        assertEq(_parts(id, ROOM), 0, "nothing new yet");
        _go(eth, START + 640);
        assertEq(_parts(id, ROOM), 200_000);
        orders.fill(id, side[id], runner);
        _go(eth, START + 900);
        assertFalse(_answer(id));
        (,,,,,,, HiddenOrders.Status status,,,) = orders.orders(id);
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
        orders.fill(id, side[id], runner);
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
        orders.fill(id, side[id], runner);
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
        (uint32 at, bytes32 handle) = orders.ask(id, side[id], 90);
        (uint32 parts, bytes memory proof) = decryptPublicWithSignatures(euint32.wrap(handle));
        assertEq(parts, 500_000);
        assertEq(_parts(id, 0), 1_000_000); // someone else's question
        vm.expectRevert(Steps.SlippageLimit.selector);
        orders.fill(id, side[id], runner);
        orders.proveAndFill(id, side[id], at, parts, proof, runner);
        assertEq(_filled(id), 500_000);
        vm.expectRevert(HiddenOrders.NotMet.selector); // not twice: the answer was about what was left then
        orders.fillAt(id, side[id], at, runner);
    }

    /// @dev The market was higher for a while. Someone brings that old answer back again and again: what can trade now stays.
    function test_anOldAnswer_doesNotHideOneOfUse() public {
        uint256 id = _place(
            true, true, [START + 100, START + 600, 0, 0], [uint32(300_000), 400_000, 0, 0], 1 ether, 0, 0
        );
        _go(eth, START + 700);
        (uint32 high, bytes32 h) = orders.ask(id, side[id], ROOM);
        (uint32 parts, bytes memory proof) = decryptPublicWithSignatures(euint32.wrap(h));
        orders.prove(id, side[id], high, parts, proof);
        _go(eth, START + 200);
        (uint32 due,,) = orders.stateOf(id, true);
        assertEq(due, 0);
        assertEq(_parts(id, ROOM), 300_000);
        orders.prove(id, side[id], high, parts, proof);
        (due,,) = orders.stateOf(id, true);
        assertEq(due, 300_000);
        orders.fill(id, side[id], runner);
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
            orders.fill(id, side[id], runner);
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
            want = want > before ? want - before : 0;
            try this.partsOut(id) returns (uint32 parts) {
                assertEq(parts, want);
            } catch {
                assertEq(want, 0, "only what is known is not asked");
            }
            uint256 had = usdt.balanceOf(alice);
            try orders.fill(id, side[id], runner) {
                assertEq(_filled(id), before + want);
                uint256 sold = uint256(want) * 0.999 ether / 1_000_000;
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

    // ------------------------------------------------------------------ a stop and take-profits in one order

    /// @dev Everything at a stop, or half at each of two higher prices. From outside: a deposit of 1 ETH.
    function _bracket() internal returns (uint256) {
        return _placeBoth(
            true, [false, true, true, true], [START - 300, START + 200, START + 400, 0], [uint32(1_000_000), 500_000, 500_000, 0], 1_000_000, 1 ether, 0, 0
        );
    }

    function test_theStop_leavesNothingForTheTakeProfit() public {
        uint256 id = _bracket();
        _go(eth, START - 400);
        assertEq(_more(id, true, ROOM), 0);
        assertEq(_more(id, false, 0), 1_000_000);
        vm.expectRevert(HiddenOrders.NotMet.selector);
        orders.fill(id, true, runner);
        orders.fill(id, false, runner);
        assertEq(_filled(id), 1_000_000);
        assertEq(address(orders).balance, 0);
        _go(eth, START + 500);
        vm.expectRevert(HiddenOrders.NoOrder.selector);
        orders.ask(id, true, ROOM);
    }

    function test_afterATakeProfit_theStopSellsOnlyTheRest() public {
        uint256 id = _bracket();
        _go(eth, START + 250);
        assertEq(_more(id, false, 0), 0);
        assertEq(_more(id, true, ROOM), 500_000);
        orders.fill(id, true, runner);
        _go(eth, START - 400);
        assertEq(_more(id, false, 0), 500_000, "not all of it: half is gone");
        orders.fill(id, false, runner);
        assertEq(_filled(id), 1_000_000);
        assertEq(address(orders).balance, 0);
    }

    /// @dev Of 1 ETH only 30% is meant to trade, whichever way it goes. Nobody but alice knows.
    function test_most_holdsForBothSidesTogether() public {
        uint256 id = _placeBoth(
            true, [false, true, true, true], [START - 300, START + 200, 0, 0], [uint32(300_000), 300_000, 0, 0], 300_000, 1 ether, 0, 0
        );
        _go(eth, START + 250);
        assertEq(_more(id, true, ROOM), 300_000);
        orders.fill(id, true, runner);
        _go(eth, START - 400);
        assertEq(_more(id, false, 0), 0, "its share is used up");
        assertEq(address(orders).balance, 0.7 ether);
    }

    /// @dev An answer is about what was left when it was asked: a fill of the other side makes it worthless.
    function test_anAnswerFromBeforeAFill_isWorthNothing() public {
        uint256 id = _placeBoth(
            true, [false, true, true, true], [START + 300, START + 200, 0, 0], [uint32(1_000_000), 1_000_000, 0, 0], 1_000_000, 1 ether, 0, 0
        );
        _go(eth, START + 250); // both are reached here
        (uint32 at, bytes32 h) = orders.ask(id, false, 0);
        (uint32 parts, bytes memory proof) = decryptPublicWithSignatures(euint32.wrap(h));
        assertEq(parts, 1_000_000);
        assertEq(_more(id, true, ROOM), 1_000_000);
        orders.prove(id, false, at, parts, proof);
        orders.fill(id, true, runner);
        vm.expectRevert(HiddenOrders.NoOrder.selector);
        orders.fill(id, false, runner);

        // the same with something left
        _go(eth, START + 260);
        id = _placeBoth(
            true, [false, true, true, true], [START + 300, START + 200, 0, 0], [uint32(700_000), 700_000, 0, 0], 1_000_000, 1 ether, 0, 0
        );
        (at, h) = orders.ask(id, false, 0);
        (parts, proof) = decryptPublicWithSignatures(euint32.wrap(h));
        orders.prove(id, false, at, parts, proof);
        assertEq(_more(id, true, ROOM), 700_000);
        orders.fill(id, true, runner);
        _go(eth, START + 270);
        vm.expectRevert(HiddenOrders.NotMet.selector);
        orders.fill(id, false, runner);
        vm.expectRevert(HiddenOrders.NotAsked.selector);
        orders.prove(id, false, at, parts, proof);
        assertEq(_more(id, false, 0), 300_000);
        orders.fill(id, false, runner);
        assertEq(_filled(id), 1_000_000);
    }

    /// @dev Buying: a rise is the stop there, and a fall the good price.
    function test_bothSides_whenBuying() public {
        uint256 id = _placeBoth(
            false, [true, false, true, true], [START + 300, START - 300, 0, 0], [uint32(1_000_000), 1_000_000, 0, 0], 1_000_000, 1_000e18, 0, 0
        );
        vm.expectRevert(HiddenOrders.BadRoom.selector);
        orders.ask(id, true, 1); // a stop has no price to keep
        _go(eth, START - 330);
        assertEq(_more(id, true, 0), 0);
        assertEq(_more(id, false, ROOM), 1_000_000);
        uint256 had = alice.balance;
        orders.fill(id, false, runner);
        assertLt(_at(START - 300, alice.balance - had) * 997 / 1000, 1_000e18);
    }

    /// @dev Any steps on any side, any `most`, any path, against the same thing in plain numbers.
    /// forge-config: default.fuzz.runs = 100
    function testFuzz_bothSides(uint256 seed) public {
        bool[4] memory rises;
        int24[4] memory levels;
        uint32[4] memory shares;
        for (uint256 i; i < 4; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            rises[i] = r & 1 == 1;
            levels[i] = START + int24(int256((r >> 1) % 1600)) - 800;
            shares[i] = uint32((r >> 32) % 700_000);
        }
        uint32 most = uint32(uint256(keccak256(abi.encode(seed, 9))) % 1_200_000);
        uint256 id = _placeBoth(true, rises, levels, shares, most, 1 ether, 0, 0);
        uint32[2] memory by; // what each side traded
        for (uint256 k; k < 6; ++k) {
            _go(eth, START + int24(int256(uint256(keccak256(abi.encode(seed, 20 + k))) % 1600)) - 800);
            for (uint256 up; up < 2; ++up) {
                if (_filled(id) == 1_000_000) return;
                int24 at = up == 1 ? _linkTick() - int24(ROOM) : _linkTick();
                uint32 want;
                for (uint256 i; i < 4; ++i) {
                    if (rises[i] == (up == 1) && (up == 1 ? levels[i] <= at : levels[i] >= at)) want += shares[i];
                }
                want = want > by[up] ? want - by[up] : 0;
                uint32 cap = most > 1_000_000 ? 1_000_000 : most;
                uint32 left = cap > by[0] + by[1] ? cap - by[0] - by[1] : 0;
                if (want > left) want = left;
                try this.moreOut(id, up == 1) returns (uint32 parts) {
                    assertEq(parts, want);
                } catch {
                    assertEq(want, 0, "only what is known is not asked");
                }
                try orders.fill(id, up == 1, runner) {
                    by[up] += want;
                } catch {}
                assertEq(_filled(id), by[0] + by[1]);
                assertLe(_filled(id), cap, "more than she meant to trade");
            }
        }
        assertEq(address(orders).balance, 1 ether - uint256(_filled(id)) * 1 ether / 1_000_000);
    }

    function moreOut(uint256 id, bool rise) external returns (uint32) {
        return _more(id, rise, rise ? ROOM : 0);
    }

    function test_cost() public {
        uint256 id = _place(true, true, START + 100, 1 ether, 0);
        emit log_named_uint("place", vm.lastCallGas().gasTotalUsed);
        orders.ask(id, side[id], ROOM);
        emit log_named_uint("ask", vm.lastCallGas().gasTotalUsed);
        assertLt(vm.lastCallGas().gasTotalUsed, 1_500_000);
    }
}
