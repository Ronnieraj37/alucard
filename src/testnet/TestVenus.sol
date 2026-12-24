// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IAggregatorV3} from "../interfaces/external/IAggregatorV3.sol";

/// @title TestVenus: a stand-in for Venus on a testnet. NOT VENUS, and not for real money
/// @notice Venus's own testnet lends no BNB and has made-up prices. This answers the calls a loan desk makes the way
/// Venus's core pool does on BNB Chain (shares, error codes, 80% of collateral), at Chainlink's testnet prices. No interest,
/// no liquidations, one 18-decimals stablecoin, and native BNB lent out of what was sent here.
contract TestVenus {
    uint256 internal constant FACTOR = 0.8e18;

    TestVStable public immutable vStable;
    TestVBnb public immutable vBnb;
    IAggregatorV3 public immutable stableUsd;
    IAggregatorV3 public immutable bnbUsd;

    constructor(IERC20 stable, IAggregatorV3 stableUsd_, IAggregatorV3 bnbUsd_) payable {
        (stableUsd, bnbUsd) = (stableUsd_, bnbUsd_);
        vStable = new TestVStable(stable);
        vBnb = new TestVBnb{value: msg.value}();
    }

    function oracle() external view returns (address) {
        return address(this);
    }

    function getUnderlyingPrice(address vToken) public view returns (uint256) {
        (, int256 answer,,,) = (vToken == address(vBnb) ? bnbUsd : stableUsd).latestRoundData();
        return uint256(answer) * 1e10;
    }

    function markets(address) external pure returns (bool, uint256, bool, uint256, uint256, uint96, bool) {
        return (true, FACTOR, true, FACTOR, 1.1e18, 0, true);
    }

    function enterMarkets(address[] calldata vTokens) external pure returns (uint256[] memory) {
        return new uint256[](vTokens.length);
    }

    /// @notice Whether an account's collateral still covers its debt after taking some out or borrowing more.
    function enough(address who, uint256 lessStable, uint256 moreBnb) external view returns (bool) {
        uint256 has = vStable.underlyingOf(who);
        if (lessStable > has) return false;
        return (has - lessStable) * getUnderlyingPrice(address(vStable)) / 1e18 * FACTOR / 1e18
            >= (vBnb.borrowBalanceStored(who) + moreBnb) * getUnderlyingPrice(address(vBnb)) / 1e18;
    }
}

contract TestVStable {
    using SafeERC20 for IERC20;

    uint256 public constant exchangeRateStored = 0.02e18;
    IERC20 public immutable underlying;
    TestVenus internal immutable venus = TestVenus(msg.sender);
    mapping(address => uint256) public balanceOf;

    constructor(IERC20 underlying_) {
        underlying = underlying_;
    }

    function underlyingOf(address who) public view returns (uint256) {
        return balanceOf[who] * exchangeRateStored / 1e18;
    }

    function mint(uint256 amount) external returns (uint256) {
        underlying.safeTransferFrom(msg.sender, address(this), amount);
        balanceOf[msg.sender] += amount * 1e18 / exchangeRateStored;
        return 0;
    }

    function redeem(uint256 shares) public returns (uint256) {
        uint256 amount = shares * exchangeRateStored / 1e18;
        if (shares > balanceOf[msg.sender] || !venus.enough(msg.sender, amount, 0)) return 3;
        balanceOf[msg.sender] -= shares;
        underlying.safeTransfer(msg.sender, amount);
        return 0;
    }

    function redeemUnderlying(uint256 amount) external returns (uint256) {
        return redeem(amount * 1e18 / exchangeRateStored);
    }
}

contract TestVBnb {
    error NotSent();
    error TooMuch();

    TestVenus internal immutable venus = TestVenus(msg.sender);
    mapping(address => uint256) public borrowBalanceStored;

    constructor() payable {}

    /// @notice Anyone may add BNB to lend.
    receive() external payable {}

    function borrow(uint256 amount) external returns (uint256) {
        if (amount > address(this).balance) return 14;
        if (!venus.enough(msg.sender, 0, amount)) return 4;
        borrowBalanceStored[msg.sender] += amount;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert NotSent();
        return 0;
    }

    function borrowBalanceCurrent(address who) external view returns (uint256) {
        return borrowBalanceStored[who];
    }

    function repayBorrow() external payable {
        if (msg.value > borrowBalanceStored[msg.sender]) revert TooMuch();
        borrowBalanceStored[msg.sender] -= msg.value;
    }
}
