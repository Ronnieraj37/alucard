# Invariant Map

> **Older than the code.** An AI review of commit `a334c45` (18 December 2026), kept as it was written. Since then the problems in
> [`audits/README.md`](../audits/README.md) were fixed and the Reactive Network keeper left this branch. Read `audits/README.md` for what holds now.

> Alucard v2 | 47 guards | 19 inferred single-contract | 6 cross-contract | 4 economic | 3 not enforced on-chain

---

## 1. Enforced Guards (Reference)

Per-call preconditions. Heading IDs below (`G-N`) are anchor targets from `x-ray.md` attack surfaces.

#### G-1
`if (msg.sender != address(poolManager) && msg.sender != address(positionManager)) revert WrongCaller();` · `src/Autopilot.sol:128` · Prevents arbitrary ETH donations to `Autopilot` outside Uniswap runs.

#### G-2
`if (msg.sender != address(positionManager)) revert WrongCaller();` · `src/Autopilot.sol:132` · Restricts Uniswap subscriber lifecycle hooks (`notifySubscribe`, `notifyUnsubscribe`, `notifyBurn`, `notifyModifyLiquidity`) to `PositionManager`.

#### G-3
`if (msg.sender != _ownerOf(id)) revert NotOwner();` · `src/Autopilot.sol:170` · Ensures only the ERC-721 position owner can overwrite a rule via `setRule`.

#### G-4
`if (!_subscribed(id)) revert NotSubscribed();` · `src/Autopilot.sol:171` · Requires the position to currently be subscribed to `Autopilot` before `setRule`.

#### G-5
`if (_plans[id].away) revert WhileAway();` · `src/Autopilot.sol:172` · Prevents `setRule` from resetting a rule while funds are parked in the away leg.

#### G-6
`config.slippage == 0 || config.slippage > MAX_SLIPPAGE || config.maxCostCents == 0 || config.legs > LEGS_PARK || (config.expiry != 0 && config.expiry <= block.timestamp) || (config.condition != address(0) && config.condition.code.length == 0)` · `src/Autopilot.sol:180-182` · Bounds rule configuration parameters and ensures external condition addresses have deployed code at rule creation.

#### G-7
`if (_isParking(id, owner)) revert InUse();` · `src/Autopilot.sol:184` · Prevents attaching a new rule directly to a position already serving as the second leg of the same owner's rule.

#### G-8
`if (book.worth(key, info.tickLower(), info.tickUpper(), liq) < minPosition) revert TooSmall();` · `src/Autopilot.sol:190` · Enforces minimum position USD value (`$10`) at rule creation so runs can cover gas costs.

#### G-9
`if (config.parkId == id || _ownerOf(config.parkId) != owner) revert NotOwner();` · `src/Autopilot.sol:204` · Ensures the second leg of a `LEGS_PARK` rule is a distinct position owned by the same owner.

#### G-10
`if (_isParking(config.parkId, owner) || _rules[config.parkId].owner == owner) revert InUse();` · `src/Autopilot.sol:205` · Prevents a position with an active rule or already parked role from being shared across multiple two-leg rules.

#### G-11
`if ((_follows(...) || _follows(...)) && !_approvedForAll(owner)) revert NotApproved();` · `src/Autopilot.sol:229-232` · Requires `isApprovedForAll` when attaching a price-following rule because re-centering mints new token IDs.

#### G-12
`if (msg.sender != address(poolManager) || !_locked) revert WrongCaller();` · `src/Autopilot.sol:303` · Ensures `unlockCallback` only executes inside `Autopilot`'s own `PoolManager.unlock()` call.

#### G-13
`if (actions & OrderState.ACT_REMOVE == 0 || actions & (OrderState.ACT_ADD | OrderState.ACT_MOVE) != 0) revert BadGroup();` · `src/Autopilot.sol:354` · Restricts `runTogether` members to pure exit/sell rules on the same pool and direction.

