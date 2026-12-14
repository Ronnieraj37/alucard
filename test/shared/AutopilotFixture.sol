// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {INotifier} from "@uniswap/v4-periphery/src/interfaces/INotifier.sol";
import {IMulticall_v4} from "@uniswap/v4-periphery/src/interfaces/IMulticall_v4.sol";
import {PositionInfo} from "@uniswap/v4-periphery/src/libraries/PositionInfoLibrary.sol";
import {ERC721PermitHash} from "@uniswap/v4-periphery/src/libraries/ERC721PermitHash.sol";
import {IERC721Permit_v4} from "@uniswap/v4-periphery/src/interfaces/IERC721Permit_v4.sol";
import {IEIP712} from "permit2/src/interfaces/IEIP712.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {BaseTest} from "./BaseTest.sol";
import {Pusher} from "./Pusher.sol";
import {MockAggregator} from "../../src/testnet/MockAggregator.sol";
import {IAutopilot} from "../../src/interfaces/IAutopilot.sol";
import {OrderState} from "../../src/libraries/OrderState.sol";
import {Prices} from "../../src/Prices.sol";
import {RuleBook} from "../../src/RuleBook.sol";
import {Autopilot} from "../../src/Autopilot.sol";
import {Scanner} from "../../src/lens/Scanner.sol";
import {Steps} from "../../src/libraries/Steps.sol";
import {IScanner} from "../../src/interfaces/IScanner.sol";
import {IPrices} from "../../src/interfaces/IPrices.sol";
import {IRuleBook} from "../../src/interfaces/IRuleBook.sol";

