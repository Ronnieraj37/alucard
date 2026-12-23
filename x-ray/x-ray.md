# X-Ray Report

> **Older than the code.** An AI review of commit `a334c45` (18 December 2026), kept as it was written. Since then the problems in
> [`audits/README.md`](../audits/README.md) were fixed and the Reactive Network keeper left this branch. Read `audits/README.md` for what holds now.

> Alucard v2 | 2,004 in-scope nSLOC (2,358 `src/` total) | `a334c45` (`main`) | Foundry | 18/12/26

---

## 1. Protocol Overview

**What it does:** Non-custodial automation layer for Uniswap v4 LP positions where owners keep their position NFTs in their wallets, attach packed 256-bit trigger/action rules via Uniswap's subscriber hook, and allow permissionless keepers to execute rebalances, exits, fee compounds, or cross-pool moves within Chainlink-bounded slippage and fee limits.

- **Users**: Uniswap v4 LPs (attach/modify rules, hold NFTs); permissionless keepers and `ReactiveKeeper` (poke/execute due rules for gas reimbursement + 20% margin); `Prices` owner multisig (append-only token feeds and hook allowlist).
- **Core flow**: Owner approves `Autopilot` on `PositionManager` and calls `PositionManager.subscribe(id, Autopilot, config)` → keeper calls `Autopilot.run()` / `runTogether()` → `Autopilot` unlocks `PoolManager`, executes `Steps` via `delegatecall`, settles fees/gas, and returns position/proceeds to owner.
- **Key mechanism**: Packed `OrderState.Side` bitfields (two conditions combined via `AND`/`OR`, optional hold timer and trailing high/low watermark) paired with Chainlink band validation (`200` ticks normal, `50` ticks stable) and tick-walking `MixPlanner` swap stops.
- **Token model**: Non-custodial ERC-721 Uniswap v4 LP positions, arbitrary ERC-20/native ETH tokens listed in `Prices`, and Uniswap `PoolManager` ERC-6909 claims for `LEGS_WAIT` rules.
- **Admin model**: `Autopilot` and `RuleBook` are immutable and non-pausable with no admin; `Prices` has a two-step `owner` (multisig) that can only append token feeds and allow hooks in `RuleBook`; `ReactiveClock`/`ReactiveKeeper` have an `owner` controlling only their own ETH gas deposit.

For a visual overview of the protocol's architecture, see the [architecture diagram](architecture.svg).

### Contracts in Scope

| Subsystem | Key Contracts | nSLOC | Role |
|-----------|--------------|------:|------|
| Core Execution & Locks | `Autopilot`, `ReentrancyLock` | 616 | Rule registry, Uniswap subscriber hooks, `PoolManager` unlock orchestration, fee/payout accounting |
| Rules & Pricing | `RuleBook`, `Prices`, `Scanner` | 726 | Condition evaluation, packed rule validation, Chainlink band/USD/gas pricing, keeper lens |
| Execution Libraries | `Steps`, `MixPlanner`, `OrderState`, `PriceMath` | 536 | `delegatecall` liquidity/swap/ERC-6909 settlement steps, tick-walking swap planner, bitfield packing |
| Reactive Backup Keeper | `ReactiveClock`, `ReactiveKeeper`, `ReactivePayer` | 126 | Optional Reactive Network cron trigger and cursor-based permissionless keeper wrapper |

*(Excludes `src/interfaces/*` (294 nSLOC) and `src/testnet/*` (59 nSLOC); `script/DeployBase.s.sol` audited separately as deployment config.)*

### How It Fits Together

The core trick: `Autopilot` never holds user positions between runs—it attaches as a Uniswap v4 `ISubscriber` on `PositionManager`, verifies every precondition at execution inside its own `PoolManager.unlock()`, and delegates swaps and liquidity updates to `Steps` via `delegatecall`.

### Attaching a Rule