#### G-14
`if (job.rule.pool != pool) revert BadGroup();` · `src/Autopilot.sol:358` · Enforces single-pool homogeneity across all members of a `runTogether` batch.

#### G-15
`if (dir != zeroForOne) revert BadGroup();` · `src/Autopilot.sol:369` · Enforces single swap direction across all selling members of a `runTogether` batch.

#### G-16
`if (job.amount0 == 0 && job.amount1 == 0) revert Steps.NothingToMove();` · `src/Autopilot.sol:431` · Prevents zero-value runs from executing and charging fees or gas.

#### G-17
`if (cost * BPS > value * FEES_COST_BPS) revert NotWorthIt();` · `src/Autopilot.sol:451` · Caps fee-only compound/collection runs so keeper gas cost never exceeds 2% of collected fees.

#### G-18
`if (_ownerOf(id) != rule.owner || !_subscribed(id)) return OwnerChanged.selector;` · `src/Autopilot.sol:683` · Blocks rule execution if NFT ownership changed or Uniswap subscription ended without triggering `notifyUnsubscribe`.

#### G-19
`if (!_approved(rule.owner, id) || (_follows(side) && !_approvedForAll(rule.owner))) return NotApproved.selector;` · `src/Autopilot.sol:684` · Blocks execution if the owner revoked `Autopilot`'s ERC-721 approval.

#### G-20
`if (block.timestamp < uint256(side.lastRun) + MIN_GAP) return TooSoon.selector;` · `src/Autopilot.sol:692` · Enforces minimum 60-second cooldown between runs on the same side.

#### G-21
`if (armed == 0 || block.timestamp < uint256(armed) + uint256(side.holdMinutes) * 60) return NotHeldLongEnough.selector;` · `src/Autopilot.sol:695` · Ensures hold-duration conditions have been continuously armed via `poke` before running.

#### G-22
`if (!near) return PriceMoved.selector;` · `src/Autopilot.sol:700` · Halts execution whenever the pool tick diverges from Chainlink beyond the pair band (`200` or `50` ticks).

#### G-23
`if (msg.sender != prices.owner()) revert NotOwner();` · `src/RuleBook.sol:78` · Restricts hook whitelisting to `Prices.owner()`.

#### G-24
`if (!hookAllowed[address(key.hooks)]) revert PoolNotAllowed();` · `src/RuleBook.sol:92` · Prevents registering pools with unapproved hooks.

#### G-25
`if (!prices.isListed(Currency.unwrap(key.currency0)) || !prices.isListed(Currency.unwrap(key.currency1))) revert TokenNotAllowed();` · `src/RuleBook.sol:95` · Ensures every registered pool only contains Chainlink-listed tokens.

#### G-26
`if (!near || gap > uint256(slippage) * 10) revert PriceMoved();` · `src/RuleBook.sol:128` · Prevents liquidity additions (`putIn`/`open`) when pool spot price deviates from Chainlink beyond owner slippage.

#### G-27
`if (gasleft() < CONDITION_GAS + CONDITION_GAS / 63 + 10_000) revert LowGas();` · `src/RuleBook.sol:719` · Prevents keepers from gas-starving an `IAlucardCondition` staticcall into returning false.

#### G-28
`if (feeds[token].aggregator != address(0)) revert AlreadyListed();` · `src/Prices.sol:74` · Enforces append-only immutability for token Chainlink feeds.

#### G-29
`if (maxAge == 0 || feed.feedDecimals > 18 || feed.tokenDecimals > 18) revert BadFeed();` · `src/Prices.sol:77` · Bounds feed staleness config and prevents decimal scaling overflow.

#### G-30
`if (msg.sender != pendingOwner) revert NotOwner();` · `src/Prices.sol:92` · Enforces two-step ownership acceptance for `Prices`.

#### G-31
`if (answer <= 0 || uint256(answer) > type(uint96).max) return (false, 0);` · `src/Prices.sol:190` · Rejects non-positive or overflow-prone Chainlink answers.

