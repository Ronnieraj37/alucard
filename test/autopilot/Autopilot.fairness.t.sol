// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "../shared/AutopilotFixture.sol";
import {MockConditionYes} from "../mocks/MockConditions.sol";
import {MockL1FeeOracle} from "../mocks/MockL1FeeOracle.sol";

/// @notice Everyone pays and gets what is theirs: in a group, a member gets only the output of its own sale; a runner
/// is paid for the gas an owner's own condition uses; on a layer 2 the fee for posting to Ethereum is paid once per
/// transaction, not once per member. And a rule is refused when it is set if its runs could never happen.
contract FairnessTest is AutopilotFixture {
    using CurrencyLibrary for Currency;

    uint256 constant L = 10_000e18;

    /// @dev bob only takes out (sells nothing), first in the group; alice's two exits sell. Bob gets none of the sale,
    /// not even its rounding.
    function test_group_aMemberThatSellsNothing_getsNoneOfTheSale() public {
        uint256[] memory ids = new uint256[](3);
        ids[0] = _open(bob, home, -240, 240, L, _config(_exitAt(-300, false, false), 0));
        ids[1] = _open(alice, home, -240, 240, L, _config(_exitAt(-300, true, true), 0));
        ids[2] = _open(alice, home, -240, 240, 3 * L + 7, _config(_exitAt(-300, true, true), 0));
        _go(home, -400); // all three hold only token0 now
        uint256 b1 = c1.balanceOf(bob);
        uint256 a1 = c1.balanceOf(alice);
        pilot.runTogether(ids, false, runner);
        assertEq(c1.balanceOf(bob), b1, "bob got part of a sale he was not in");
        assertGt(c1.balanceOf(alice) - a1, 0);
        _holdsNothing();
    }

    /// @dev Two equal exits, one waiting on alice's own condition contract (which may use up to 200,000 gas): its
    /// runner is paid for that gas too.
    function test_aRunnerIsPaidForTheOwnersOwnCondition() public {
        MockConditionYes yes = new MockConditionYes();
        OrderState.Side memory s = book.decode(_exitAt(1, false, false));
        s.checker = OrderState.CHECK_EXTERNAL;
        s.value = 0;
        IAutopilot.Config memory asks = _config(book.encode(s), 0);
        asks.condition = address(yes);
        uint256 a = _open(alice, home, -240, 240, L, asks);
        uint256 b = _open(alice, home, -240, 240, L, _config(_exitAt(1, false, false), 0));
        _wait(5 minutes);

        uint256 before = c0.balanceOf(runner) + c1.balanceOf(runner);
        pilot.run(b, false, runner);
        uint256 plain = c0.balanceOf(runner) + c1.balanceOf(runner) - before;
        before += plain;
        pilot.run(a, false, runner);
        uint256 asked = c0.balanceOf(runner) + c1.balanceOf(runner) - before;
        // 480,000 + 200,000 gas against 480,000
        assertApproxEqRel(asked * 480, plain * 680, 0.01e18);
    }

    /// @dev On a layer 2, each of the members of a group pays its part of the one posting fee.
    function test_layer2PostingFee_isSharedByTheMembers() public {
        MockL1FeeOracle oracle = new MockL1FeeOracle(0.001 ether); // $2 at $2,000
        Prices p = new Prices(address(this), address(0), address(oracle));
        p.list(address(0), address(feedEth), 1 days, false);
        vm.txGasPrice(0);
        (, uint256 one) = p.gasCost(0, 1);
        (, uint256 four) = p.gasCost(0, 4);
        assertEq(one, 2.4e8, "$2 plus the 20% margin");
        assertEq(four, 0.6e8, "a quarter of it");
    }

    // ------------------------------------------------------------------ refused when set

    function test_aRuleIsRefused_withoutApprovalOfThePosition() public {
        uint256 id = _plain(alice, home, -240, 240, L);
        _attachFails(alice, id, _config(_exitAt(-300, false, false), 0)); // subscribed, but Autopilot not approved
    }

    function _parkRule(uint256 park) internal view returns (IAutopilot.Config memory c) {
        c = _config(_moveAt(-300, false, true, true), 0);
        c.legs = 2;
        c.parkId = park;
        OrderState.Side memory s;
        s.checker = OrderState.CHECK_TICK;
        s.value = -60;
        s.checkPool = 1;
        s.actions = OrderState.ACT_MOVE | OrderState.ACT_REMOVE | OrderState.ACT_KEEP_FEES | OrderState.ACT_SWAP;
        s.removeBps = 10_000;
        s.repeat = true;
        c.awayUpper = book.encode(s);
    }

    function test_aRuleIsRefused_withoutApprovalOfTheSecondPosition() public {
        book.registerPool(home);
        uint256 park = _plain(alice, other, -50, 50, 1); // not approved
        uint256 id = _plain(alice, home, -240, 240, L);
        vm.prank(alice);
        nft.approve(address(pilot), id);
        _attachFails(alice, id, _parkRule(park));
        vm.prank(alice);
        nft.approve(address(pilot), park);
        _attach(alice, id, _parkRule(park));
    }

    /// @dev Uniswap does not tell Autopilot about the second position's fees: its sides cannot pay them out apart or
    /// read the fee rate.
    function test_secondPositionSides_keepTheFeesWithTheMoney() public {
        book.registerPool(home);
        uint256 park = _parkNft(alice, other, -50, 50);
        uint256 id = _plain(alice, home, -240, 240, L);
        IAutopilot.Config memory c = _parkRule(park);
        OrderState.Side memory s = book.decode(c.awayUpper);
        s.actions &= ~OrderState.ACT_KEEP_FEES;
        c.awayUpper = book.encode(s);
        vm.prank(alice);
        nft.approve(address(pilot), id);
        _attachFails(alice, id, c);
    }

    /// @dev Alice lets a helper manage one small position (Uniswap's approval of a single NFT), and Autopilot all of hers.
    /// The helper must not reach her other positions through us: a rule on the small one that names a big one as its second
    /// position would bring the big one's money into the one the helper controls.
    function test_aHelperOfOnePosition_cannotReachAnother() public {
        address helper = makeAddr("helper");
        uint256 big = _plain(alice, home, -600, 600, 10 * L);
        uint256 small = _plain(alice, home, -240, 240, L);
        vm.startPrank(alice);
        nft.setApprovalForAll(address(pilot), true);
        nft.approve(helper, small);
        vm.stopPrank();

        IAutopilot.Config memory c = _config(_moveAt(1000, false, false, false), 0);
        c.legs = 2;
        c.parkId = big;
        c.awayLower = _moveAt(1000, false, false, false);
        _attachFails(helper, small, c);
        assertEq(_liq(big), 10 * L);

        // the same rule is hers to set, once nobody else is approved for the small one
        vm.prank(alice);
        nft.approve(address(0), small);
        vm.prank(alice);
        INotifier(address(positionManager)).subscribe(small, address(pilot), abi.encode(c));
        assertTrue(_hasRule(small));
    }

    /// @dev What the helper is allowed stays allowed: a rule about the small position alone.
    function test_aHelperOfOnePosition_canSetARuleOnThatOne() public {
        address helper = makeAddr("helper");
        uint256 small = _plain(alice, home, -240, 240, L);
        vm.startPrank(alice);
        nft.setApprovalForAll(address(pilot), true);
        nft.approve(helper, small);
        vm.stopPrank();
        bytes memory data = abi.encode(_config(_exitAt(-300, false, false), 0));
        vm.prank(helper);
        INotifier(address(positionManager)).subscribe(small, address(pilot), data);
        _go(home, -400);
        uint256 before = c0.balanceOf(alice);
        pilot.run(small, false, helper);
        assertGt(c0.balanceOf(alice), before, "the money goes to the owner");
    }
}