```
Owner ──▶ PositionManager.subscribe(id, Autopilot, abi.encode(Config))
            └─▶ Autopilot.notifySubscribe(id, data)
                  ├─▶ _end(id)                          // clears any prior owner's rule
                  └─▶ _set(id, owner, data)
                        ├─▶ RuleBook.registerPool(key)  // verifies hookAllowed + listed tokens
                        ├─▶ RuleBook.worth(...) >= $10
                        ├─▶ Steps.checkNeeds(...)       // checks ERC721/PM approvals & rule validity
                        └─▶ RuleBook.start(...)         // initializes edge, lastRun, trailing watermark
```

### Single Run (`run`)

```
Keeper ──▶ Autopilot.run(id, upper, payTo)              [lock]
             └─▶ PoolManager.unlock(...)
                   └─▶ Autopilot.unlockCallback() → _runOne()
                         ├─▶ whyNot(id, upper) == 0     // owner, subscribed, approval, MIN_GAP, hold, Chainlink band, met()
                         ├─▶ Steps.takeOut() / release()
                         ├─▶ _charge()                  // Prices.runCost() + protocol fee (earned) + runner payout
                         ├─▶ Steps.sell()               // optional swap within RuleBook.swapLimit()
                         ├─▶ _move() / _follow() / Steps.putIn()
                         │     └─▶ MixPlanner.plan()    // walks PoolManager tick bitmap for exact swap stop
                         └─▶ _afterRun() + _send()      // sends remainder to owner (or owed on fail)
             └─▶ [if _newId != 0] PositionManager.subscribe(_newId, Autopilot, "") → _adopt()
```

### Batched Exit (`runTogether`)

```
Keeper ──▶ Autopilot.runTogether(group, upper, payTo)   [lock]
             └─▶ PoolManager.unlock(...) → _together()
                   ├─▶ loop group[i]: skip if whyNot != 0; require exit-only, same pool & swap dir
                   │     ├─▶ Steps.takeOut() + _charge(Member) + strictest RuleBook.swapLimit()
                   │     └─▶ _afterRun()
                   ├─▶ Steps.sell(total, strictestLimit) // single aggregated swap across all sellers
                   └─▶ pro-rata FullMath.mulDiv distribution + _send() to each member owner
```

---

## 2. Threat & Trust Model

### Protocol Threat Profile

> Protocol classified as: **DEX / AMM (Uniswap v4 Automation)** with **Yield Aggregator / Keeper Execution** characteristics

The protocol manipulates concentrated liquidity positions, executes swaps, and moves capital across pools and `PoolManager` claims based on pool ticks, fee accrual, and external condition contracts. Primary threats center on MEV/in-band price manipulation, multi-leg/callback state consistency, oracle freshness/pricing, and keeper gas/fee accounting.

### Actors & Adversary Model

| Actor | Trust Level | Capabilities |
|-------|-------------|-------------|
| `Position Owner` | Bounded (own NFTs & condition) | Attaches/updates rules (`PositionManager.subscribe`, `Autopilot.setRule`), supplies arbitrary `IAlucardCondition`, withdraws `owed` and `PoolManager` claims (`cashOut`). |
| `Keeper / Caller` | Untrusted | Calls permissionless `run`, `runTogether`, `poke`, `measureStorage`, `registerPool` at chosen block, order, and batch composition; receives gas cost + 20% margin to `payTo`. |
| `Prices Owner` | Trusted (multisig, append-only) | Calls `Prices.list` (instant, permanent per token), `RuleBook.allowHook` (instant, permanent), `Prices.transferOwnership` (2-step). Cannot pause, upgrade, or touch positions. |
| `Reactive Network` | Bounded (backup trigger only) | Calls `ReactiveClock.react`, `ReactiveKeeper.tick`, `ReactivePayer.pay` (`onlyProvider`); holds no authority over `Autopilot` positions or rules. |

