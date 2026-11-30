<div align="center">

<img src="frontend/app/icon.svg" width="72" alt="Alucard" />

# Alucard

**Your Uniswap v4 position, with your own rules.**<br/>
Write a strategy once, replay it on real mainnet history, and let any keeper run it on-chain.

[Product tour](#product-tour) · [How it works](#how-it-works) · [Safety](#safety-model-what-you-are-trusting) · [Run it](#run-it-locally) · [Deployments](deployments/README.md)

![Uniswap v4 hook](https://img.shields.io/badge/Uniswap-v4%20hook-f7a8cf?style=flat-square)
![Live on Sepolia and Unichain Sepolia](https://img.shields.io/badge/live-Sepolia%20%C2%B7%20Unichain%20Sepolia-9277f5?style=flat-square)
![161 contract tests](https://img.shields.io/badge/forge%20tests-161%20passing-5ee0a6?style=flat-square)
![Not audited](https://img.shields.io/badge/audit-not%20yet-fbc34a?style=flat-square)

<img src="frontend/public/shots/landing.jpg" alt="The Alucard landing page" width="100%" />

</div>

Built for the Uniswap Hook Incubator (UHI11), theme **Active management**.

## Contents

- [Why it exists](#why-it-exists)
- [Product tour](#product-tour)
- [What you can build](#what-you-can-build)
- [Your own condition](#your-own-condition)
- [How it works](#how-it-works)
- [Safety model](#safety-model-what-you-are-trusting)
- [Evidence](#evidence)
- [How it compares](#how-it-compares)
- [Deployed](#deployed)
- [Run it locally](#run-it-locally)
- [Repository layout](#repository-layout)

## Why it exists

About **30% of concentrated-liquidity capital sat out of range** on average over 26 weeks of 2026
([Dune, via The Block](https://www.theblock.co/news/defi/2026-07-16-dune-research-finds-85-of-concentrated-defi-liquidity-is-underutilized-with-150m-in-annual-fees-foregone-408591)),
and about 4 in 10 positions in Uniswap v3's largest ETH/USDC pool were out of range when
[CrocSwap counted them in 2022](https://crocswap.medium.com/impermanent-loss-and-jit-liquidity-in-the-uniswap-eth-usdc-0-3-pool-8fc58c755d7).
Out of range, a position earns no fees, and the pool has already swapped it entirely into the token that fell.

**Why so much?** A Uniswap position has two buttons: add and remove. There is nothing to set and nothing to trigger, so
nothing happens unless the LP is watching. LP managers offer a few presets inside their own vaults; limit-order tools
work on swaps, not positions.

**Uniswap v4 makes it possible.** A hook is code that runs with the pool, so *when* something runs and *how* it runs can
both be defined. Alucard turns that into a strategy attached to the position:

- *If ETH falls out of my range,* park the money in the USDT/USDC pool and bring it back once ETH is back in my range.
- *If it leaves my range,* re-centre a new range around the price.
- *If the fee rate drops below 10% a year,* take my liquidity out.
- *If ETH rises 10%,* take 25% profit, and again every 5% higher, four times.
- *If my own contract says so* (a depeg, volatility, a vote), do any of the above.

Alucard does not pick strategies or promise returns. It gives LPs the parts, checks what they build, shows how it would
have done on real history, and runs it exactly as written.

## Product tour

<table>
<tr>
<td width="50%"><img src="frontend/public/shots/editor.jpg" alt="The strategy builder" /></td>
<td width="50%"><img src="frontend/public/shots/editor-inspector.jpg" alt="A step's settings" /></td>
</tr>
<tr>
<td><b>Build it as a flow.</b> The position at the top, one plan for a fall and one for a rise, each step a card. Templates, or say it to the assistant.</td>
<td><b>Every step has its settings.</b> "Add" only offers options that fit after the steps above, and gives a reason for the rest. Fixed values (like the come-back price) are shown on the card.</td>
</tr>
<tr>
<td><img src="frontend/public/shots/backtest.jpg" alt="The backtest" /></td>
<td><img src="frontend/public/shots/position.jpg" alt="A live position" /></td>
</tr>
<tr>
<td><b>Replay it on real history.</b> Every swap of the matching Ethereum mainnet pool, your strategy next to the same position without it and next to just holding, with every step it took.</td>
<td><b>Always know what it does next.</b> A position says in one line what it is doing, what it is watching, and when each step last ran.</td>
</tr>
<tr>
<td><img src="frontend/public/shots/positions.jpg" alt="Positions" /></td>
<td><img src="frontend/public/shots/keeper.jpg" alt="The keeper page" /></td>
</tr>
<tr>
<td><b>All your positions,</b> with and without a strategy, and which steps are ready to run.</td>
<td><b>Anyone can be the keeper.</b> Ready steps are listed; running one earns the fee its owner set.</td>
</tr>
</table>

**A real backtest from the app** (the "move to USDT/USDC while out of range" template, $10,000 on ETH/USDC 0.30%,
5 April – 4 July 2026, 49,374 mainnet swaps): $9,839 with the strategy, $8,976 for the same position without it, $9,285
for just holding. That is one window; past results do not predict future ones.

<img src="frontend/public/shots/backtest-result.jpg" alt="Backtest result: with the strategy $9,839, without $8,976, just holding $9,285" width="100%" />

## What you can build

| | Options |
|---|---|
| **When** | leaves my range (± a margin) · this pool's price reaches a level · a price in **another pool** · **Chainlink's** price reaches a level · turns x% from its best (trailing) · a timer · fees earned reach x% · fee rate below x% a year · **your own condition contract** · two of them with and / or |
| **Guards** | **only if it lasts** (true for N minutes in a row, up to a day), so a wick or a short push doesn't fire it · **repeat** once, N times, or forever (a repeating price level steps further each run) |
| **Then** | move the money to another pool · withdraw some or all · swap to one token · re-centre the range around the price · compound · send fees out |
| **Where** | any Uniswap v4 pool of two listed tokens, with our hook or without one |
| **Move into** | any pool that shares a token with yours (swapped into the shared token on the way, added in a range around that pool's price), or hold one token |
| **Come back when** | back in my range (optionally a margin inside it) · turns x% from its low or high · after a time · at a price; into the same range or a new one around the price |
| **Limits** | slippage, keeper fee, expiry, run counts: checked by the contract on every run |

The builder refuses combinations that would not work as meant. For example, a side that re-centres the range combined
with a way back fixed to the original range ("the same range", "back in my range") is blocked, because after a
re-centre the money would come back into a range the position has left.

**The assistant.** Type or say what you want ("if ETH drops out of my range, park it in USDT/USDC and bring it back when
it's back"). It asks back when something is missing, then fills in the same cards. It is checked by the editor's own
validation, so it cannot build anything the contract would refuse, and it never signs.

**The backtest.** A testnet pool has no traders, so the backtest replays every swap of the Ethereum mainnet Uniswap v3
pool with the same two tokens (ETH/USDC 0.05% and 0.30%, WBTC/USDC, WBTC/WETH, USDC/USDT, DAI/USDC, LINK/WETH;
5 April – 3 October 2026; up to a million swaps). 30, 90 or 180 days, or every 30-day window. It counts fees earned,
swap costs, keeper fees and slippage; a step whose swap would exceed your slippage waits and is retried, as on chain.
180 days of a million swaps replay in about 0.2 s.

## Your own condition

For a condition the builder does not have, anyone can write a contract with one function and paste its address:

```solidity
interface IAlucardCondition {
    function isMet(address vault, uint256 orderId, bool upper) external view returns (bool); // true = run now
}
```

It only decides **when**: what the step does, and every guard on it, stays with the vault. It is called read-only
(`staticcall`) with 200,000 gas, and anything but a clean `true` (a revert, a write, running out of gas) means "not now".
There is no registry: the order stores the one address (`ConditionalOrders.conditionOf`) only if it uses one, and
clears it on close. The builder checks a pasted address on the spot: that a contract is there, that it answers `isMet`,
what it says now, and whether it is an upgradeable proxy. An example is deployed on both testnets, a USDC depeg alarm
(`src/examples/DepegCondition.sol`). The backtest cannot run its code on history, so a side using one is not replayed.

## How it works

![Alucard architecture: people, the app, the Alucard contracts, Uniswap v4 and Chainlink](assets/architecture.png)

<details><summary>The same as text (Mermaid)</summary>

```mermaid
flowchart LR
  LP[LP] -- createOrder / updateOrder / cancel --> CO[ConditionalOrders<br/>holds the positions]
  K[Keeper, anyone] -- execute / poke --> CO
  CO -- met · checkPrice · math --> R[Rules<br/>pools · conditions]
  R -- Chainlink --> PF[PriceFeeds<br/>token list]
  CO -- modifyLiquidity · swap --> PM[Uniswap v4 PoolManager]
  S[Swapper] -- swap --> PM
  PM -- beforeSwap / afterSwap --> H[RuleHook<br/>limit orders]
  A[arb.ts] -- swaps pools onto Chainlink --> PM
```

</details>

| Contract | Size | What it does |
|---|---|---|
| `ConditionalOrders` | 22.0 KB | Holds positions that have a strategy (owner = this contract, salt = order id) and the tokens of a move. Runs a step when `Rules` says its condition is true and the price is near Chainlink; pays the caller the owner's keeper fee. |
| `Rules` | 18.9 KB | The pool table (any v4 pool of two listed tokens, hookless or ours) and the logic: is a condition true (`met`, including an order's own condition contract), is the price believable (`checkPrice`), is a strategy valid (`checkSide`, `checkLegs`), Chainlink-anchored swap limits, ranges. |
| `RuleHook` | 16.4 KB | The v4 hook: limit orders filled inside the swap that crosses them (at most 3 per swap; a 0.1% reward for filling the rest). |
| `PriceFeeds` | 8.3 KB | The token list: a Chainlink feed per token, how far a pool may be from Chainlink (200 ticks, ~2%; 50 ticks for two stablecoins), an optional L2 sequencer check. Every change waits 2 days. |

**A move, step by step** (a falling side set to "move into USDT/USDC, come back when WETH is back in my range"):

1. WETH's price leaves the range below. A keeper calls `execute`.
2. `Rules.met` confirms the condition on a price near Chainlink's; `Rules.checkPrice` confirms the pool is near Chainlink.
3. The vault removes the position, swaps the WETH to USDC (all of it, within the slippage limit, or the step waits),
   checks the USDT/USDC pool's price the same way, swaps part to USDT and adds a ±0.2% range there. Its "come back" sides
   are now live.
4. When WETH is back in the original range, a keeper runs the way back: out of USDT/USDC, into USDC, swapped to the
   range's mix, added to the original range. The original sides start again.

**Why prices can be trusted.** A pool's price counts only while it is within the pair's band of Chainlink (~2%; ~0.5%
for two stablecoins), so a bigger push fires nothing, however long it is held. Inside the band a push can reach a
pool-price level, but the step cannot sell into it: every swap must fill within the owner's slippage of the better of
the pool's and Chainlink's price, or the step reverts and waits while the position keeps earning. An owner who wants
Chainlink itself to confirm a level adds the Chainlink price condition. No price history is stored, so swaps pay
nothing for strategies.

**Why a hook, and why keepers.** Limit orders are filled inside the swap that crosses them, at the exact price, with no
keeper. Strategies need decisions a swap cannot take (moving money between pools, waiting, coming back), so keepers run
them. On a testnet nobody arbitrages the pools, so `frontend/scripts/arb.ts` keeps every pool on Chainlink.

## Safety model: what you are trusting

| You trust | What it can do | What it cannot do |
|---|---|---|
| **Chainlink** | Decide what a price is: a pool's price counts only within 200 ticks (~2%; 50 for two stablecoins) of the pair's Chainlink price. A stale or missing feed (or an L2 sequencer outage, when its feed is set) makes every step wait. | Fire a pool-price step on its own: the pool's price must be past your level. Lock your money: `cancel` never checks prices. |
| **Keepers** (anyone) | Run a step once its condition is true, and pick the moment. | Take more than your keeper fee (0.1% default, at most 1% of what the step moves). Skip a hold, or sell your tokens further than your slippage below Chainlink. |
| **The admin** (the token list and bands) | List a token; change or remove a feed, or change a band, **2 days after announcing it**. | Move or take anyone's money, upgrade anything, switch the band off, or pause anything: there is no upgrade, no pause and no fee switch. |
| **The testnet** | On Sepolia nobody arbitrages, so `arb.ts` keeps the pools on Chainlink; the USDT "feed" is a mock set to $1. | |

Guarantees, each with a test:

- **A push far from Chainlink fires nothing**, for a minute or for hours; a real move fires at once
  (`test/Manipulation.t.sol`: `test_aPushedPriceDoesNotFire`, `test_aPushHeldForHoursDoesNotFire`).
- **No step sells into a push**: a level a 1.5% push reaches still cannot sell below Chainlink; the step waits and runs
  in full once the pool is back (`test_aPushCannotMakeAStepSellCheap`, `test_aStepWaitsForAFairPriceThenSellsEverything`).
- **Holds can't be skipped or started by a push**, in the order's pool or another pool it reads; a push can only delay
  them (`test_aPushInsideTheBandOnlyDelaysAHold`, `test_aPushOfTheOtherPoolCannotResetAHold`).
- **Your money is yours.** The owner can cancel at any time, wherever the money is; after expiry anyone can close the
  position, and everything still goes to the owner. Failed payouts are held for the owner (`test/KeeperFee.t.sol`).

**Known limits.** Not audited. Inside the band a push can fire a pool-price level early (the step still cannot sell into
it; add the Chainlink price condition to rule it out). A step whose own sale moves the pool more than the owner's
slippage waits until the owner raises it. Keeper transactions are public. Limit-order buckets beyond the first three
crossed by one swap wait for the next swap or anyone's `fillBucket`. Only tokens with a Chainlink feed. A position must
be created through Alucard; existing positions can't be adopted yet.

## Evidence

| Check | Result |
|---|---|
| `forge test` (fuzz included) | 161 passing |
| Branch coverage of the contracts and libraries (`forge coverage --ir-minimum`) | 79% (lines 96%, functions 97%) |
| Strategy shapes the editor builds vs what the contract accepts (`test/EditorParity.t.sol`) | 48,181 cases, 0 mismatches |
| Backtest engine vs contract: when each step fires | 2,000 random orders, same swaps |
| Backtest engine vs contract: what the owner ends with (strategies without swap-to-one-token steps, moves into other pools or fee conditions) | all 2,000 within 0.1%; 1,987 within 0.01% |
| Backtest engine tests (`frontend/api/test_chain_history.py`) | 12 passing |
| Every template on every pool, dry-run against the live deployments (`frontend/scripts/check-rules.ts`) | 168 / 168 on both chains |
| End to end on a local fork (`script/sepolia/rehearse-fork.sh`) | all checks pass |

## How it compares

From each project's public docs (November 2026); a dash means we found no such feature.

| | Revert | Krystal | Arrakis, Gamma (vaults) | **Alucard** |
|---|---|---|---|---|
| Who decides | the user, from presets | the user, from presets | the vault manager | **the LP, step by step** |
| Exit, re-range, compound, trailing stop | yes | yes | managed | yes |
| **Move to another Uniswap pool and come back by your own rule** | — | — | — | **yes** |
| Your own condition contract | — | — | — | **yes** |
| Replay on real history before committing | a static range | — | — | **the whole strategy, as the contract runs it** |
| Works on existing pools | yes | yes | own vaults | **any v4 pool of listed tokens, hookless too** |
| Audited, live on mainnet | yes | yes | yes | **no: testnets, not audited** |

## Deployed

The same contracts on both testnets, each with its own test tokens and eight pools. The app's network menu switches
between them and follows your wallet.

| Contract | Ethereum Sepolia (11155111) | Unichain Sepolia (1301) |
|---|---|---|
| RuleHook | [`0xA7dF…90C0`](https://sepolia.etherscan.io/address/0xA7dF334eFF77A458697e9fF72B8507d141bF90C0) | [`0x965e…10c0`](https://sepolia.uniscan.xyz/address/0x965e49E4CD721367eB7BD7c63BF460C2eCcc10c0) |
| ConditionalOrders | [`0xC239…ad83`](https://sepolia.etherscan.io/address/0xC239325252865b1BEEECBC08052D47bC3a3Bad83) | [`0x950a…208b`](https://sepolia.uniscan.xyz/address/0x950a1a1BCb4807783255A7f47E1F99ae4928208b) |
| Rules | [`0xC27f…BA84`](https://sepolia.etherscan.io/address/0xC27fF2783C186aE380928b199D741222296dBA84) | [`0xE8ec…6ae5`](https://sepolia.uniscan.xyz/address/0xE8ec6326D90148D09820b75Ea83d27C345c06ae5) |
| PriceFeeds | [`0x20dE…DF6d`](https://sepolia.etherscan.io/address/0x20dE4fb4f59DDD3c52560dEb74eA73f86e76DF6d) | [`0x3Fff…dB0E`](https://sepolia.uniscan.xyz/address/0x3FffF954c2A03c2bDF58a726900c3fD8B534dB0E) |

Full addresses, tokens, pools and faucets: [`deployments/README.md`](deployments/README.md).

## Run it locally

```bash
forge install
forge test                      # EditorParity also needs: cd frontend && npm install

cd frontend
npm install && npm run setup:api
npm run dev:api                 # backtest API on 127.0.0.1:8787
npm run dev                     # app on http://localhost:3000
```

```bash
PRIVATE_KEY=0x... npx tsx scripts/arb.ts --keep                  # keep the test pools on Chainlink and run the keeper, every minute
CHAIN=unichain PRIVATE_KEY=0x... npx tsx scripts/arb.ts --keep   # the same on Unichain Sepolia
PRIVATE_KEY=0x... npx tsx scripts/demo-orders.ts                 # a few example strategies
# the assistant: GEMINI_API_KEYS=key1,key2 in frontend/.env.local (server-side only)
```

Deploying the app, the keeper on GitHub Actions, and the contracts: [`DEPLOY.md`](DEPLOY.md). Full product docs are in
the app at `/docs`.

## Repository layout

```
src/                 RuleHook, ConditionalOrders, Rules, PriceFeeds, libraries/, interfaces/, examples/DepegCondition
test/                Foundry tests; utils/RuleSetup.sol sets up a pool, feeds and two LPs
script/sepolia/      01 tokens · 02 core · 03 pools · 05 faucet · ForkMarket · rehearse-fork.sh
frontend/            Next.js app
  components/        StrategyEditor (builder), Assistant, Backtest, landing/, slides/, docs/
  lib/               rules.ts (the strategy model and its validation), chain, pools, positions
  api/               backtest engine (Python, numpy), its tests, and mainnet swap histories (_data/*.npz)
  scripts/           arb, keeper, demo-orders, check-rules, parity helpers, sync
  public/shots/      the screenshots in this README
deployments/         addresses written by the deploy scripts, both chains
```
