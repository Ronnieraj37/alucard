// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title OrderState
/// @notice Packs one side of a rule into one 256-bit word (one storage slot): the lower side fires when the price
/// falls, the upper side when it rises (or on time).
/// Checking one side never reads the other side's slot.
///
/// Side layout (bit offsets inside the side's word):
///   0-23     edge        int24  where this side of the position sits: tickLower (lower side) or tickUpper (upper
///                               side). Any sign. Moves only when the position is re-ranged.
///   24-29    checker     condition A: 0 off, 1 EDGE, 2 TICK, 3 TIME, 4 TRAIL, 5 LINK (Chainlink price), 6 FEES, 7 APR, 8 EXTERNAL (the owner's own condition contract)
///   30-53    value       int24  condition A's number. EDGE: ticks past the edge; TICK, LINK: a price level (tick);
///                               TIME: minutes; TRAIL: ticks back from the best price seen; FEES: fees earned, in
///                               bps of the position; APR: fee rate per year, in bps
///   54-77    checkPool   uint24 pool condition A reads (TICK, TRAIL). 0 = the position's own pool
///   78-83    checker2    condition B, same kinds as A (0 = no condition B)
///   84-107   value2      int24  condition B's number
///   108-131  checkPool2  uint24 pool condition B reads
///   132-133  combine     0 = A only, 1 = A and B, 2 = A or B
///   134-149  holdMinutes uint16 the condition must have been true this long (first seen by `poke`) before it runs
///   150-173  lastRun     uint24 minutes since BASE_TIME, rounded up (valid until 2057). Set when the rule starts
///                               or enters a leg, and when this side runs
///   174-197  best        int24  the best tick seen by a TRAIL condition
///   198-205  actions     bit0 leave the fees in the position, bit1 remove, bit2 swap, bit3 add, bit4 move to the other leg
///   206-219  removeBps   0-10,000
///   220      swapToToken1
///   221-223  addMode     0 same range, 1 a new range around the price (re-centre)
///   224      repeat
///   225-231  runsLeft    with repeat: runs left before the side switches off (0 = no limit)
///   232-253  shape       re-centre: width below (bits 0-10) + width above (bits 11-21) the price, in spacings
///                        without add: step in ticks for a repeating TICK side
///   254-255  spare
library OrderState {
    error FieldTooLarge();
    error TimeBeforeBase();

    uint8 internal constant CHECK_OFF = 0;
    uint8 internal constant CHECK_EDGE = 1;
    uint8 internal constant CHECK_TICK = 2;
    uint8 internal constant CHECK_TIME = 3;
    uint8 internal constant CHECK_TRAIL = 4;
    uint8 internal constant CHECK_LINK = 5; // the pair's Chainlink price against a level (like TICK, without the pool)
    uint8 internal constant CHECK_FEES = 6; // fees the position has earned since it was last touched, in bps of it
    uint8 internal constant CHECK_APR = 7; // the same fees as a yearly rate (lower side only: "earns less than")
    uint8 internal constant CHECK_EXTERNAL = 8; // the owner's own condition contract (Autopilot.Config.condition)
    uint8 internal constant MAX_CHECKER = 63;

    uint8 internal constant ACT_KEEP_FEES = 1;
    uint8 internal constant ACT_REMOVE = 2;
    uint8 internal constant ACT_SWAP = 4;
    uint8 internal constant ACT_ADD = 8;
    uint8 internal constant ACT_MOVE = 16; // take everything to the rule's other leg
    uint8 internal constant MAX_ACTIONS = 31;

    uint8 internal constant ADD_CENTERED = 1; // 0: back into the same range

    uint8 internal constant COMBINE_NONE = 0;
    uint8 internal constant COMBINE_AND = 1;
    uint8 internal constant COMBINE_OR = 2;

    uint24 internal constant MAX_WIDTH = 2047; // 11 bits
    uint24 internal constant MAX_SHAPE = (1 << 22) - 1;
    uint8 internal constant MAX_RUNS = 127;
    /// @dev Largest trailing distance in ticks: a 99.99% fall (ln(10000) / ln(1.0001)).
    int24 internal constant MAX_TRAIL = 92_108;

    /// @dev Kinds of leg. A rule has one leg (its position) or two: it then moves between them with ACT_MOVE.
    uint8 internal constant LEG_IDLE = 1; // waiting: the owner's tokens are in the PoolManager, no position
    uint8 internal constant LEG_RANGE = 2; // a position

    /// @dev 2026-01-01 00:00:00 UTC. Times are stored as minutes after this.
    uint256 internal constant BASE_TIME = 1_767_225_600;

    struct Side {
        int24 edge;
        uint8 checker;
        int24 value;
        uint24 checkPool;
        uint8 actions;
        uint16 removeBps;
        bool swapToToken1;
        uint8 addMode;
        bool repeat;
        uint24 shape;
        uint32 lastRun; // unix seconds
        uint8 checker2;
        int24 value2;
        uint24 checkPool2;
        uint8 combine;
        uint16 holdMinutes;
        int24 best; // TRAIL only
        uint8 runsLeft;
    }

    function encodeSide(Side memory d) internal pure returns (uint256 v) {
        if (
            d.checker > MAX_CHECKER || d.checker2 > MAX_CHECKER || d.actions > MAX_ACTIONS || d.removeBps > 10_000
                || d.addMode > 7 || d.combine > 2 || d.runsLeft > MAX_RUNS || d.shape > MAX_SHAPE
        ) revert FieldTooLarge();
        v = uint256(uint24(d.edge)) | (uint256(d.checker) << 24) | (uint256(uint24(d.value)) << 30)
            | (uint256(d.checkPool) << 54) | (uint256(d.checker2) << 78) | (uint256(uint24(d.value2)) << 84)
            | (uint256(d.checkPool2) << 108) | (uint256(d.combine) << 132) | (uint256(d.holdMinutes) << 134)
            | (_minutes(d.lastRun) << 150) | (uint256(uint24(d.best)) << 174) | (uint256(d.actions) << 198)
            | (uint256(d.removeBps) << 206) | (_bit(d.swapToToken1) << 220) | (uint256(d.addMode) << 221)
            | (_bit(d.repeat) << 224) | (uint256(d.runsLeft) << 225) | (uint256(d.shape) << 232);
    }

    function decodeSide(uint256 v) internal pure returns (Side memory d) {
        d.edge = int24(uint24(v));
        d.checker = uint8((v >> 24) & 0x3F);
        d.value = int24(uint24(v >> 30));
        d.checkPool = uint24(v >> 54);
        d.checker2 = uint8((v >> 78) & 0x3F);
        d.value2 = int24(uint24(v >> 84));
        d.checkPool2 = uint24(v >> 108);
        d.combine = uint8((v >> 132) & 0x3);
        d.holdMinutes = uint16(v >> 134);
        d.lastRun = _time(uint24(v >> 150));
        d.best = int24(uint24(v >> 174));
        d.actions = uint8((v >> 198) & 0x1F);
        d.removeBps = uint16((v >> 206) & 0x3FFF);
        d.swapToToken1 = (v >> 220) & 1 == 1;
        d.addMode = uint8((v >> 221) & 0x7);
        d.repeat = (v >> 224) & 1 == 1;
        d.runsLeft = uint8((v >> 225) & 0x7F);
        d.shape = uint24((v >> 232) & MAX_SHAPE);
    }

    /// @dev Both sides of a rule are off: nothing is left for it to do.
    function bothOff(uint256 lower, uint256 upper) internal pure returns (bool) {
        return (lower >> 24) & 0x3F == CHECK_OFF && (upper >> 24) & 0x3F == CHECK_OFF;
    }

    /// @dev A side that takes liquidity out and does nothing else with it. It may run while the pool is far from Chainlink,
    /// going by Chainlink's price: whatever a push turned the position into is worth no less at the real price (whoever
    /// pushed paid for the difference), and nothing is swapped or put back at the pushed one.
    function onlyTakesOut(Side memory d) internal pure returns (bool) {
        return d.actions & ~ACT_KEEP_FEES == ACT_REMOVE;
    }

    function widthBelow(Side memory d) internal pure returns (uint24) {
        return d.shape & MAX_WIDTH;
    }

    function widthAbove(Side memory d) internal pure returns (uint24) {
        return (d.shape >> 11) & MAX_WIDTH;
    }

    /// @notice Clear a side's rule but keep its edge (the position's range does not change) and when it last ran
    /// (the fee clock of the APR condition counts from the latest run of either side).
    function clear(Side memory d) internal pure {
        int24 edge = d.edge;
        uint32 lastRun = d.lastRun;
        delete d.checker;
        delete d.value;
        delete d.checkPool;
        delete d.actions;
        delete d.removeBps;
        delete d.swapToToken1;
        delete d.addMode;
        delete d.repeat;
        delete d.shape;
        delete d.checker2;
        delete d.value2;
        delete d.checkPool2;
        delete d.combine;
        delete d.holdMinutes;
        delete d.best;
        delete d.runsLeft;
        d.edge = edge;
        d.lastRun = lastRun;
    }

    /// @dev Seconds to minutes since BASE_TIME, rounded up, so a stored time is never earlier than the real one.
    /// 0 stays 0 (never / not armed).
    function _minutes(uint32 t) private pure returns (uint256 m) {
        if (t == 0) return 0;
        if (t < BASE_TIME) revert TimeBeforeBase();
        m = (uint256(t) - BASE_TIME + 59) / 60;
        if (m == 0) m = 1; // exactly BASE_TIME: keep it distinct from "never"
        if (m > type(uint24).max) revert FieldTooLarge();
    }

    function _time(uint24 m) private pure returns (uint32) {
        return m == 0 ? 0 : uint32(BASE_TIME + uint256(m) * 60);
    }

    function _bit(bool b) private pure returns (uint256) {
        return b ? 1 : 0;
    }
}