**Adversary Ranking**:
1. **MEV Searcher / In-Band Price Manipulator** — Can push pool ticks within the Chainlink band (`200`/`50` ticks) or sandwich `Autopilot` swaps and `poke` checks.
2. **Malicious / Opportunistic Keeper** — Controls transaction timing, `runTogether` batch membership/ordering, gas stipends, and `measureStorage` calls.
3. **Malicious Position Owner / Helper** — Attempts cross-position hijacking via single-NFT approvals, malicious `IAlucardCondition` callbacks, or non-standard token/hook interactions.
4. **Compromised `Prices` Owner** — Can permanently list a malicious/broken feed for an unlisted token or whitelist a malicious Uniswap v4 hook.

See [entry-points.md](entry-points.md) for the full permissionless entry point map.

### Trust Boundaries

- **`Prices` Admin Boundary (`Prices.sol:73-95`, `RuleBook.sol:77-81`)** — Two-step ownership transfer (`acceptOwnership`) protects seat changes, while `list` and `allowHook` execute instantly with no timelock and cannot be undone. *Git signal: `Prices.sol` touched in top fix commit `557300b` (score 18).*
- **`Autopilot` ↔ `PositionManager` Boundary (`Autopilot.sol:142-166`, `Steps.sol:163-175`)** — Trusts Uniswap `PositionManager` for `ownerOf`, `getApproved`, `subscriber`, and liquidity/fee deltas, while `Autopilot` remains non-pausable and non-upgradeable. *Git signal: `Autopilot.sol` and `Steps.sol` touched in `557300b` (score 18) and `2bb927f`.*
- **`RuleBook` ↔ External Condition & Oracles (`RuleBook.sol:718-732`, `Prices.sol:186-206`)** — Isolates untrusted `IAlucardCondition` behind a `200,000` gas `staticcall` (`LowGas` guard) and isolates Chainlink/`IL1FeeOracle` calls behind staleness/range checks (`IL1FeeOracle` lacks `try/catch`).

### Key Attack Surfaces

- **Waiting-token `cashOut` vs. `plan.held0`/`held1` accounting** &nbsp;&#91;[I-4](invariants.md#i-4)&#93; — `Autopilot.cashOut:591-605` releases `type(uint256).max` of the owner's `PoolManager` ERC-6909 balance without updating `_plans[id].held0`/`held1`; worth tracing when an owner holds multiple `LEGS_WAIT` rules in the same token.

- **Public `Prices.measureStorage()` gas premium monotonicity** &nbsp;&#91;[I-10](invariants.md#i-10), [E-3](invariants.md#e-3)&#93; — `Prices.measureStorage:149-160` is permissionless and permanently increases `storageGas` whenever measured `SSTORE` gas exceeds `NEW_SLOT + storageGas + 1_000`; worth checking whether EIP-150 or gas-limit edge cases allow premature inflation.

- **Second-position approval & post-`setRule` approval drift** &nbsp;&#91;[G-37](invariants.md#g-37), [X-5](invariants.md#x-5)&#93; — `Steps.checkNeeds:165-167` checks `getApproved(id)` at rule creation, while `Autopilot.whyNot:683-691` checks `_approved(rule.owner, id)` and `parkId`; worth confirming whether granting a single-NFT approval after `setRule` (alongside `isApprovedForAll`) or changing ownership of `parkId` creates edge cases.

- **Cross-pool / `runTogether` batch execution & swap limits** &nbsp;&#91;[G-13](invariants.md#g-13), [I-12](invariants.md#i-12)&#93; — `Autopilot._together:342-397` aggregates swaps across rules sharing a pool/direction using the strictest member's `swapLimit`; worth tracing behavior when one member reverts mid-loop, has `sells == 0`, or when a fee-on-transfer/rebasing token or custom hook executes.

- **Trailing watermark & hold timer updates across runs** &nbsp;&#91;[G-21](invariants.md#g-21), [I-19](invariants.md#i-19)&#93; — `RuleBook._startTrail:254-260` reverts `NoPrice()` if the pool is outside the Chainlink band during `afterRun` / `_started`, and `_afterRun` clears only the executed side's `armed` timer; worth checking whether a run's own swap or `_follow` re-centering leaves stale hold state or blocks exits.

