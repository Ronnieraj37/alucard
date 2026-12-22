// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "../../shared/AutopilotFixture.sol";
import {Vm} from "forge-std/Vm.sol";
import {PriceMath} from "../../../src/libraries/PriceMath.sol";

/// @notice Drives a whole Autopilot world for the invariant tests: owners open positions with rules and without (in a
/// token pool and an ETH pool), the market moves, someone pushes the pool, keepers run what is due (alone and in
/// groups), and owners poke, unsubscribe, transfer, take approvals away and cash out what rules wait in, whether a
/// rule's money is at home or away. It deploys its own world (see `AutopilotFixture`) and keeps ghost variables the
/// invariants read.
///
/// Every action catches its own failures: the fuzzer may call anything at any time. What must never happen is written
/// to `broken` instead of reverting, so the invariant that reads it fails with the reason.
contract AutopilotHandler is AutopilotFixture {
    using PoolIdLibrary for PoolKey;
    using CurrencyLibrary for Currency;

    address carol = makeAddr("carol");
    address[3] runners = [makeAddr("runner1"), makeAddr("runner2"), makeAddr("runner3")];

    /// @notice The first thing that went wrong ("" = nothing)
    string public broken;

    /// @notice Positions without a rule, and the liquidity each was opened with
    uint256[] public plains;
    mapping(uint256 id => uint256) public plainLiquidity;
    mapping(uint256 id => address) public plainOwner;

    /// @notice Runs that went through, and what keepers were paid in all (USD, 8 decimals, at the time of each run)
    uint256 public runs;
    uint256 public runnerPaidUsd;
    /// @notice The largest maxCostCents of any rule opened
    uint256 public constant MAX_COST_CENTS = 100;

    mapping(bytes32 action => uint256) public calls;

    /// @notice The first run an owner lost more in: what they lost, what the run allowed (USD, 8 decimals), its id
    uint256 public lostUsd;
    uint256 public allowedUsd;
    uint256 public lastId;
    /// @notice The error of the first run that failed for another reason
    bytes4 public oddError;
    uint256 lastRun;

    /// @notice Owners that took their balances in the PoolManager out (cashOut): their waiting rules may hold less

    /// @notice Each owner's value (wallet, PoolManager balances, payouts held, positions) may fall in a run by no more
    /// than the protocol's fee, the gas paid and the swap's slippage on what the run moved
    uint256 public constant SLIPPAGE_BPS = 350; // the rules' slippage (30 = ~3%) and the pool's fee

    constructor() {
        setUp();
        book.registerPool(home);
        book.registerPool(other);
        book.registerPool(eth);
        address[2] memory who = [alice, bob];
        for (uint256 i; i < 2; ++i) {
            vm.startPrank(who[i]);
            nft.setApprovalForAll(address(pilot), true);
            poolManager.setOperator(address(pilot), true);
            vm.stopPrank();
        }
    }

    /// @notice Every sequence starts with each rule of the templates for both owners, and a plain position each.
    function populate() external {
        require(opened == 0);
        for (uint256 kind; kind < 8; ++kind) {
            this.open(0, kind, 10_000e18, kind);
            this.open(1, kind, 20_000e18, kind + 3);
        }
        for (uint256 kind; kind < 3; ++kind) {
            this.openEth(kind, 1_000e18);
        }
        opened = pilot.count();
        require(opened == 17, "a rule of the starting world was refused");
    }

    /// @notice How many rules the world started with
    uint256 public opened;

    function owners() external view returns (address[3] memory) {
        return [alice, bob, carol];
    }

    function keepers() external view returns (address[3] memory) {
        return runners;
    }

    function plainCount() external view returns (uint256) {
        return plains.length;
    }

    // ------------------------------------------------------------------ owners

    /// @notice An owner opens a position with one of the rules an app can build, or an ordinary one.
    function open(uint256 actorSeed, uint256 kind, uint256 liqSeed, uint256 widthSeed) external {
        calls["open"]++;
        address who = actorSeed % 2 == 0 ? alice : bob;
        uint256 liq = bound(liqSeed, 5_000e18, 40_000e18);
        int24 half = int24(int256(bound(widthSeed, 2, 8))) * 60;
        kind %= 8;
        if (kind == 7) {
            uint256 id = _plain(who, home, -half, half, liq);
            plains.push(id);
            plainLiquidity[id] = liq;
            plainOwner[id] = who;
            return;
        }
        IAutopilot.Config memory c = _rule(who, kind);
        // a rule the fuzzer composed here may still be refused (a position too small at today's price, a second leg in
        // use): refusals are fine, they leave nothing behind
        try this.openAs(who, liq, half, c) {} catch {}
    }

    /// @notice An owner opens a position in the ETH pool (about $2,000 an ETH) with an exit that sells the ETH, a
    /// follow, or an exit with compounding.
    function openEth(uint256 kind, uint256 liqSeed) external {
        calls["openEth"]++;
        address who = alice; // the fixture signs the ETH pool's permit with alice's key
        uint256 liq = bound(liqSeed, 500e18, 2_000e18);
        kind %= 3;
        IAutopilot.Config memory c;
        if (kind == 0) c = _config(_exitAt(75_500, true, true), _exitAt(76_600, false, false));
        if (kind == 1) c = _config(_followPrice(4), _followPrice(4));
        if (kind == 2) c = _config(_exitAt(75_400, false, false), _compound(60));
        c.slippage = 30;
        c.maxCostCents = uint24(MAX_COST_CENTS);
        try this.openEthAs(who, liq, c) {} catch {}
    }

    function openEthAs(address who, uint256 liq, IAutopilot.Config memory c) external {
        require(msg.sender == address(this));
        _open(who, eth, 75_600, 76_440, liq, c);
    }

    /// @notice An owner takes their own balances in the PoolManager out, all but what live rules wait with.
    function cashOut(uint256 actorSeed) external {
        calls["cashOut"]++;
        address who = actorSeed % 2 == 0 ? alice : bob;
        uint256[] memory cs = new uint256[](3);
        (cs[0], cs[1], cs[2]) =
        (uint160(Currency.unwrap(c0)), uint160(Currency.unwrap(c1)), uint160(Currency.unwrap(c2)));
        vm.prank(who);
        try pilot.cashOut(cs, who) {
            // only what the owner's live rules wait with stays
            uint256[3] memory waits;
            uint256[] memory ids = pilot.ids(0, pilot.count());
            for (uint256 i; i < ids.length; ++i) {
                if (pilot.ruleOf(ids[i]).owner != who) continue;
                IAutopilot.Plan memory plan = pilot.planOf(ids[i]);
                (waits[0], waits[1]) = (waits[0] + plan.held0, waits[1] + plan.held1); // all in the c0 / c1 pool
            }
            for (uint256 i; i < 3; ++i) {
                if (poolManager.balanceOf(who, cs[i]) != waits[i]) _break("cashOut paid too much or too little");
            }
        } catch (bytes memory why) {
            if (bytes4(why) != Steps.NothingToMove.selector) _break("cashOut failed for another reason");
        }
    }

    /// @dev External so `open` can catch a refusal: mints, approves and subscribes as `who`, in one multicall.
    function openAs(address who, uint256 liq, int24 half, IAutopilot.Config memory c) external {
        require(msg.sender == address(this));
        _open(who, home, -half, half, liq, c);
    }

    /// @notice The owner of a rule ends it at Uniswap.
    function unsubscribe(uint256 seed) external {
        calls["unsubscribe"]++;
        (bool ok, uint256 id, address owner) = _someRule(seed);
        if (!ok) return;
        vm.prank(owner);
        INotifier(address(positionManager)).unsubscribe(id);
        if (_hasRule(id)) _break("a rule survived unsubscribe");
    }

    /// @notice The owner of a rule gives the position away: the rule must end with it.
    function transfer(uint256 seed) external {
        calls["transfer"]++;
        (bool ok, uint256 id, address owner) = _someRule(seed);
        if (!ok) return;
        vm.prank(owner);
        nft.transferFrom(owner, carol, id);
        if (_hasRule(id)) _break("a rule survived a transfer");
    }

    /// @notice The owner takes the approvals away: none of their rules may run until they approve again.
    function revoke(uint256 seed) external {
        calls["revoke"]++;
        (bool ok, uint256 id, address owner) = _someRule(seed);
        if (!ok) return;
        vm.startPrank(owner);
        nft.setApprovalForAll(address(pilot), false);
        nft.approve(address(0), id);
        vm.stopPrank();
        if (pilot.whyNot(id, false) == 0 || pilot.whyNot(id, true) == 0) _break("a rule can run without its approval");
        vm.prank(owner);
        nft.setApprovalForAll(address(pilot), true);
    }

    // ------------------------------------------------------------------ the market

    /// @notice The market moves: the pool and Chainlink go to a new price.
    function move(uint256 tickSeed, uint256 waitSeed) external {
        calls["move"]++;
        int24 tick = int24(int256(bound(tickSeed, 0, 1200))) - 600;
        _go(home, tick);
        _wait(bound(waitSeed, 0, 3 hours));
    }

    /// @notice Someone pushes the pool away from Chainlink (up to 2% either way), as a sandwich would.
    function push(uint256 seed) external {
        calls["push"]++;
        (, int24 link) = prices.pairTick(Currency.unwrap(c0), Currency.unwrap(c1));
        _push(home, link + int24(int256(bound(seed, 0, 400))) - 200);
    }

    /// @notice ETH's market moves (the ETH pool and Chainlink), between about $1,800 and $2,200.
    function moveEth(uint256 tickSeed, uint256 waitSeed) external {
        calls["moveEth"]++;
        _go(eth, int24(int256(bound(tickSeed, 0, 2000))) + 75_000);
        _wait(bound(waitSeed, 0, 3 hours));
    }

    /// @notice The push is traded back to Chainlink's price.
    function pushBack() external {
        calls["pushBack"]++;
        (, int24 link) = prices.pairTick(Currency.unwrap(c0), Currency.unwrap(c1));
        _push(home, link);
    }

    function wait(uint256 secs) external {
        calls["wait"]++;
        _wait(bound(secs, 1 minutes, 1 days));
    }

    // ------------------------------------------------------------------ keepers

    /// @notice A keeper runs everything due, as the bot does: it checks `whyNot` right before each run.
    function runDue(uint256 runnerSeed) external {
        calls["runDue"]++;
        address payTo = runners[runnerSeed % 3];
        IScanner.Due[] memory due = scanner.scan(pilot, 0, 200);
        for (uint256 i; i < due.length; ++i) {
            for (uint256 s; s < 2; ++s) {
                bool upper = s == 1;
                if (pilot.whyNot(due[i].id, upper) != 0) continue;
                _run(due[i].id, upper, payTo);
            }
        }
    }

    /// @notice A keeper runs every due lower side that only exits, together.
    function runGroup(uint256 runnerSeed) external {
        calls["runGroup"]++;
        address payTo = runners[runnerSeed % 3];
        uint256[] memory all = pilot.ids(0, 200);
        uint256[] memory group = new uint256[](all.length);
        uint256 n;
        for (uint256 i; i < all.length; ++i) {
            if (pilot.whyNot(all[i], false) != 0) continue;
            OrderState.Side memory side = book.decode(pilot.ruleOf(all[i]).lower);
            bool exitsOnly = side.actions & OrderState.ACT_REMOVE != 0
                && side.actions & (OrderState.ACT_ADD | OrderState.ACT_MOVE) == 0;
            if (exitsOnly && pilot.ruleOf(all[i]).pool == book.poolIndexOf(home.toId())) group[n++] = all[i];
        }
        if (n == 0) return;
        assembly ("memory-safe") {
            mstore(group, n)
        }
        lastRun = type(uint256).max; // a group
        uint256 before = _paid(payTo);
        uint256[3] memory had = _values();
        vm.recordLogs();
        try pilot.runTogether(group, false, payTo) {
            runs += n;
            runnerPaidUsd += _paid(payTo) - before;
            _checkValues(had);
        } catch (bytes memory why) {
            _allowed(why, true);
        }
    }

    /// @notice Anyone pokes a side.
    function poke(uint256 seed, bool upper) external {
        calls["poke"]++;
        (bool ok, uint256 id,) = _someRule(seed);
        if (!ok) return;
        try pilot.poke(id, upper) {}
        catch (bytes memory why) {
            if (bytes4(why) != IAutopilot.NothingToPoke.selector) _break("poke failed for another reason");
        }
    }

    /// @notice Anyone sends the protocol's fees to the treasury.
    function collect(uint256 seed) external {
        calls["collect"]++;
        Currency[4] memory cs = [c0, c1, c2, ETH];
        pilot.collect(cs[seed % 4]);
    }

    // ------------------------------------------------------------------ internals

    function _run(uint256 id, bool upper, address payTo) internal {
        lastRun = id;
        IAutopilot.Rule memory rule = pilot.ruleOf(id);
        uint8 actions = book.decode(upper ? rule.upper : rule.lower).actions;
        uint256 before = _paid(payTo);
        uint256[3] memory had = _values();
        vm.recordLogs();
        try pilot.run(id, upper, payTo) {
            runs++;
            runnerPaidUsd += _paid(payTo) - before;
            _checkValues(had);
        } catch (bytes memory why) {
            // a side that only moves fees can find none yet
            bool onlyFees = actions & (OrderState.ACT_REMOVE | OrderState.ACT_MOVE) == 0;
            if (onlyFees && bytes4(why) == Steps.NothingToMove.selector) return;
            _allowed(why, false);
        }
    }

    /// @dev After a run: no owner lost more than the runs' fees, gas and slippage on what they moved. Money taken from
    /// one owner for another, or for anyone else, shows here.
    function _checkValues(uint256[3] memory had) internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256[3] memory allowed;
        address[3] memory who = [alice, bob, carol];
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(pilot) || logs[i].topics[0] != IAutopilot.Ran.selector) continue;
            address owner = address(uint160(uint256(logs[i].topics[2])));
            (,,, uint256 value, uint256 fee, uint256 cost,) =
                abi.decode(logs[i].data, (bool, uint8, address, uint256, uint256, uint256, uint256));
            for (uint256 j; j < 3; ++j) {
                if (who[j] == owner) allowed[j] += fee + cost + value * SLIPPAGE_BPS / 10_000;
            }
        }
        uint256[3] memory has = _values();
        for (uint256 j; j < 3; ++j) {
            // $1 of rounding
            if (has[j] + allowed[j] + 1e8 < had[j]) {
                if (bytes(broken).length == 0) (lostUsd, allowedUsd, lastId) = (had[j] - has[j], allowed[j], lastRun);
                _break("an owner lost more than a run may cost");
            }
        }
    }

    /// @dev What alice, bob and carol have, in USD (8 decimals): tokens, ETH, balances in the PoolManager, payouts held
    /// for them, and their positions, all at Chainlink's prices.
    function _values() internal view returns (uint256[3] memory v) {
        address[3] memory who = [alice, bob, carol];
        Currency[4] memory cs = [ETH, c0, c1, c2];
        for (uint256 j; j < 3; ++j) {
            for (uint256 i; i < 4; ++i) {
                uint256 amount =
                    cs[i].balanceOf(who[j]) + poolManager.balanceOf(who[j], cs[i].toId()) + pilot.owed(who[j], cs[i]);
                (, uint256 x) = prices.usd(Currency.unwrap(cs[i]), amount);
                v[j] += x;
            }
        }
        uint256 next = positionManager.nextTokenId();
        for (uint256 id = 1; id < next; ++id) {
            address owner;
            try nft.ownerOf(id) returns (address o) {
                owner = o;
            } catch {
                continue;
            }
            uint256 j = owner == alice ? 0 : owner == bob ? 1 : owner == carol ? 2 : 3;
            if (j == 3) continue;
            uint128 liq = positionManager.getPositionLiquidity(id);
            if (liq == 0) continue;
            (PoolKey memory k, PositionInfo info) = positionManager.getPoolAndPositionInfo(id);
            // at Chainlink's price: someone else's swap moving the pool must not count as this owner's loss
            (, int24 link) = prices.pairTick(Currency.unwrap(k.currency0), Currency.unwrap(k.currency1));
            (uint256 a0, uint256 a1) = PriceMath.amountsFor(
                TickMath.getSqrtPriceAtTick(link),
                TickMath.getSqrtPriceAtTick(info.tickLower()),
                TickMath.getSqrtPriceAtTick(info.tickUpper()),
                liq
            );
            v[j] += book.valueOf(k, a0, a1);
        }
    }

    /// @dev The only reasons a run that `whyNot` cleared may still wait: the market would not let it trade within the
    /// owner's limits, or it is not worth its gas yet.
    function _allowed(bytes memory why, bool group) internal {
        bytes4 w = bytes4(why);
        if (
            w == Steps.SlippageLimit.selector || w == IAutopilot.NotWorthIt.selector
                || w == IRuleBook.PriceMoved.selector
                || (group && (w == IAutopilot.NothingRan.selector || w == IAutopilot.BadGroup.selector))
        ) return;
        if (bytes(broken).length == 0) (oddError, lastId) = (w, lastRun);
        _break("a due run failed for another reason");
    }

    /// @dev What a keeper holds, in USD (8 decimals).
    function _paid(address who) internal view returns (uint256 v) {
        Currency[4] memory cs = [c0, c1, c2, ETH];
        for (uint256 i; i < 4; ++i) {
            (, uint256 x) = prices.usd(Currency.unwrap(cs[i]), cs[i].balanceOf(who));
            v += x;
        }
    }

    function _someRule(uint256 seed) internal view returns (bool ok, uint256 id, address owner) {
        uint256 n = pilot.count();
        if (n == 0) return (false, 0, address(0));
        id = pilot.ids(seed % n, 1)[0];
        owner = pilot.ruleOf(id).owner;
        ok = true; // also when its money is away: in the second position, or waiting in tokens
    }

    /// @dev The rules of the app's templates: exits with and without a swap, take profit, compound, follow the price,
    /// a move to waiting in tokens or to a second position, and a ladder that takes 30% out every 30 ticks.
    function _rule(address who, uint256 kind) internal returns (IAutopilot.Config memory c) {
        if (kind == 0) c = _config(_exitAt(-300, true, true), _exitAt(300, false, false));
        if (kind == 1) c = _config(_exitAt(-120, false, false), _exitAt(120, true, false));
        if (kind == 2) c = _config(_exitAt(-400, true, true), _compound(60));
        if (kind == 3) c = _config(_followPrice(4), _followPrice(6));
        if (kind == 4 || kind == 5) {
            c = _config(_moveAt(-200, false, true, true), _compound(120));
            c.legs = uint8(kind == 4 ? 1 : 2);
            if (kind == 5) {
                c.parkId = _parkNft(who, other, -50, 50);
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
        c.maxCostCents = uint24(MAX_COST_CENTS);
    }

    function _break(string memory why) internal {
        if (bytes(broken).length == 0) broken = why;
    }

    // ------------------------------------------------------------------ views for the invariants

    function world()
        external
        view
        returns (Autopilot, RuleBook, Prices, IPositionManager, IPoolManager, address, Currency[4] memory)
    {
        return (pilot, book, prices, positionManager, poolManager, treasury, [ETH, c0, c1, c2]);
    }
}
