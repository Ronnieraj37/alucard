// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";

import {IPrices} from "./interfaces/IPrices.sol";
import {IAggregatorV3} from "./interfaces/external/IAggregatorV3.sol";
import {IL1FeeOracle} from "./interfaces/external/IL1FeeOracle.sol";

/// @title Prices
/// @notice The tokens rules can use, each with its Chainlink USD feed. The owner can add a token; nobody can change or
/// remove one. A feed that stops answering gives no price, and the rules that need it wait. The owner can also stop runs
/// for a while, if a mistake is found: that holds rules back and touches nobody's money.
contract Prices is IPrices {
    /// @inheritdoc IPrices
    uint24 public constant BAND = 200;
    /// @inheritdoc IPrices
    uint24 public constant STABLE_BAND = 50;
    /// @inheritdoc IPrices
    uint256 public constant SEQUENCER_GRACE = 1 hours;
    /// @inheritdoc IPrices
    uint256 public constant GAS_MARGIN_BPS = 2000;

    /// @dev The calldata a run is charged L1 fees for.
    uint256 internal constant L1_BYTES = 400;

    /// @dev Gas per run on a chain where a new storage slot costs 22,100 (measured: test/autopilot/Autopilot.gas.t.sol and
    /// Autopilot.fork.t.sol), and how many new slots it may leave behind, paid on top where they cost more.
    uint256 internal constant GAS_EXIT = 480_000;
    uint256 internal constant GAS_SELL = 620_000;
    uint256 internal constant GAS_REINVEST = 750_000;
    uint256 internal constant GAS_MOVE = 1_250_000;
    uint256 internal constant GAS_WAIT = 700_000;
    uint256 internal constant GAS_GROUP = 350_000; // of a group, shared by its members
    uint256 internal constant GAS_MEMBER = 250_000; // of each member
    uint256 internal constant GAS_ASK = 200_000; // more, for a side that asks the owner's own condition contract
    uint256 internal constant SLOTS_EXIT = 3;
    uint256 internal constant SLOTS_MOVE = 11; // coming back opens both edges of the range again; going out leaves 4
    uint256 internal constant SLOTS_WAIT = 5;
    uint256 internal constant SLOTS_FOLLOW = 14;
    uint256 internal constant NEW_SLOT = 22_100;

    /// @inheritdoc IPrices
    address public immutable sequencer;
    /// @inheritdoc IPrices
    address public immutable l1Fee;

    /// @inheritdoc IPrices
    address public owner;
    /// @inheritdoc IPrices
    address public pendingOwner;
    /// @inheritdoc IPrices
    mapping(address token => Feed) public feeds;
    address[] internal _tokens;
    /// @inheritdoc IPrices
    uint40 public stoppedUntil;
    /// @inheritdoc IPrices
    bool public exitsToo;
    /// @inheritdoc IPrices
    uint256 public storageGas;
    uint256 internal _measured;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address _owner, address _sequencer, address _l1Fee) {
        owner = _owner;
        l1Fee = _l1Fee;
        sequencer = _sequencer;
        emit OwnerChanged(_owner);
        measureStorage();
    }

    /// @inheritdoc IPrices
    function list(address token, address aggregator, uint32 maxAge, bool stable) external onlyOwner {
        if (feeds[token].aggregator != address(0)) revert AlreadyListed();
        uint8 tokenDecimals = token == address(0) ? 18 : IERC20Metadata(token).decimals();
        Feed memory feed = Feed(aggregator, maxAge, IAggregatorV3(aggregator).decimals(), tokenDecimals, stable);
        if (maxAge == 0 || feed.feedDecimals > 18 || feed.tokenDecimals > 18) revert BadFeed();
        (bool ok,) = _answer(feed);
        if (!ok) revert BadFeed();
        feeds[token] = feed;
        _tokens.push(token);
        emit Listed(token, aggregator, maxAge, stable);
    }

    /// @inheritdoc IPrices
    function stop(uint40 until, bool exits) external onlyOwner {
        (stoppedUntil, exitsToo) = (until, exits);
        emit RunsStopped(until, exits);
    }

    /// @inheritdoc IPrices
    function stopped(bool exit) external view returns (bool) {
        return block.timestamp < stoppedUntil && (!exit || exitsToo);
    }

    /// @inheritdoc IPrices
    function transferOwnership(address to) external onlyOwner {
        pendingOwner = to;
    }

    /// @inheritdoc IPrices
    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        (owner, pendingOwner) = (msg.sender, address(0));
        emit OwnerChanged(msg.sender);
    }

    /// @inheritdoc IPrices
    function tokens() external view returns (address[] memory) {
        return _tokens;
    }

    /// @inheritdoc IPrices
    function isListed(address token) external view returns (bool) {
        return feeds[token].aggregator != address(0);
    }

    /// @inheritdoc IPrices
    function bandOf(address a, address b) external view returns (uint24) {
        return feeds[a].stable && feeds[b].stable ? STABLE_BAND : BAND;
    }

    /// @inheritdoc IPrices
    function usd(address token, uint256 amount) public view returns (bool ok, uint256 value) {
        Feed memory feed = feeds[token];
        uint256 price;
        (ok, price) = _price(feed);
        if (ok) value = FullMath.mulDiv(amount, price * 1e8, 10 ** (uint256(feed.feedDecimals) + feed.tokenDecimals));
    }

    /// @inheritdoc IPrices
    function gasCost(uint256 units, uint256 shares) public view returns (bool ok, uint256 value) {
        // never more than three times the base fee: a runner who is also the block producer cannot pay itself
        uint256 gasPrice = tx.gasprice < block.basefee * 3 ? tx.gasprice : block.basefee * 3;
        uint256 amount = units * gasPrice;
        if (l1Fee != address(0)) {
            // without an answer only the runner's refund is smaller: it must never stop a run
            try IL1FeeOracle(l1Fee).getL1FeeUpperBound(L1_BYTES) returns (uint256 fee) {
                amount += fee / (shares == 0 ? 1 : shares);
            } catch {}
        }
        return usd(address(0), amount + amount * GAS_MARGIN_BPS / 10_000);
    }

    /// @inheritdoc IPrices
    function runGas(Run run, bool asks, uint256 members) public view returns (uint256 units) {
        uint256 slots = run == Run.Follow
            ? SLOTS_FOLLOW
            : run == Run.Move ? SLOTS_MOVE : run == Run.Wait ? SLOTS_WAIT : SLOTS_EXIT;
        if (run == Run.Exit) units = GAS_EXIT;
        else if (run == Run.ExitAndSell) units = GAS_SELL;
        else if (run == Run.Reinvest) units = GAS_REINVEST;
        else if (run == Run.Member) units = members == 1 ? GAS_EXIT : GAS_MEMBER + GAS_GROUP / members;
        else units = run == Run.Wait ? GAS_WAIT : GAS_MOVE;
        units += slots * storageGas;
        if (asks) units += GAS_ASK;
    }

    /// @inheritdoc IPrices
    function runCost(Run run, bool asks, uint256 members) external view returns (bool ok, uint256 value) {
        return gasCost(runGas(run, asks, members), members);
    }

    /// @inheritdoc IPrices
    function measureStorage() public {
        // never written before, and never a slot of `feeds`: a mapping's slots hash two words, this hashes a string too
        bytes32 slot = keccak256(abi.encode("Prices.measureStorage", ++_measured));
        uint256 used;
        // nothing between the two readings but the write itself (and 11 gas of pushes)
        assembly ("memory-safe") {
            let before := gas()
            sstore(slot, 1)
            used := sub(before, gas())
        }
        if (used > NEW_SLOT + storageGas + 1_000) storageGas = used - NEW_SLOT;
    }

    /// @inheritdoc IPrices
    function pairTick(address token0, address token1) external view returns (bool ok, int24 tick) {
        Feed memory feed0 = feeds[token0];
        Feed memory feed1 = feeds[token1];
        (bool ok0, uint256 price0) = _price(feed0);
        (bool ok1, uint256 price1) = _price(feed1);
        if (!ok0 || !ok1) return (false, 0);
        // token1 per token0 in raw units = (price0 / price1) x 10^(decimals1 - decimals0), each price scaled by its feed
        uint256 num = price0 * 10 ** (uint256(feed1.feedDecimals) + feed1.tokenDecimals);
        uint256 den = price1 * 10 ** (uint256(feed0.feedDecimals) + feed0.tokenDecimals);
        if (num / den >= 1 << 128) return (false, 0);
        uint256 ratioX96 = FullMath.mulDiv(num, 1 << 96, den);
        uint256 sqrtPriceX96 = ratioX96 <= type(uint160).max ? Math.sqrt(ratioX96 << 96) : Math.sqrt(ratioX96) << 48;
        if (sqrtPriceX96 < TickMath.MIN_SQRT_PRICE || sqrtPriceX96 >= TickMath.MAX_SQRT_PRICE) return (false, 0);
        return (true, TickMath.getTickAtSqrtPrice(uint160(sqrtPriceX96)));
    }

    /// @dev A feed's price, if the sequencer (on an L2) is up and the answer is fresh.
    function _price(Feed memory feed) internal view returns (bool ok, uint256 price) {
        if (feed.aggregator == address(0) || !_sequencerUp()) return (false, 0);
        return _answer(feed);
    }

    /// @dev The feed's answer, if positive and fresh. Answers of 2^96 or more are refused so nothing above overflows.
    function _answer(Feed memory feed) internal view returns (bool, uint256) {
        try IAggregatorV3(feed.aggregator).latestRoundData() returns (
            uint80, int256 answer, uint256, uint256 updatedAt, uint80
        ) {
            if (answer <= 0 || uint256(answer) > type(uint96).max) return (false, 0);
            if (updatedAt > block.timestamp || block.timestamp - updatedAt > feed.maxAge) return (false, 0);
            return (true, uint256(answer));
        } catch {
            return (false, 0);
        }
    }

    /// @dev Chainlink's L2 sequencer uptime feed: 0 means up, and `startedAt` is when it last changed.
    function _sequencerUp() internal view returns (bool) {
        if (sequencer == address(0)) return true;
        try IAggregatorV3(sequencer).latestRoundData() returns (uint80, int256 answer, uint256 since, uint256, uint80) {
            return answer == 0 && since != 0 && block.timestamp >= since + SEQUENCER_GRACE;
        } catch {
            return false;
        }
    }
}
