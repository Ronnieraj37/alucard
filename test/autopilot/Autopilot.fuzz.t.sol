// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "../shared/AutopilotFixture.sol";

/// @notice Random markets, rules and runners. Whatever happens: the Autopilot keeps nothing but its fee, positions stay
/// with their owners, nobody else gains, and an owner loses no more than the prices and limits they signed up for.
contract AutopilotFuzz is AutopilotFixture {
    using CurrencyLibrary for Currency;

    uint256 constant L = 10_000e18;
    uint256 park;

    function _rule(uint256 kind) internal returns (IAutopilot.Config memory c) {
        kind %= 7;
        if (kind == 0) c = _config(_exitAt(-300, true, true), _exitAt(300, false, false));
        if (kind == 1) c = _config(_exitAt(-120, false, false), _exitAt(120, true, false));
        if (kind == 2) c = _config(_exitAt(-400, true, true), _compound(60));
        if (kind == 3) c = _config(_followPrice(4), _followPrice(6));
        if (kind == 4 || kind == 5) {
            c = _config(_moveAt(-200, false, true, true), _compound(120));
            c.legs = uint8(kind == 4 ? 1 : 2);
            if (kind == 5) {
                if (park == 0) park = _parkNft(alice, other, -50, 50);
                if (pilot.parkedFor(park) != 0) return _rule(0);
                c.parkId = park;
                OrderState.Side memory s = book.decode(_moveAt(-60, false, true, false));
                s.checkPool = book.poolIndexOf(home.toId());
                c.awayUpper = book.encode(s);
            } else {
                c.awayUpper = _moveAt(-60, true, false, false);
            }
        }
        if (kind == 6) {
            OrderState.Side memory s = book.decode(_exitAt(60, false, false));
            s.removeBps = 3_000;
            s.repeat = true;
            s.shape = 30;
            c = _config(_exitAt(-500, true, true), book.encode(s));
        }
        c.slippage = 30;
    }

    using PoolIdLibrary for PoolKey;

    /// forge-config: default.fuzz.runs = 300
    function testFuzz_nothingIsLostOrStuck(uint256 seed, uint8 k1, uint8 k2, uint8 k3) public {
        book.registerPool(home);
        vm.startPrank(alice);
        nft.setApprovalForAll(address(pilot), true);
        poolManager.setOperator(address(pilot), true);
        vm.stopPrank();
        uint256 untouched = _plain(alice, home, -600, 600, L);
        uint8[3] memory ks = [k1, k2, k3];
        for (uint256 i; i < 3; ++i) {
            _open(alice, home, -240, 240, L, _rule(ks[i]));
        }

        for (uint256 i; i < 12; ++i) {
            seed = uint256(keccak256(abi.encode(seed)));
            int24 t = int24(int256(seed % 1201)) - 600;
            _go(home, t);
            _wait((seed >> 16) % 3 hours);
            // and sometimes someone pushes it, up to 1.5% either way
            if (seed >> 32 & 1 == 1) _push(home, t + int24(int256((seed >> 40) % 300)) - 150);
            _runEverything();
            _holdsNothing();
        }
        assertEq(_liq(untouched), L, "a position without a rule was touched");
        assertEq(nft.ownerOf(untouched), alice);
        uint256[] memory ids = pilot.ids(0, 100);
        for (uint256 i; i < ids.length; ++i) {
            assertEq(nft.ownerOf(ids[i]), alice);
        }
    }

    uint256 ranInAll;

    /// @dev Run what is due, and check after each run that it cost its owner no more than it may: a rule holds about
    /// $240 to $260 here, its slippage is 3%, swaps pay 0.3%, we take 0.05% and gas is free in this test.
    function _runEverything() internal {
        IScanner.Due[] memory due = scanner.scan(pilot, 0, 100);
        for (uint256 i; i < due.length; ++i) {
            if (!due[i].runLower && !due[i].runUpper) continue;
            bool upper = due[i].runUpper && !due[i].runLower;
            // an earlier run's own sale can move the pool: still due now? (a keeper checks right before it sends)
            if (pilot.whyNot(due[i].id, upper) != 0) continue;
            uint256 before = _wealth();
            if (_try(due[i].id, upper) == 0) continue;
            ranInAll++;
            uint256 lost = before > _wealth() ? before - _wealth() : 0;
            assertLe(lost, 10e8, "a run cost its owner over 4%");
        }
    }

    /// @dev Everything alice has, in USD (8 decimals): wallet, balances in the PoolManager, and every position she owns
    /// (fees not counted, so collecting them only looks like a gain).
    function _wealth() internal view returns (uint256 v) {
        Currency[3] memory cs = [c0, c1, c2];
        for (uint256 i; i < 3; ++i) {
            (, uint256 x) =
                prices.usd(Currency.unwrap(cs[i]), cs[i].balanceOf(alice) + poolManager.balanceOf(alice, cs[i].toId()));
            v += x;
        }
        for (uint256 id = 4; id < positionManager.nextTokenId(); ++id) {
            try nft.ownerOf(id) returns (address who) {
                if (who != alice || _liq(id) == 0) continue;
                (PoolKey memory k, PositionInfo info) = positionManager.getPoolAndPositionInfo(id);
                v += book.worth(k, info.tickLower(), info.tickUpper(), _liq(id));
            } catch {}
        }
    }

    function _try(uint256 id, bool upper) internal returns (uint256) {
        IAutopilot.Rule memory rule = pilot.ruleOf(id);
        uint8 actions = book.decode(upper ? rule.upper : rule.lower).actions;
        try pilot.run(id, upper, runner) {
            return 1;
        } catch (bytes memory why) {
            bytes4 w = bytes4(why);
            // the only reasons a due rule may wait for
            assertTrue(
                w == Steps.SlippageLimit.selector || w == IAutopilot.NotWorthIt.selector
                    || w == IRuleBook.PriceMoved.selector
                    // a side that only moves fees can find none yet
                    || (w == Steps.NothingToMove.selector
                        && actions & (OrderState.ACT_REMOVE | OrderState.ACT_MOVE) == 0),
                "failed for another reason"
            );
            return 0;
        }
    }
}