#### G-32
`if (updatedAt > block.timestamp || block.timestamp - updatedAt > feed.maxAge) return (false, 0);` · `src/Prices.sol:191` · Rejects stale or future-dated Chainlink answers.

#### G-33
`return answer == 0 && since != 0 && block.timestamp >= since + SEQUENCER_GRACE;` · `src/Prices.sol:202` · Enforces L2 sequencer uptime and 1-hour post-restart grace period.

#### G-34
`if (!pm.isOperator(owner, address(this)) && pm.allowance(owner, address(this), c.toId()) < amount) revert NotApproved();` · `src/libraries/Steps.sol:122` · Prevents holding tokens in `PoolManager` unless `Autopilot` has approval to release them later.

#### G-35
`if (spent < amount) revert SlippageLimit();` · `src/libraries/Steps.sol:115` · Enforces full swap fill within the owner's slippage limit in `sell` (and `_fit` when not capped by `stopAt` at `Steps.sol:224`).

#### G-36
`if (pm.currencyDelta(address(posm), key.currency0) != 0 || pm.currencyDelta(address(posm), key.currency1) != 0) revert NotClean();` · `src/libraries/Steps.sol:267` · Requires zero leftover `PositionManager` deltas before every liquidity operation inside an unlock.

#### G-37
`if (legs == 2) { address other = IERC721(address(t.posm)).getApproved(id); if (other != address(0) && other != address(this)) revert NotApproved(); ... }` · `src/libraries/Steps.sol:165-167` · Prevents single-NFT helpers from hijacking a second parked position via `subscribe`.

#### G-38
`if (apr || feesApart) revert BadSide();` · `src/libraries/Steps.sol:173` · Prohibits `CHECK_APR` and fee-separating actions on `parkId` (second leg) because Uniswap does not notify `Autopilot` on that NFT.

#### G-39
`if (_locked) revert Locked();` · `src/base/ReentrancyLock.sol:14` · Prevents reentry into any `lock`-guarded `Autopilot` entry point.

#### G-40
`if (_keeper == address(0) && _cron != 0) revert NoKeeper();` · `src/reactive/ReactiveClock.sol:35` · Prevents starting the Reactive cron clock without a target keeper address.

#### G-41
`if (sender != clock) revert NotClock();` · `src/reactive/ReactiveKeeper.sol:45` · Restricts `tick` execution to callbacks originating from the configured `ReactiveClock`.

#### G-42
`if (msg.sender != owner) revert NotOwner();` · `src/reactive/ReactivePayer.sol:19` · Restricts `ReactiveClock.set` and `ReactivePayer.withdraw` to the backup keeper owner.

#### G-43
`if (msg.sender != provider) revert NotProvider();` · `src/reactive/ReactivePayer.sol:24` · Restricts `react`, `tick`, and `pay` to the configured Reactive Network system/proxy address.

#### G-44
`if (used > NEW_SLOT + storageGas + 1_000) storageGas = used - NEW_SLOT;` · `src/Prices.sol:159` · Monotonically updates cold `SSTORE` gas premium when EVM storage pricing increases.

#### G-45
`if (side.edge != 0 || side.lastRun != 0 || side.best != 0) revert InvalidSide();` · `src/RuleBook.sol:555` · Ensures user-supplied packed sides do not pre-seed contract-managed fields.

#### G-46
`if (!(_moves(sides[0]) || _moves(sides[1])) || !(_moves(sides[2]) || _moves(sides[3]))) revert InvalidLeg();` · `src/RuleBook.sol:659` · Ensures two-leg rules can transition in both directions.

#### G-47
`if (side.repeat && leaves) revert InvalidSide();` · `src/RuleBook.sol:591` · Prevents a side that removes 100% of liquidity without re-adding from being marked repeating.

---

## 2. Inferred Invariants (Single-Contract)

#### I-1