- **Uncollected fee / `LEGS_PARK` accounting & `notifyBurn` lock flag** &nbsp;&#91;[G-2](invariants.md#g-2), [I-16](invariants.md#i-16)&#93; — `Autopilot.notifyBurn:156-159` and `notifyModifyLiquidity:163-166` branch on `_locked` to distinguish `Autopilot`'s own liquidity changes from owner actions; worth confirming no external callback inside `unlockCallback` can burn or modify a subscribed position while `_locked` is true.

- **Fee tier & L1 gas oracle edge cases in `_charge` / `gasCost`** &nbsp;&#91;[G-17](invariants.md#g-17), [I-5](invariants.md#i-5), [I-6](invariants.md#i-6)&#93; — `Autopilot._charge:442-463` selects fee tiers based on `actions` and `removeBps`, and `Prices.gasCost:125-127` calls `IL1FeeOracle.getL1FeeUpperBound` without `try/catch`; worth tracing partial removals (`removeBps = 1`) and `l1Fee` reverts or ETH oracle failures.

### Protocol-Type Concerns

**As a DEX / AMM automation protocol:**
- `MixPlanner.plan:72-89` caps tick-bitmap walking at `MAX_STEPS = 32` and assumes constant `lpFee`/`protocolFee` from `slot0`; pools with dynamic-fee hooks or >32 initialized ticks between price and mix stop may leave residual tokens unswapped.
- `RuleBook.mixFor:431-457` and `MixPlanner._after:113-127` use `SqrtPriceMath` rounding and 48-iteration bisection; worth checking extreme tick ranges (`MIN_TICK`/`MAX_TICK`) and near-zero liquidity pools.

**As a Yield / Keeper execution system:**
- `Autopilot._cut:465-478` prorates fees and gas cost by `value` across `token0` and `token1` and falls back to `owed[to][c]` if a token transfer or `PAYOUT_GAS = 30_000` ETH call fails; non-standard ERC-20 tokens returning `false` are caught, whereas reverting `transfer` calls route to `owed`.

### Temporal Risk Profile

**Deployment & Initialization:**
- `DeployBase.s.sol:120-132` deploys `Prices` with deployer `msg.sender` as temporary `owner`, lists 5 Base tokens, registers pools, and calls `prices.transferOwnership(owner)` — `PRICES_OWNER` must call `acceptOwnership()` before `list` / `allowHook` authority leaves the deployer key.

**Market Stress:**
- `Prices._answer:186-196` and `_sequencerUp:199-206` fail closed (`ok = false`), halting `Autopilot.run` (`PriceMoved`/`NoPrice`) whenever any token's Chainlink feed is stale (`> 1h` volatile / `> 26h` stable), L2 sequencer is down or within `1h` grace, or pool tick deviates beyond `BAND` (`200` / `50` ticks).

### Composability & Dependency Risks

**Dependency Risk Map:**

> **Uniswap v4 `PoolManager` & `PositionManager`** — via `Autopilot`, `RuleBook`, `Steps`, `MixPlanner`
> - Assumes: Non-malicious ERC-721 `ownerOf`/`getApproved`/`subscriber` state, accurate `BalanceDelta` / `FeeGrowth` / `slot0`, and single-unlock isolation via `Steps._clean`.
> - Validates: `msg.sender == positionManager` / `poolManager`, `Steps._clean` checks `currencyDelta(posm) == 0`, `hookAllowed[key.hooks]`.
> - Mutability: Immutable core Uniswap v4 deployments.
> - On failure: Reverts transaction.

> **Chainlink `IAggregatorV3` & Sequencer Feed** — via `Prices._answer`, `Prices._sequencerUp`
> - Assumes: Positive answer `<= type(uint96).max`, accurate `updatedAt` and `decimals() <= 18`, valid L2 sequencer feed (`0 = up`).
> - Validates: `try/catch` around `latestRoundData()`, `answer > 0 && answer <= uint96.max`, `updatedAt <= block.timestamp`, `age <= maxAge`, `SEQUENCER_GRACE = 1 hours`.
> - Mutability: Immutable feed addresses per token in `Prices`; Chainlink aggregators are governed off-chain.
> - On failure: Fails closed (`ok = false`), blocking `run` and `whyNot` until fresh/up.

