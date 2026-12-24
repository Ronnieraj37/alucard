// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {IPermit2} from "permit2/src/interfaces/IPermit2.sol";
import {V4PoolManagerDeployer} from "hookmate/artifacts/V4PoolManager.sol";
import {V4PositionManagerDeployer} from "hookmate/artifacts/V4PositionManager.sol";

import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {V4Quoter} from "@uniswap/v4-periphery/src/lens/V4Quoter.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {V4RouterDeployer} from "hookmate/artifacts/V4Router.sol";
import {TestFaucet} from "../src/testnet/TestFaucet.sol";
import {PrivateLens} from "../src/lens/PrivateLens.sol";
import {SealedPlans} from "../src/sealed/SealedPlans.sol";
import {Net} from "./Net.sol";
import {Prices} from "../src/Prices.sol";
import {RuleBook} from "../src/RuleBook.sol";
import {Autopilot} from "../src/Autopilot.sol";
import {Scanner} from "../src/lens/Scanner.sol";
import {LoanDesk} from "../src/loans/LoanDesk.sol";
import {LoanDesks} from "../src/loans/LoanDesks.sol";
import {Keepers} from "../src/sealed/Keepers.sol";
import {SealedHealth} from "../src/sealed/SealedHealth.sol";
import {HiddenOrders} from "../src/sealed/HiddenOrders.sol";
import {TestToken} from "../src/testnet/TestToken.sol";
import {TestVenus} from "../src/testnet/TestVenus.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAggregatorV3} from "../src/interfaces/external/IAggregatorV3.sol";
import {IVToken, IVenusComptroller} from "../src/interfaces/external/IVenus.sol";

