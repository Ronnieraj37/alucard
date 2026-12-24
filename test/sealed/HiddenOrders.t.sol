// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ebool, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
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

    function _place(bool sellEth, bool rising, int24 level, uint128 amount, uint128 tip) internal returns (uint256) {
        TypedValue[] memory v = new TypedValue[](1);
        v[0] = TypedValue(5, uint256(int256(level + orders.TICK_BASE()))); // 5 = euint64
        EncryptedInput memory e = encryptValues(v, address(orders), alice);
        externalEuint64 h = e.externalEuint64At(0);
        bytes memory proof = e.inputProof();
        vm.prank(alice);
        return orders.place{value: sellEth ? amount : 0}(eth, sellEth, rising, 10, amount, tip, 0, h, proof);
    }

    function _answer(uint256 id) internal returns (bool) {
        (,,, bool rising,,,,,,) = orders.orders(id);
        (,, bool sellsFirst,,,,,,,) = orders.orders(id);
        return _answer(id, rising == sellsFirst ? ROOM : 0);
    }

    function _answer(uint256 id, uint24 room) internal returns (bool yes) {
        (uint64 at, bytes32 handle) = orders.ask(id, room);
        bytes memory proof;
        (yes, proof) = decryptPublicWithSignatures(ebool.wrap(handle));
        orders.prove(id, at, yes, proof);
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
        (,,,,,,,, HiddenOrders.Status status, uint128 noted) = orders.orders(id);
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
        (uint64 at, bytes32 handle) = orders.ask(a, ROOM);
        orders.ask(b, ROOM);
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(ebool.wrap(handle));
        assertTrue(yes);
        vm.expectRevert();
        orders.prove(b, at, yes, proof);
        vm.expectRevert();
        orders.prove(a, at, false, proof); // nor for the other answer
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
        (bool due, uint64 yesAt, uint64 noAt, uint64 market) = orders.stateOf(id);
        assertFalse(due);
        assertEq(yesAt, 0);
        assertEq(noAt, market - ROOM);
        _go(eth, START + 200); // lower than a known no
        vm.expectRevert(SealedLevels.AnswerKnown.selector);
        orders.ask(id, ROOM);
    }

    function test_badOrders() public {
        TypedValue[] memory v = new TypedValue[](1);
        v[0] = TypedValue(5, 1);
        EncryptedInput memory e = encryptValues(v, address(orders), alice);
        externalEuint64 h = e.externalEuint64At(0);
        bytes memory proof = e.inputProof();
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
        TypedValue[] memory v = new TypedValue[](1);
        v[0] = TypedValue(5, uint256(int256(START + 100 + orders.TICK_BASE())));
        EncryptedInput memory e = encryptValues(v, address(orders), alice);
        externalEuint64 h = e.externalEuint64At(0);
        bytes memory proof = e.inputProof();
        uint32 end = uint32(block.timestamp + 1 hours);
        vm.prank(alice);
        uint256 id = orders.place{value: 1 ether}(eth, true, true, 10, 1 ether, 0, end, h, proof);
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
        assertTrue(orders.levelOf(id) != 0);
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
        (uint64 at, bytes32 handle) = orders.ask(id, ROOM);
        assertFalse(this.readAnswer(handle, "keeper"));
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
        (bool yes, bytes memory proof) = this.readPublic(handle);
        assertTrue(yes);
        orders.proveAndFill(id, at, proof, runner);
    }

    function readAnswer(bytes32 h, string memory who) external returns (bool) {
        return decrypt(ebool.wrap(h), address(orders), who);
    }

    function readPublic(bytes32 h) external returns (bool yes, bytes memory proof) {
        return decryptPublicWithSignatures(ebool.wrap(h));
    }
}