> **OP Stack `IL1FeeOracle`** — via `Prices.gasCost:126`
> - Assumes: `getL1FeeUpperBound(400)` returns accurate L1 posting fee in wei without reverting.
> - Validates: NONE (no `try/catch` or upper bound beyond `Autopilot._charge` caps).
> - Mutability: OP Stack predeploy (`0x4200...000F`).
> - On failure: Reverts `gasCost`, blocking all `Autopilot.run` / `runTogether` executions when `l1Fee != address(0)`.

> **User `IAlucardCondition`** — via `RuleBook._askCondition:718-732`
> - Assumes: Untrusted contract implementing `isMet(address,uint256,bool) returns (bool)`.
> - Validates: `code.length > 0` at `_set`, `gasleft() >= 200_000 + ...` (`LowGas`), `staticcall(200_000, ...)`, exact 32-byte `1` return.
> - Mutability: Arbitrary user-supplied address.
> - On failure: Returns `false` (`ConditionNotMet`), never reverts a batch or traps funds.

**Token Assumptions** *(unvalidated only)*:
- Fee-on-transfer / rebasing tokens: assumes `transfer` delivers exact amount and `PoolManager` / `Autopilot` balances remain exact — impact if violated: `Steps._deposit`/`_settle`/`_together` accounting mismatch or revert (documented out-of-scope in `audits/README.md`).
- Blacklistable tokens (USDC/USDT): assumes `Autopilot` or recipients are not blacklisted — impact if violated: `owed` fallback holds tokens for recipients, while `Autopilot` blacklist blocks `PoolManager` settlement.

---

## 3. Invariants

> ### 📋 Full invariant map: **[invariants.md](invariants.md)**
>
> A dedicated reference file contains the complete invariant analysis — do not look here for the catalog.
>
> - **47 Enforced Guards** (`G-1` … `G-47`) — per-call preconditions with `Check` / `Location` / `Purpose`
> - **19 Single-Contract Invariants** (`I-1` … `I-19`) — Conservation, Bound, Ratio, StateMachine, Temporal (2 `On-chain: No`)
> - **6 Cross-Contract Invariants** (`X-1` … `X-6`) — caller/callee pairs that cross scope boundaries (1 `On-chain: No`)
> - **4 Economic Invariants** (`E-1` … `E-4`) — higher-order properties deriving from `I-N` + `X-N` (1 `On-chain: No`)
>
> Every inferred block cites a concrete Δ-pair, guard-lift + write-sites, state edge, temporal predicate, or NatSpec quote. The **On-chain=No** blocks are the high-signal ones — each is simultaneously an invariant and a potential bug. Attack-surface bullets above cross-link directly into the relevant blocks.

---

## 4. Documentation Quality

| Aspect | Status | Notes |
|--------|--------|-------|
| README | Present | `README.md`, `PRODUCT.md`, `DEPLOY.md` |
| NatSpec | 23 annotations | Extensive `@notice`/`@dev`/`@inheritdoc` coverage across `src/interfaces/` and core contracts |
| Spec/Whitepaper | Present | `audits/README.md` (scope, "What must always hold" invariants, trust assumptions, known limits), `SECURITY.md` |
| Inline Comments | Thorough | Explains bitfield layouts (`OrderState`), fee math, delta cleanliness (`Steps`), and band design (`RuleBook`) |

---

## 5. Test Analysis

| Metric | Value | Source |
|--------|-------|--------|
| Test files | 29 | File scan (always reliable) |
| Test functions | 148 | File scan (always reliable) |
| Line coverage | 85.61% overall (91.4%–100% across `src/` contracts) | `forge coverage --ir-minimum` (13 gas-assertion tests failed under unoptimized instrumentation) |
| Branch coverage | 69.07% overall (79.8%–100% across core `src/` contracts) | `forge coverage --ir-minimum` (note: `script/` at 0%) |

