// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FixedPointMathLib} from "solmate/src/utils/FixedPointMathLib.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {IPermit2} from "permit2/src/interfaces/IPermit2.sol";

import {Pusher} from "../shared/Pusher.sol";
import {OrderState} from "../../src/libraries/OrderState.sol";
import {IAutopilot} from "../../src/interfaces/IAutopilot.sol";
import {IAggregatorV3} from "../../src/interfaces/external/IAggregatorV3.sol";
import {IVToken, IVenusComptroller} from "../../src/interfaces/external/IVenus.sol";
import {Prices} from "../../src/Prices.sol";
import {RuleBook} from "../../src/RuleBook.sol";
import {Autopilot} from "../../src/Autopilot.sol";
import {LoanDesk} from "../../src/loans/LoanDesk.sol";
import {LoanDesks} from "../../src/loans/LoanDesks.sol";
import {Keepers} from "../../src/sealed/Keepers.sol";
import {SealedHealth} from "../../src/sealed/SealedHealth.sol";

/// @notice The whole flow against Uniswap v4, Venus and Chainlink as they are on BNB Chain. Skipped without BNB_RPC:
///   BNB_RPC=https://bsc-rpc.publicnode.com forge test --match-path test/loans/LoanDesk.fork.t.sol -vv
/// Set BNB_BLOCK to a recent block to run again from the cache.
contract LoanDeskOnBnbChain is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    IPoolManager constant PM = IPoolManager(0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF);
    IPositionManager constant POSM = IPositionManager(0x7A4a5c919aE2541AeD11041A1AEeE68f1287f95b);
    IPermit2 constant PERMIT2 = IPermit2(0x000000000022D473030F116dDEE9F6B43aC78BA3);
    IVenusComptroller constant VENUS = IVenusComptroller(0xfD36E2c2a6789Db23113685031d7F16329158384);
    IVToken constant VUSDT = IVToken(0xfD5840Cd36d94D7229439859C0112a4185BC0255);
    IVToken constant VBNB = IVToken(0xA07c5b74C9B40447a954e1466938b865b6BBea36);
    address constant USDT = 0x55d398326f99059fF775485246999027B3197955;
    address constant BNB_USD = 0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE;
    address constant USDT_USD = 0xB97Ad0E74fa7d920791E90258A6E2085088b4320;

    Prices prices;
    RuleBook book;
    Autopilot pilot;
    LoanDesk desk;
    PoolKey key;
    Pusher pusher;
    address alice = makeAddr("the owner of a loan desk"); // plain "alice" has forwarding code on BNB Chain
    address runner = makeAddr("runner");
    bool live;
    int24 start;
    uint256 opened;

    function setUp() public {
        string memory rpc = vm.envOr("BNB_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        live = true;
        uint256 at = vm.envOr("BNB_BLOCK", uint256(0));
        if (at == 0) vm.createSelectFork(rpc);
        else vm.createSelectFork(rpc, at);

        prices = new Prices(address(this), address(0), address(0));
        prices.list(address(0), BNB_USD, 1 hours, false);
        prices.list(USDT, USDT_USD, 25 hours, true);
        book = new RuleBook(PM, prices);
        pilot = new Autopilot(POSM, book, makeAddr("treasury"), 10e8);
        LoanDesks desks = new LoanDesks(new LoanDesk(pilot, PERMIT2, VENUS, VUSDT, VBNB, true));
        key = PoolKey(CurrencyLibrary.ADDRESS_ZERO, Currency.wrap(USDT), 500, 10, IHooks(address(0)));
        pusher = new Pusher(PM);
        vm.deal(address(pusher), 1_000_000 ether);
        deal(USDT, address(pusher), 100_000_000e18);
        deal(USDT, alice, 10_000e18);

        vm.startPrank(alice);
        desk = desks.make(0);
        IERC20(USDT).approve(address(desk), type(uint256).max);
        vm.stopPrank();
        _open();
    }

    function _open() internal {
        (, start,,) = PM.getSlot0(key.toId());
        opened = block.timestamp;
        (, int256 bnb,,,) = IAggregatorV3(BNB_USD).latestRoundData();
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_EXTERNAL;
        s.actions = OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES;
        s.removeBps = 10_000;
        LoanDesk.Open memory p;
        p.config.upper = book.encode(s);
        s.checker = OrderState.CHECK_EDGE;
        p.config.lower = book.encode(s);
        (p.config.slippage, p.config.maxCostCents) = (10, 100);
        p.key = key;
        (p.tickLower, p.tickUpper) = ((start - 1000) / 10 * 10, (start + 1000) / 10 * 10);
        (p.collateral, p.lpStable, p.borrow) = (6_000e18, 4_000e18, 4_000e26 / uint256(bnb));
        p.liquidity = book.liquidityFor(key, p.tickLower, p.tickUpper, p.borrow * 98 / 100, 3_920e18);
        (p.minHealth, p.deadline, p.protectBelow) = (1.15e18, block.timestamp, 1.1e18);
        vm.prank(alice);
        desk.open(p);
    }

    /// @dev The market moves by `ticks`: the pool trades there, and Chainlink says the same.
    function _market(int24 ticks) internal {
        (uint160 p0,,,) = PM.getSlot0(key.toId());
        pusher.push(key, TickMath.getSqrtPriceAtTick(start + ticks));
        (uint160 p1,,,) = PM.getSlot0(key.toId());
        vm.warp(block.timestamp + 2 minutes);
        (, int256 a,,,) = IAggregatorV3(BNB_USD).latestRoundData();
        uint256 to = uint256(a) * p1 / p0 * p1 / p0;
        vm.mockCall(
            BNB_USD,
            abi.encodeCall(IAggregatorV3.latestRoundData, ()),
            abi.encode(uint80(1), int256(to), block.timestamp, block.timestamp, uint80(1))
        );
    }

    function _say(string memory when) internal {
        (uint256 backing, uint256 debt, uint256 h) = desk.account();
        emit log(when);
        emit log_named_decimal_uint("  collateral that counts, $", backing, 8);
        emit log_named_decimal_uint("  debt, $", debt, 8);
        if (debt > 0) emit log_named_decimal_uint("  health", h, 18);
    }

    function test_open_andTheHealthIsVenuss() public {
        if (!live) return vm.skip(true);
        _say("opened");
        uint256 g = gasleft();
        desk.isMet(address(pilot), desk.id(), true);
        g -= gasleft();
        emit log_named_uint("gas of the health condition (may use 200,000)", g);
        assertLt(g, 200_000);
        SealedHealth guard = new SealedHealth(new Keepers());
        g = gasleft();
        guard.isMet(address(pilot), desk.id(), true);
        g -= gasleft();
        emit log_named_uint("gas of the hidden health condition", g);
        assertLt(g, 200_000);
        emit log_named_decimal_uint("  health at Venus's own prices", desk.venusHealth(), 18);
        assertApproxEqRel(desk.health(), desk.venusHealth(), 0.005e18);
        assertGt(desk.health(), 1.15e18);
        assertEq(IERC20(USDT).balanceOf(address(desk)) + address(desk).balance, 0);
    }

    /// @dev The loan starts at the real price of the day, so how far BNB has to rise to reach the level differs a little.
    function test_bnbUpToTheLevel_theLpBacksTheLoan() public {
        if (!live) return vm.skip(true);
        // the debt is worth more as BNB rises, what backs it stays: the rise that takes health to the level
        uint256 ratio = FixedPointMathLib.sqrt(desk.health() * 1e18 / desk.protectBelow() * 1e18); // 18 decimals
        int24 up = TickMath.getTickAtSqrtPrice(uint160((1 << 96) * ratio / 1e18));
        _market(up - 30);
        vm.expectRevert(IAutopilot.ConditionNotMet.selector);
        desk.protect(true, runner);
        _market(up + 30);
        emit log_named_int("BNB up, in ticks", up);
        _say("at the level");
        desk.protect(true, runner);
        emit log_named_uint("gas of protect", vm.lastCallGas().gasTotalUsed);
        _say("protected");
        assertGt(desk.health(), 2e18);
    }

    function test_bnbDown12Percent_theLpRepaysTheLoan_andSheLeaves() public {
        if (!live) return vm.skip(true);
        _market(-1_300);
        _say("BNB down 12%");
        desk.protect(false, runner);
        _say("protected");
        (, uint256 debt,) = desk.account();
        assertEq(debt, 0);
        // Venus compares several fresh price sources: from here on, the real price at the real time again
        vm.clearMockedCalls();
        vm.warp(opened);
        vm.prank(alice);
        desk.close(0, 0, 0, alice);
        emit log_named_decimal_uint("alice has USDT", IERC20(USDT).balanceOf(alice), 18);
        emit log_named_decimal_uint("alice has BNB", alice.balance, 18);
        assertEq(VUSDT.balanceOf(address(desk)), 0);
        assertGt(alice.balance, 8 ether);
    }

    /// @dev The same with a token instead of native BNB: Venus lends BTCB, and USDT comes first in the pool.
    function test_aBtcLoan() public {
        if (!live) return vm.skip(true);
        address btcb = 0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c;
        address btcUsd = 0x264990fbd0A4796A3E3d8E37C4d5F87a3aCa5Ebf;
        prices.list(btcb, btcUsd, 1 hours, false);
        LoanDesks desks = new LoanDesks(
            new LoanDesk(pilot, PERMIT2, VENUS, VUSDT, IVToken(0x882C173bC7Ff3b7786CA16dfeD3DFFfb9Ee7847B), false)
        );
        // a pool of our own, with depth
        PoolKey memory k = PoolKey(Currency.wrap(USDT), Currency.wrap(btcb), 501, 10, IHooks(address(0)));
        (, int24 tick) = prices.pairTick(USDT, btcb);
        PM.initialize(k, TickMath.getSqrtPriceAtTick(tick));
        deal(USDT, address(this), 50_000_000e18);
        deal(btcb, address(this), 2_000e18);
        deal(btcb, address(pusher), 10_000e18);
        for (uint256 i; i < 2; ++i) {
            address t = i == 0 ? USDT : btcb;
            IERC20(t).approve(address(PERMIT2), type(uint256).max);
            PERMIT2.approve(t, address(POSM), type(uint160).max, type(uint48).max);
        }
        (int24 lo, int24 hi) = (TickMath.minUsableTick(10), TickMath.maxUsableTick(10));
        bytes[] memory a = new bytes[](2);
        uint256 liq = book.liquidityFor(k, lo, hi, 40_000_000e18, 1_000e18);
        a[0] = abi.encode(k, lo, hi, liq, type(uint128).max, type(uint128).max, address(this), bytes(""));
        a[1] = abi.encode(k.currency0, k.currency1);
        POSM.modifyLiquidities(
            abi.encode(abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR)), a), block.timestamp
        );

        LoanDesk.Open memory p;
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_EDGE;
        s.actions = OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES;
        s.removeBps = 10_000;
        p.config.upper = book.encode(s); // the pool's price rises when BTC falls
        (p.config.slippage, p.config.maxCostCents) = (10, 100);
        (, int256 btc,,,) = IAggregatorV3(btcUsd).latestRoundData();
        p.key = k;
        (p.tickLower, p.tickUpper) = ((tick - 1000) / 10 * 10, (tick + 1000) / 10 * 10);
        (p.collateral, p.lpStable, p.borrow) = (6_000e18, 4_000e18, 4_000e26 / uint256(btc));
        p.liquidity = book.liquidityFor(k, p.tickLower, p.tickUpper, 3_920e18, p.borrow * 98 / 100);
        (p.minHealth, p.deadline) = (1.15e18, block.timestamp);
        deal(USDT, alice, 10_000e18);
        vm.startPrank(alice);
        LoanDesk d = desks.make(0);
        IERC20(USDT).approve(address(d), type(uint256).max);
        d.open(p);
        vm.stopPrank();
        assertApproxEqRel(d.health(), d.venusHealth(), 0.01e18);

        pusher.push(k, TickMath.getSqrtPriceAtTick(tick + 1_200));
        vm.warp(block.timestamp + 2 minutes);
        vm.mockCall(
            btcUsd,
            abi.encodeCall(IAggregatorV3.latestRoundData, ()),
            abi.encode(uint80(1), btc * 887 / 1000, block.timestamp, block.timestamp, uint80(1))
        );
        d.protect(true, runner);
        (, uint256 debt,) = d.account();
        assertEq(debt, 0, "BTC fell, the position paid the BTC loan back");
        vm.clearMockedCalls();
        vm.warp(opened);
        vm.prank(alice);
        d.close(0, 0, 0, alice);
        assertGt(IERC20(btcb).balanceOf(alice), 0);
        assertGt(IERC20(USDT).balanceOf(alice), 5_990e18);
    }

    function test_close_rightAway() public {
        if (!live) return vm.skip(true);
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        assertEq(desk.close{value: 1 ether}(0, 0, 1 ether, alice), 0);
        assertGt(IERC20(USDT).balanceOf(alice), 9_980e18);
    }
}