`Conservation` · On-chain: **Yes**

> `_ids` and `_at` maintain a strict bijection for all active rules (`_at[id] > 0 ↔ _rules[id].owner != address(0)` and `_ids[_at[id] - 1] == id`).

**Derivation** — `Δ-pair: src/Autopilot.sol:235-236 ↔ src/Autopilot.sol:253-258` (`_set` pushes and sets `_at[id] = _ids.length`; `_end` swap-and-pops `_ids` and deletes `_at[id]`; `_adopt` at `576-582` moves `_at` in place). All write sites (`_set`, `_end`, `_adopt`) preserve the 1-based index invariant.

**If violated** — `_end` underflows `_at[id] - 1` or corrupts `_ids`, bricking rule removal or double-listing rules in `Scanner.scan`.

#### I-2

`Conservation` · On-chain: **Yes**

> `earned[c]` accurately tracks uncollected protocol fees held by `Autopilot`, and `collect(c)` transfers and zeroes the exact accumulated sum.

**Derivation** — `Δ-pair: src/Autopilot.sol:473 ↔ src/Autopilot.sol:620-622` (`_cut` adds `toUs` to `earned[c]` from tokens already held in `Autopilot`; `collect` zeroes `earned[c]` before `currency.transfer(treasury, amount)`). Checked all write sites of `earned` (`473`, `621`).

**If violated** — Protocol fee insolvency or trapped fee balances inside `Autopilot`.

#### I-3

`Conservation` · On-chain: **Yes**

> `owed[to][c]` accurately tracks failed payouts retained in `Autopilot`, and `withdraw(c, to)` zeroes `owed[msg.sender][c]` before transferring.

**Derivation** — `Δ-pair: src/Autopilot.sol:640 ↔ src/Autopilot.sol:613-615` (`_send` increments `owed[to][c]` on failed transfer; `withdraw` zeroes `owed[msg.sender][c]` before `currency.transfer`). Checked all write sites of `owed` (`614`, `640`).

**If violated** — Users could drain another user's held payouts or lose failed deliveries permanently.

#### I-4

`Conservation` · On-chain: **No**

> Between runs, `Autopilot` holds only `earned` and `owed` (per `audits/README.md`: "Between runs Autopilot holds only protocol fees (`earned`) and payouts that could not be delivered (`owed`)"), while `PoolManager` waiting balances (`LEGS_WAIT`) match `plan.held0`/`plan.held1`.

**Derivation** — `NatSpec: audits/README.md:33` + `Δ-pair: src/Autopilot.sol:529-530 ↔ src/Autopilot.sol:421-423, 603` (`_move` mints `plan.held0`/`plan.held1` to `owner` in `PoolManager`; `_takeOut` releases `held0`/`held1`, **but** `Autopilot.cashOut` at `603` calls `Steps.release(..., type(uint256).max, to)` directly without clearing or updating `_plans[id].held0`/`held1`).

**If violated** — An owner with multiple waiting rules on the same token who calls `cashOut` leaves stale `plan.held0`/`plan.held1` amounts on active rules, allowing a subsequent run to pull tokens belonging to another rule or fail unexpectedly.

#### I-5

`Bound` · On-chain: **Yes**

> Protocol fee per run never exceeds `FEE_CAP` (`100e8` = $100) and uses the action-specific rate (`15 bps` exit, `5 bps` move/add, `200 bps` fee-only).

**Derivation** — `guard-lift: src/Autopilot.sol:456` (`uint256 fee = _min(value * feeBps / BPS, FEE_CAP);`; checked all write sites of `earned` — only `_cut` called from `_charge` writes fees).

**If violated** — Owners could be overcharged beyond the documented $100 fee ceiling.

#### I-6

`Bound` · On-chain: **Yes**

> Runner gas reimbursement per run is capped at `min(cost, maxCostCents * 1e6, value * MAX_COST_BPS / BPS)` (`<= 10%` of moved value and `<= maxCostCents`).