### Test Depth

| Category | Count | Contracts Covered |
|----------|------:|-------------------|
| Unit | 117 | `Autopilot`, `RuleBook`, `Prices`, `OrderState`, `PriceMath`, `ReactiveClock`/`ReactiveKeeper`, `TestFaucet` |
| Integration / Topic Suites | 10 files | `Autopilot.{deposit,fairness,gas,isolation,memory,parity,utilization}.t.sol` |
| Fork | 1 | `Autopilot.fork.t.sol` |
| Stateless Fuzz | 21 | `Autopilot.fuzz.t.sol`, `OrderState.t.sol`, `PriceMath.t.sol` |
| Stateful Fuzz (Foundry) | 9 | `test/invariant/Autopilot.invariant.t.sol` (`AutopilotHandler`) |
| Stateful Fuzz (Echidna / Medusa) | 0 | None detected |
| Formal Verification (Certora / Halmos / HEVM) | 0 | None detected |

### Gaps

- **No Echidna or Medusa stateful fuzzing** — `medusa` and `echidna` harnesses are absent (9 Foundry invariant tests exist).
- **No Formal Verification (Certora / Halmos / HEVM)** — bitfield packing (`OrderState`), `MixPlanner` bisection, and `Autopilot._together` pro-rata distribution have no symbolic proofs.
- **Single fork test** — limited live-chain fork regression across Base/Mainnet Chainlink and `IL1FeeOracle` edge cases.

---

## 6. Developer & Git History

> Analyzed branch: `main` at `a334c45`. Repo shape: `normal_dev` — 79 total commits (18 source-touching) over 29 days (`2026-11-19` → `2026-12-18`).

### Contributors

| Author | Commits | Source Lines (+/-) | % of Source Changes |
|--------|--------:|--------------------|--------------------:|
| Ronnieraj37 | 75 | +8,496 / -5,035 | 100.0% |
| Roshan Singh | 4 | +0 / -0 | 0.0% |

### Review & Process Signals

| Signal | Value | Assessment |
|--------|-------|------------|
| Unique contributors | 2 | Single-dev authorship (`100%` of source additions by `Ronnieraj37`) |
| Merge commits | 4 of 79 (5.1%) | Low merge-commit ratio — limited formal PR review history |
| Repo age | `2026-11-19` → `2026-12-18` | 29 days |
| Recent source activity (30d) | 18 commits | Active v2 rewrite and same-day security fixes (`557300b`) |
| Test co-change rate | 94.4% | 17 of 18 source commits also modified test files (measures co-modification, not coverage) |

### File Hotspots

| File | Modifications | Note |
|------|-------------:|------|
| `src/libraries/OrderState.sol` | 7 | Core bitfield packing/unpacking (current scope) |
| `src/interfaces/IPrices.sol` | 3 | Oracle/gas interface |
| `src/interfaces/IAlucardCondition.sol` | 3 | External condition interface |
| `src/Prices.sol` | 3 | Chainlink feeds & `measureStorage` |
| `src/libraries/Steps.sol` | 2 | Delegatecall execution steps |
| `src/interfaces/IAutopilot.sol` | 2 | Core interface |
| `src/Autopilot.sol` | 2 | Rebuilt in v2 (`2e30f2a`) and updated in `2bb927f` |

*(Historical v1 files `PriceFeeds.sol`, `ConditionalOrders.sol`, `Rules.sol`, `RuleHook.sol` had 7–10 modifications prior to replacement in `2e30f2a`.)*

### Security-Relevant Commits

**Score** ≥ 5 from git security analysis (`10+` warrants manual diff review):

