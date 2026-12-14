// The contracts' error names, in words.
export const HUMAN_ERRORS: Record<string, string> = {
  // why a rule waits
  ConditionNotMet: "Its condition is not true right now (a pool's price counts only while it is near Chainlink's).",
  NotHeldLongEnough: "Its condition has not been true long enough yet. Keepers mark when it first is.",
  TooSoon: "This side ran (or was set) about a minute ago. A side runs at most once a minute: try again shortly.",
  PriceMoved: "The pool's price is too far from Chainlink's (someone may have pushed it, or arbitrage has not caught up), so nothing runs at it.",
  SlippageLimit: "It cannot sell everything within your slippage limit right now. It is tried again all the time; raise the limit if it keeps waiting.",
  NotWorthIt: "The fees are still too small next to the cost of moving them. It runs once there are enough.",
  NothingToMove: "There is nothing to move yet.",
  NoPrice: "Chainlink has no fresh price for one of the tokens right now.",
  NothingToPoke: "Nothing to update: the remembered price is already the best one.",
  SideOff: "This side has no rule.",
  Expired: "This rule has expired. Set it again to keep using it.",
  OwnerChanged: "The position changed hands, so the old owner's rule does not run.",
  NotApproved: "Alucard's approval for this position was taken away, so nothing runs. Save the rule again to restore it.",
  // why a rule cannot be set
  TooSmall: "The position is worth less than $10: running a rule on it would cost more than it is worth.",
  InvalidSide: "One of the rules is not allowed. Check the warnings in the editor.",
  InvalidLeg: "That move is not allowed: the other pool must share a token with this one.",
  BadRule: "The rule's settings are not valid (slippage up to 10%, a gas limit above zero, an expiry in the future).",
  InUse: "One of these positions is already used by another rule.",
  WhileAway: "The money is away from this position now. Change the rule when it is back, or take the rule off.",
  PoolNotAllowed: "This pool uses a hook that rules do not support yet.",
  TokenNotAllowed: "One of this pool's tokens has no Chainlink price on our list yet.",
  AlreadySubscribed: "Another app already follows this position. Reload and try again.",
  // transactions
  NotOwner: "Only the owner can do this.",
  NoRule: "This position has no rule any more.",
  MaximumAmountExceeded: "The price moved while you were confirming. Try again.",
  SlippageExceeded: "The price moved while you were confirming, so nothing was swapped. Try again.",
  DeadlinePassed: "This took too long to confirm. Try again.",
};