**Derivation** — `guard-lift: src/Autopilot.sol:457` (`cost = _min(_min(cost, uint256(job.rule.maxCostCents) * 1e6), value * MAX_COST_BPS / BPS);`; sole cost calculation site in `_charge`).

**If violated** — Malicious or volatile gas conditions could drain more than 10% of a position or violate the owner's signed dollar cap.

#### I-7

`Bound` · On-chain: **Yes**

> Every active rule's `slippage` satisfies `1 <= slippage <= MAX_SLIPPAGE` (`100`, ~10%) and `maxCostCents > 0`.

**Derivation** — `guard-lift: src/Autopilot.sol:180` (`config.slippage == 0 || config.slippage > MAX_SLIPPAGE || config.maxCostCents == 0`; checked all write sites of `_rules[id]` — `_set` at `234`, `_move` at `552` preserves rule fields, `_afterRun` at `570` updates sides/feesSince only, `_adopt` at `577` copies existing rule).

**If violated** — Unbounded swap slippage or zero-cost cap could allow sandwich extraction.

#### I-8

`Bound` · On-chain: **Yes**

> `Prices.feeds[token]` is append-only: once a token's Chainlink aggregator is listed, it can never be overwritten or removed.

**Derivation** — `guard-lift: src/Prices.sol:74` (`if (feeds[token].aggregator != address(0)) revert AlreadyListed();`; sole write site of `feeds[token]` is `Prices.sol:80`).

**If violated** — A compromised `Prices` owner could swap out an existing token's oracle feed and manipulate valuations for live rules.

#### I-9

`Bound` · On-chain: **Yes**

> `RuleBook.hookAllowed[hook]` is append-only (`hookAllowed[address(0)] = true` at deploy, `allowHook` only sets `true`).

**Derivation** — `guard-lift: src/RuleBook.sol:73, 79` (checked all write sites of `hookAllowed`: constructor and `allowHook` only assign `true`).

**If violated** — Disabling an already-allowed hook could unexpectedly brick registered pools.

#### I-10

`Bound` · On-chain: **No**

> `Prices.storageGas` reflects only real EVM `SSTORE` pricing above `NEW_SLOT` (`22,100`) and is bounded against artificial inflation.

**Derivation** — `guard-lift: src/Prices.sol:154-159` (`measureStorage()` is `public` and sets `storageGas = used - NEW_SLOT` if `used > NEW_SLOT + storageGas + 1_000`; sole write site at `159`, with no upper cap or access restriction).

**If violated** — A caller supplying an exact gas stipend that triggers EIP-150 63/64ths or cold-access overhead differences, or future gas-schedule edge cases, could permanently inflate `storageGas` (which is monotonically non-decreasing) and increase runner charges up to `maxCostCents` / `10%`.

#### I-11

`Ratio` · On-chain: **Yes**

> In `Autopilot._cut`, `toUs` and `toRunner` are prorated proportionally to `(w + x) / value` and split between liquidity (`w`) and fees (`x`) without underflow.

**Derivation** — `src/Autopilot.sol:469-477` (`toUs = FullMath.mulDiv(w + x, fee, value)`, `toRunner = FullMath.mulDiv(w + x, cost, value)`, `fromW = _min(both - fromX, w)`; both `fee` and `cost` are bounded so `fee + cost <= 11.5%` of `value`, ensuring `both <= w + x` modulo rounding).

**If violated** — Fee deduction could underflow `x - (both - fromW)` or over-deduct from one currency relative to its USD share.

#### I-12

`Ratio` · On-chain: **Yes**

> In `Autopilot._together`, cumulative pro-rata share calculation (`upTo = FullMath.mulDiv(got, sold, total); delta = upTo - paid`) distributes `100%` of swap proceeds `got` across selling members with zero dust left in `Autopilot` and `0` assigned to non-sellers (`parts[i].sells == 0`).

