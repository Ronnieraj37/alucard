# Security review

The contracts were **reviewed by AI audit agents**, not by a professional auditor. This page lists what was found in
`SharedPositions` and `RuleHook`, what was done, and what was accepted. Every fix marked with a test can be checked with
`forge test --match-test <name>`.

| Review | On |
|---|---|
| 12 agents with different angles (Pashov's `solidity-auditor` skill) | the first version of shared positions |
| Krait quick audit (`krait-quick`: recon, detection, verification) | the same code |
| One more agent asked only to break the fixes | the fixed code |
| Mutation testing, stateful fuzzing against a model, gas sweeps, a mainnet fork | the final code and before |
| Real swaps on Ethereum Sepolia and Unichain Sepolia | the deployed code |

No finding let anyone take another LP's liquidity.

## Fixed

| Found | Fix | Test |
|---|---|---|
| A donation could overflow a fee debt and block everyone in a bucket (both contracts) | debts are 256 bits | `test_audit_aPoisonedFeeCounterBlocksNobody` |
| After a limit fill had used the gas, a chosen gas limit skipped a run | gas floor before the call; `NotEnoughGas` fails the swap | `test_audit_noGasLimitSkipsARun…` (3) |
| **Found on live Sepolia:** where state writes cost far more, limits of about 490k–740k skipped a run | a failure with no error data (out of gas) fails the swap, whatever gas costs | `test_sepolia_aRunThatRanOutOfGasFailsTheSwap`, live sweeps |
| Dust (30 wei far away or in an empty pool) took places in the queue | listed by value: $100 at Chainlink's price | `test_audit_cheapLiquidityIsNotListed`, `…dustInAnEmptyPoolIsNotListed` |
| Later buckets ran first | first come, first run (a list per level) | `test_audit_laterBucketsDoNotJumpTheQueue` |
| Borrowed liquidity or a push could unlist someone's bucket or limit order | value, not pool liquidity; a limit order only if also below its level when listed | `test_audit_anInflatedThresholdCannotUnlist`, `…aPushCannotUnlist`, `…flashLiquidityCannotUnlistALimitOrder` |
| `refresh` listed a bucket already crossed | refused | `test_audit_refreshDoesNotListACrossedBucket` |
| A round trip left a backlog that took up to 832 swaps to clear | a swap runs its own crossing first | `test_audit_aRoundTripDoesNotJamTheLevels`, `…aFarLeftoverIsSoonGone` |
| A leftover marker stayed after the last run | cleared | `test_audit_noStaleLeftoverAfterTheLastRun` |
| A broken price feed blocked leaving | prices are optional there | `test_audit_leavingWithABrokenFeed` |
| Dust listed during an outage stayed | unlisted later | `test_audit_dustIsUnlistedAfterAnOutage` |
| Heavy feeds could make a crossing be forgotten | higher gas floor for the price check | `test_audit_heavyFeedsForgetNothing` |
| A swap inside an ETH payout could skip runs through a lock | the lock was redundant and is gone | reentrancy tests in `SharedPositions.t.sol` |
| A token that calls out could have a limit order booked into a filled bucket | checked again after payment | `test_audit_aBucketFilledDuringThePaymentIsRefused` |
| Limit-order fee shares could add up to 1 wei too much (in the earlier hook too) | debts round up | none of its own (see mutations) |

A paid reward for `run` was also removed: it paid people to keep exits out of swaps.

## Accepted

- At most 3 runs per swap, shared with limit fills. $100 or more per group ahead of yours (which its owner can take back)
  delays your exit to later swaps or a `run`.
- Groups under $100 need `run`, which is unpaid.
- About 10k gas more for a swap through a pool with groups waiting.
- A swap that crosses an exit fails when it has too little gas.
- A failure of `SharedPositions` without error data counts as out of gas, so it would stop swaps that reach it. Its own
  errors and the PoolManager's have data; contracts are immutable.
- Nothing runs while the pool is outside the Chainlink band or Chainlink has no price. Inside the band a push can cross a level.

## How it was tested

- 225 Foundry tests, fuzzing included: a bucket pays each LP what their own position would have; everyone can always
  leave; a list model for the queue order.
- Mutation testing: 49 changes to the code in the last run (those that had survived before and those not yet tried), 46
  caught. Of the 3 survivors, one is caught by a test added since (`AlreadyFilled`), one is a redundant gas floor
  (`MIN_RUN_GAS`; the sweeps find no skip without it), and one is the 1 wei rounding above, which has no test.
- Gas sweeps: every gas limit from 150k to 900k in steps of 499 in Foundry, and 150k to 2.5M in steps of 10k simulated on
  both live testnets.
- A mainnet fork (real PoolManager, USDC and Chainlink, 30 LPs): all exits paid, 15 units of dust at most left over.
