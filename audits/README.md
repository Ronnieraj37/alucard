# For reviewers

Version 2 has had no professional audit; it was reviewed internally by several AI models before release (not an audit). Version 1 was reviewed by AI agents; its contracts are no longer here,
so those findings do not apply (they are in git history, commit `2e2928f`).

## Scope

| File | What to look at |
|---|---|
| `src/Autopilot.sol` | rules, runs, fees, payouts; the only contract users approve |
| `src/RuleBook.sol` | conditions, rule validation, swap limits, ranges |
| `src/libraries/Steps.sol` | liquidity, swaps and settlement (a library, runs by delegatecall) |
| `src/libraries/MixPlanner.sol` | where a deposit's swap must stop: walks the pool's liquidity tick by tick |
| `src/Prices.sol` | Chainlink feeds, gas price |
| `src/lens/Scanner.sol` | a view for keepers |
| `src/base/ReentrancyLock.sol`, `src/libraries/OrderState.sol`, `src/libraries/PriceMath.sol` | the lock, packing, math |
| `src/interfaces/*` | every external function, error and event, documented (`IAutopilot`, `IRuleBook`, `IPrices`, `IScanner`, `IAlucardCondition`) |

Out of scope: `src/testnet/`, `test/`, `frontend/`, and Uniswap's and OpenZeppelin's code. `script/DeployBase.s.sol`
(the mainnet deployment: feeds, sequencer, L1 fee oracle, pools) is worth a look.
Solidity 0.8.30, `via_ir`, `optimizer_runs = 1` (for the 24,576-byte limit), Cancun.

## What must always hold

1. Only the owner's signature (or someone the owner approved at Uniswap) attaches a rule, and only the owner changes it.
   Someone approved for one position reaches that one only: never another position of the same owner.