**Derivation** — `src/Autopilot.sol:383-391` (`sold` accumulates `parts[i].sells`; when `parts[i].sells == 0`, `sold` is unchanged so `upTo == paid` and `upTo - paid == 0`; at `i == n - 1`, `sold == total` so `upTo == got`).

**If violated** — Non-selling group members could receive rounding dust or total payouts could exceed/leave behind `got` in `Autopilot`.

#### I-13

`StateMachine` · On-chain: **Yes**

> `RuleBook.poolCount` increases strictly monotonically (`1..type(uint24).max`) and `poolIndexOf[id]` is a one-shot latch from `0` to `index`.

**Derivation** — `edge: src/RuleBook.sol:91, 98-100` (`if (index != 0) return index; ... index = ++poolCount; poolIndexOf[id] = index;`; no delete or decrement path exists).

**If violated** — Pool indices in active rules (`rule.pool`, `plan.otherPool`) could point to the wrong `PoolKey`.

#### I-14

`StateMachine` · On-chain: **Yes**

> A `Rule` side transitions monotonically from active (`checker != CHECK_OFF`) to disabled (`CHECK_OFF`) via `OrderState.clear()` when `repeat == false` or `runsLeft` reaches `0`, and cannot re-enable itself without `setRule` / `notifySubscribe`.

**Derivation** — `edge: src/RuleBook.sol:198-206, 223` (`afterRun` / `afterMove` call `side.clear()` once runs are exhausted; `_bothOff` triggers `_end(job.id)` at `Autopilot.sol:549, 564`).

**If violated** — Exhausted rules would continue executing or remain active in `_ids`.

#### I-15

`StateMachine` · On-chain: **Yes**

> `Prices.pendingOwner` → `owner` follows a two-step latch where `pendingOwner` is cleared upon `acceptOwnership()`.

**Derivation** — `edge: src/Prices.sol:87, 92-93` (`pendingOwner = to` → `if (msg.sender != pendingOwner) revert NotOwner(); (owner, pendingOwner) = (msg.sender, address(0));`).

**If violated** — Mistyped ownership transfer could immediately brick `Prices` and `RuleBook.allowHook`.

#### I-16

`StateMachine` · On-chain: **Yes**

> `ReentrancyLock._locked` acts as a transient per-transaction execution lock (`false → true → false`), blocking nested calls to `setRule`, `run`, `runTogether`, `poke`, `cashOut`, `withdraw`, and `collect`.

**Derivation** — `edge: src/base/ReentrancyLock.sol:13-18` (checked all entry points carrying `lock` modifier in `Autopilot.sol`).

**If violated** — Reentrancy through ERC-777/token callbacks or `IAlucardCondition` / `PositionManager` subscriber hooks could corrupt rule state mid-run.

#### I-17

`Temporal` · On-chain: **Yes**

> A rule with `expiry != 0` cannot be poked or run after `block.timestamp > rule.expiry`.

**Derivation** — `temporal: src/Autopilot.sol:181, 294, 678` (`_set` requires `expiry > block.timestamp`, `poke` reverts with `NothingToPoke`, `whyNot` returns `Expired.selector` checked by `_runOne` and `_together`).

**If violated** — Stale expired rules could be executed by keepers long after user intent lapsed.

#### I-18

`Temporal` · On-chain: **Yes**

> Each side enforces at least `MIN_GAP` (`60` seconds) between consecutive executions, and `OrderState._minutes` rounds timestamps up to minutes so stored `lastRun` is never earlier than actual `block.timestamp`.

**Derivation** — `temporal: src/Autopilot.sol:692` + `src/libraries/OrderState.sol:165-171` (`block.timestamp < uint256(side.lastRun) + MIN_GAP`, updated at `afterRun`/`afterMove`/`_started` before `encodeSide`).

**If violated** — Repeating rules could execute multiple times within the same block or minute.

#### I-19

`Temporal` · On-chain: **No**

