# Entry Point Map

> **Older than the code.** An AI review of commit `a334c45` (18 December 2026), kept as it was written. Since then the problems in
> [`audits/README.md`](../audits/README.md) were fixed and the Reactive Network keeper left this branch. Read `audits/README.md` for what holds now.

> Alucard v2 | 29 concrete entry points (23 primary + 6 inherited ReactivePayer) | 10 permissionless | 11 role-gated | 5 admin-only (+3 distinct ReactivePayer roles)

---

## Protocol Flow Paths

### Setup (Admin & Anyone)
`Prices.constructor()` → `Prices.list()` → `Prices.transferOwnership()` → `Prices.acceptOwnership()`
                                          └─→ `RuleBook.allowHook()`  ◄── prices.owner() only
`RuleBook.registerPool()`  ◄── hook allowed, pool initialized, both tokens listed in `Prices`

### Position Owner Lifecycle
`PositionManager.approve(Autopilot, id)` → `PositionManager.subscribe(id, Autopilot, config)` → `Autopilot.notifySubscribe()`
  ├─→ `Autopilot.setRule()`  ◄── owner only, subscribed, not away (`!_plans[id].away`)
  ├─→ `Autopilot.cashOut()`  ◄── waiting balance in PoolManager (`PoolManager` balance > 0)
  ├─→ `Autopilot.withdraw()` ◄── failed payout in `owed[msg.sender][currency]`
  └─→ `PositionManager.unsubscribe()` / transfer / burn → `Autopilot.notifyUnsubscribe()` / `notifyBurn()`

### Execution & Maintenance (Permissionless Keepers & Reactive Backup)
`[Position subscribed + approved]` → `Autopilot.poke()`  ◄── optional: updates trail best or hold timestamp
                                   → [condition met + pool near Chainlink + `MIN_GAP` + hold elapsed]
                                   ├─→ `Autopilot.run()` → `Autopilot.unlockCallback()` → `Steps.*`
                                   ├─→ `Autopilot.runTogether()` → `Autopilot.unlockCallback()` → `Steps.*`
                                   └─→ `Autopilot.collect()`  ◄── `earned[currency] > 0` → `treasury`

### Reactive Backup Flow
`ReactiveClock.set()` → `ReactiveClock.react()` (Cron log) → `ReactiveKeeper.tick()` → `Autopilot.run()` / `poke()`

---

## Permissionless

### `Autopilot.run()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `lock` |
| Caller | Anyone (keeper, owner, `ReactiveKeeper`) |
| Parameters | `id` (user-controlled), `upper` (user-controlled), `payTo` (user-controlled) |
| Call chain | `→ PoolManager.unlock() → Autopilot.unlockCallback() → Autopilot._runOne() → RuleBook.afterRun() / afterMove() → Steps.takeOut() → Prices.runCost() → Steps.sell() / Steps.putIn() / Steps.open() / Steps.hold() / Steps.release() → ERC20.transfer()` + optional `PositionManager.subscribe()` |
| State modified | `_rules[id]`, `_plans[id]`, `earned[c]`, `owed[to][c]`, `_ids`/`_at` (on end or follow) |
| Value flow | Position liquidity / PoolManager claims → swaps / target position / owner + runner (`payTo`) + `earned` |
| Reentrancy guard | yes (`lock` transient guard) |

### `Autopilot.runTogether()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `lock` |
| Caller | Anyone (keeper) |
| Parameters | `group` (user-controlled), `upper` (user-controlled), `payTo` (user-controlled) |
| Call chain | `→ PoolManager.unlock() → Autopilot.unlockCallback() → Autopilot._together() → Steps.takeOut() → Prices.runCost() → RuleBook.swapLimit() → RuleBook.afterRun() → Steps.sell() → ERC20.transfer()` |
| State modified | `_rules[id]` for each active member, `earned[c]`, `owed[to][c]`, `_ids`/`_at` (if member ends) |
| Value flow | Members' exited liquidity → aggregated single pool swap → pro-rata payouts to owners + `payTo` + `earned` |
| Reentrancy guard | yes (`lock` transient guard) |

### `Autopilot.cashOut()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `lock` |
| Caller | Position owner with PoolManager ERC-6909 claims |
| Parameters | `currencies` (user-controlled), `to` (user-controlled) |
| Call chain | `→ PoolManager.unlock() → Autopilot.unlockCallback() → Autopilot._cashOut() → Steps.release() → PoolManager.burn() → PoolManager.take()` |
| State modified | PoolManager ERC-6909 balance of `msg.sender` (no `Autopilot` storage changed) |
| Value flow | `PoolManager` owner claim → `to` |
| Reentrancy guard | yes (`lock` transient guard) |