/// @notice Everything for BNB Chain's testnet (97): Alucard as it is on Sepolia, and the private loans, plans and orders.
/// Uniswap has no v4 there, so this deploys Uniswap's own PoolManager, PositionManager and quoter first. Chainlink, Permit2
/// and Zama are the ones already on that chain.
///
/// Venus is NOT the real one here: its testnet has no room to borrow (BNB's cap is 0) and made-up prices. Loans use
/// `TestVenus`, a labelled stand-in. Against the real Venus, see test/loans/LoanDesk.fork.t.sol.
///
/// Rehearse (sends nothing):
///   forge script script/DeployBnbTestnet.s.sol --rpc-url https://bsc-testnet-rpc.publicnode.com
/// Send: add --broadcast and an account of yours (`--account <name>`); never put a key on the command line.
/// BNB_TO_LEND and BNB_IN_POOL (in wei) are what the stand-in can lend and what each side of the BNB pool holds. The account
/// needs both, 1% more of the second (what is not used comes back), and the gas.
/// OUT_DIR (default ./deployments) lets a rehearsal on a fork write somewhere else.
contract DeployBnbTestnet is Script {
    using PoolIdLibrary for PoolKey;

    IPermit2 public constant PERMIT2 = IPermit2(0x000000000022D473030F116dDEE9F6B43aC78BA3);
    address public constant BNB_USD = 0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526;
    address public constant BTC_USD = 0x5741306c21795FdCBb9b265Ea0255F499DFe515C;
    address public constant USDC_USD = 0x90c069C4538adAc136E051052E14c1cD799C41B7;
    address public constant USDT_USD = 0xEca2605f0BCF2BA5966372C99837b1F182d3D620;
    uint32 public constant MAX_AGE = 26 hours; // the testnet's feeds update rarely

    struct Deployed {
        IPoolManager poolManager;
        IPositionManager positionManager;
        address swapRouter;
        address quoter;
        TestToken usdt; // anyone can mint these
        TestToken usdc;
        TestToken btcb;
        TestFaucet faucet;
        Prices prices;
        RuleBook book;
        Autopilot pilot;
        Scanner scanner;
        TestVenus venus;
        LoanDesks desks;
        Keepers keepers;
        SealedHealth sealedHealth;
        SealedPlans sealedPlans;
        HiddenOrders orders;
        PrivateLens lens;
        PoolKey key; // BNB / USDT
        PoolKey btc; // BTCB / USDT
        PoolKey dollars; // USDC / USDT
    }

    error WrongChain();
    error NoFreshPrice(address token);
    error NotEnoughBnb(address account, uint256 has, uint256 needsBesidesGas);

    /// @dev Uniswap returns unused BNB to who opened a position: in a test, that is this contract.
    receive() external payable {}

    function run() external returns (Deployed memory d) {
        if (block.chainid != 97) revert WrongChain();
        vm.startBroadcast();
        (, address me,) = vm.readCallers();
        (uint256 toLend, uint256 inPool) = (vm.envOr("BNB_TO_LEND", uint256(0)), vm.envOr("BNB_IN_POOL", uint256(0)));
        uint256 needs = toLend + inPool + inPool / 100;
        if (me.balance < needs) revert NotEnoughBnb(me, me.balance, needs);
        d = deploy(me, toLend, inPool);
        vm.stopBroadcast();
        // a rehearsal deploys nothing, so it must not leave addresses for the app to pick up
        if (!vm.isContext(VmSafe.ForgeContext.ScriptDryRun)) _write(d);
    }

    /// @param me who sends these transactions: lists tokens later, gets the protocol's fees and the pools' liquidity
    /// @param toLend BNB for the stand-in to lend
    /// @param inPool BNB for the BNB / USDT pool (0 = opened at Chainlink's price, empty)
    function deploy(address me, uint256 toLend, uint256 inPool) public payable returns (Deployed memory d) {
        d.poolManager = IPoolManager(V4PoolManagerDeployer.deploy(me));
        d.positionManager = IPositionManager(
            V4PositionManagerDeployer.deploy(address(d.poolManager), address(PERMIT2), 300_000, address(0), address(0))
        );
        d.swapRouter = V4RouterDeployer.deploy(address(d.poolManager), address(PERMIT2));
        d.quoter = address(new V4Quoter(d.poolManager));
        _tokens(d);

        d.prices = new Prices(me, address(0), address(0));
        d.prices.list(address(0), BNB_USD, MAX_AGE, false);
        d.prices.list(address(d.usdt), USDT_USD, MAX_AGE, true);
        d.prices.list(address(d.usdc), USDC_USD, MAX_AGE, true);
        d.prices.list(address(d.btcb), BTC_USD, MAX_AGE, false);
        d.book = new RuleBook(d.poolManager, d.prices);
        d.pilot = new Autopilot(d.positionManager, d.book, me, 10e8);
        d.scanner = new Scanner();

        d.venus = new TestVenus{value: toLend}(IERC20(address(d.usdt)), IAggregatorV3(USDT_USD), IAggregatorV3(BNB_USD));
        d.desks = new LoanDesks(
            new LoanDesk(
                d.pilot,
                PERMIT2,
                IVenusComptroller(address(d.venus)),
                IVToken(address(d.venus.vStable())),
                IVToken(address(d.venus.vBnb())),
                true
            )
        );
        d.keepers = new Keepers();
        d.sealedHealth = new SealedHealth(d.keepers);
        d.sealedPlans = new SealedPlans(d.pilot, d.keepers);
        d.orders = new HiddenOrders(d.book, d.positionManager, d.keepers);
        d.lens = new PrivateLens();

        d.key = _pool(d, address(0), address(d.usdt), 500, 10);
        d.btc = _pool(d, address(d.btcb), address(d.usdt), 500, 10);
        d.dollars = _pool(d, address(d.usdc), address(d.usdt), 100, 1);
        TestToken[3] memory t = [d.usdt, d.usdc, d.btcb];
        for (uint256 i; i < 3; ++i) {
            t[i].approve(address(PERMIT2), type(uint256).max);
            PERMIT2.approve(address(t[i]), address(d.positionManager), type(uint160).max, type(uint48).max);
        }
        if (inPool > 0) _fill(d, d.key, me, _usd(d, address(0), inPool));
        _fill(d, d.btc, me, 5_000_000e8);
        _fill(d, d.dollars, me, 5_000_000e8);
    }

    function _tokens(Deployed memory d) internal {
        d.usdt = new TestToken("Alucard Test USDT", "tUSDT", 18);
        d.usdc = new TestToken("Alucard Test USDC", "tUSDC", 18);
        d.btcb = new TestToken("Alucard Test BTCB", "tBTCB", 18);
        TestToken[] memory t = new TestToken[](3);
        uint256[] memory a = new uint256[](3);
        (t[0], t[1], t[2]) = (d.usdt, d.usdc, d.btcb);
        (a[0], a[1], a[2]) = (100_000e18, 100_000e18, 2e18);
        d.faucet = new TestFaucet(t, a);
    }

    /// @dev A pool at Chainlink's price.
    function _pool(Deployed memory d, address a, address b, uint24 fee, int24 spacing)
        internal
        returns (PoolKey memory key)
    {
        if (a > b) (a, b) = (b, a);
        key = PoolKey(Currency.wrap(a), Currency.wrap(b), fee, spacing, IHooks(address(0)));
        // a feed that has not answered lately would open the pool at a made-up price: try again later
        (bool ok, int24 tick) = d.prices.pairTick(a, b);
        if (!ok) revert NoFreshPrice(a);
        d.poolManager.initialize(key, TickMath.getSqrtPriceAtTick(tick));
        d.book.registerPool(key);
    }

    /// @dev Full-range liquidity worth `usd` (8 decimals) on each side.
    function _fill(Deployed memory d, PoolKey memory key, address me, uint256 usd) internal {
        uint256 a0 = _units(d, Currency.unwrap(key.currency0), usd);
        uint256 a1 = _units(d, Currency.unwrap(key.currency1), usd);
        bool native = key.currency0.isAddressZero();
        if (!native) TestToken(Currency.unwrap(key.currency0)).mint(me, a0 * 2);
        TestToken(Currency.unwrap(key.currency1)).mint(me, a1 * 2);
        (int24 lo, int24 hi) = (TickMath.minUsableTick(key.tickSpacing), TickMath.maxUsableTick(key.tickSpacing));
        uint256 liq = d.book.liquidityFor(key, lo, hi, a0, a1);
        bytes[] memory p = new bytes[](3);
        p[0] = abi.encode(key, lo, hi, liq, type(uint128).max, type(uint128).max, me, bytes(""));
        p[1] = abi.encode(key.currency0, key.currency1);
        p[2] = abi.encode(key.currency0, me);
        bytes memory acts =
            abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR), uint8(Actions.SWEEP));
        d.positionManager.modifyLiquidities{value: native ? a0 + a0 / 100 : 0}(
            abi.encode(acts, p), block.timestamp + 1 days
        );
    }

    function _usd(Deployed memory d, address token, uint256 amount) internal view returns (uint256 value) {
        bool ok;
        (ok, value) = d.prices.usd(token, amount);
        if (!ok) revert NoFreshPrice(token);
    }

    function _units(Deployed memory d, address token, uint256 usd) internal view returns (uint256) {
        return usd * 1e18 / _usd(d, token, 1e18);
    }

    // ---------------------------------------------------------------- the files the app's `npm run sync` reads

    function _write(Deployed memory d) internal {
        string memory dir = vm.envOr("OUT_DIR", string("./deployments"));
        string memory t = vm.serializeAddress("tokens", "USDT", address(d.usdt));
        t = vm.serializeAddress("tokens", "USDC", address(d.usdc));
        t = vm.serializeAddress("tokens", "BTCB", address(d.btcb));
        vm.writeJson(t, Net.file(97, dir, "tokens"));
        vm.writeJson(vm.serializeAddress("faucet", "faucet", address(d.faucet)), Net.file(97, dir, "faucet"));

        _poolJson(d, "BNB_USDT_500", d.key);
        _poolJson(d, "BTCB_USDT_500", d.btc);
        string memory pools = _poolJson(d, "USDC_USDT_100", d.dollars);

        string memory j = vm.serializeAddress("v2", "prices", address(d.prices));
        vm.serializeAddress("v2", "ruleBook", address(d.book));
        vm.serializeAddress("v2", "autopilot", address(d.pilot));
        vm.serializeAddress("v2", "scanner", address(d.scanner));
        vm.serializeAddress("v2", "poolManager", address(d.poolManager));
        vm.serializeAddress("v2", "positionManager", address(d.positionManager));
        vm.serializeAddress("v2", "permit2", address(PERMIT2));
        vm.serializeAddress("v2", "swapRouter", d.swapRouter);
        vm.serializeAddress("v2", "quoter", d.quoter);
        vm.serializeAddress("v2", "testVenus", address(d.venus));
        vm.serializeAddress("v2", "loanDesks", address(d.desks));
        vm.serializeAddress("v2", "keepers", address(d.keepers));
        // the bot's own account: the app offers it to owners who want one keeper only
        address bot = vm.envOr("KEEPER", address(0));
        if (bot != address(0)) vm.serializeAddress("v2", "keeperBot", bot);
        vm.serializeAddress("v2", "sealedHealth", address(d.sealedHealth));
        vm.serializeAddress("v2", "sealedPlans", address(d.sealedPlans));
        vm.serializeAddress("v2", "hiddenOrders", address(d.orders));
        vm.serializeAddress("v2", "privateLens", address(d.lens));
        vm.serializeUint("v2", "chainId", block.chainid);
        vm.serializeUint("v2", "deployBlock", block.number);
        j = vm.serializeString("v2", "pools", pools);
        vm.writeJson(j, Net.file(97, dir, "v2"));
        console2.log("written to", dir);
    }

    function _poolJson(Deployed memory d, string memory name, PoolKey memory key) internal returns (string memory) {
        vm.serializeAddress(name, "currency0", Currency.unwrap(key.currency0));
        vm.serializeAddress(name, "currency1", Currency.unwrap(key.currency1));
        vm.serializeUint(name, "fee", key.fee);
        vm.serializeInt(name, "tickSpacing", key.tickSpacing);
        vm.serializeAddress(name, "hooks", address(0));
        return vm.serializeString("pools", name, vm.serializeUint(name, "poolIndex", d.book.poolIndexOf(key.toId())));
    }
}