> A hold timer (`armedLower` / `armedUpper`) is only valid while the condition holds and resets when the condition turns false, and resets when a rule's range or leg changes.

**Derivation** — `temporal: src/Autopilot.sol:295-296, 548, 571-572` + `src/RuleBook.sol:242-248` (`_move` clears both `armedLower`/`armedUpper`; `_afterRun` clears the side that ran, **but** `_follow` changes the position's range without clearing the *opposite* side's `armed` timestamp, and `poked` resets `armed` only when `!_met(look, MODE_ANY) && _canJudge(...)` — if `CHECK_APR` is unjudgeable during the first `MIN_APR_TIME` (1 hour) after fee collection, `armed` cannot be reset via `poke` until 1 hour elapses).

**If violated** — An armed hold timestamp can remain stale across a range re-center (`_follow`) or stay armed while `CHECK_APR` is temporarily unjudgeable.

---

## 3. Inferred Invariants (Cross-Contract)

#### X-1

On-chain: **Yes**

> When `Autopilot._runOne` executes a price-following rule (`_follow`), `_newId` is subscribed to `Autopilot` via `PositionManager.subscribe`, triggering `notifySubscribe` → `_adopt(from, to)` which transfers the rule record without losing `_ids`/`_at` integrity.

**Caller side** — `src/Autopilot.sol:269-275, 505, 576-584` — `_follow` sets transient `_newId`, `run()` sets `_adopting = id` and calls `INotifier(positionManager).subscribe(newId, address(this), "")`.

**Callee side** — `src/Autopilot.sol:142-143` — `notifySubscribe` checks `if (_adopting != 0) return _adopt(_adopting, id);`, and `_afterRun` clears `_newId = 0` at `566` if the rule ended after that run.

**If violated** — If `_adopt` ran for an ended rule or failed to clear `_adopting`, the new position could inherit a dead rule or hijack a subsequent subscription.

#### X-2

On-chain: **Yes**

> `RuleBook.allowHook` trusts `Prices.owner()` as its sole authorization source, kept synchronized with `Prices` two-step ownership transfer.

**Caller side** — `src/RuleBook.sol:77-79` — `if (msg.sender != prices.owner()) revert NotOwner();`.

**Callee side** — `src/Prices.sol:86-95` — `owner` is initialized in constructor and updated solely via `acceptOwnership()`.

**If violated** — Stale owner cache in `RuleBook` would grant hook-approval power to a retired admin.

#### X-3

On-chain: **Yes**

> Every pool stored in `RuleBook._pools[index]` contains only tokens listed in `Prices` and hooks approved at registration time, and `Autopilot` only stores rules referencing valid `RuleBook` pool indices.

**Caller side** — `src/Autopilot.sol:187, 207, 410` — `_set` obtains `pool` and `other` solely from `book.registerPool(key)`.

**Callee side** — `src/RuleBook.sol:88-102` — `registerPool` enforces `hookAllowed[key.hooks]`, `sqrtPriceX96 != 0`, and `prices.isListed` for both currencies.

**If violated** — `Autopilot` could run rules on unlisted tokens lacking Chainlink feeds, causing `valueOf` or `_prices` to revert or misprice.

#### X-4

On-chain: **Yes**

> `Autopilot` and `Steps` enforce that `PositionManager` holds zero currency deltas in `PoolManager` prior to every liquidity action inside an unlock (`Steps._clean`).

**Caller side** — `src/Autopilot.sol:267-284` — `run` and `runTogether` always open a fresh `poolManager.unlock()`, and `Steps._take`/`_deposit` call `_clean(posm, key)` at `Steps.sol:201, 241`.

**Callee side** — `src/libraries/Steps.sol:265-271` — reads `pm.currencyDelta(address(posm), currency0/1)` and reverts `NotClean()` if non-zero.

**If violated** — Leftover deltas from an external caller or callback could cause `Autopilot`'s settlement to pay someone else's `PositionManager` debt.