### `Autopilot.withdraw()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `lock` |
| Caller | Any recipient with `owed[msg.sender][currency] > 0` |
| Parameters | `currency` (user-controlled), `to` (user-controlled) |
| Call chain | `→ Currency.transfer(to, amount)` |
| State modified | `owed[msg.sender][currency]` (zeroed) |
| Value flow | `Autopilot` held balance → `to` |
| Reentrancy guard | yes (`lock` transient guard) |

### `Autopilot.collect()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `lock` |
| Caller | Anyone |
| Parameters | `currency` (user-controlled) |
| Call chain | `→ Currency.transfer(treasury, amount)` |
| State modified | `earned[currency]` (zeroed) |
| Value flow | `Autopilot` accrued protocol fees → immutable `treasury` |
| Reentrancy guard | yes (`lock` transient guard) |

### `Autopilot.poke()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `lock` |
| Caller | Anyone (keeper, `ReactiveKeeper`) |
| Parameters | `id` (user-controlled), `upper` (user-controlled) |
| Call chain | `→ RuleBook.poked()` |
| State modified | `_rules[id].upper` / `_rules[id].lower`, `_rules[id].armedUpper` / `_rules[id].armedLower` |
| Value flow | None |
| Reentrancy guard | yes (`lock` transient guard) |

### `RuleBook.registerPool()`

| Aspect | Detail |
|--------|--------|
| Visibility | `public` |
| Caller | Anyone (also called by `Autopilot._set()`) |
| Parameters | `key` (user-controlled) |
| Call chain | `→ PoolManager.getSlot0() → Prices.isListed()` |
| State modified | `poolCount`, `_pools[index]`, `poolIndexOf[id]` |
| Value flow | None |
| Reentrancy guard | no |

### `Prices.measureStorage()`

| Aspect | Detail |
|--------|--------|
| Visibility | `public` |
| Caller | Anyone |
| Parameters | None |
| Call chain | Direct `SSTORE` gas measurement on fresh hashed slot |
| State modified | `_measured`, `storageGas` (monotonically increasing) |
| Value flow | None |
| Reentrancy guard | no |

### `ReactivePayer.coverDebt()` (inherited by `ReactiveClock`, `ReactiveKeeper`)

| Aspect | Detail |
|--------|--------|
| Visibility | `external` |
| Caller | Anyone |
| Parameters | None |
| Call chain | `→ IReactivePayable(provider).debt() → provider.call{value: amount}("")` |
| State modified | Native ETH balance of contract |
| Value flow | Contract ETH → `provider` |
| Reentrancy guard | no |

### `ReactivePayer.receive()` (inherited by `ReactiveClock`, `ReactiveKeeper`)

| Aspect | Detail |
|--------|--------|
| Visibility | `external payable` |
| Caller | Anyone funding callback gas |
| Parameters | None |
| Call chain | None |
| State modified | Native ETH balance of contract |
| Value flow | `msg.sender` ETH → contract |
| Reentrancy guard | no |

---

## Role-Gated

### `IPositionManager` (`onlyPositionManager`)

#### `Autopilot.notifySubscribe()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `onlyPositionManager` |
| Caller | Uniswap v4 `PositionManager` |
| Parameters | `id` (protocol-derived), `data` (user-controlled via `subscribe` call) |
| Call chain | `→ Autopilot._adopt()` OR `→ Autopilot._end() → Autopilot._set() → RuleBook.registerPool() → RuleBook.worth() → Steps.checkNeeds() → RuleBook.start()` |
| State modified | `_rules[id]`, `_plans[id]`, `parkedFor[parkId]`, `_ids`, `_at` |
| Value flow | None |
| Reentrancy guard | no (uses `_adopting` transient flag; blocked from re-entering locked entry points) |

#### `Autopilot.notifyUnsubscribe()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `onlyPositionManager` |
| Caller | Uniswap v4 `PositionManager` |
| Parameters | `id` (protocol-derived) |
| Call chain | `→ Autopilot._end()` |
| State modified | Deletes `_rules[id]`, `_plans[id]`, `parkedFor[parkId]`, pops `_ids` |
| Value flow | None |
| Reentrancy guard | no |

#### `Autopilot.notifyBurn()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `onlyPositionManager` |
| Caller | Uniswap v4 `PositionManager` |
| Parameters | `id`, `fees` (protocol-derived) |
| Call chain | Records `_fee0`/`_fee1` if `_locked`, else `→ Autopilot._end()` |
| State modified | Transient `_fee0`/`_fee1` or deletes rule via `_end()` |
| Value flow | None |
| Reentrancy guard | no (branches on `_locked`) |

