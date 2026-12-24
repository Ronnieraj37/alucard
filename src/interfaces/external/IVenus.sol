// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

/// @notice The parts of Venus's core pool (BNB Chain) a loan desk uses. Most calls return an error code instead of
/// reverting: 0 is success, and every other value must be treated as a failure.
interface IVToken {
    function mint(uint256 amount) external returns (uint256);
    function redeem(uint256 vTokens) external returns (uint256);
    function redeemUnderlying(uint256 amount) external returns (uint256);
    function borrow(uint256 amount) external returns (uint256);
    function balanceOf(address who) external view returns (uint256);
    function exchangeRateStored() external view returns (uint256);
    function borrowBalanceStored(address who) external view returns (uint256);
    function borrowBalanceCurrent(address who) external returns (uint256);
    function underlying() external view returns (address);
    function repayBorrow(uint256 amount) external returns (uint256);
}

/// @notice Venus's market for native BNB: repaying is payable and reverts on failure.
interface IVBNB {
    function repayBorrow() external payable;
}

interface IVenusComptroller {
    function enterMarkets(address[] calldata vTokens) external returns (uint256[] memory);
    function oracle() external view returns (address);
    function markets(address vToken)
        external
        view
        returns (
            bool isListed,
            uint256 collateralFactor,
            bool isVenus,
            uint256 liquidationThreshold,
            uint256 liquidationIncentive,
            uint96 poolId,
            bool isBorrowAllowed
        );
}

interface IVenusOracle {
    /// @return the USD price of one whole token, scaled by 10^(36 - token decimals)
    function getUnderlyingPrice(address vToken) external view returns (uint256);
}
