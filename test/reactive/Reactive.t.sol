// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IAutopilot} from "../../src/interfaces/IAutopilot.sol";
import {IReactiveSystem, LogRecord} from "../../src/interfaces/external/IReactiveNetwork.sol";
import {OrderState} from "../../src/libraries/OrderState.sol";
import {ReactiveClock} from "../../src/reactive/ReactiveClock.sol";
import {ReactiveKeeper} from "../../src/reactive/ReactiveKeeper.sol";
import {ReactivePayer} from "../../src/reactive/ReactivePayer.sol";
import {AutopilotFixture} from "../shared/AutopilotFixture.sol";

/// @dev Reactive's side of both chains: keeps subscriptions, passes callbacks on with the sender written in, and bills.
contract MockReactive {
    mapping(bytes32 => bool) public subscribed;
    mapping(address => uint256) public debt;
    uint256 public requests;
    IReactiveSystem.CallbackConfiguration_V_1_0 internal _last;

    receive() external payable {
        if (msg.value <= debt[msg.sender]) debt[msg.sender] -= msg.value;
    }

    function subscribe(uint256 a, address b, uint256 c, uint256 d, uint256 e, uint256 f) external {
        subscribed[keccak256(abi.encode(msg.sender, a, b, c, d, e, f))] = true;
    }

    function unsubscribe(uint256 a, address b, uint256 c, uint256 d, uint256 e, uint256 f) external {
        delete subscribed[keccak256(abi.encode(msg.sender, a, b, c, d, e, f))];
    }

    function listens(address who, address from, uint256 topic) external view returns (bool) {
        uint256 any = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;
        return subscribed[keccak256(abi.encode(who, block.chainid, from, topic, any, any, any))];
    }

    function requestCallbackV_1_0(IReactiveSystem.CallbackConfiguration_V_1_0 memory c) external {
        bytes memory p = c.payload;
        assembly {
            mstore(add(p, 36), caller()) // over the first argument, as the network does
        }
        _last = c;
        ++requests;
    }

    function react(ReactiveClock clock, address from, uint256 topic) external {
        LogRecord memory log;
        (log.contractAddress, log.topic0) = (from, topic);
        clock.react(log);
    }

    function deliver() external returns (bool ok) {
        (ok,) = _last.recipient.call{gas: _last.gasLimit}(_last.payload);
    }

    function bill(ReactivePayer who, uint256 amount) external {
        debt[address(who)] += amount;
        who.pay(amount);
    }

    function owe(address who, uint256 amount) external {
        debt[who] += amount;
    }
}

