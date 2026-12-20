// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {AddressConstants} from "hookmate/constants/AddressConstants.sol";

import {Net} from "./Net.sol";
import {IAggregatorV3} from "../src/interfaces/external/IAggregatorV3.sol";
import {IL1FeeOracle} from "../src/interfaces/external/IL1FeeOracle.sol";
import {Prices} from "../src/Prices.sol";
import {RuleBook} from "../src/RuleBook.sol";
import {Autopilot} from "../src/Autopilot.sol";
import {Scanner} from "../src/lens/Scanner.sol";

/// @notice Deploys Alucard on Base. Unlike the testnet script it makes no tokens, opens no pools and puts in no money:
/// it lists Chainlink's feeds for the tokens Alucard starts with, deploys the four contracts, and registers the
/// Uniswap pools of those tokens that already exist without a hook and have liquidity.
///
/// Before anything is sent it checks that every address answers as it should: each feed by its description, decimals
/// and a fresh answer, the sequencer feed up, the L1 fee oracle answering, each token by its symbol and decimals. Any
/// mismatch stops it. After deploying it checks the price list prices ETH like Chainlink, with the sequencer and L1 fee
/// oracle set (the testnet script sets neither: they do not exist there).
///   TREASURY=0x... PRICES_OWNER=0x... forge script script/DeployBase.s.sol --rpc-url base --broadcast --verify
/// Neither has a default here: protocol fees go to TREASURY for good, and PRICES_OWNER (a multisig) is offered the price
/// list, and takes it with acceptOwnership(). Every address below was read on Base on 2026-12-13.
contract DeployBase is Script {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint256 constant BASE = 8453;
    uint256 constant MIN_POSITION = 10e8; // $10
    /// @dev Chainlink's L2 sequencer uptime feed on Base: 0 = up.
    address constant SEQUENCER = 0xBCF85224fc0756B9Fa45aA7892530B47e10b6433;
    /// @dev The OP Stack GasPriceOracle predeploy: what posting a transaction to Ethereum costs.
    address constant L1_FEE = 0x420000000000000000000000000000000000000F;
    /// @dev ETH/USD and cbBTC/USD answer at least every 20 minutes (measured over their last 24 updates): an answer
    /// older than three missed updates is not used.
    uint32 constant VOLATILE_AGE = 1 hours;
    /// @dev USDC/USD and USDT/USD answer daily: a day and two hours.
    uint32 constant STABLE_AGE = 26 hours;

    struct Token {
        string symbol;
        address token; // 0 = native ETH
        uint8 decimals;
        address feed;
        string description;
        uint32 maxAge;
        bool stable;
    }

    /// @notice The tokens Alucard starts with on Base. More can be listed later by the price list's owner; a listed
    /// feed can never be changed.
    function tokens() internal pure returns (Token[5] memory) {
        address ethUsd = 0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70;
        return [
            Token("ETH", address(0), 18, ethUsd, "ETH / USD", VOLATILE_AGE, false),
            Token("WETH", 0x4200000000000000000000000000000000000006, 18, ethUsd, "ETH / USD", VOLATILE_AGE, false),
            Token(
                "cbBTC",
                0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf,
                8,
                0x07DA0E54543a844a80ABE69c8A12F22B3aA59f9D,
                "cbBTC / USD",
                VOLATILE_AGE,
                false
            ),
            Token(
                "USDC",
                0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913,
                6,
                0x7e860098F58bBFC8648a4311b374B1D669a2bc6B,
                "USDC / USD",
                STABLE_AGE,
                true
            ),
            Token(
                "USDT",
                0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2,
                6,
                0xf19d560eB8d2ADf07BD6D13ed03e1D11215721F9,
                "USDT / USD",
                STABLE_AGE,
                true
            )
        ];
    }

    IPoolManager pm;
    RuleBook book;
    string poolsJson;
    uint256 registered;

    function run() external {
        require(block.chainid == BASE, "not Base");
        address treasury = vm.envAddress("TREASURY");
        require(treasury != address(0), "TREASURY is zero");
        address owner = vm.envAddress("PRICES_OWNER");
        require(owner != address(0), "PRICES_OWNER is zero");
        pm = IPoolManager(AddressConstants.getPoolManagerAddress(BASE));
        IPositionManager posm = IPositionManager(AddressConstants.getPositionManagerAddress(BASE));
        require(address(posm.poolManager()) == address(pm), "PositionManager is not on this PoolManager");
        Token[5] memory list = tokens();
        _checkSequencer();
        require(IL1FeeOracle(L1_FEE).getL1FeeUpperBound(600) > 0, "L1 fee oracle does not answer");
        for (uint256 i; i < list.length; ++i) {
            _checkToken(list[i]);
            _checkFeed(list[i]);
        }

        vm.startBroadcast();
        Prices prices = new Prices(msg.sender, SEQUENCER, L1_FEE);
        for (uint256 i; i < list.length; ++i) {
            prices.list(list[i].token, list[i].feed, list[i].maxAge, list[i].stable);
        }
        book = new RuleBook(pm, prices);
        Autopilot pilot = new Autopilot(posm, book, treasury, MIN_POSITION);
        Scanner scanner = new Scanner();
        // it can list tokens and allow hooks (RuleBook.allowHook), and undo neither; until it accepts, the deployer still can
        prices.transferOwnership(owner);
        for (uint256 i; i < list.length; ++i) {
            for (uint256 k = i + 1; k < list.length; ++k) {
                _registerPools(list[i], list[k]);
            }
        }
        vm.stopBroadcast();

        // the price list works as it will be used
        require(prices.sequencer() == SEQUENCER && prices.l1Fee() == L1_FEE, "sequencer or L1 fee oracle not set");
        (bool ok, uint256 oneEth) = prices.usd(address(0), 1e18);
        (, int256 answer,,,) = IAggregatorV3(list[0].feed).latestRoundData();
        require(ok && oneEth == uint256(answer), "ETH is not priced like Chainlink");
        (ok,) = prices.gasCost(1_000_000, 1);
        require(ok, "gas cannot be priced");
        require(pilot.treasury() == treasury, "treasury");

        string memory j = vm.serializeAddress("v2", "prices", address(prices));
        j = vm.serializeAddress("v2", "ruleBook", address(book));
        j = vm.serializeAddress("v2", "autopilot", address(pilot));
        j = vm.serializeAddress("v2", "scanner", address(scanner));
        j = vm.serializeAddress("v2", "poolManager", address(pm));
        j = vm.serializeAddress("v2", "positionManager", address(posm));
        j = vm.serializeAddress("v2", "permit2", AddressConstants.getPermit2Address());
        j = vm.serializeAddress("v2", "swapRouter", AddressConstants.getV4SwapRouterAddress(BASE));
        j = vm.serializeUint("v2", "chainId", BASE);
        j = vm.serializeUint("v2", "deployBlock", block.number);
        j = vm.serializeString("v2", "pools", bytes(poolsJson).length > 0 ? poolsJson : "{}");
        vm.writeJson(j, Net.file(BASE, vm.envOr("OUT_DIR", string("./deployments")), "v2"));
        console.log("Autopilot", address(pilot));
        console.log("pools registered", registered);
    }

    function _checkSequencer() internal view {
        (, int256 answer, uint256 since,,) = IAggregatorV3(SEQUENCER).latestRoundData();
        require(answer == 0 && since != 0, "the sequencer feed does not say up");
    }

    function _checkToken(Token memory t) internal view {
        if (t.token == address(0)) return;
        require(
            keccak256(bytes(IERC20Metadata(t.token).symbol())) == keccak256(bytes(t.symbol)), "token symbol differs"
        );
        require(IERC20Metadata(t.token).decimals() == t.decimals, "token decimals differ");
    }

    function _checkFeed(Token memory t) internal view {
        IAggregatorV3 feed = IAggregatorV3(t.feed);
        require(
            keccak256(bytes(IDescribed(t.feed).description())) == keccak256(bytes(t.description)),
            "feed description differs"
        );
        require(feed.decimals() == 8, "feed decimals differ");
        (, int256 answer,, uint256 updatedAt,) = feed.latestRoundData();
        require(answer > 0 && block.timestamp - updatedAt <= t.maxAge, "feed answer is stale");
    }

    /// @dev Register the pools of a and b in Uniswap's usual fee tiers that exist, have no hook, and hold at least
    /// MIN_DEPTH_USD (default $100,000) within 1% of their price, each way the less: the liquidity there now, as the
    /// PoolManager would cross it. A shallow pool moves a lot for little money: the app should not offer it at first. Anyone can register any other pool of listed tokens later (RuleBook.registerPool).
    function _registerPools(Token memory a, Token memory b) internal {
        if (a.token == address(0) && b.token == tokens()[1].token) return; // ETH and WETH: the same price
        if (a.token == tokens()[1].token && b.token == address(0)) return;
        (address t0, address t1) = a.token < b.token ? (a.token, b.token) : (b.token, a.token);
        uint24[4] memory fees = [uint24(100), 500, 3000, 10_000];
        int24[4] memory spacings = [int24(1), 10, 60, 200];
        for (uint256 i; i < 4; ++i) {
            PoolKey memory key = PoolKey(Currency.wrap(t0), Currency.wrap(t1), fees[i], spacings[i], IHooks(address(0)));
            (uint160 p, int24 tick,,) = pm.getSlot0(key.toId());
            uint128 liq = pm.getLiquidity(key.toId());
            if (p == 0 || liq == 0) continue;
            uint256 depth = _depth(key, tick, liq);
            if (depth < vm.envOr("MIN_DEPTH_USD", uint256(100_000)) * 1e8) {
                console.log("  too shallow, not registered:", _name(t0, t1, fees[i]), depth / 1e8);
                continue;
            }
            uint24 index = book.registerPool(key);
            registered++;
            string memory name = _name(t0, t1, fees[i]);
            console.log("  registered:", name, depth / 1e8);
            vm.serializeAddress(name, "currency0", t0);
            vm.serializeAddress(name, "currency1", t1);
            vm.serializeUint(name, "fee", fees[i]);
            vm.serializeInt(name, "tickSpacing", spacings[i]);
            vm.serializeAddress(name, "hooks", address(0));
            poolsJson = vm.serializeString("pools", name, vm.serializeUint(name, "poolIndex", index));
        }
    }

    /// @dev USD it takes to move the price 1% (100 ticks), down or up, whichever is less, walking every initialized tick on
    /// the way: a narrow position at the price counts only for the ticks it covers.
    function _depth(PoolKey memory key, int24 tick, uint128 liq) internal view returns (uint256) {
        uint256 down = _side(key, tick, liq, false);
        uint256 up = _side(key, tick, liq, true);
        return down < up ? down : up;
    }

    function _side(PoolKey memory key, int24 tick, uint128 liq, bool up) internal view returns (uint256) {
        uint256 a0;
        uint256 a1;
        (uint160 from,,,) = pm.getSlot0(key.toId());
        for (int24 i = 1; i <= 100; ++i) {
            int24 t = up ? tick + i : tick - i + 1;
            uint160 to = TickMath.getSqrtPriceAtTick(t);
            if (up) a1 += SqrtPriceMath.getAmount1Delta(from, to, liq, false);
            else a0 += SqrtPriceMath.getAmount0Delta(to, from, liq, false);
            from = to;
            if (t % key.tickSpacing != 0) continue;
            (, int128 net) = pm.getTickLiquidity(key.toId(), t);
            if (!up) net = -net;
            liq = net < 0 ? liq - uint128(-net) : liq + uint128(net);
        }
        return book.valueOf(key, a0, a1);
    }

    function _name(address t0, address t1, uint24 fee) internal view returns (string memory) {
        return string.concat(_symbol(t0), "_", _symbol(t1), "_", vm.toString(fee));
    }

    function _symbol(address token) internal view returns (string memory) {
        return token == address(0) ? "ETH" : IERC20Metadata(token).symbol();
    }
}

interface IDescribed {
    function description() external view returns (string memory);
}