| SHA | Date | Subject | Score | Key Signal |
|-----|------|---------|------:|------------|
| `557300b` | `2026-12-18` | Fix four findings from the Krait review, add tests, SECURITY.md and CI | 18 | Explicit security fix across `Prices.sol`, `Steps.sol` |
| `c0873ad` | `2026-11-26` | Moves into any pool, review fixes, new strategy editor, docs | 14 | Bug fix + access/accounting changes (v1) |
| `2e30f2a` | `2026-12-14` | Alucard v2: rules on positions owners keep, live on Sepolia | 12 | Full v2 rewrite (6,307 lines) |
| `894957b` | `2026-11-28` | Harden the price guard against in-band pushes... | 11 | Oracle hardening (v1) |
| `5187509` | `2026-11-27` | Fix review findings: held ETH, holds reset by a push, band changes behind 2 days | 11 | Review fixes (v1) |
| `738bf6e` | `2026-12-14` | Reactive Network backup keeper... | 10 | New subsystem (`src/reactive/*`) |

### Dangerous Area Evolution

| Security Area | Commits | Key Files |
|--------------|--------:|-----------|
| `oracle_price` | 9 | `src/Prices.sol`, `src/RuleBook.sol`, `src/Autopilot.sol`, `src/libraries/MixPlanner.sol` |
| `access_control` | 5 | `src/Autopilot.sol`, `src/Prices.sol`, `src/reactive/ReactiveClock.sol`, `src/reactive/ReactivePayer.sol` |
| `fund_flows` | 5 | `src/Autopilot.sol`, `src/RuleBook.sol`, `src/libraries/Steps.sol`, `src/reactive/ReactivePayer.sol` |
| `signatures` | 1 | `src/reactive/ReactiveClock.sol` |

### Security Observations

- **Single-author codebase** — 100% of source lines added by `Ronnieraj37` with only 4 merge commits across 79 commits.
- **Recent v2 architectural rewrite** — `2e30f2a` (`2026-12-14`, 6,307 lines) replaced v1 contracts with `Autopilot` / `RuleBook` / `Steps`, followed by `2bb927f`, `738bf6e`, and same-day security patch `557300b` (`2026-12-18`).
- **High test co-change discipline** — 94.4% test co-change rate (only 1 doc/comment source commit without test changes).
- **Zero technical debt markers** — `tech_debt.total_count == 0` (`TODO`/`FIXME`/`HACK`/`XXX` absent across `src/`).

### Cross-Reference Synthesis

- **`Prices.sol` + `Steps.sol` sit in both `557300b` (score 18) and top attack surfaces** — same-day Krait review fixes touched `measureStorage` and `checkNeeds`, aligning directly with `[I-10]` and `[X-5]`.
- **`oracle_price` leads dangerous area churn (9 commits)** — repeated hardening around bands, holds, and trailing prices concentrates residual edge-case risk in `RuleBook.poked` / `_trail` (`[I-19]`) and `Autopilot.cashOut` (`[I-4]`).

---

## X-Ray Verdict

**ADEQUATE** — The codebase has strong unit, fuzz, and Foundry invariant coverage alongside thorough security specs (`audits/README.md`, NatSpec), but relies on single-developer authorship, a recent v2 rewrite, and an un-timelocked `Prices` admin role (albeit append-only) with no formal verification.

**Structural facts:**
1. 2,004 in-scope nSLOC across 4 subsystems (`Autopilot`/`ReentrancyLock`, `RuleBook`/`Prices`/`Scanner`, `Steps`/`MixPlanner`/`OrderState`/`PriceMath`, `Reactive*`).
2. 29 test files containing 148 test functions, including 21 stateless fuzz tests, 9 Foundry invariant tests, and 1 fork test (0 Echidna/Medusa/Certora/Halmos).
3. 100% of source additions authored by a single developer (`Ronnieraj37`) over 29 days, including a 6,307-line v2 rewrite 4 days before HEAD.
4. Immutable, non-pausable core execution (`Autopilot`, `RuleBook`), with `Prices` gated by 2-step ownership (`acceptOwnership`) and append-only feed/hook registration.
