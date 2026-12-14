// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console} from "forge-std/console.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";

import {AutopilotFixture} from "../shared/AutopilotFixture.sol";
import {Pusher} from "../shared/Pusher.sol";
import {MockAggregator} from "../../src/testnet/MockAggregator.sol";
import {IAutopilot} from "../../src/interfaces/IAutopilot.sol";
import {Prices} from "../../src/Prices.sol";
import {RuleBook} from "../../src/RuleBook.sol";
import {Autopilot} from "../../src/Autopilot.sol";

/// @notice The contract, the app's editor and the backtest agree on every rule.
///
/// 1. Acceptance: frontend/scripts/parity.ts builds every rule the editor's cards can make, plus thousands of changed
///    ones. The editor's own code decides which of them it can build; RuleBook must accept exactly those.
/// 2. Behaviour: for a sample of those rules on four price paths, the backtest engine (frontend/api/_engine.py) says at
///    which swaps each one runs and what the owner ends with. Here the same positions are opened on Uniswap, the same
///    prices replayed and the rules run by a keeper that looks after every swap: the runs and the money must be the same.
///
/// Needs frontend/node_modules (npm install) and frontend/.venv (npm run setup:api); runs them through ffi.
contract ParityTest is AutopilotFixture {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    MockAggregator link0; // token0's Chainlink price follows the pool in the replay, as arbitrage would keep it
    MockAggregator link1;

    function setUp() public override {
        super.setUp();
        vm.txGasPrice(0); // gas is paid in both, but its price is not what is compared here
        // 18-decimal feeds, so Chainlink can sit in the middle of any tick of the path
        link0 = new MockAggregator(18, 1e18);
        link1 = new MockAggregator(18, 1e18);
        prices = new Prices(address(this), address(0), address(0));
        prices.list(address(0), address(feedEth), 1 days, false);
        prices.list(Currency.unwrap(c0), address(link0), 1 days, false);
        prices.list(Currency.unwrap(c1), address(link1), 1 days, false);
        prices.list(Currency.unwrap(c2), address(feedOf[c2]), 1 days, false);
        book = new RuleBook(poolManager, prices);
        pilot = new Autopilot(positionManager, book, treasury, 0); // any size: these positions are tiny next to the pool
        // the pools scripts/parity.ts assumes
        require(book.registerPool(home) == 1);
        require(book.registerPool(_pool(c0, c1, 500, 10, Constants.SQRT_PRICE_1_1, 1e18)) == 2);
        require(book.registerPool(_pool(c0, c1, 100, 1, Constants.SQRT_PRICE_1_1, 1e18)) == 3);
        require(book.registerPool(other) == 4);
        vm.startPrank(alice);
        nft.setApprovalForAll(address(pilot), true);
        poolManager.setOperator(address(pilot), true);
        vm.stopPrank();
        pusher = new Pusher(poolManager);
    }

    function _ffi(string memory args) internal returns (bytes memory) {
        string[] memory cmd = new string[](3);
        (cmd[0], cmd[1]) = ("bash", "-c");
        cmd[2] = string.concat("cd frontend && npx tsx scripts/parity.ts ", args, " 2>/dev/null");
        return vm.ffi(cmd);
    }

    /// Solidity never frees memory; thousands of cases in one test would run out. Callers put the free-memory pointer
    /// back after a case, once nothing allocated in between is needed any more.
    function _fmp() internal pure returns (uint256 p) {
        assembly ("memory-safe") {
            p := mload(0x40)
        }
    }

    function _setFmp(uint256 p) internal pure {
        assembly ("memory-safe") {
            mstore(0x40, p)
        }
    }

    // ------------------------------------------------------------------ 1. acceptance

    struct Cases {
        uint8[] legs;
        uint24[] park;
        uint256[] lower;
        uint256[] upper;
        uint256[] awayLower;
        uint256[] awayUpper;
        bool[] ok;
    }

    function _cases(bytes memory d) internal pure returns (Cases memory c) {
        (c.legs, c.park, c.lower, c.upper, c.awayLower, c.awayUpper, c.ok) =
            abi.decode(d, (uint8[], uint24[], uint256[], uint256[], uint256[], uint256[], bool[]));
    }

    function test_contractAcceptsExactlyWhatTheEditorBuilds() public {
        vm.pauseGasMetering();
        uint256 total = abi.decode(_ffi("count"), (uint256));
        uint256 accepted;
        uint256 wrongAccept;
        uint256 wrongReject;
        uint256 chunk = 5000;
        for (uint256 from; from < total; from += chunk) {
            uint256 mem = _fmp();
            Cases memory c = _cases(_ffi(string.concat("cases ", vm.toString(from), " ", vm.toString(chunk))));
            for (uint256 i; i < c.ok.length; ++i) {
                uint256 caseMem = _fmp();
                bool yes = _accepts(c, i);
                if (yes) accepted++;
                if (yes && !c.ok[i] && ++wrongAccept <= 10) {
                    console.log("ACCEPTED but the editor cannot build it: npx tsx scripts/parity.ts show", from + i);
                }
                if (!yes && c.ok[i] && ++wrongReject <= 10) {
                    console.log("REFUSED but the editor builds it: npx tsx scripts/parity.ts show", from + i);
                }
                _setFmp(caseMem);
            }
            _setFmp(mem);
        }
        console.log("rules", total);
        console.log("  accepted", accepted, "refused", total - accepted);
        console.log("  accepted though the editor cannot build them", wrongAccept);
        console.log("  refused though the editor builds them", wrongReject);
        assertEq(wrongAccept, 0, "the contract accepts rules the editor cannot build");
        assertEq(wrongReject, 0, "the contract refuses rules the editor builds");
        assertGt(accepted, 10_000, "too few valid rules: generator broken?");
    }

    function _accepts(Cases memory c, uint256 i) internal view returns (bool) {
        uint24 away = c.legs[i] == 2 ? c.park[i] : 1;
        try book.checkRule(1, away, c.legs[i], [c.lower[i], c.upper[i], c.awayLower[i], c.awayUpper[i]]) {
            return true;
        } catch {
            return false;
        }
    }

    // ------------------------------------------------------------------ 2. behaviour and money

    struct Batch {
        uint32[][] ts;
        int24[][] ticks;
        uint8[] legs;
        uint256[] lower;
        uint256[] upper;
        uint256[] awayLower;
        uint256[] awayUpper;
        uint256[] path;
        uint256[] swaps;
        uint256[][] events; // swap index << 1 | (upper side)
        uint256[] ratio; // engine: what the owner ends with / the deposit just held, x1e18
    }

    struct Money {
        uint256 compared;
        uint256 within1;
        uint256 within10;
        uint256 worst;
        uint256 worstCase;
        uint256 sum;
    }

    function _batch(bytes memory d) internal pure returns (Batch memory b) {
        (b.ts, b.ticks, b.legs, b.lower, b.upper, b.awayLower, b.awayUpper, b.path, b.swaps, b.events, b.ratio) =
            abi.decode(
                d,
                (
                    uint32[][],
                    int24[][],
                    uint8[],
                    uint256[],
                    uint256[],
                    uint256[],
                    uint256[],
                    uint256[],
                    uint256[],
                    uint256[][],
                    uint256[]
                )
            );
    }

    function test_rulesRunWhereTheBacktestSaysForTheSameMoney() public {
        vm.pauseGasMetering();
        uint256 total = abi.decode(_ffi("engineCount"), (uint256));
        uint256 differ;
        uint256 runs;
        Money memory m;
        uint256 chunk = 400;
        for (uint256 from; from < total; from += chunk) {
            uint256 mem = _fmp();
            Batch memory b = _batch(_ffi(string.concat("engine ", vm.toString(from), " ", vm.toString(chunk))));
            for (uint256 i; i < b.lower.length; ++i) {
                uint256 caseMem = _fmp();
                (uint256[] memory got, uint256 ratio) = _replay(b, i);
                runs += got.length;
                if (keccak256(abi.encode(got)) == keccak256(abi.encode(b.events[i]))) {
                    _tally(m, ratio, b.ratio[i], from + i);
                } else if (++differ <= 10) {
                    _logDiff(from + i, b.events[i], got);
                }
                _setFmp(caseMem);
            }
            _setFmp(mem);
        }
        console.log("rules replayed", total, "with other runs than the backtest", differ);
        console.log("  runs in total", runs);
        console.log("money compared", m.compared);
        console.log("  within 0.01% of the backtest", m.within1);
        console.log("  within 0.1% of the backtest", m.within10);
        console.log("  mean difference, millionths", m.compared == 0 ? 0 : m.sum / m.compared);
        console.log("  largest, millionths", m.worst, "case", m.worstCase);
        assertEq(differ, 0, "the backtest and the contract disagree");
        assertGt(runs, total, "too few runs: the paths do not exercise the rules");
        assertEq(m.within10, m.compared, "the backtest's money is more than 0.1% from the contract's");
    }

    function _tally(Money memory m, uint256 ours, uint256 engine, uint256 c) internal pure {
        uint256 ppm = FullMath.mulDiv(ours > engine ? ours - engine : engine - ours, 1e6, engine);
        m.compared++;
        m.sum += ppm;
        if (ppm <= 100) m.within1++;
        if (ppm <= 1000) m.within10++;
        else console.log("  MONEY: case, millionths", c, ppm);
        if (ppm > m.worst) (m.worst, m.worstCase) = (ppm, c);
    }

    /// Move the price to a point strictly inside tick `t`, as the path does, and Chainlink with it.
    function _moveTo(int24 t) internal {
        uint160 to = uint160((uint256(TickMath.getSqrtPriceAtTick(t)) + TickMath.getSqrtPriceAtTick(t + 1)) / 2);
        link0.setAnswer(int256(FullMath.mulDiv(FullMath.mulDiv(to, to, 1 << 96), 1e18, 1 << 96)));
        link1.setAnswer(1e18);
        (uint160 p,,,) = poolManager.getSlot0(home.toId());
        if (p == to) return;
        _give(c0, address(pusher));
        _give(c1, address(pusher));
        pusher.push(home, to);
        (, int24 tick,,) = poolManager.getSlot0(home.toId());
        require(tick == t, "price not at the path's tick");
    }

    function _replay(Batch memory b, uint256 i) internal returns (uint256[] memory got, uint256 ratio) {
        uint256 snap = vm.snapshotState();
        uint32[] memory ts = b.ts[b.path[i]];
        int24[] memory ticks = b.ticks[b.path[i]];
        vm.warp(ts[0]);
        link0.setAnswer(1e18);
        link1.setAnswer(1e18);
        IAutopilot.Config memory c = _config(b.lower[i], b.upper[i]);
        c.slippage = 50;
        (c.legs, c.awayLower, c.awayUpper) = (b.legs[i], b.awayLower[i], b.awayUpper[i]);
        uint256[2] memory before = [c0.balanceOf(alice), c1.balanceOf(alice)];
        uint256 first = positionManager.nextTokenId();
        // small next to the pool: its own swaps do not move the tick
        _open(alice, home, -600, 600, 1e19, c);
        uint256[2] memory paid = [before[0] - c0.balanceOf(alice), before[1] - c1.balanceOf(alice)];

        got = new uint256[](4 * b.swaps[i] + 8);
        uint256 n;
        for (uint256 k = 1; k < b.swaps[i]; ++k) {
            vm.warp(ts[k]);
            _moveTo(ticks[k]);
            n = _keep(k, got, n);
        }
        assembly ("memory-safe") {
            mstore(got, n)
        }
        _takeEverything(first);
        ratio = _ratio(
            c0.balanceOf(alice) + poolManager.balanceOf(alice, c0.toId()) + paid[0] - before[0],
            c1.balanceOf(alice) + poolManager.balanceOf(alice, c1.toId()) + paid[1] - before[1],
            paid
        );
        vm.revertToState(snap);
    }

    /// @dev A keeper that looks after every swap: run what can run, poke what can be poked, until nothing changes.
    function _keep(uint256 k, uint256[] memory got, uint256 n) internal returns (uint256) {
        for (uint256 pass; pass < 4; ++pass) {
            bool acted;
            for (uint256 s; s < 2 && pilot.count() != 0; ++s) {
                uint256 id = pilot.ids(0, 1)[0]; // a rule that follows the price lives on at its new position
                vm.prank(runner);
                try pilot.run(id, s == 1, runner) {
                    got[n++] = (k << 1) | s;
                    acted = true;
                } catch {
                    try pilot.poke(id, s == 1) {
                        acted = true;
                    } catch {}
                }
            }
            if (!acted) break;
        }
        return n;
    }

    /// @dev alice closes every position she has since `first`, on Uniswap.
    function _takeEverything(uint256 first) internal {
        for (uint256 id = first; id < positionManager.nextTokenId(); ++id) {
            if (_liq(id) == 0) continue;
            bytes[] memory p = new bytes[](2);
            p[0] = abi.encode(id, uint128(0), uint128(0), bytes(""));
            p[1] = abi.encode(c0, c1, alice);
            vm.prank(alice);
            positionManager.modifyLiquidities(
                abi.encode(abi.encodePacked(uint8(Actions.BURN_POSITION), uint8(Actions.TAKE_PAIR)), p),
                vm.getBlockTimestamp()
            );
        }
    }

    /// @dev What came back over what was paid in, both in token1 at the pool's last price.
    function _ratio(uint256 back0, uint256 back1, uint256[2] memory paid) internal view returns (uint256) {
        (uint160 sp,,,) = poolManager.getSlot0(home.toId());
        uint256 px = FullMath.mulDiv(FullMath.mulDiv(sp, sp, 1 << 96), 1e18, 1 << 96);
        uint256 held = FullMath.mulDiv(paid[0], px, 1e18) + paid[1];
        return FullMath.mulDiv(FullMath.mulDiv(back0, px, 1e18) + back1, 1e18, held);
    }

    function _logDiff(uint256 c, uint256[] memory want, uint256[] memory got) internal pure {
        console.log("DIFFERENT: npx tsx scripts/parity.ts engineJob", c);
        for (uint256 j; j < 13 && (j < want.length || j < got.length); ++j) {
            console.log(
                "    backtest / contract (swap*2 + upper)", j < want.length ? want[j] : 0, j < got.length ? got[j] : 0
            );
        }
    }
}
