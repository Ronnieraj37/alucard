// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {IPermit2} from "permit2/src/interfaces/IPermit2.sol";
import {AddressConstants} from "hookmate/constants/AddressConstants.sol";

import {Net} from "./Net.sol";
import {MockAggregator} from "../src/testnet/MockAggregator.sol";
import {Prices} from "../src/Prices.sol";
import {RuleBook} from "../src/RuleBook.sol";
import {Autopilot} from "../src/Autopilot.sol";
import {Scanner} from "../src/lens/Scanner.sol";

/// @notice Deploys v2 on a testnet: the price list, the rule book, the Autopilot and the keepers' scanner, and opens
/// ordinary Uniswap pools (no hook) of the test tokens at today's Chainlink price.
///   forge script script/Deploy.s.sol --rpc-url sepolia --broadcast
/// TREASURY (default: the deployer) is where protocol fees go, for good. OUT_DIR (default ./deployments) lets a
/// rehearsal on a fork write somewhere else.
contract DeployV2 is Script {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint256 constant MIN_POSITION = 10e8; // $10

    Prices prices;
    RuleBook book;
    IPoolManager pm;
    IPositionManager posm;
    IPermit2 permit2;
    string poolsJson;

    function run() external {
        string memory dir = vm.envOr("OUT_DIR", string("./deployments"));
        string memory toks = vm.readFile(Net.file(block.chainid, "./deployments", "tokens"));
        Net.Feeds memory f = Net.feeds(block.chainid);
        pm = IPoolManager(AddressConstants.getPoolManagerAddress(block.chainid));
        posm = IPositionManager(AddressConstants.getPositionManagerAddress(block.chainid));
        permit2 = IPermit2(AddressConstants.getPermit2Address());
        address weth = vm.parseJsonAddress(toks, ".WETH");
        address wbtc = vm.parseJsonAddress(toks, ".WBTC");
        address usdc = vm.parseJsonAddress(toks, ".USDC");
        address usdt = vm.parseJsonAddress(toks, ".USDT");

        vm.startBroadcast();
        prices = new Prices(msg.sender, address(0), address(0));
        prices.list(address(0), f.eth, f.hourlyAge, false);
        prices.list(weth, f.eth, f.hourlyAge, false);
        prices.list(wbtc, f.btc, f.hourlyAge, false);
        prices.list(usdc, f.usdc, f.dailyAge, true);
        prices.list(usdt, f.usdt != address(0) ? f.usdt : address(new MockAggregator(8, 1e8)), f.dailyAge, true);
        book = new RuleBook(pm, prices);
        Autopilot pilot = new Autopilot(posm, book, vm.envOr("TREASURY", msg.sender), MIN_POSITION);
        Scanner scanner = new Scanner();

        address[4] memory erc20s = [weth, wbtc, usdc, usdt];
        for (uint256 i; i < 4; ++i) {
            IERC20(erc20s[i]).approve(address(permit2), type(uint256).max);
            permit2.approve(erc20s[i], address(posm), type(uint160).max, type(uint48).max);
        }
        _pool("WETH_USDC_500", weth, usdc, 500, 10, 5_000_000);
        _pool("WBTC_USDC_3000", wbtc, usdc, 3000, 60, 5_000_000);
        _pool("WETH_WBTC_3000", weth, wbtc, 3000, 60, 2_000_000);
        _pool("USDC_USDT_100", usdc, usdt, 100, 1, 5_000_000);
        // native ETH: real testnet ETH, which anyone can take out with free test tokens, so only rehearsals on a fork open
        // it (ETH_POOL_USD per side). A pool can be registered later too, by anyone
        uint256 ethUsd = vm.envOr("ETH_POOL_USD", uint256(0));
        if (ethUsd > 0) _pool("ETH_USDC_500", address(0), usdc, 500, 10, ethUsd);
        vm.stopBroadcast();

        string memory j = vm.serializeAddress("v2", "prices", address(prices));
        j = vm.serializeAddress("v2", "ruleBook", address(book));
        j = vm.serializeAddress("v2", "autopilot", address(pilot));
        j = vm.serializeAddress("v2", "scanner", address(scanner));
        j = vm.serializeAddress("v2", "poolManager", address(pm));
        j = vm.serializeAddress("v2", "positionManager", address(posm));
        j = vm.serializeAddress("v2", "permit2", address(permit2));
        j = vm.serializeAddress("v2", "swapRouter", AddressConstants.getV4SwapRouterAddress(block.chainid));
        j = vm.serializeUint("v2", "chainId", block.chainid);
        j = vm.serializeUint("v2", "deployBlock", block.number);
        j = vm.serializeString("v2", "pools", poolsJson);
        vm.writeJson(j, Net.file(block.chainid, dir, "v2"));
        console.log("Autopilot", address(pilot));
    }

    /// @dev Open a pool at Chainlink's price with full-range liquidity worth `usd` per side (the deployer mints the
    /// test tokens), unless it has liquidity already.
    function _pool(string memory name, address a, address b, uint24 fee, int24 spacing, uint256 usd) internal {
        (address t0, address t1) = a < b ? (a, b) : (b, a);
        PoolKey memory key = PoolKey(Currency.wrap(t0), Currency.wrap(t1), fee, spacing, IHooks(address(0)));
        (uint160 p,,,) = pm.getSlot0(key.toId());
        if (p == 0) {
            (bool ok, int24 tick) = prices.pairTick(t0, t1);
            require(ok, "no Chainlink price");
            p = TickMath.getSqrtPriceAtTick(tick);
            pm.initialize(key, p);
        }
        // an emptied pool keeps its last price: filled at that one, and the bot then trades it back to Chainlink's
        if (pm.getLiquidity(key.toId()) == 0) _fill(key, p, _units(t0, usd), _units(t1, usd));
        uint24 index = book.registerPool(key);
        vm.serializeAddress(name, "currency0", t0);
        vm.serializeAddress(name, "currency1", t1);
        vm.serializeUint(name, "fee", fee);
        vm.serializeInt(name, "tickSpacing", spacing);
        vm.serializeAddress(name, "hooks", address(0));
        poolsJson = vm.serializeString("pools", name, vm.serializeUint(name, "poolIndex", index));
    }

    function _units(address token, uint256 usd) internal view returns (uint256) {
        (, uint256 one) = prices.usd(token, 1e18);
        return usd * 1e8 * 1e18 / one;
    }

    function _fill(PoolKey memory key, uint160 p, uint256 a0, uint256 a1) internal {
        bool eth = key.currency0.isAddressZero();
        if (!eth) IMintable(Currency.unwrap(key.currency0)).mint(msg.sender, a0 * 2);
        IMintable(Currency.unwrap(key.currency1)).mint(msg.sender, a1 * 2);
        int24 lo = TickMath.minUsableTick(key.tickSpacing);
        int24 hi = TickMath.maxUsableTick(key.tickSpacing);
        uint128 liq = LiquidityAmounts.getLiquidityForAmounts(
            p, TickMath.getSqrtPriceAtTick(lo), TickMath.getSqrtPriceAtTick(hi), a0, a1
        );
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(key, lo, hi, uint256(liq), type(uint128).max, type(uint128).max, msg.sender, bytes(""));
        params[1] = abi.encode(key.currency0, key.currency1);
        params[2] = abi.encode(key.currency0, msg.sender);
        bytes memory acts =
            abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR), uint8(Actions.SWEEP));
        posm.modifyLiquidities{value: eth ? a0 + a0 / 100 : 0}(abi.encode(acts, params), block.timestamp + 1 days);
    }
}

interface IMintable {
    function mint(address to, uint256 amount) external;
}
