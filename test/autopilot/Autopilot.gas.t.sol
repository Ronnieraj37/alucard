// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {StdStorage, stdStorage} from "forge-std/StdStorage.sol";
import "../shared/AutopilotFixture.sol";

/// @notice What each kind of run really costs, against what Autopilot pays for it. Each call is its own transaction.
/// forge-config: default.isolate = true
contract AutopilotGas is AutopilotFixture {
    using stdStorage for StdStorage;
    using CurrencyLibrary for Currency;

    uint256 constant L = 100_000e18;

    function _show(string memory what, uint256 paid, uint256 n) internal {
        uint256 used = vm.lastCallGas().gasTotalUsed / n;
        emit log_named_uint(what, used);
        assertLe(used, paid, what);
        assertGe(used * 10, paid * 4, string.concat(what, ": paid far more than it costs"));
    }

    /// @dev How many storage slots the recorded calls left written that were empty before
    function _newSlots() internal returns (uint256 n) {
        Vm.AccountAccess[] memory calls = vm.stopAndReturnStateDiff();
        bytes32[] memory keys = new bytes32[](2_000);
        bytes32[] memory last = new bytes32[](2_000);
        uint256 size;
        for (uint256 i; i < calls.length; ++i) {
            for (uint256 j; j < calls[i].storageAccesses.length; ++j) {
                Vm.StorageAccess memory a = calls[i].storageAccesses[j];
                if (!a.isWrite || a.reverted) continue;
                bytes32 key = keccak256(abi.encode(a.account, a.slot));
                uint256 at;
                while (at < size && keys[at] != key) ++at;
                if (at == size) {
                    if (a.previousValue != 0) last[at] = bytes32(uint256(1 << 255)); // not empty before: never counts
                    keys[size++] = key;
                }
                if (last[at] != bytes32(uint256(1 << 255))) last[at] = a.newValue;
            }
        }
        for (uint256 i; i < size; ++i) {
            if (last[i] != 0 && last[i] != bytes32(uint256(1 << 255))) ++n;
        }
    }

    /// @dev Run one side and compare the slots it leaves with those Prices pays for.
    function _checkSlots(string memory what, uint256 id, bool upper, IPrices.Run kind) internal {
        vm.startStateDiffRecording();
        pilot.run(id, upper, runner);
        uint256 n = _newSlots();
        emit log_named_uint(what, n);
        uint256 paid = (prices.runGas(kind, false, 1) - _at(0, kind)) / 1e6;
        assertLe(n, paid, what);
    }

    /// @dev What a run is paid where a new slot costs `extra` more gas than 22,100.
    function _at(uint256 extra, IPrices.Run kind) internal returns (uint256 gas) {
        bytes32 slot = bytes32(stdstore.target(address(prices)).sig("storageGas()").find());
        bytes32 now_ = vm.load(address(prices), slot);
        vm.store(address(prices), slot, bytes32(extra));
        gas = prices.runGas(kind, false, 1);
        vm.store(address(prices), slot, now_);
    }

    /// Where new storage is dear (Ethereum's Glamsterdam), runners are paid for the slots a run leaves behind: never
    /// for fewer, and exactly for the dearest run of each kind.
    function test_newSlotsOfEachRun() public {
        stdstore.target(address(prices)).sig("storageGas()").checked_write(uint256(1e6));
        vm.startPrank(alice);
        nft.setApprovalForAll(address(pilot), true);
        vm.stopPrank();

        _go(home, 0);
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        _go(home, -400);
        _checkSlots("exit", id, false, IPrices.Run.Exit);

        _go(home, 0);
        id = _open(alice, home, -240, 240, L, _config(_followPrice(4), _followPrice(4)));
        _go(home, -300);
        _checkSlots("follow", id, false, IPrices.Run.Follow);

        _go(home, 0);
        uint256 park = _parkNft(alice, other, -50, 50);
        IAutopilot.Config memory c = _config(_moveAt(-300, false, true, true), 0);
        c.legs = 2;
        c.parkId = park;
        c.awayUpper = _moveAt(20, false, true, false);
        id = _open(alice, home, -240, 240, L / 10, c);
        _go(home, -400);
        _checkSlots("move to another pool", id, false, IPrices.Run.Move);
        _go(other, 30);
        _go(home, 0);
        _checkSlots("move back", id, true, IPrices.Run.Move);

        vm.prank(alice);
        poolManager.setOperator(address(pilot), true); // where its tokens wait
        c = _config(_moveAt(-300, false, true, true), 0);
        c.legs = 1;
        c.awayUpper = _moveAt(-60, true, false, false);
        id = _open(alice, home, -240, 240, L / 10, c);
        _go(home, -400);
        _checkSlots("wait in tokens", id, false, IPrices.Run.Move);
        _go(home, 30);
        _checkSlots("come back from waiting", id, true, IPrices.Run.Move);

        _go(home, 0);
        id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        _go(home, -400);
        _checkSlots("exit and sell", id, false, IPrices.Run.ExitAndSell);

        _go(home, 0);
        id = _open(alice, home, -240, 240, L, _config(0, _compound(60)));
        for (uint256 i; i < 10; ++i) {
            _push(home, 200);
            _push(home, -200);
        }
        _push(home, 0);
        _wait(2 hours);
        _checkSlots("reinvest", id, true, IPrices.Run.Reinvest);
    }

    function test_whatRunsCost() public {
        // someone has been paid before: first payments to a fresh address cost more
        _go(home, 0);
        uint256 id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        _go(home, -400);
        pilot.run(id, false, runner);
        _go(home, 0);

        id = _open(alice, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        _go(home, -400);
        pilot.run(id, false, runner);
        _show("exit", 480_000, 1);

        _go(home, 0);
        id = _open(alice, home, -240, 240, L, _config(_exitAt(-100, true, true), 0));
        _go(home, -110);
        pilot.run(id, false, runner);
        _show("exit and sell", 620_000, 1);

        _go(home, 0);
        id = _open(alice, home, -240, 240, L, _config(0, _compound(60)));
        for (uint256 i; i < 10; ++i) {
            _push(home, 200);
            _push(home, -200);
        }
        _push(home, 0);
        _wait(2 hours);
        pilot.run(id, true, runner);
        _show("compound", 750_000, 1);

        vm.prank(alice);
        nft.setApprovalForAll(address(pilot), true);
        id = _open(alice, home, -240, 240, L, _config(_followPrice(4), _followPrice(4)));
        _go(home, -300);
        pilot.run(id, false, runner);
        _show("follow the price", 1_250_000, 1);
    }

    function test_whatMovesCost() public {
        uint256 park = _parkNft(alice, other, -50, 50);
        IAutopilot.Config memory c = _config(_moveAt(-300, false, true, true), 0);
        c.legs = 2;
        c.parkId = park;
        c.awayUpper = _moveAt(20, false, true, false);
        uint256 id = _open(alice, home, -240, 240, L / 10, c);
        _go(home, -400);
        pilot.run(id, false, runner);
        _show("move to another pool", 1_250_000, 1);
        _go(other, 30);
        _go(home, 0);
        pilot.run(id, true, runner);
        _show("move back", 1_250_000, 1);
    }

    function test_whatAGroupCosts() public {
        uint256[3] memory ns = [uint256(5), 20, 50];
        for (uint256 j; j < 3; ++j) {
            uint256[] memory ids = new uint256[](ns[j]);
            for (uint256 i; i < ns[j]; ++i) {
                ids[i] =
                    _open(i % 2 == 0 ? alice : bob, home, -240, 240, 2_000e18, _config(_exitAt(-300, true, true), 0));
            }
            _go(home, -400);
            pilot.runTogether(ids, false, runner);
            _show(string.concat("each of ", vm.toString(ns[j]), " exits in a group"), 250_000 + 350_000 / ns[j], ns[j]);
            assertEq(pilot.count(), 0);
            _go(home, 0);
        }
    }

    function test_whatTheUserPays() public {
        _open(alice, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        emit log_named_uint("new position + approval + rule", vm.lastCallGas().gasTotalUsed);
        _plain(alice, home, -240, 240, L);
        emit log_named_uint("new position alone", vm.lastCallGas().gasTotalUsed);
        for (uint256 i; i < 99; ++i) {
            _open(bob, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        }
        scanner.scan(pilot, 0, 100);
        emit log_named_uint("scanning 100 rules (a free read)", vm.lastCallGas().gasTotalUsed);
    }
}
