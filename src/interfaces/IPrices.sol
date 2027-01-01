// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

/// @title IPrices
/// @notice The tokens rules can use, each with its Chainlink USD feed. Tokens are only ever added: nobody can change or
/// remove a feed, so a rule keeps the prices it was made with whatever happens to the owner's key. The owner can stop runs
/// (`stop`), for a mistake nobody knows of yet. It cannot change a rule, move money, or keep an owner from taking theirs out.
interface IPrices {
    /// @notice Thrown when someone other than the owner (or the pending owner) calls an owner function
    error NotOwner();
    /// @notice Thrown when listing a token that already has a feed
    error AlreadyListed();
    /// @notice Thrown when a feed has no fresh positive answer, or decimals above 18, or a max age of zero
    error BadFeed();

    /// @notice A listed token's feed
    struct Feed {
        address aggregator;
        uint32 maxAge; // an answer older than this many seconds is no price
        uint8 feedDecimals;
        uint8 tokenDecimals;
        bool stable; // a dollar stablecoin
    }

    /// @notice Emitted when a token is listed
    event Listed(address indexed token, address aggregator, uint32 maxAge, bool stable);
    /// @notice Emitted when the owner changes (and once at deployment)
    event OwnerChanged(address indexed owner);
    /// @notice Emitted when runs are stopped until a time, or go on (`until` in the past)
    event RunsStopped(uint40 until, bool exitsToo);

    /// @notice What a run does, as far as its gas is concerned
    enum Run {
        Exit,
        ExitAndSell,
        Reinvest,
        Move, // to the rule's other leg
        Follow, // into a new position around the price
        Member, // one exit of a group
        Wait // to plain tokens (coming back from them is a Move)
    }

    /// @notice How far (in ticks, ~0.01% each) a pool may be from Chainlink for a rule to act on it
    function BAND() external view returns (uint24);

    /// @notice The same for a pool of two stablecoins
    function STABLE_BAND() external view returns (uint24);

    /// @notice After an L2's sequencer comes back, prices from before the outage are not used for this long
    function SEQUENCER_GRACE() external view returns (uint256);

    /// @notice Paid on top of a run's gas, in bps, so running rules is worth it
    function GAS_MARGIN_BPS() external view returns (uint256);

    /// @notice On an L2, Chainlink's sequencer uptime feed (0 = none)
    function sequencer() external view returns (address);

    /// @notice On an OP Stack chain, its L1 fee oracle (0 = not one)
    function l1Fee() external view returns (address);

    /// @notice Who can list tokens and stop runs (and allow hooks in the RuleBook)
    function owner() external view returns (address);

    /// @notice Who `acceptOwnership` would make the owner
    function pendingOwner() external view returns (address);

    /// @notice A token's feed (an aggregator of 0 = not listed)
    function feeds(address token)
        external
        view
        returns (address aggregator, uint32 maxAge, uint8 feedDecimals, uint8 tokenDecimals, bool stable);

    /// @notice Add a token (address 0 = ETH), once and for good. Owner only.
    /// @dev Never list a token that takes a fee on transfer or changes balances by itself.
    /// @param token the token
    /// @param aggregator its Chainlink USD feed
    /// @param maxAge the oldest answer, in seconds, that still counts as a price
    /// @param stable whether it is a dollar stablecoin (two of them use the narrower band)
    function list(address token, address aggregator, uint32 maxAge, bool stable) external;

    /// @notice Stop runs, and new rules, until a time. Owner only. Nothing else is held back: owners can still end a rule,
    /// take out at Uniswap, and cash out what waits for them. It ends by itself.
    /// @param until the time, in unix seconds (0 = go on now)
    /// @param exits also the runs that only take out; without it, only those that put money in or move it wait
    function stop(uint40 until, bool exits) external;

    /// @notice When the last stop ends, or ended
    function stoppedUntil() external view returns (uint40);

    /// @notice Whether that stop holds exits back too
    function exitsToo() external view returns (bool);

    /// @notice Whether runs are stopped now
    /// @param exit for a run that only takes out (and sells)
    function stopped(bool exit) external view returns (bool);

    /// @notice Name the next owner, who must accept. Owner only.
    function transferOwnership(address to) external;

    /// @notice Become the owner. Pending owner only.
    function acceptOwnership() external;

    /// @notice Every listed token, in the order they were listed
    function tokens() external view returns (address[] memory);

    /// @notice Whether a token is listed
    function isListed(address token) external view returns (bool);

    /// @notice How far a pool of these two tokens may be from Chainlink, in ticks
    function bandOf(address a, address b) external view returns (uint24);

    /// @notice What `amount` of a token is worth in USD, with 8 decimals
    /// @return ok false without a fresh price
    /// @return value the value
    function usd(address token, uint256 amount) external view returns (bool ok, uint256 value);

    /// @notice What `units` of gas are paid with in this transaction: their price now plus the margin, in USD with 8
    /// decimals. The gas price counts at most three times the base fee.
    /// @param units the gas
    /// @param shares how many runs share this transaction: on an OP Stack chain each pays its part of the L1 fee
    /// @return ok false without a fresh ETH price
    /// @return value the cost
    function gasCost(uint256 units, uint256 shares) external view returns (bool ok, uint256 value);

    /// @notice The gas a run is paid for: fixed amounts, so a runner cannot raise them and doing better pays
    /// @param run what it does
    /// @param asks whether it asks the owner's own condition contract
    /// @param members how many exits share the transaction (1 = it is alone: a group of one is paid as a plain exit)
    function runGas(Run run, bool asks, uint256 members) external view returns (uint256);

    /// @notice What that gas costs now, with the runner's margin, in USD with 8 decimals
    function runCost(Run run, bool asks, uint256 members) external view returns (bool ok, uint256 value);

    /// @notice What writing a new storage slot costs on this chain beyond 22,100 gas (0 before Ethereum's Glamsterdam)
    function storageGas() external view returns (uint256);

    /// @notice Measure `storageGas` again, after a network upgrade. Anyone can. It only ever goes up: no way of calling it
    /// makes a write look dearer than it is, but some make it look cheaper.
    function measureStorage() external;

    /// @notice Chainlink's price of token1 per token0, as a Uniswap tick
    /// @return ok false when a price is missing or old
    /// @return tick the tick
    function pairTick(address token0, address token1) external view returns (bool ok, int24 tick);
}
