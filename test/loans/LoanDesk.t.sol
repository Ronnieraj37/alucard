// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {INotifier} from "@uniswap/v4-periphery/src/interfaces/INotifier.sol";

import {AutopilotFixture} from "../shared/AutopilotFixture.sol";
import {MockVenus, MockVUsdt, MockVBnb} from "../mocks/MockVenus.sol";
import {LoanDesk} from "../../src/loans/LoanDesk.sol";
import {LoanDesks} from "../../src/loans/LoanDesks.sol";
import {IAutopilot} from "../../src/interfaces/IAutopilot.sol";
import {IVToken, IVenusComptroller} from "../../src/interfaces/external/IVenus.sol";
import {OrderState} from "../../src/libraries/OrderState.sol";
import {ReentrancyLock} from "../../src/base/ReentrancyLock.sol";

/// @dev The fixture's ETH at $2,000 plays BNB, and c1 plays USDT.
contract LoanDeskTest is AutopilotFixture {
    int24 constant START = 76_013; // $2,000
    int24 constant LO = 75_000 / 60 * 60;
    int24 constant HI = 77_040;

    MockVenus venus;
    MockVUsdt vUsdt;
    MockVBnb vBnb;
    LoanDesks desks;
    LoanDesk desk;
    IERC20 usdt;

    function setUp() public virtual override {
        super.setUp();
        usdt = IERC20(Currency.unwrap(c1));
        venus = new MockVenus{value: 1_000 ether}(address(usdt), feedOf[c1], feedEth);
        (vUsdt, vBnb) = (venus.vUsdt(), venus.vBnb());
        LoanDesk template = new LoanDesk(
            pilot, permit2, IVenusComptroller(address(venus)), IVToken(address(vUsdt)), IVToken(address(vBnb)), true
        );
        desks = new LoanDesks(template);
        vm.prank(alice);
        desk = desks.make(0);
        vm.prank(alice);
        usdt.approve(address(desk), type(uint256).max);
    }

    // ------------------------------------------------------------------ helpers

    /// @dev Health low: everything out (it is USDT by then). Price under the range: everything out (it is BNB by then).
    function _plan() internal view returns (IAutopilot.Config memory c) {
        OrderState.Side memory up;
        up.checker = OrderState.CHECK_EXTERNAL;
        up.actions = OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES;
        up.removeBps = 10_000;
        OrderState.Side memory lo = up;
        c = _config(0, book.encode(up));
        lo.checker = OrderState.CHECK_EDGE;
        c.lower = book.encode(lo);
    }

    function _params() internal view returns (LoanDesk.Open memory p) {
        p.key = eth;
        (p.collateral, p.lpStable, p.borrow) = (6_000e18, 4_000e18, 2 ether);
        (p.tickLower, p.tickUpper) = (LO, HI);
        p.liquidity = book.liquidityFor(eth, LO, HI, 1.98 ether, 3_960e18);
        p.minHealth = 1.15e18;
        p.deadline = block.timestamp;
        p.protectBelow = 1.1e18;
        p.config = _plan();
    }

    function _open() internal returns (uint256 id) {
        LoanDesk.Open memory p = _params();
        vm.prank(alice);
        id = desk.open(p);
    }

    function _debt() internal view returns (uint256) {
        return vBnb.debt(address(desk));
    }

    // ------------------------------------------------------------------ the idea

    function test_open_leavesNothingLyingAround() public {
        uint256 before = usdt.balanceOf(alice);
        uint256 id = _open();
        assertEq(before - usdt.balanceOf(alice), 10_000e18);
        assertEq(nft.ownerOf(id), address(desk));
        assertEq(address(desk).balance, 0);
        assertEq(usdt.balanceOf(address(desk)), 0);
        assertApproxEqRel(desk.health(), 1.23e18, 0.01e18); // 6,000 * 0.8 / 4,000, and what the position did not take
        assertTrue(_hasRule(id));
        assertEq(pilot.ruleOf(id).condition, address(desk));
    }

    function test_bnbRises_thePositionBecomesCollateral() public {
        uint256 id = _open();
        _go(eth, START + 1_200); // +12.7%
        uint256 h = desk.health();
        assertLt(h, 1.1e18);
        uint256 debt = _debt();
        vm.prank(bob);
        desk.protect(true, runner);
        assertGt(desk.health(), 2e18);
        assertLe(_debt(), debt);
        assertEq(_liq(id), 0);
        assertEq(usdt.balanceOf(address(desk)), 0);
        assertEq(usdt.balanceOf(bob), 1_000_000e18, "the caller gets nothing of it");
        _holdsNothing();
    }

    function test_bnbFalls_thePositionRepaysTheLoan() public {
        _open();
        _go(eth, START - 1_100);
        vm.prank(bob);
        desk.protect(false, runner);
        assertEq(_debt(), 0);
        assertEq(desk.health(), type(uint256).max);
        // BNB over the debt is the owner's
        uint256 idle = address(desk).balance;
        assertGt(idle, 0);
        uint256 had = alice.balance;
        vm.prank(alice);
        desk.sweep(alice);
        assertEq(alice.balance - had, idle);
    }

    function test_whileHealthy_nobodyCanRunIt() public {
        _open();
        _go(eth, START + 200);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        desk.protect(true, runner);
    }

    /// @dev Run at the Autopilot directly: the money waits in the desk until anyone settles.
    function test_runDirectly_thenSettle() public {
        uint256 id = _open();
        _go(eth, START + 1_200);
        pilot.run(id, true, runner);
        assertGt(usdt.balanceOf(address(desk)), 0);
        vm.prank(bob);
        desk.settle();
        assertEq(usdt.balanceOf(address(desk)), 0);
        assertGt(desk.health(), 2e18);
    }

    // ------------------------------------------------------------------ outside money (the private reserve)

    function test_moneyFromAnyone_onlyHelpsTheLoan() public {
        _open();
        uint256 h = desk.health();
        vm.startPrank(bob);
        usdt.transfer(address(desk), 500e18);
        (bool ok,) = address(desk).call{value: 0.5 ether}("");
        assertTrue(ok);
        uint256 debt = _debt();
        (uint256 repaid, uint256 supplied) = desk.settle();
        vm.stopPrank();
        assertEq(repaid, 0.5 ether);
        assertEq(supplied, 500e18);
        assertEq(debt - _debt(), 0.5 ether);
        assertGt(desk.health(), h);
    }

    function test_moreBnbThanTheDebt_repaysExactlyTheDebt() public {
        _open();
        vBnb.accrue(address(desk), 0.01 ether); // interest Venus has not counted yet
        vm.deal(address(desk), 5 ether);
        uint256 debt = _debt() + 0.01 ether;
        (uint256 repaid,) = desk.settle();
        assertEq(repaid, debt);
        assertEq(_debt(), 0);
        assertEq(address(desk).balance, 5 ether - debt);
    }

    // ------------------------------------------------------------------ leaving

    function test_close_returnsEverything() public {
        uint256 had = usdt.balanceOf(alice);
        _open();
        uint256 bnb = alice.balance;
        vm.prank(alice);
        uint256 left = desk.close{value: 1 ether}(0, 0, 1 ether, alice);
        assertEq(left, 0);
        assertEq(desk.id(), 0);
        assertEq(vUsdt.balanceOf(address(desk)), 0);
        assertEq(address(desk).balance + usdt.balanceOf(address(desk)), 0);
        assertApproxEqRel(usdt.balanceOf(alice), had, 0.001e18);
        assertApproxEqAbs(alice.balance, bnb, 1e6);
    }

    /// @dev A position that is all USDT cannot repay: the loan is safer, the collateral stays, and it can be called again.
    function test_close_withoutEnoughBnb_keepsTheLoanSafe() public {
        _open();
        _go(eth, START + 1_200);
        vm.prank(alice);
        uint256 left = desk.close(0, 0, 0, alice);
        assertGt(left, 0);
        assertGt(desk.health(), 2e18);
        vm.prank(alice);
        left = desk.close{value: 3 ether}(0, 0, 3 ether, alice);
        assertEq(left, 0);
        assertEq(vUsdt.balanceOf(address(desk)), 0);
    }

    /// @dev Leaving does not need the Autopilot.
    function test_close_withABrokenAutopilot() public {
        _open();
        vm.etch(address(pilot), hex"fe");
        vm.prank(alice);
        assertEq(desk.close{value: 1 ether}(0, 0, 1 ether, alice), 0);
    }

    function test_afterALiquidation_theRestIsStillTheOwners() public {
        _open();
        feedEth.setAnswer(2_600e8); // straight past the edge, before anyone ran the rule
        assertLt(desk.health(), 1e18);
        venus.liquidate{value: 1 ether}(address(desk), 1 ether);
        vm.prank(alice);
        assertEq(desk.close{value: 2 ether}(0, 0, 2 ether, alice), 0);
        assertEq(vUsdt.balanceOf(address(desk)), 0);
    }

    // ------------------------------------------------------------------ rules that follow the price

    function _following() internal view returns (IAutopilot.Config memory c) {
        c = _plan();
        c.lower = _followPrice(17);
    }

    function test_aRuleThatFollows_keepsTheDeskOnTheNewPosition() public {
        uint256 id = _open();
        IAutopilot.Config memory c = _following();
        vm.prank(alice);
        desk.setRule(c, 1.05e18);
        _go(eth, START - 1_100);
        desk.protect(false, runner);
        uint256 now_ = desk.id();
        assertTrue(now_ != id);
        assertEq(nft.ownerOf(now_), address(desk));
        assertTrue(_hasRule(now_));
    }

    function test_aRuleThatFollows_runDirectly_canBeNoted() public {
        uint256 id = _open();
        IAutopilot.Config memory c = _following();
        vm.prank(alice);
        desk.setRule(c, 1.05e18);
        _go(eth, START - 1_100);
        uint256 next = positionManager.nextTokenId();
        pilot.run(id, false, runner);
        assertEq(desk.id(), id);
        vm.prank(bob);
        desk.follow(next);
        assertEq(desk.id(), next);
        vm.expectRevert(LoanDesk.NotOurs.selector);
        desk.follow(next);
    }

    // ------------------------------------------------------------------ strangers and failures

    function test_onlyTheOwner() public {
        LoanDesk.Open memory p = _params();
        vm.startPrank(bob);
        vm.expectRevert(LoanDesk.NotOwner.selector);
        desk.open(p);
        vm.expectRevert(LoanDesk.NotOwner.selector);
        desk.close(0, 0, 0, alice);
        vm.expectRevert(LoanDesk.NotOwner.selector);
        desk.withdrawCollateral(1, bob);
        vm.expectRevert(LoanDesk.NotOwner.selector);
        desk.sweep(bob);
        vm.expectRevert(LoanDesk.NotOwner.selector);
        desk.takePosition(1, bob);
        vm.expectRevert(LoanDesk.NotOwner.selector);
        desk.setRule(p.config, 0);
        vm.stopPrank();
    }

    function test_nobodyCanTakeADeskOrTheTemplate() public {
        LoanDesk template = LoanDesk(payable(desks.template()));
        vm.expectRevert(LoanDesk.AlreadyOwned.selector);
        template.initialize(bob);
        vm.expectRevert(LoanDesk.AlreadyOwned.selector);
        desk.initialize(bob);
        assertEq(desks.deskOf(alice, 0), address(desk));
        assertTrue(desks.isDesk(address(desk)));
    }

    function test_aStrangersPosition_changesNothing() public {
        uint256 id = _open();
        uint256 theirs = _plain(bob, eth, LO, HI, 1e15);
        vm.prank(bob);
        nft.transferFrom(bob, address(desk), theirs);
        assertEq(desk.id(), id);
        vm.expectRevert(LoanDesk.NotOurs.selector);
        desk.follow(theirs);
        vm.prank(alice);
        desk.takePosition(theirs, alice);
        assertEq(desk.id(), id);
    }

    function test_venusSaysNo_nothingMoves() public {
        LoanDesk.Open memory p = _params();
        vUsdt.fail(9);
        uint256 had = usdt.balanceOf(alice);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LoanDesk.Venus.selector, 9));
        desk.open(p);
        assertEq(usdt.balanceOf(alice), had);

        vUsdt.fail(0);
        p.borrow = 3 ether; // more than Venus lends on 6,000
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LoanDesk.Venus.selector, 4));
        desk.open(p);
    }

    /// @dev Venus stops taking USDT: the run still happens, and the money waits in the desk for the next settle.
    function test_venusSaysNo_duringARun() public {
        _open();
        _go(eth, START + 1_200);
        vUsdt.fail(9);
        desk.protect(true, runner);
        uint256 idle = usdt.balanceOf(address(desk));
        assertGt(idle, 7_000e18);
        assertEq(usdt.allowance(address(desk), address(vUsdt)), 0);
        vUsdt.fail(0);
        vm.prank(bob);
        desk.settle();
        assertEq(usdt.balanceOf(address(desk)), 0);
        assertGt(desk.health(), 2e18);
    }

    /// @dev Venus cannot hand the collateral out while she leaves: the loan is paid all the same, and she calls again later.
    function test_close_whileVenusCannotReturnTheCollateral() public {
        _open();
        uint256 had = usdt.balanceOf(alice);
        vm.mockCallRevert(address(vUsdt), abi.encodeWithSelector(vUsdt.redeem.selector), "");
        vm.prank(alice);
        assertEq(desk.close{value: 3 ether}(0, 0, 3 ether, alice), 0);
        assertEq(_debt(), 0);
        uint256 first = usdt.balanceOf(alice) - had;
        vm.clearMockedCalls();
        vm.prank(alice);
        desk.close(0, 0, 0, alice);
        assertGt(usdt.balanceOf(alice) - had, first);
        assertEq(vUsdt.balanceOf(address(desk)), 0);
    }

    function test_open_notOnTopOfAnOldDebt() public {
        _open();
        _go(eth, START + 1_200); // all dollars: the position alone cannot pay
        vm.prank(alice);
        assertGt(desk.close(0, 0, 0, alice), 0);
        LoanDesk.Open memory p = _params();
        vm.prank(alice);
        vm.expectRevert(LoanDesk.AlreadyOpen.selector);
        desk.open(p);
    }

    /// @dev The rule moved on by itself and nobody told the desk: leaving still works, and the new position is hers.
    function test_close_whenTheNotedPositionIsGone() public {
        uint256 id = _open();
        IAutopilot.Config memory c = _following();
        vm.prank(alice);
        desk.setRule(c, 1.05e18);
        _go(eth, START - 1_200);
        uint256 next = positionManager.nextTokenId();
        pilot.run(id, false, runner);
        vm.startPrank(alice);
        assertEq(desk.close{value: 3 ether}(0, 0, 3 ether, alice), 0);
        desk.takePosition(next, alice);
        vm.stopPrank();
        assertEq(nft.ownerOf(next), alice);
    }

    /// @dev Someone sends a wei of BNB to the desk of a contract that takes none: it names another address.
    function test_anOwnerThatRefusesBnb_canLeave() public {
        NoBnb o = new NoBnb(desks);
        LoanDesk d = o.desk();
        vm.deal(address(d), 1);
        vm.expectRevert(LoanDesk.NotPaid.selector);
        o.sweep(address(o));
        o.sweep(bob);
        assertEq(address(d).balance, 0);
    }

    /// @dev A payout the Autopilot could not deliver is picked up on the way out.
    function test_close_collectsWhatTheAutopilotOwes() public {
        _open();
        vm.mockCall(address(pilot), abi.encodeCall(IAutopilot.owed, (address(desk), c1)), abi.encode(1));
        vm.expectCall(address(pilot), abi.encodeCall(IAutopilot.withdraw, (c1, address(desk))));
        vm.prank(alice);
        desk.close{value: 1 ether}(0, 0, 1 ether, alice);
    }

    /// @dev Whatever arrives and in whatever order, money only leaves to the owner and the health never falls by settling.
    function testFuzz_settle_neverHurts(uint96 b, uint96 u, int16 move) public {
        _open();
        _go(eth, START + int24(bound(move, -1_500, 1_200)));
        uint256 h = desk.health();
        uint256 bnb = bound(b, 0, 10 ether);
        uint256 usd = bound(u, 0, 100_000e18);
        vm.deal(address(desk), bnb);
        vm.prank(bob);
        usdt.transfer(address(desk), usd);
        vm.prank(bob);
        (uint256 repaid, uint256 supplied) = desk.settle();
        assertGe(desk.health(), h);
        assertEq(supplied, usd);
        assertEq(address(desk).balance, bnb - repaid);
    }

    function test_open_refuses() public {
        LoanDesk.Open memory p = _params();
        p.minHealth = 1.5e18;
        vm.prank(alice);
        vm.expectPartialRevert(LoanDesk.Unhealthy.selector);
        desk.open(p);

        p = _params();
        p.key = home;
        vm.prank(alice);
        vm.expectRevert(LoanDesk.BadOpen.selector);
        desk.open(p);

        p = _params();
        p.config.legs = 1;
        vm.prank(alice);
        vm.expectRevert(LoanDesk.BadRule.selector);
        desk.open(p);

        _push(eth, START + 400); // someone pushed the pool, Chainlink did not move
        p = _params();
        vm.prank(alice);
        vm.expectRevert();
        desk.open(p);
    }

    function test_withdrawCollateral_onlyWhatTheLoanDoesNotNeed() public {
        _open();
        uint256 had = usdt.balanceOf(alice);
        vm.startPrank(alice);
        desk.withdrawCollateral(500e18, alice);
        assertApproxEqAbs(usdt.balanceOf(alice) - had, 500e18, 1e6);
        vm.expectRevert(abi.encodeWithSelector(LoanDesk.Venus.selector, 3));
        desk.withdrawCollateral(3_000e18, alice);
        vm.stopPrank();
    }

    function test_takePosition_endsItsRule() public {
        uint256 id = _open();
        vm.prank(alice);
        desk.takePosition(id, alice);
        assertEq(nft.ownerOf(id), alice);
        assertFalse(_hasRule(id));
        assertEq(desk.id(), 0);
    }

    function test_reentry_isRefused() public {
        Reenter r = new Reenter(desks);
        LoanDesk d = r.desk();
        vm.deal(address(d), 1 ether);
        vm.expectRevert(LoanDesk.NotPaid.selector); // its own call back failed with Locked, so it refused the money
        r.go();
    }
}

contract Reenter {
    LoanDesk public desk;

    constructor(LoanDesks desks) {
        desk = desks.make(0);
    }

    function go() external {
        desk.sweep(address(this));
    }

    receive() external payable {
        desk.sweep(address(this));
    }
}

contract NoBnb {
    LoanDesk public desk;

    constructor(LoanDesks desks) {
        desk = desks.make(0);
    }

    function sweep(address to) external {
        desk.sweep(to);
    }
}