2. A run sends the owner's money only to: the owner, the owner's own positions, the owner's balance in the PoolManager, the
   treasury (0.15% of an exit or of a move to plain tokens, 0.05% of a move into another range or pool, 2% of fees when only they move, at most $100), and the runner (gas plus 20%,
   within the owner's limit, 10% of what moves, and at most 2% of the fees when only fees move).
3. Transferring the NFT or unsubscribing ends a rule. Taking the approval back or expiry stops it: an approval given again lets
   it run again, so to end it, unsubscribe. Nothing here can stop the owner from doing that, or from withdrawing.
4. Between runs Autopilot holds only protocol fees (`earned`) and payouts that could not be delivered (`owed`).
5. No run that swaps or puts money in happens while the pool is outside its band around Chainlink. An exit that only takes
   liquidity out may: it goes by Chainlink's price then, not the pool's. No run happens without a fresh Chainlink price. No swap fills past
   the owner's slippage from the better of the pool's and Chainlink's price: it happens in full or the run reverts.
6. One rule can never touch another owner's money, alone or in `runTogether`. In a group each member gets what its own
   position gave and its own part of the sale: shares are counted along the members so they add up exactly, and a member
   that sold nothing gets nothing of the sale.
7. A rule whose runs could never happen is refused when it is set (`Steps.checkNeeds`): Autopilot must be approved for the
   position (and the second position), a rule that waits in plain tokens must be allowed to bring each of them back, and
   a second position's sides keep the fees with the money and do not read the fee rate (Uniswap does not tell Autopilot
   that position's fees). Taking an approval back later still stops the rule at its next run. Also refused: a rule set while
   someone else is approved for the position, waiting in plain tokens with an allowance that can run out, a way out and a way back
   that can be true together, taking out less than 1%, and taking out and putting back into the same range.

## Who is trusted

- **The owner of `Prices`** can add a token with any feed and allow a hook, for good. They cannot change or remove either, and
  cannot upgrade anything or touch a position. They can stop runs (`Prices.stop`): those that put money in or move it, or all of them, and
  new rules. Then a stop loss may not run. Owners can still end a rule, withdraw at Uniswap and cash out. A bad feed or a malicious hook harms only rules in pools that use it.
- **Chainlink** decides which prices are believed. **Uniswap v4** (PoolManager, PositionManager) is trusted fully.
- **Runners** are not trusted. They choose the moment, the order and the grouping.
- **A user's own condition contract** is not trusted. It only answers yes or no, in a static call with 200,000 gas.

Never to be listed: tokens that take a fee on transfer or change balances by themselves.

## Found and fixed on 2026-12-28

Found by 12 AI reviewers with the solidity-auditor checklist (not an audit), and one more while checking their fixes. **Fixed on Sepolia since 2027-01-01.**
Each has a test that failed before the fix, in `test/autopilot/Autopilot.review3.t.sol`. Nobody found a way to take another
owner's money without an approval from that owner.

| What was wrong | Test |
|---|---|
| A way out and a way back that overlap were refused in one pool, but not across two pools of the same pair: anyone could move the money back and forth, a fee each time | `test_aWayOutAndBackAtOnePrice_isRefused_acrossPoolsOfAPair` |
| Dust on 32 ticks between the price and a range stopped a move into it | `test_dustBeforeTheRange_doesNotStopAMove` |
| Someone approved for one of a rule's two positions after it was set could take what the next move brought into it | `test_aMoveWaits_whileSomeoneElseIsApprovedForEitherPosition` |
| A side that collects the fees often (on 0.01% of fees, or a short timer joined with "and") kept a fee rate exit from ever being measured | `test_aFeeRate_isNotStarvedByTheOtherSide` |
| A push could complete a hold that had begun in an earlier dip | `test_aPush_doesNotCompleteAHold` |
| A trailing stop forgot the best price while its pool was held away from Chainlink | `test_aTrailRemembersChainlinksPrice_whileThePoolIsAway` |
| Two stablecoins in a pool with a 1% fee: one push held every exit that sells, because undoing it cost more than it earned | `test_aPoolWithAFeeOverTheBand_isRefused` |
| Money could come back while its way out was still true, in two cases the check at setting cannot compare: pools of different pairs (out of ETH/USDC, back in ETH/USDT), and conditions joined with "and". Anyone could then move it back and forth. A move back now reverts while a move out is true at home (`Steps.checkStays`) | `test_moneyDoesNotComeBack_whileItsWayOutIsStillTrue` (found while reviewing the fixes above) |
| A move to plain tokens paid the runner for 1,250,000 gas and uses about 690,000 on Base | `test_movingToPlainTokens_isPaidItsOwnGas` |

## Found and fixed on 2026-12-20

Found in a second review with several AI models and checklists (not an audit). Fixed in the contracts on Sepolia since
2026-12-22; the two older deployments still have these problems. Each has a test that failed before the fix, in
`test/autopilot/Autopilot.review.t.sol` and `Autopilot.review2.t.sol`.

| What was wrong | Test |
|---|---|
| Someone approved for one position could attach a rule of their own, which outlived the approval | `test_whileSomeoneElseIsApproved_noRuleIsAttached` |
| The same for the second position of a rule that moves | `test_aHelperOfTheSecondPosition_cannotReachTheFirst` |
| Cashing out could take what a live rule was waiting with, and the rule came back with another rule's tokens | `test_cashOut_leavesWhatLiveRulesWaitWith`, `test_cashOut_saysWhenEverythingWaits` |
| Small pushes inside the band could wear down a rule that runs again and again (re-range, move and return, repeating exits) | `test_aFollowRule_isNotWornDownByPushes`, `test_aMoveRule_isNotWornDownByPushes`, `test_aRepeatingExit_waitsForChainlink` |
| A pool pushed far away held back an exit that does not even sell | `test_anExitWithoutASale_runsWhileThePoolIsFarFromChainlink` |
| The state of the second position could hold up an exit from the first | `test_theSecondPosition_cannotHoldUpAnExitFromTheFirst` |
| A member of a group could move the pool after its price was checked, or undo the group when paid in ETH | `test_aGroup_doesNotSellAtAPriceAMemberPushed`, `test_aMemberCannotUndoTheGroup_whenPaidInEth` |
| An exit waited when gas could not be priced | `test_anExit_runsWithoutAPriceForGas` |
| Dust on many ticks stopped every re-range, and very narrow ones never ran | `test_dustOnEveryTick_doesNotStopAFollow`, `test_aNarrowFollow_opensARangeWithBothPrices` |
| Fee rates counted fees from before the rule, or none when they could not be read | `test_aFeeRateRule_startsOnCollectedFees`, `test_aFeeRateRule_isNotAttachedWhileTheFeesCannotBeRead` |
| A hold outlived the range it was about, or a condition that was plainly false | `test_aNewRange_startsBothHoldsAgain`, `test_aHoldWithAnd_isForgottenWhenOneConditionIsFalse` |
| Rules that only look due could use up a keeper's gas (`Scanner.pays` now tells) | `test_aRuleThatCannotRepayARun_isNotTheBackupKeepersToRun` |
| Moving to plain tokens paid a third of an exit's fee | `test_movingToPlainTokens_costsWhatAnExitCosts` |

What an owner notices: a rule that repeats, re-ranges or moves now waits until Chainlink's price is past the level too; an
exit that runs once does not. A rule is refused while anyone else is approved for the position.

## Found and fixed on 2026-12-18

Found in a review with the Krait checklist and AI models (not an audit). Fixed in the contracts on Sepolia since 2026-12-22;
the two older deployments still have the three contract problems.

- **Someone approved for one position could take another.** Uniswap lets whoever is approved for a position subscribe it. They could
  attach a rule naming a second, larger position of the same owner, if Autopilot was approved for that one too (rules that
  follow the price ask for all positions). The rule then moved its money into the one they control. `Steps.checkNeeds` now refuses a
  second position while anyone else is approved for the first one alone
  (`test_aHelperOfOnePosition_cannotReachAnother`).
- **Anyone could list one fake token.** `Prices.measureStorage` wrote to a slot that, on its second call, was the price
  list's entry for `Prices` itself. No money was at risk, but a rule on a pool of that token made `Scanner.scan`
  revert for its whole page. The slot can no longer meet the list
  (`test_measuringNeverListsAToken`, `test_aPoolOfAnUnlistedToken_isRefused_evenAfterMeasuring`).
- **A group of one was paid more than a plain exit:** 600,000 gas instead of 480,000, still within the owner's limit
  (`testFuzz_aGroupNeverPaysMoreThanSingleExits`).
- **The Base deployment could finish without a multisig** for the price list, if `PRICES_OWNER` was left out. It is required now.

## Known limits

Accepted for now. Better ideas are welcome.

- **Inside the band** (200 ticks, about 2%; 50 for two stablecoins) a pool can be pushed. That can make a pool-price condition
  true early for an exit that runs once, and whoever pushes can profit: $131 for them and $166 lost by the owner of a $14,600
  position in one test, always within the owner's slippage. Rules that can run again need Chainlink past the level too. An
  exit that does not sell is never held back by a push; one that sells waits until the whole sale fits the owner's slippage.
  Putting in and opening a range happen only while the pool is within the owner's own slippage of Chainlink
  (`RuleBook.checkDeposit`, after the balancing swap). Tests in `test/autopilot/Autopilot.deposit.t.sol`: a push in the owner's favour
  was already unprofitable (their own swap happens at the pushed price and the push back pays them pool fees); the case
  that cost money was tokens that already fit the range at the pushed price (a rule coming back on a timer), about 0.1%
  of the position. A push inside the owner's slippage can still cost up to that slippage.
- **Runs only in their own unlock.** Uniswap's PositionManager keeps one running balance per currency for everyone in a
  transaction. `runTogether` used to work inside someone else's unlock, and a caller could leave the PositionManager owing
  tokens and have the members' exits pay for it (found in the internal multi-AI review before release; `test/autopilot/Autopilot.isolation.t.sol`). Now every run
  opens its own unlock, and `Steps` refuses to touch the PositionManager unless it owes and is owed nothing.
- **Deposits put in nearly everything.** Before money goes into a range it is swapped to the range's mix. The stop
  used to be planned with the liquidity at the price alone, so liquidity that changed on the way (a cliff, or one placed
  there on purpose, or a pool shallower than the position) left much of the money out: 60.7% and 89.5% in two measured
  cases. It went back to the owner, but the rule then managed less. `MixPlanner` now walks the pool's liquidity as the
  swap will meet it, fee included. Measured worst over 10,000 random cliffs per test: under 0.05% left out, within the
  gas owners pay for (`test/autopilot/Autopilot.utilization.t.sol`). It walks at most 32 steps (initialized ticks or bitmap
  words), stopping at the price reached so far (any leftover tokens stay in the owner's wallet). It reads the pool's own
  fee from slot0: a hook that changes the fee per swap would make it miss slightly (hooks are off unless the price list's owner allows one).
- **Our own swap pays our own position.** Adding to a position that has liquidity first collects its fees. The swap
  that fits the mix then trades through that same position and pays it a fee. When what is added is under ~0.3% of the
  position and the price sits near an edge, that fee was more of the token than the deposit needed, and the
  PositionManager refused to settle a credit (`DeltaNotNegative`): the run reverted. The invariant run found it.
  `putIn` now collects again after its swap and returns those fees with what did not fit
  (`test_compound_nearTheTopEdge_ownSwapFeesDoNotBreakTheDeposit`; it fails without the fix).
- **Glamsterdam makes new storage dearer, so it is measured.** On Sepolia, which has the upgrade, a re-range used 2,423,148 gas
  on 2026-12-14 while the old fixed amount paid for 1,250,000. `Prices` now measures what a write to a new slot costs
  (`measureStorage`, at deployment and by anyone later) and pays the difference for the slots a run leaves behind: 3 for an
  exit, 11 for a move, 14 for a re-range (counted in `test/autopilot/Autopilot.gas.t.sol`). It can only go up. Please check
  that no caller can make it read too high: that would let runners charge more, up to the owner's limit and 10%.
- A runner is paid up to three times the base fee, so one who also builds the block can keep part of its own tip.
- A sale too big for the owner's slippage waits. A stop is not a guaranteed price.
- A hold ("only if it lasts") counts from the first `poke` that saw it true, and is forgotten only by a `poke` that sees it
  false. A price condition counts as true for starting a hold only when the pool and Chainlink both say so, and as false
  for forgetting it only when both say so. A trailing stop remembers the worse of the two prices for the owner. So a push
  inside the band can neither start nor reset a hold, nor move a trailing stop (`test/autopilot/Autopilot.memory.t.sol`). Single-shot exits still read the pool's price inside the band unless paired with Chainlink; repeating exits, re-ranges, and moves wait until Chainlink agrees too. Exits that only withdraw without swapping or entering a new range (`onlyTakesOut`) fall back to Chainlink's price when the pool is outside its band.
- A position can fall under $10 after its rule was set. The rule stays, and nobody is paid enough to run it. One member with
  no liquidity makes a whole `runTogether` revert; the bot then splits the group.
- Anyone can add a pool to the table, which holds 16.7 million. Filling it would stop new pools, not existing rules. That is
  far too expensive on Ethereum, but needs another look before a very cheap layer 2.
- If someone else's ERC-6909 approval lets them spend the owner's waiting balance, the rule comes back with what is left.
- A group's shared gas (`GAS_GROUP`) is divided by the number of ids the runner sent, not by the members that ran. A
  runner who sends ids that are not due is paid less; owners never pay more. Kept on purpose: counting first would cost
  every group a second check of each member. On a layer 2 the posting fee to Ethereum is divided the same way.
- A full range can be blocked for almost nothing: Uniswap limits the liquidity at each tick, for everyone together, and at the
  highest one it costs about 0.000002 ETH to reach. A run that puts money into a full range (a move, a way back, reinvested
  fees) then reverts for as long as someone keeps it there. Exits are not affected, and the owner can always withdraw.
- An owner can pay less than the listed fee: by taking out 1% with the fees (0.15% of both, not 2% of the fees), or by moving into
  a second position far from the price (0.05%, not 0.15%). It costs us, not them.
- With a second position, a rule waits while anyone else is approved for either of the two. An operator for all of an owner's positions
  (`setApprovalForAll`) can do anything with them, rules included: that is Uniswap's permission, not ours.
- `RuleBook.mixFor` is a view only: it shows the plan a run would make (`MixPlanner`).
- A fee rate condition ("fees earn less than") needs an hour of fees before it can be read, and fees under 0.01% of the
  position count as none.
- A very narrow re-range waits while the gap between the pool and Chainlink is wider than the range itself.
- One member with a small slippage can hold up a whole `runTogether`; the bot then splits the group.
- Whether a way out and a way back overlap is checked when a rule is set only for price levels of one pair that can run alone. For all others
  it is checked when the money comes back (`Steps.checkStays`). That check reads a price the way a run does, so whoever pushes the home pool
  over the level, inside the band, can still bring it back: each time at the cost of the push.
- `Prices.measureStorage` only goes up: if storage got cheaper, runs would pay the old price, within the owner's limits.
- A runner is paid 200,000 more gas for a side that asks the owner's own condition contract (what that call may use).

## Tests

```bash
cd frontend && npm install && npm run setup:api && cd ..
forge test
```

| File | What it checks |
|---|---|
| `test/autopilot/Autopilot.t.sol` | what an owner can expect, one behaviour per test |
| `test/autopilot/Autopilot.fuzz.t.sol` | random positions and rules: nothing is lost or stuck |
| `test/autopilot/Autopilot.parity.t.sol` | the contract accepts exactly the rules the app builds; the backtest runs at the same swaps and ends with the same money (not covered: another pool, an owner's own condition contract, the price of gas) |
| `test/autopilot/Autopilot.review.t.sol`, `Autopilot.review2.t.sol`, `Autopilot.review3.t.sol` | one test for each problem found in the December 2026 reviews |
| `test/autopilot/Autopilot.stop.t.sol` | money does not come back while its way out is true; what a stop holds back, and what it cannot |
| `test/autopilot/Autopilot.gas.t.sol` | the fixed gas amounts against measured ones |
| `test/autopilot/Autopilot.isolation.t.sol` | nobody else in the transaction can make owners pay their debt to the PositionManager: an ETH payee has too little gas to try, and a payee called back by a token with full gas is stopped by `NotClean` |
| `test/autopilot/Autopilot.utilization.t.sol` | how much of the money a deposit puts in, through cliffs of liquidity, placed on purpose or not, and shallow pools; and its gas |
| `test/autopilot/Autopilot.deposit.t.sol` | price pushes before money goes back in: what they cost, and that a push past the owner's slippage waits |
| `test/autopilot/Autopilot.memory.t.sol` | a push cannot move a trailing stop or start or reset a hold |
| `test/autopilot/Autopilot.fairness.t.sol` | group shares, gas for an owner's condition, the layer 2 posting fee, rules refused when set, someone approved for one position cannot reach another |
| `test/autopilot/Autopilot.fork.t.sol` | a fork of Base mainnet (skipped without `BASE_RPC`) |
| `test/libraries/OrderState.t.sol` | every packed field, at its limits |
| `test/libraries/PriceMath.t.sol` | fuzz: amounts never buy back more liquidity, conversions round down, a rebalance sells only what is held |
| `test/Prices.t.sol` | fuzz: Chainlink's pool tick agrees with its USD values; gas paid at most 3x the base fee; the L1 fee shared once; bad answers are no price; none while a layer 2's sequencer is down or just back; a group never pays more than single exits; measuring never lists a token; ownership moves in two steps |
| `test/RuleBook.t.sol` | fuzz: swap limits never worse than the slippage from Chainlink or the pool; deposits only near Chainlink; a pushed pool runs nothing; a side that removes nothing can only send the fees out; the fees a condition reads are what Uniswap pays; which pools and hooks are refused |
| `test/invariant/Autopilot.invariant.t.sol` | invariants over random sequences of opens (a token pool and an ETH pool), market moves, pushes, runs, groups, pokes, transfers, unsubscribes, revoked approvals and cash-outs, also while a rule's money is away: no owner loses more in a run than its fee, gas and slippage; the Autopilot holds only its fees and held payouts; the PositionManager holds nothing; positions stay with their owners; plain positions are untouched; the rule list is consistent; waiting rules add up to what their owner holds; keepers and the protocol are paid within their caps |

`forge test` runs everything at everyday depth (fuzz 256 runs, invariants 64 sequences of 50 steps). `FOUNDRY_PROFILE=deep forge test` runs 10,000 fuzz runs and 500 invariant sequences of 100 steps.