#### `Autopilot.notifyModifyLiquidity()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `onlyPositionManager` |
| Caller | Uniswap v4 `PositionManager` |
| Parameters | `id`, `fees` (protocol-derived) |
| Call chain | Records `_fee0`/`_fee1` if `_locked`, else updates `_rules[id].feesSince` |
| State modified | Transient `_fee0`/`_fee1` or `_rules[id].feesSince` |
| Value flow | None |
| Reentrancy guard | no (branches on `_locked`) |

### `Position Owner` (`msg.sender == _ownerOf(id)`)

#### `Autopilot.setRule()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `lock` |
| Caller | Current ERC-721 owner of `id` |
| Parameters | `id` (user-controlled), `data` (user-controlled) |
| Call chain | `→ Autopilot._end() → Autopilot._set() → RuleBook.registerPool() → RuleBook.worth() → Steps.checkNeeds() → RuleBook.start()` |
| State modified | `_rules[id]`, `_plans[id]`, `parkedFor[parkId]`, `_ids`, `_at` |
| Value flow | None |
| Reentrancy guard | yes (`lock`) |

### `Uniswap v4 Core / Periphery`

#### `Autopilot.unlockCallback()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external` (`msg.sender == poolManager && _locked`) |
| Caller | Uniswap v4 `PoolManager` during `Autopilot`'s own `unlock()` |
| Parameters | `data` (protocol-derived from `run` / `runTogether` / `cashOut`) |
| Call chain | `→ Autopilot._cashOut()` / `Autopilot._runOne()` / `Autopilot._together()` |
| State modified | Rules, plans, `earned`, `owed`, `PoolManager` deltas/claims |
| Value flow | In / Out depending on dispatch path |
| Reentrancy guard | yes (requires `_locked == true`) |

#### `Autopilot.receive()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external payable` (`msg.sender == poolManager || msg.sender == positionManager`) |
| Caller | `PoolManager` or `PositionManager` |
| Parameters | None |
| Call chain | None |
| State modified | `Autopilot` ETH balance |
| Value flow | Uniswap → `Autopilot` |
| Reentrancy guard | no |

### `Pending Owner` (`msg.sender == pendingOwner`)

#### `Prices.acceptOwnership()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external` (`msg.sender == pendingOwner`) |
| Caller | Nominated `pendingOwner` |
| Parameters | None |
| Call chain | None |
| State modified | `owner`, `pendingOwner` |
| Value flow | None |
| Reentrancy guard | no |

### `Reactive Provider` (`onlyProvider`)

#### `ReactiveClock.react()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `onlyProvider` |
| Caller | Reactive Network system contract |
| Parameters | `log` (provider-supplied) |
| Call chain | `→ IReactiveSystem.requestCallbackV_1_0()` |
| State modified | None |
| Value flow | None |
| Reentrancy guard | no |

#### `ReactiveKeeper.tick()`

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `onlyProvider` (plus `sender == clock`) |
| Caller | Reactive Network callback proxy |
| Parameters | `sender` (provider-written) |
| Call chain | `→ Scanner.scan() → Autopilot.run() / Autopilot.poke()` |
| State modified | `cursor` (and downstream `Autopilot` state via `run`/`poke`) |
| Value flow | Runner gas/cost payout from `Autopilot.run()` → `owner` |
| Reentrancy guard | no |

#### `ReactivePayer.pay()` (inherited by `ReactiveClock`, `ReactiveKeeper`)

| Aspect | Detail |
|--------|--------|
| Visibility | `external`, `onlyProvider` |
| Caller | Reactive Network provider |
| Parameters | `amount` (provider-supplied) |
| Call chain | `→ provider.call{value: amount}("")` |
| State modified | Native ETH balance of contract |
| Value flow | Contract ETH → `provider` |
| Reentrancy guard | no |

---

## Admin-Only

| Contract | Function | Parameters | State Modified |
|----------|----------|------------|----------------|
| `Prices` | `list()` | `token`, `aggregator`, `maxAge`, `stable` | `feeds[token]`, `_tokens` (append-only) |
| `Prices` | `transferOwnership()` | `to` | `pendingOwner` |
| `RuleBook` | `allowHook()` | `hook` | `hookAllowed[hook] = true` (append-only; gated by `prices.owner()`) |
| `ReactiveClock` | `set()` | `_keeper`, `_cron` | `keeper`, `cron`, `SYSTEM` subscription |
| `ReactivePayer` | `withdraw()` | None | Transfers full ETH balance to immutable `owner` |
