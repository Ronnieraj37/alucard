// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

import {DeployBnbTestnet} from "../../script/DeployBnbTestnet.s.sol";
import {LoanDesk} from "../../src/loans/LoanDesk.sol";
import {OrderState} from "../../src/libraries/OrderState.sol";
import {IAggregatorV3} from "../../src/interfaces/external/IAggregatorV3.sol";
import {Pusher} from "../shared/Pusher.sol";

/// @notice The testnet deployment, rehearsed on a copy of BNB Chain's testnet: its Chainlink and Permit2, our own Uniswap
/// v4 and the stand-in for Venus. Skipped without:
///   BNB_TESTNET_RPC=https://bsc-testnet-rpc.publicnode.com forge test --match-path test/loans/BnbTestnet.fork.t.sol -vv
contract BnbTestnetTest is Test {
    DeployBnbTestnet.Deployed d;
    address bnbUsd;
    address alice = makeAddr("the owner of a loan desk");
    bool live;

    function setUp() public {
        string memory rpc = vm.envOr("BNB_TESTNET_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        live = true;
        vm.createSelectFork(rpc);
        DeployBnbTestnet s = new DeployBnbTestnet();
        vm.deal(address(s), 20 ether);
        d = s.deploy(address(s), 1 ether, 5 ether);
        bnbUsd = s.BNB_USD();
    }

    receive() external payable {}

    function test_theWholeLoan_onTestnet() public {
        if (!live) return vm.skip(true);
        (, int24 tick) = d.prices.pairTick(address(0), address(d.usdt));
        (, int256 bnb,,,) = IAggregatorV3(bnbUsd).latestRoundData();
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_EXTERNAL;
        s.actions = OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES;
        s.removeBps = 10_000;
        LoanDesk.Open memory p;
        p.config.upper = d.book.encode(s);
        (p.config.slippage, p.config.maxCostCents) = (10, 100);
        p.key = d.key;
        (p.tickLower, p.tickUpper) = ((tick - 1000) / 10 * 10, (tick + 1000) / 10 * 10);
        (p.collateral, p.lpStable, p.borrow) = (60e18, 40e18, 40e26 / uint256(bnb));
        p.liquidity = d.book.liquidityFor(d.key, p.tickLower, p.tickUpper, p.borrow * 97 / 100, 38.8e18);
        (p.minHealth, p.deadline, p.protectBelow) = (1.15e18, block.timestamp, 1.2e18);

        d.usdt.mint(alice, 100e18);
        vm.startPrank(alice);
        LoanDesk desk = d.desks.make(0);
        d.usdt.approve(address(desk), type(uint256).max);
        desk.open(p);
        vm.stopPrank();
        emit log_named_decimal_uint("health", desk.health(), 18);

        // BNB rises 10%
        Pusher pusher = new Pusher(d.poolManager);
        d.usdt.mint(address(pusher), 1_000_000e18);
        pusher.push(d.key, TickMath.getSqrtPriceAtTick(tick + 950));
        vm.warp(block.timestamp + 2 minutes);
        vm.mockCall(
            bnbUsd,
            abi.encodeCall(IAggregatorV3.latestRoundData, ()),
            abi.encode(uint80(1), bnb * 1100 / 1000, block.timestamp, block.timestamp, uint80(1))
        );
        uint256 low = desk.health();
        emit log_named_decimal_uint("health, BNB up 10%", low, 18);
        desk.protect(true, address(this));
        emit log_named_decimal_uint("health, protected", desk.health(), 18);
        assertGt(desk.health(), low * 3 / 2);

        vm.deal(alice, 1 ether);
        vm.prank(alice);
        assertEq(desk.close{value: 0.2 ether}(0, 0, 0.2 ether, alice), 0);
        assertGt(d.usdt.balanceOf(alice), 130e18);
    }
}