contract ReactiveTest is AutopilotFixture {
    address constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address constant CRON = 0x0000000000000000000000000000000000fffFfF;
    uint256 constant SLOW = 0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;
    uint128 constant L = 10_000e18;

    MockReactive net;
    ReactiveClock clock;
    ReactiveKeeper keeper;
    address payee = makeAddr("payee");

    function setUp() public override {
        super.setUp();
        vm.etch(SYSTEM, address(new MockReactive()).code);
        net = MockReactive(payable(SYSTEM));
        vm.startPrank(payee);
        clock = new ReactiveClock(block.chainid, 8_000_000);
        keeper = new ReactiveKeeper(pilot, scanner, address(net), address(clock), 3_000_000);
        clock.set(address(keeper), SLOW);
        vm.stopPrank();
    }

    function _tick() internal {
        net.react(clock, CRON, SLOW);
        assertTrue(net.deliver());
    }

    // ------------------------------------------------------------------ the whole way

    function test_aTick_runsWhatIsDue_andPaysTheOwnerOfTheKeeper() public {
        uint256 due = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        uint256 notDue = _open(bob, home, -240, 240, L, _config(_exitAt(-600, false, false), 0));
        _go(home, -400);
        uint256 a = c0.balanceOf(alice);
        _tick();
        assertEq(_liq(due), 0, "the stop ran");
        assertGt(c0.balanceOf(alice), a, "to its owner's wallet");
        assertEq(_liq(notDue), L, "the other was left alone");
        assertEq(c0.balanceOf(address(keeper)) + c1.balanceOf(address(keeper)), 0, "the keeper keeps nothing");
    }

    function test_nothingDue_changesNothing() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        _wait(1 hours);
        _tick();
        assertEq(_liq(id), L);
        assertTrue(_hasRule(id));
    }

    function test_noRules() public {
        _tick();
        assertEq(keeper.cursor(), 0);
    }

    /// The owner's limits hold whoever runs the rule: here the pool was pushed away from Chainlink.
    function test_aPushedPool_runsNothing() public {
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        _wait(1 hours);
        _push(home, -400);
        _tick();
        assertEq(_liq(id), L);
    }

    function test_oneThatCannotRun_doesNotStopTheOthers() public {
        uint256 first = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        uint256 second = _open(bob, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        vm.prank(alice);
        nft.approve(address(0), first); // no longer allowed
        _go(home, -400);
        _tick();
        assertEq(_liq(first), L);
        assertEq(_liq(second), 0);
    }

    /// Runs shorten the list while it is being walked: everything due still gets its turn.
    function test_manyDue_allRunWithinAFewTicks() public {
        uint256[] memory ids = new uint256[](12);
        for (uint256 i; i < 12; ++i) {
            ids[i] = _open(i % 2 == 0 ? alice : bob, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        }
        _go(home, -400);
        for (uint256 i; i < 4; ++i) {
            _tick();
        }
        for (uint256 i; i < 12; ++i) {
            assertEq(_liq(ids[i]), 0);
        }
        assertEq(pilot.count(), 0);
    }

    /// A long list is covered in turns: the last rule is reached although no tick has gas for all of them.
    function test_rulesTakeTurns() public {
        for (uint256 i; i < 40; ++i) {
            _open(bob, home, -240, 240, L, _config(_exitAt(-600, false, false), 0));
        }
        uint256 last = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        _go(home, -400);
        vm.prank(address(net));
        keeper.tick{gas: 3_700_000}(address(clock));
        assertEq(_liq(last), L, "not on the first tick: the gas ran out before it");
        for (uint256 i; i < 40 && _liq(last) != 0; ++i) {
            vm.prank(address(net));
            keeper.tick{gas: 3_700_000}(address(clock));
        }
        assertEq(_liq(last), 0);
    }

    // ------------------------------------------------------------------ who may call

    function test_onlyTheProxy_andOnlyForTheClock() public {
        vm.expectRevert(ReactivePayer.NotProvider.selector);
        keeper.tick(address(clock));
        vm.prank(address(net));
        vm.expectRevert(ReactiveKeeper.NotClock.selector);
        keeper.tick(address(0xbad));
        LogRecord memory log;
        vm.expectRevert(ReactivePayer.NotProvider.selector);
        clock.react(log);
    }

    function test_onlyTheOwner_setsTheClockAndWithdraws() public {
        vm.expectRevert(ReactivePayer.NotOwner.selector);
        clock.set(address(keeper), 0);
        vm.expectRevert(ReactivePayer.NotOwner.selector);
        keeper.withdraw();
    }

    // ------------------------------------------------------------------ the clock

    function test_otherLogs_askForNothing() public {
        net.react(clock, CRON, SLOW + 1);
        net.react(clock, address(0xbad), SLOW);
        assertEq(net.requests(), 0);
    }

    function test_stopping_unsubscribes_andStartingAgainSubscribes() public {
        assertTrue(net.listens(address(clock), CRON, SLOW));
        vm.prank(payee);
        clock.set(address(keeper), 0);
        assertFalse(net.listens(address(clock), CRON, SLOW));
        net.react(clock, CRON, SLOW); // one already on its way
        net.react(clock, CRON, 0);
        assertEq(net.requests(), 0);
        vm.prank(payee);
        clock.set(address(keeper), SLOW + 1);
        assertTrue(net.listens(address(clock), CRON, SLOW + 1));
        vm.prank(payee);
        vm.expectRevert(ReactiveClock.NoKeeper.selector);
        clock.set(address(0), SLOW);
    }

    // ------------------------------------------------------------------ paying for it

    function test_itPaysItsBills_andTheRestComesBack() public {
        vm.deal(address(keeper), 1 ether);
        net.bill(keeper, 0.1 ether);
        assertEq(address(net).balance, 0.1 ether);
        net.owe(address(keeper), 0.2 ether);
        keeper.coverDebt();
        assertEq(net.debt(address(keeper)), 0);
        vm.expectRevert(ReactivePayer.NotProvider.selector);
        keeper.pay(1);
        vm.prank(payee);
        keeper.withdraw();
        assertEq(payee.balance, 0.7 ether);
    }

    /// A tick also keeps a rule's memory: "only if it lasts" starts counting without anyone else poking.
    function test_aTick_startsAHold_andRunsItWhenItHasLasted() public {
        OrderState.Side memory s = book.decode(_exitAt(-300, false, false));
        s.holdMinutes = 30;
        uint256 id = _open(alice, home, -240, 240, L, _config(book.encode(s), 0));
        _go(home, -400);
        _tick();
        assertGt(pilot.ruleOf(id).armedLower, 0, "the clock started");
        assertEq(_liq(id), L, "not yet");
        _wait(31 minutes);
        _tick();
        assertEq(_liq(id), 0);
    }
}