#### X-5

On-chain: **No**

> `Autopilot.setRule` and `Autopilot.whyNot` ensure `Steps.checkNeeds` prerequisites remain satisfied before every run, including second-position approval isolation and `PoolManager` allowance sufficiency.

**Caller side** — `src/Autopilot.sol:214-223, 684-691` — `_set` checks `Steps.checkNeeds`; `whyNot` checks `_ownerOf(parkId)` and `_approved(rule.owner, parkId)`.

**Callee side** — `src/libraries/Steps.sol:163-190` — `checkNeeds` checks `getApproved(id)` for single-NFT helper isolation (at rule creation only) and checks `pm.allowance(...) == 0` (non-zero presence, not exact amount) for `LEGS_WAIT`; `Autopilot.whyNot` does NOT re-check `getApproved(id)` for another approved address if `isApprovedForAll` is also set, nor does `whyNot` check `PoolManager` allowance sufficiency for `LEGS_WAIT` return runs.

**If violated** — A `LEGS_WAIT` rule with an insufficient finite `PoolManager` allowance passes `setRule`, and a single-position approval added after `setRule` (while `isApprovedForAll` remains true) is not blocked by `whyNot`.

#### X-6

On-chain: **Yes**

> `ReactiveKeeper.tick` executes only `Autopilot` permissionless entry points (`Scanner.scan`, `Autopilot.run`, `Autopilot.poke`) and cannot alter rules, steal funds, or bypass `Autopilot.whyNot` checks.

**Caller side** — `src/reactive/ReactiveKeeper.sol:63-85` — `_look` calls `scanner.scan`, `pilot.run`, and `pilot.poke` with `try/catch` and `RESERVE` gas retention.

**Callee side** — `src/Autopilot.sol:267, 289, 313-314` — `run` enforces `whyNot` and sends proceeds strictly to `rule.owner`, `treasury`, and `payTo` (`ReactiveKeeper.owner`).

**If violated** — Compromise of Reactive Network callback delivery could tamper with user positions or redirect payouts.

---

## 4. Economic Invariants

#### E-1

On-chain: **Yes**

> For every `run` or `runTogether`, owner proceeds + protocol fee (`earned`) + runner cost (`payTo`) conserve 100% of tokens withdrawn from Uniswap / `PoolManager`, and `Autopilot` retains zero residual user funds (`owed` only on failed delivery).

**Follows from** — `I-2` + `I-3` + `I-11` + `I-12` + `X-4`

**If violated** — Dust or swapped tokens leak into `Autopilot` or across users in `runTogether`.

#### E-2

On-chain: **Yes**

> Protocol fees and runner gas payouts are strictly bounded (`fee <= min(0.15% / 0.05% / 2% of value, $100)` and `cost <= min(10% of value, maxCostCents)`), and fee-only runs cannot occur unless `cost <= 2%` of collected fees.

**Follows from** — `I-5` + `I-6` + `I-11`

**If violated** — Keepers or protocol fees could extract excessive value from small or fee-only executions.

#### E-3

On-chain: **No**

> No run or condition evaluation executes when the pool price is manipulated outside its Chainlink band (`200` / `50` ticks), and runner gas cost is priced accurately at fair on-chain `storageGas`.

**Follows from** — `I-10` + `I-19` + `X-3`

**If violated** — Inflated `storageGas` in `Prices` (`I-10`) lets runners charge higher gas payouts (within owner caps), and stale hold timers (`I-19`) can allow execution without the full intended hold duration after a range shift.

#### E-4

On-chain: **Yes**

> Only the position owner (or `isApprovedForAll` operator) can direct funds between two positions (`LEGS_PARK`) or mint/re-center positions, preventing single-position NFT helpers from draining a sibling position.

**Follows from** — `I-7` + `X-1` + `X-5`

**If violated** — A helper approved for one NFT could redirect liquidity from another NFT owned by the same wallet.