/// @dev Uniswap's own contracts, plain pools with deep liquidity from a normal LP, and the Autopilot. The three tokens
/// start at $1 and ETH at $2,000. The Chainlink band is always on, as in production: `_go` moves a pool's price and
/// Chainlink together (the market moved); `_push` moves only the pool (someone pushed it).
abstract contract AutopilotFixture is BaseTest {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using CurrencyLibrary for Currency;

    address alice;
    uint256 aliceKey;
    address bob = makeAddr("bob");
    address runner = makeAddr("runner");
    address treasury = makeAddr("treasury");

    Currency c0;
    Currency c1;
    Currency c2;
    Currency constant ETH = CurrencyLibrary.ADDRESS_ZERO;
    MockAggregator feedEth;
    mapping(Currency => MockAggregator) feedOf;

    Prices prices;
    RuleBook book;
    Autopilot pilot;
    Scanner scanner;
    IERC721 nft;

    PoolKey home; // c0 / c1, 0.3%
    PoolKey other; // c1 / c2, 0.01%
    PoolKey eth; // ETH / c1, 0.3%

    function setUp() public virtual {
        (alice, aliceKey) = makeAddrAndKey("alice");
        vm.warp(1_800_000_000);
        vm.fee(0.005 gwei);
        vm.txGasPrice(0.006 gwei);
        deployArtifactsAndLabel();
        nft = IERC721(address(positionManager));
        address[3] memory t = [address(deployToken()), address(deployToken()), address(deployToken())];
        if (t[0] > t[1]) (t[0], t[1]) = (t[1], t[0]);
        if (t[1] > t[2]) (t[1], t[2]) = (t[2], t[1]);
        if (t[0] > t[1]) (t[0], t[1]) = (t[1], t[0]);
        (c0, c1, c2) = (Currency.wrap(t[0]), Currency.wrap(t[1]), Currency.wrap(t[2]));

        prices = new Prices(address(this), address(0), address(0));
        feedEth = new MockAggregator(8, 2000e8);
        feedOf[ETH] = feedEth;
        prices.list(address(0), address(feedEth), 1 days, false);
        for (uint256 i; i < 3; ++i) {
            MockAggregator f = new MockAggregator(8, 1e8);
            feedOf[Currency.wrap(t[i])] = f;
            prices.list(t[i], address(f), 1 days, false);
        }
        book = new RuleBook(poolManager, prices);
        pilot = new Autopilot(positionManager, book, treasury, 10e8);
        scanner = new Scanner();

        home = _pool(c0, c1, 3000, 60, Constants.SQRT_PRICE_1_1, 1_000_000e18);
        other = _pool(c1, c2, 100, 1, Constants.SQRT_PRICE_1_1, 100_000e18);
        vm.deal(address(this), 1_000_000 ether);
        eth = _pool(ETH, c1, 3000, 60, TickMath.getSqrtPriceAtTick(76_013), 100_000e18); // $2,000
        _fund(alice);
        _fund(bob);
    }

    receive() external payable {}

    function _pool(Currency a, Currency b, uint24 fee, int24 spacing, uint160 p, uint256 liq)
        internal
        returns (PoolKey memory k)
    {
        k = PoolKey(a, b, fee, spacing, IHooks(address(0)));
        poolManager.initialize(k, p);
        bytes[] memory m = new bytes[](1);
        m[0] = _mintCall(k, TickMath.minUsableTick(spacing), TickMath.maxUsableTick(spacing), liq, address(this));
        IMulticall_v4(address(positionManager)).multicall{value: a.isAddressZero() ? 200_000 ether : 0}(m);
    }

    function _fund(address who) internal {
        vm.deal(who, 1_000 ether);
        Currency[3] memory cs = [c0, c1, c2];
        for (uint256 i; i < 3; ++i) {
            MockERC20 t = MockERC20(Currency.unwrap(cs[i]));
            t.transfer(who, 1_000_000e18);
            vm.startPrank(who);
            t.approve(address(permit2), type(uint256).max);
            permit2.approve(address(t), address(positionManager), type(uint160).max, type(uint48).max);
            vm.stopPrank();
        }
    }

    // ------------------------------------------------------------------ opening positions, as the app does

    function _mintCall(PoolKey memory k, int24 lo, int24 hi, uint256 liq, address to)
        internal
        view
        returns (bytes memory)
    {
        bool native = k.currency0.isAddressZero();
        bytes[] memory p = new bytes[](native ? 3 : 2);
        p[0] = abi.encode(k, lo, hi, liq, type(uint128).max, type(uint128).max, to, bytes(""));
        p[1] = abi.encode(k.currency0, k.currency1);
        bytes memory a = abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR));
        if (native) {
            a = abi.encodePacked(a, uint8(Actions.SWEEP));
            p[2] = abi.encode(k.currency0, to);
        }
        return abi.encodeCall(IPositionManager.modifyLiquidities, (abi.encode(a, p), vm.getBlockTimestamp()));
    }

    /// @dev Mint a position, approve the Autopilot for it and attach the rule, in one transaction to Uniswap. With ETH in
    /// the pool the approval is a signature (free): Uniswap's `approve` refuses calls that carry ETH, `permit` does not.
    function _open(address who, PoolKey memory k, int24 lo, int24 hi, uint256 liq, IAutopilot.Config memory c)
        internal
        returns (uint256 id)
    {
        id = positionManager.nextTokenId();
        bytes[] memory m = new bytes[](3);
        m[0] = _mintCall(k, lo, hi, liq, who);
        m[1] = k.currency0.isAddressZero() ? _permitCall(id) : abi.encodeCall(IERC721.approve, (address(pilot), id));
        m[2] = abi.encodeCall(INotifier.subscribe, (id, address(pilot), abi.encode(c)));
        vm.prank(who);
        IMulticall_v4(address(positionManager)).multicall{value: k.currency0.isAddressZero() ? 100 ether : 0}(m);
    }

    /// @dev alice signs an approval of one position for the Autopilot (EIP-712, Uniswap's domain).
    function _permitCall(uint256 id) internal view returns (bytes memory) {
        uint256 deadline = vm.getBlockTimestamp() + 10 minutes;
        uint256 nonce = id; // any unused number
        bytes32 h = keccak256(
            abi.encodePacked(
                "\x19\x01",
                IEIP712(address(positionManager)).DOMAIN_SEPARATOR(),
                ERC721PermitHash.hashPermit(address(pilot), id, nonce, deadline)
            )
        );
        (uint8 v, bytes32 r, bytes32 sig) = vm.sign(aliceKey, h);
        return
            abi.encodeCall(IERC721Permit_v4.permit, (address(pilot), id, deadline, nonce, abi.encodePacked(r, sig, v)));
    }

    /// @dev An ordinary Uniswap position, without any rule.
    function _plain(address who, PoolKey memory k, int24 lo, int24 hi, uint256 liq) internal returns (uint256 id) {
        id = positionManager.nextTokenId();
        bytes[] memory m = new bytes[](1);
        m[0] = _mintCall(k, lo, hi, liq, who);
        vm.prank(who);
        IMulticall_v4(address(positionManager)).multicall{value: k.currency0.isAddressZero() ? 100 ether : 0}(m);
    }

    function _attach(address who, uint256 id, IAutopilot.Config memory c) internal {
        vm.startPrank(who);
        nft.approve(address(pilot), id);
        INotifier(address(positionManager)).subscribe(id, address(pilot), abi.encode(c));
        vm.stopPrank();
    }

    function _attachFails(address who, uint256 id, IAutopilot.Config memory c) internal {
        bytes memory data = abi.encode(c);
        vm.prank(who);
        vm.expectRevert();
        INotifier(address(positionManager)).subscribe(id, address(pilot), data);
        assertFalse(_hasRule(id));
    }

    /// @dev Second leg positions start with 1 unit of liquidity.
    function _parkNft(address who, PoolKey memory k, int24 lo, int24 hi) internal returns (uint256 id) {
        id = _plain(who, k, lo, hi, 1);
        vm.prank(who);
        nft.approve(address(pilot), id);
    }

    // ------------------------------------------------------------------ rules

    function _config(uint256 lower, uint256 upper) internal pure returns (IAutopilot.Config memory c) {
        c.lower = lower;
        c.upper = upper;
        c.slippage = 10; // ~1%
        c.maxCostCents = 100;
    }

    /// @dev When the price passes `tick`, take everything out (and swap it all into token1 or token0).
    function _exitAt(int24 tick, bool swap, bool to1) internal view returns (uint256) {
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_TICK;
        s.value = tick;
        s.actions = OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES | (swap ? OrderState.ACT_SWAP : 0);
        s.removeBps = 10_000;
        s.swapToToken1 = swap && to1;
        return book.encode(s);
    }

    /// @dev When the price passes `tick`, move to the other leg (swapping into token1 or token0 first if asked).
    function _moveAt(int24 tick, bool idle, bool swap, bool to1) internal view returns (uint256) {
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_TICK;
        s.value = tick;
        s.actions = OrderState.ACT_MOVE | (swap ? OrderState.ACT_SWAP : 0)
            | (idle ? 0 : OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES);
        s.removeBps = idle ? 0 : 10_000;
        s.swapToToken1 = swap && to1;
        s.repeat = true;
        return book.encode(s);
    }

    /// @dev Every `mins` minutes, put the fees back into the position.
    function _compound(int24 mins) internal view returns (uint256) {
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_TIME;
        s.value = mins;
        s.actions = OrderState.ACT_KEEP_FEES | OrderState.ACT_ADD;
        s.repeat = true;
        return book.encode(s);
    }

    /// @dev When the price leaves the range, open a new one around it.
    function _followPrice(uint24 spacings) internal view returns (uint256) {
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_EDGE;
        s.actions = OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES | OrderState.ACT_ADD;
        s.removeBps = 10_000;
        s.addMode = OrderState.ADD_CENTERED;
        s.repeat = true;
        s.shape = spacings | (spacings << 11);
        return book.encode(s);
    }

    // ------------------------------------------------------------------ market

    /// @dev The market moves: the pool trades to `tick` and Chainlink follows; a few minutes pass.
    function _go(PoolKey memory k, int24 tick) internal {
        _push(k, tick);
        _market(k);
        _wait(5 minutes);
    }

    /// @dev Trade the pool to `tick`; Chainlink stays.
    function _push(PoolKey memory k, int24 tick) internal {
        (uint160 p,,,) = poolManager.getSlot0(k.toId());
        uint160 to = TickMath.getSqrtPriceAtTick(tick);
        if (to == p) return;
        if (address(pusher).code.length == 0) pusher = new Pusher(poolManager);
        vm.deal(address(pusher), 1_000_000 ether);
        _give(k.currency0, address(pusher));
        _give(k.currency1, address(pusher));
        pusher.push(k, to);
    }

    Pusher pusher;

    function _give(Currency c, address to) internal {
        if (!c.isAddressZero()) MockERC20(Currency.unwrap(c)).mint(to, 1_000_000e18);
    }

    /// @dev Set token0's Chainlink price to the pool's price (token1 stays where it is).
    function _market(PoolKey memory k) internal {
        (uint160 p,,,) = poolManager.getSlot0(k.toId());
        (, int256 quote,,,) = feedOf[k.currency1].latestRoundData();
        feedOf[k.currency0].setAnswer(int256(FullMath.mulDiv(uint256(p) * uint256(quote), p, 1 << 192)));
    }

    function _wait(uint256 secs) internal {
        vm.warp(vm.getBlockTimestamp() + secs);
    }

    function _liq(uint256 id) internal view returns (uint128) {
        return positionManager.getPositionLiquidity(id);
    }

    function _hasRule(uint256 id) internal view returns (bool) {
        return pilot.ruleOf(id).owner != address(0);
    }

    /// @dev Between runs the Autopilot holds only protocol fees and payouts it could not deliver.
    function _holdsNothing() internal view {
        Currency[4] memory cs = [ETH, c0, c1, c2];
        for (uint256 i; i < 4; ++i) {
            uint256 due = pilot.earned(cs[i]) + pilot.owed(alice, cs[i]) + pilot.owed(bob, cs[i]);
            assertEq(cs[i].balanceOf(address(pilot)), due, "the Autopilot holds something of a user's");
            assertEq(cs[i].balanceOf(address(positionManager)), 0, "left in Uniswap's PositionManager");
        }
    }
}
