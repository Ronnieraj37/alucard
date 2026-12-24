// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockAggregator} from "../../src/testnet/MockAggregator.sol";

/// @dev Venus as a loan desk sees it: two markets, error codes instead of reverts, prices from the fixture's feeds.
contract MockVenus {
    MockVUsdt public vUsdt;
    MockVBnb public vBnb;
    MockAggregator public feedUsdt;
    MockAggregator public feedBnb;
    uint256 public constant CF = 0.8e18;

    constructor(address usdt, MockAggregator u, MockAggregator b) payable {
        (feedUsdt, feedBnb) = (u, b);
        vUsdt = new MockVUsdt(IERC20(usdt));
        vBnb = new MockVBnb{value: msg.value}();
    }

    function oracle() external view returns (address) {
        return address(this);
    }

    function getUnderlyingPrice(address v) public view returns (uint256) {
        (, int256 a,,,) = (v == address(vBnb) ? feedBnb : feedUsdt).latestRoundData();
        return uint256(a) * 1e10;
    }

    function markets(address) external pure returns (bool, uint256, bool, uint256, uint256, uint96, bool) {
        return (true, CF, true, CF, 1.1e18, 0, true);
    }

    function enterMarkets(address[] calldata v) external pure returns (uint256[] memory codes) {
        return new uint256[](v.length);
    }

    function enough(address who, uint256 lessUsdt, uint256 moreBnb) public view returns (bool) {
        uint256 c = vUsdt.underlyingOf(who);
        if (lessUsdt > c) return false;
        return (c - lessUsdt) * getUnderlyingPrice(address(vUsdt)) / 1e18 * CF / 1e18
            >= (vBnb.debt(who) + moreBnb) * getUnderlyingPrice(address(vBnb)) / 1e18;
    }

    /// @dev Someone liquidates part of a loan: pays debt, takes collateral with 10% on top.
    function liquidate(address who, uint256 bnb) external payable {
        require(!enough(who, 0, 0), "healthy");
        vBnb.reduce{value: msg.value}(who, bnb);
        vUsdt.seize(who, bnb * getUnderlyingPrice(address(vBnb)) / getUnderlyingPrice(address(vUsdt)) * 11 / 10);
    }
}

contract MockVUsdt {
    IERC20 public underlying;
    MockVenus venus;
    mapping(address => uint256) public balanceOf;
    uint256 public exchangeRateStored = 0.02e18;
    uint256 public failWith;

    constructor(IERC20 u) {
        (underlying, venus) = (u, MockVenus(msg.sender));
    }

    function fail(uint256 code) external {
        failWith = code;
    }

    function underlyingOf(address who) public view returns (uint256) {
        return balanceOf[who] * exchangeRateStored / 1e18;
    }

    function mint(uint256 a) external returns (uint256) {
        if (failWith != 0) return failWith;
        underlying.transferFrom(msg.sender, address(this), a);
        balanceOf[msg.sender] += a * 1e18 / exchangeRateStored;
        return 0;
    }

    function redeem(uint256 s) public returns (uint256) {
        if (failWith != 0) return failWith;
        uint256 a = s * exchangeRateStored / 1e18;
        if (!venus.enough(msg.sender, a, 0)) return 3;
        balanceOf[msg.sender] -= s;
        underlying.transfer(msg.sender, a);
        return 0;
    }

    function redeemUnderlying(uint256 a) external returns (uint256) {
        return redeem(a * 1e18 / exchangeRateStored);
    }

    function seize(address who, uint256 a) external {
        balanceOf[who] -= a * 1e18 / exchangeRateStored;
    }
}

contract MockVBnb {
    MockVenus venus;
    mapping(address => uint256) public debt;
    mapping(address => uint256) public interest; // not counted yet, as Venus's stored balance

    constructor() payable {
        venus = MockVenus(msg.sender);
    }

    function accrue(address who, uint256 a) external {
        interest[who] += a;
    }

    function borrow(uint256 a) external returns (uint256) {
        if (!venus.enough(msg.sender, 0, a)) return 4;
        debt[msg.sender] += a;
        (bool ok,) = msg.sender.call{value: a}("");
        require(ok);
        return 0;
    }

    function borrowBalanceStored(address who) external view returns (uint256) {
        return debt[who];
    }

    function borrowBalanceCurrent(address who) public returns (uint256) {
        (debt[who], interest[who]) = (debt[who] + interest[who], 0);
        return debt[who];
    }

    function repayBorrow() external payable {
        require(msg.value <= borrowBalanceCurrent(msg.sender), "too much"); // as Venus: paying over the debt fails
        debt[msg.sender] -= msg.value;
    }

    function reduce(address who, uint256 a) external payable {
        debt[who] -= a;
    }
}
