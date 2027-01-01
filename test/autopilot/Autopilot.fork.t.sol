// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {INotifier} from "@uniswap/v4-periphery/src/interfaces/INotifier.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPermit2} from "permit2/src/interfaces/IPermit2.sol";

import {OrderState} from "../../src/libraries/OrderState.sol";
import {IAutopilot} from "../../src/interfaces/IAutopilot.sol";
import {Prices} from "../../src/Prices.sol";
import {RuleBook} from "../../src/RuleBook.sol";
import {Autopilot} from "../../src/Autopilot.sol";
import {Scanner} from "../../src/lens/Scanner.sol";

/// @notice The whole flow against Uniswap v4 and Chainlink as they are deployed on Base. Skipped without BASE_RPC:
///   BASE_RPC=https://base-rpc.publicnode.com forge test --match-path test/autopilot/Autopilot.fork.t.sol -vv
/// forge-config: default.isolate = true
contract AutopilotOnBase is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    IPoolManager constant PM = IPoolManager(0x498581fF718922c3f8e6A244956aF099B2652b2b);
    IPositionManager constant POSM = IPositionManager(0x7C5f5A4bBd8fD63184577525326123B519429bDc);
    IPermit2 constant PERMIT2 = IPermit2(0x000000000022D473030F116dDEE9F6B43aC78BA3);
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant ETH_USD = 0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70;
    address constant USDC_USD = 0x7e860098F58bBFC8648a4311b374B1D669a2bc6B;
    address constant SEQUENCER = 0xBCF85224fc0756B9Fa45aA7892530B47e10b6433;
    address constant L1_FEE = 0x420000000000000000000000000000000000000F;

    Prices prices;
    RuleBook book;
    Autopilot pilot;
    PoolKey key;
    address alice = makeAddr("alice");
    address runner = makeAddr("runner");
    address treasury = makeAddr("treasury");
    bool live;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        live = true;
        vm.createSelectFork(rpc);
        prices = new Prices(address(this), SEQUENCER, L1_FEE);
        prices.list(address(0), ETH_USD, 1 hours, false);
        prices.list(USDC, USDC_USD, 25 hours, true);
        book = new RuleBook(PM, prices);
        pilot = new Autopilot(POSM, book, treasury, 10e8);
        key = PoolKey(CurrencyLibrary.ADDRESS_ZERO, Currency.wrap(USDC), 500, 10, IHooks(address(0)));
        vm.deal(alice, 10 ether);
        deal(USDC, alice, 100_000e6);
        vm.startPrank(alice);
        IERC20(USDC).approve(address(PERMIT2), type(uint256).max);
        PERMIT2.approve(USDC, address(POSM), type(uint160).max, type(uint48).max);
        vm.stopPrank();
    }

    function test_aRealPosition_exitsIntoUsdc() public {
        if (!live) return vm.skip(true);
        (uint160 p, int24 tick,,) = PM.getSlot0(key.toId());
        int24 mid = tick / 10 * 10;
        uint128 liq = LiquidityAmounts.getLiquidityForAmounts(
            p, TickMath.getSqrtPriceAtTick(mid - 1000), TickMath.getSqrtPriceAtTick(mid + 1000), 0.5 ether, 2_000e6
        );
        // 1. an ordinary Uniswap position
        uint256 id = POSM.nextTokenId();
        bytes[] memory a = new bytes[](3);
        a[0] = abi.encode(
            key, mid - 1000, mid + 1000, uint256(liq), type(uint128).max, type(uint128).max, alice, bytes("")
        );
        a[1] = abi.encode(key.currency0, key.currency1);
        a[2] = abi.encode(key.currency0, alice);
        bytes memory acts =
            abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR), uint8(Actions.SWEEP));
        vm.prank(alice);
        POSM.modifyLiquidities{value: 1 ether}(abi.encode(acts, a), block.timestamp);

        // 2. a rule on it: sell everything into USDC when Chainlink's price is under a level it is already under
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_LINK;
        s.value = tick + 1000;
        s.actions = OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES | OrderState.ACT_SWAP;
        s.removeBps = 10_000;
        s.swapToToken1 = true;
        IAutopilot.Config memory c;
        c.lower = book.encode(s);
        c.slippage = 20;
        c.maxCostCents = 100;
        vm.startPrank(alice);
        IERC721(address(POSM)).approve(address(pilot), id);
        INotifier(address(POSM)).subscribe(id, address(pilot), abi.encode(c));
        vm.stopPrank();
        emit log_named_uint("gas to attach a rule", vm.lastCallGas().gasTotalUsed);

        // 3. anyone runs it
        vm.warp(block.timestamp + 2 minutes);
        uint256 usdc = IERC20(USDC).balanceOf(alice);
        uint256 worth = book.worth(key, mid - 1000, mid + 1000, liq);
        pilot.run(id, false, runner);
        emit log_named_uint("gas to run an exit that sells", vm.lastCallGas().gasTotalUsed);
        uint256 got = IERC20(USDC).balanceOf(alice) - usdc;
        emit log_named_decimal_uint("position was worth, $", worth, 8);
        emit log_named_decimal_uint("alice got, USDC", got, 6);
        assertGt(got * 100 * 1000, worth * 985, "over 98.5% of it");
        assertEq(IERC721(address(POSM)).ownerOf(id), alice);
        assertEq(POSM.getPositionLiquidity(id), 0);
        assertEq(IERC20(USDC).balanceOf(address(pilot)), pilot.earned(Currency.wrap(USDC)));
        assertEq(address(pilot).balance, pilot.earned(CurrencyLibrary.ADDRESS_ZERO));
    }

    /// @dev A position of alice's around the price with a rule on it.
    function _open(IAutopilot.Config memory c) internal returns (uint256 id, int24 tick) {
        uint160 p;
        (p, tick,,) = PM.getSlot0(key.toId());
        int24 mid = tick / 10 * 10;
        uint128 liq = LiquidityAmounts.getLiquidityForAmounts(
            p, TickMath.getSqrtPriceAtTick(mid - 1000), TickMath.getSqrtPriceAtTick(mid + 1000), 0.5 ether, 2_000e6
        );
        id = POSM.nextTokenId();
        bytes[] memory a = new bytes[](3);
        a[0] = abi.encode(
            key, mid - 1000, mid + 1000, uint256(liq), type(uint128).max, type(uint128).max, alice, bytes("")
        );
        a[1] = abi.encode(key.currency0, key.currency1);
        a[2] = abi.encode(key.currency0, alice);
        bytes memory acts =
            abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR), uint8(Actions.SWEEP));
        (c.slippage, c.maxCostCents) = (20, 100);
        vm.startPrank(alice);
        POSM.modifyLiquidities{value: 1 ether}(abi.encode(acts, a), block.timestamp);
        IERC721(address(POSM)).setApprovalForAll(address(pilot), true);
        PM.setOperator(address(pilot), true);
        INotifier(address(POSM)).subscribe(id, address(pilot), abi.encode(c));
        vm.stopPrank();
    }

    function _timer(uint8 actions, bool repeat) internal pure returns (OrderState.Side memory s) {
        s.checker = OrderState.CHECK_TIME;
        s.value = 2;
        s.actions = actions;
        s.repeat = repeat;
        if (actions & OrderState.ACT_REMOVE != 0) s.removeBps = 10_000;
    }

    function _runs(string memory what, uint256 id, bool upper) internal {
        vm.warp(block.timestamp + 5 minutes);
        pilot.run(id, upper, runner);
        emit log_named_uint(what, vm.lastCallGas().gasTotalUsed);
    }

    function test_whatEachRunUses() public {
        if (!live) return vm.skip(true);
        uint8 all = OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES;
        IAutopilot.Config memory c;
        c.lower = book.encode(_timer(all, false));
        (uint256 id,) = _open(c);
        _runs("exit", id, false);
        (id,) = _open(c);
        _runs("exit, treasury and runner known", id, false);

        OrderState.Side memory s = _timer(all | OrderState.ACT_SWAP, false);
        s.swapToToken1 = true;
        c.lower = book.encode(s);
        (id,) = _open(c);
        _runs("exit and sell", id, false);

        s = _timer(all | OrderState.ACT_ADD, true);
        s.addMode = OrderState.ADD_CENTERED;
        s.shape = 100 | (100 << 11);
        c.lower = book.encode(s);
        (id,) = _open(c);
        _runs("follow", id, false);

        s = _timer(all | OrderState.ACT_SWAP | OrderState.ACT_MOVE, true);
        s.swapToToken1 = true;
        c.lower = book.encode(s);
        c.awayLower = book.encode(_timer(OrderState.ACT_MOVE, true));
        c.legs = 1;
        (id,) = _open(c);
        _runs("to plain tokens, sold", id, false);
        _runs("back from plain tokens", id, false);
        _runs("to plain tokens again", id, false);
        _runs("back again", id, false);
    }

    /// forge-config: default.isolate = false
    function test_whatARunsGasIsPaidWith() public {
        if (!live) return vm.skip(true);
        vm.txGasPrice(block.basefee + 0.001 gwei);
        (, uint256 exit) = prices.gasCost(350_000, 1);
        (, uint256 move) = prices.gasCost(1_000_000, 1);
        emit log_named_decimal_uint("exit, $", exit, 8);
        emit log_named_decimal_uint("move, $", move, 8);
        assertLt(move, 0.5e8);
    }
}
