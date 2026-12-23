// The protocol's numbers, as the app says them. Each one is fixed in a contract; `npm run check` compares them with
// src/*.sol and script/Deploy*.s.sol, and refuses the same numbers typed anywhere else in the app: change them here,
// and every page and the docs change with them.

/** Autopilot: our fee, as a % of what a run takes out or moves, never over `capUsd` for one run. */
export const FEE = { exitPct: 0.15, movePct: 0.05, feesPct: 2, capUsd: 100 } as const; // EXIT_FEE_BPS, FEE_BPS, FEES_FEE_BPS, FEE_CAP
/** Autopilot: a run's gas is at most this % of what it moves (MAX_COST_BPS), or of the fees when only they move (FEES_COST_BPS). */
export const GAS_LIMIT = { ofMovedPct: 10, ofFeesPct: 2 } as const;
/** Prices: whoever runs a step is paid its gas and this % on top (GAS_MARGIN_BPS). */
export const KEEPER_MARGIN_PCT = 20;
/** How often our own testnet keeper looks: GitHub's scheduler decides (.github/workflows/keeper.yml). Say it here when a bot runs all day. */
export const KEEPER_LOOKS = "every few hours";
/** Prices: a pool's price counts within this % of Chainlink's: BAND and STABLE_BAND, exactly these ticks. */
export const BAND = { pct: 2, stablePct: 0.5, ticks: 200, stableTicks: 50 } as const;
/** Autopilot.minPosition, set at deploy: the smallest position a strategy can be attached to. */
export const MIN_POSITION_USD = 10;

/** "0.15% of an exit, 0.05% of a move into another range or pool, 2% of fees put back ($100 at most)" */
export const FEE_TEXT = `${FEE.exitPct}% of an exit, ${FEE.movePct}% of a move into another range or pool, ${FEE.feesPct}% of fees put back ($${FEE.capUsd} at most)`;

/** Where people reach us. */
export const CONTACT_X = "https://x.com/alucard_finance";
