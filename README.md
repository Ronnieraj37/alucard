<div align="center">

<img src="frontend/app/icon.svg" width="72" alt="Alucard" />

# Alucard

**Your Uniswap v4 position, with your own rules.**<br/>
Write a strategy once, replay it on real mainnet history, and let any keeper run it on-chain.

**[Live app](https://www.alucard.finance)** · **[Demo video](https://youtu.be/QSdWu91-v_4)** · [Docs](https://www.alucard.finance/docs) · [Pitch deck](https://www.alucard.finance/slides) · [Product tour](#product-tour) · [Deployments](deployments/README.md)

![Uniswap v4 hook](https://img.shields.io/badge/Uniswap-v4%20hook-f7a8cf?style=flat-square)
![Live on Sepolia and Unichain Sepolia](https://img.shields.io/badge/live-Sepolia%20%C2%B7%20Unichain%20Sepolia-9277f5?style=flat-square)
![244 contract tests](https://img.shields.io/badge/forge%20tests-244%20passing-5ee0a6?style=flat-square)
[![Reviewed by AI audit agents](https://img.shields.io/badge/audit-AI%20agents%20only-fbc34a?style=flat-square)](audits/README.md)

<img src="frontend/public/shots/landing.jpg" alt="The Alucard home page" width="100%" />

</div>

Built for the Uniswap Hook Incubator (UHI11), theme **Active management**.

## Contents

- [The hook in one minute](#the-hook-in-one-minute)
- [Why it exists](#why-it-exists)
- [Product tour](#product-tour)
- [What you can build](#what-you-can-build)
- [Your own condition](#your-own-condition)
- [How it works](#how-it-works)
- [Shared exits: the hook closes positions inside swaps](#shared-exits-the-hook-closes-positions-inside-swaps)
- [Safety model](#safety-model-what-you-are-trusting)
- [Evidence](#evidence)
- [How it compares](#how-it-compares)
- [Deployed](#deployed)
- [Run it locally](#run-it-locally)
- [Partner integrations](#partner-integrations)
- [Credits](#credits)
- [Repository layout](#repository-layout)

## The hook in one minute

Watch it move: [the hook, animated (42 s)](https://www.alucard.finance/slides#5).

**The problem.** A Uniswap position has two buttons: add and remove. When the price leaves your range you stop earning
fees and are left holding the token that fell, unless you were watching. About 30% of concentrated liquidity sat out of
range in the first half of 2026.

**How the hook works.** You set a price and walk away. Limit orders at the same price share one position; so do LPs with
the same pool, range and exit prices. When anyone's swap moves the price past a level, Uniswap calls our hook before
that swap ends, and the hook fills the limit orders and withdraws the exits, after checking the exits against Chainlink.
No bot and no second transaction, and an exit costs the swap the same gas for 1 LP or 500. At most three per swap; the
next swaps do the rest. The trader gets most of that gas back from what was withdrawn, at most 0.1%. You then collect
your tokens. Longer strategies (move to another pool and come back, trailing stops, your own condition) run step by step
through keepers, with the same Chainlink check.

**How it compares.** Revert and Krystal offer presets (exit, re-range, compound), KyberSwap Smart Exit exits on price and
time, and vaults run someone else's strategy. We found none that lets you move to another pool and come back by your own
rule, plug in your own condition contract, or replay the whole strategy on real history first. They are audited and on
mainnet; Alucard is on testnets with an AI review only. [Full table](#how-it-compares).

## Why it exists

About **30% of concentrated-liquidity capital sat out of range** on average over 26 weeks of 2026
([Dune, via The Block](https://www.theblock.co/news/defi/2026-07-16-dune-research-finds-85-of-concentrated-defi-liquidity-is-underutilized-with-150m-in-annual-fees-foregone-408591)),
and about 4 in 10 positions in Uniswap v3's largest ETH/USDC pool were out of range when
[CrocSwap counted them in 2022](https://crocswap.medium.com/impermanent-loss-and-jit-liquidity-in-the-uniswap-eth-usdc-0-3-pool-8fc58c755d7).
Out of range, a position earns no fees, and the pool has already swapped it entirely into the token that fell.

**Why so much?** In the Uniswap app a position has two buttons: add and remove. There is nothing to set and nothing to
trigger, so nothing happens unless the LP is watching. Automation exists, but as presets: Revert and Krystal exit,
re-range and compound (Krystal with a time buffer); KyberSwap Smart Exit exits on price and time conditions with and / or;
vaults like Arrakis and Gamma run someone else's strategy. **What none of them do**: move your position into another pool
and bring it back by your own rule, fire on your own condition contract, or replay the whole strategy exactly as the
contract will run it.

**What Uniswap v4 makes possible.** One `PoolManager` holds every pool, so a move out of one pool and into another settles
in a single transaction. A salt on every position lets one vault keep each order's liquidity apart. And a hook runs inside
every swap, which Alucard uses to fill limit orders at the exact price and to withdraw whole groups of positions as the
price leaves their levels. Alucard turns this into a strategy attached to the
position:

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

**An honest backtest from the app.** The "move to USDT/USDC while out of range" template, $10,000 on mainnet ETH/USDC 0.30%,
replayed over every 30-day window from 5 April to 3 October 2026 (22 windows starting a week apart, about 6 independent):

| | |
|---|---|
| A step ran in | **9 of 22** windows (in the rest there was nothing to do) |
| When it ran, it beat the same position without it | **7 of 9**: every window in the May–June fall |
| When it ran, it lost | **2 of 9**, in choppy June (worst −$697) |
| Over the whole 180 days, which ended in a recovery | it **trailed**: $10,241 vs $10,604 without it, $11,481 just holding, $10,000 kept in dollars |

It does what you tell it; the replay shows when that helps. Past results do not predict future ones.

<img src="frontend/public/shots/backtest-windows.jpg" alt="The app's backtest over every 30-day window: a step ran in 9 of 22; when it ran it beat no strategy 7 of 9" width="100%" />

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
  H -- onSwap --> SP[SharedPositions<br/>shared exits]
  LP -- join / leave / claim --> SP
  SP -- checkPrice --> R
  SP -- withdraws the group --> PM
  A[arb.ts] -- swaps pools onto Chainlink --> PM
```

</details>

| Contract | Size | What it does |
|---|---|---|
| `ConditionalOrders` | 22.0 KB | Holds positions that have a strategy (owner = this contract, salt = order id) and the tokens of a move. Runs a step when `Rules` says its condition is true and the price is near Chainlink; pays the caller the owner's keeper fee. |
| `Rules` | 18.9 KB | The pool table (any v4 pool of two listed tokens, hookless or ours) and the logic: is a condition true (`met`, including an order's own condition contract), is the price believable (`checkPrice`), is a strategy valid (`checkSide`, `checkLegs`), Chainlink-anchored swap limits, ranges. |
| `RuleHook` | 19.2 KB | The v4 hook: limit orders filled inside the swap that crosses them (at most 3 per swap; a 0.1% reward for filling the rest). |
| `SharedPositions` | 22.1 KB | Shared exits: LPs with the same pool, range and exit prices share one position; the hook withdraws it inside the swap that crosses an exit price (at most 3 runs per swap, limit fills included). |
| `PriceFeeds` | 8.3 KB | The token list: a Chainlink feed per token, how far a pool may be from Chainlink (200 ticks, ~2%; 50 ticks for two stablecoins), an optional L2 sequencer check. Changes wait 2 days after they are announced ([with a known limit](#safety-model-what-you-are-trusting)). |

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

**Why a hook, and why keepers.** Limit orders are filled, and shared exits withdrawn, inside the swap that crosses them,
with no keeper. Strategies of several steps need decisions a swap cannot take (moving money between pools, waiting, coming back), so keepers run
them. On a testnet nobody arbitrages the pools, so `frontend/scripts/arb.ts` keeps every pool on Chainlink.

## Shared exits: the hook closes positions inside swaps

Added on 3 December 2026, after the first submission. Most exits do not need a keeper's judgement, only a price. So LPs
who choose the same pool, range and exit prices share **one** Uniswap position, and `afterSwap` withdraws all of it in the
swap that crosses an exit price. In the app there is one strategy builder: a plain full exit is sent here on its own
("Runs inside swaps"), anything else goes to the vault ("Runs through keepers", with the reason):

| | |
|---|---|
| Keeper, keeper fee, reward | none; groups under $100 wait for a `run` (our keeper does it) |
| Gas refund | whoever pays for the swap or `run` gets its gas back (block base fee, Chainlink prices) from what the group withdrew, at most 0.1% of it, no reward on top; collected with `claimRefund`. The same for limit orders filled inside swaps |
| Gas of the swap that runs a group of 1, 100 or 500 LPs | **366,918** (refund included), the same for all three (`test/SharedGas.t.sol`) |
| A swap with nothing to run | 118,418 gas with no group in the pool, 128,276 with groups waiting |
| A group on a fork of Ethereum mainnet (real PoolManager, USDC, Chainlink; 30 LPs) | 359,503 gas for the swap that ran it |
| On the live contracts, three groups in one swap | [1,093,163 gas on Sepolia](https://sepolia.etherscan.io/tx/0xfbbc9b62a7c6e57bdd5420a353a8307e68dc51dcaea1670b302926fe21b444d9) (Sepolia charges far more for writing state), [580,374 on Unichain Sepolia](https://sepolia.uniscan.xyz/tx/0xd4889ebd3ce8e74a6d5213ede70495e00ad3f4a5bb327f7c83a6b9654614e4c0); all refunds recorded and [collected](https://sepolia.etherscan.io/tx/0x0167ffb6d59ca17504b6b4b828193f7923f4a451b3721486e3d3433ac58c9922) |
| Safety | nothing runs outside the Chainlink band; `leave` never needs a price or anyone's permission; proceeds wait as ERC-6909 claims until each LP collects |

Its limits, all known and accepted: at most 3 runs per swap (the next swaps continue), so $100 or more in each group
ahead of yours, which its owner gets back, delays your exit. Limit orders fill first and share those 3 runs, and they
only need 0.1% of the pool's active liquidity each, so in a thin pool small ones can delay it too ($3.24 of them took 3
more swaps in a review test that is not in this repo); anyone can call `run` meanwhile. A swap that crosses an exit and has too little gas fails
instead of skipping it, so it needs a higher gas limit (on the live testnets about 0.8M for three groups on Unichain
Sepolia, 1.36M on Sepolia); LPs receive the tokens the range holds then, not one token; with no fresh Chainlink price
nothing exits until it is back. An error in `SharedPositions` never stops a swap, but a failure without error data
counts as out of gas and does. A refund is an estimate, at most 0.1% of what was withdrawn: for a small group that
is only part of the gas (nor does it cover an L2's L1 data fee), and as it is counted before the chain's own storage
refunds it can also be about 15-20% above the gas paid at the base fee. It goes to `tx.origin`, which is the bundler for smart accounts. It is at least one unit of the
token, so where gas is nearly free that unit can be worth more than the gas (1 satoshi of WBTC), within the 0.1%.

## Safety model: what you are trusting

| You trust | What it can do | What it cannot do |
|---|---|---|
| **Chainlink** | Decide what a price is: a pool's price counts only within 200 ticks (~2%; 50 for two stablecoins) of the pair's Chainlink price. A stale or missing feed (or an L2 sequencer outage, when its feed is set) makes every step wait. | Fire a pool-price step on its own: the pool's price must be past your level. Lock your money: `cancel` never checks prices. |
| **Keepers** (anyone) | Run a step once its condition is true, and pick the moment. A step that adds liquidity (a deposit into another pool, a re-centre) uses the pool's price at that moment, anywhere inside the band. | Take more than your keeper fee (0.1% default, at most 1% of what the step moves) as a fee, or sell your tokens further than your slippage below Chainlink. |
| **The admin** (the token list and bands) | List a token; point a token at a different feed, remove a feed, or change a band (to any width), **2 days after announcing it**. Whoever controls the feeds controls what every strategy sees, so this is the biggest trust assumption. The admin is one key today. **Known limit of the delay:** once an announced removal is applied, the token can be listed again at once with any feed, and a feed or band announcement never expires. Before mainnet: delay relisting, expire announcements, use a multisig. | Move or take anyone's money, upgrade anything, or pause anything on the spot: there is no upgrade, no pause and no fee switch. |
| **The testnet** | On the testnets nobody arbitrages, so `arb.ts` keeps the pools on Chainlink. The USDT and DAI "feeds" are mocks the deployer can change at once, outside the 2-day delay. No L2 sequencer feed is set on Unichain Sepolia (the check exists in code). | |

Guarantees, each with a test:

- **A push far from Chainlink fires nothing**, for a minute or for hours; a real move fires at once
  (`test/Manipulation.t.sol`: `test_aPushedPriceDoesNotFire`, `test_aPushHeldForHoursDoesNotFire`).
- **No step sells into a push**: a level a 1.5% push reaches still cannot sell below Chainlink; the step waits and runs
  in full once the pool is back (`test_aPushCannotMakeAStepSellCheap`, `test_aStepWaitsForAFairPriceThenSellsEverything`).
- **A push far from Chainlink can't start or reset a hold**, in the order's pool or another pool it reads
  (`test_aPushOfTheOtherPoolCannotResetAHold`). Inside the band it can: see the known limits.
- **Your money is yours.** The owner can cancel at any time, wherever the money is; after expiry anyone can close the
  position, and everything still goes to the owner. Failed payouts are held for the owner (`test/KeeperFee.t.sol`).

**Known limits.** Reviewed by AI audit agents, with findings and fixes listed in [`audits/README.md`](audits/README.md); no human audit. Inside the band a push can fire a pool-price level early (the step still cannot sell into
it; add the Chainlink price condition to rule it out). A hold counts from the first time the condition was seen true and
is only cleared when someone pokes while it is false, so it is not strictly "true for N minutes in a row": two pushes
inside the band, N minutes apart, can satisfy it, and an in-band push can also restart one. Deposits and re-centres
are not checked against the owner's slippage, only against the band. A step whose own sale moves the pool more than the owner's
slippage waits until the owner raises it. Keeper transactions are public. Limit-order buckets beyond the first three
crossed by one swap wait for the next swap or anyone's `fillBucket`. Only tokens with a Chainlink feed. A position must
be created through Alucard; existing positions can't be adopted yet.

## Evidence

| Check | Result |
|---|---|
| `forge test` (fuzz included) | 244 passing |
| Branch coverage of the contracts and libraries (`forge coverage --ir-minimum`) | 79% (lines 96%, functions 97%) |
| Strategy shapes the editor builds vs what the contract accepts (`test/EditorParity.t.sol`) | 48,181 cases, 0 mismatches |
| Backtest engine vs contract: when each step fires | 2,000 random orders, same swaps |
| Backtest engine vs contract: what the owner ends with (strategies without swap-to-one-token steps, moves into other pools or fee conditions) | all 2,000 within 0.1%; 1,987 within 0.01% |
| Backtest engine tests (`frontend/api/test_chain_history.py`) | 12 passing |
| Every template on every pool, dry-run against the live deployments (`frontend/scripts/check-rules.ts`) | 175 / 175 on both chains |
| End to end on a local fork (`script/sepolia/rehearse-fork.sh`) | all checks pass |
| Shared exits on the live testnets, every gas limit from 150k to 2.5M in steps of 10k (`frontend/scripts/smoke.ts`) | the swap fails or runs all three groups, never skips one |
| Mutations of the shared-exit code (`audits/README.md`) | last run: 46 of 49 caught; one more since |

## How it compares

From each project's public docs (November 2026); a dash means we found no such feature. Corrections welcome.

| | Revert | Krystal | KyberSwap Smart Exit | Steer, vaults (Arrakis, Gamma) | Gelato (general automation) | **Alucard** |
|---|---|---|---|---|---|---|
| Who decides | the LP, from presets | the LP, from presets | the LP: price and time conditions, and / or | a strategist or vault manager | a developer, in code | **the LP, step by step** |
| Exit, re-range, compound | yes | yes | exit only | managed | if you write it | yes |
| Only if it lasts (a time buffer) | — | yes | time conditions | managed | if you write it | yes |
| **Move into another Uniswap pool and come back by your own rule** | — | — | — | — | if you write it | **yes, built in** |
| Your own condition | — | — | — | strategist code (Steer: any language, run off-chain) | yes, off-chain code | **a contract you paste, read on-chain** |
| Replay before committing | a static range | — | — | strategist backtests | — | **the whole strategy, matched to the contract** |
| Works on positions you already hold | **yes** | **yes** | **yes** | deposit into the vault | n/a | **no: create the position through Alucard** |
| Audited, live on mainnet | yes | yes | yes | yes | yes | **no: testnets, AI review only** |

Exits inside swaps are not unique to Alucard: Revert's RevertHook (`v4lend`) exits single positions there, and in the
same cohort Ripcord withdraws groups of vault depositors at their own stop-loss. Alucard's are price levels on a range you
choose, next to limit orders and the strategies above.

## Deployed

The same contracts on both testnets, each with its own test tokens and eight pools. The app's network menu switches
between them and follows your wallet.

| Contract | Ethereum Sepolia (11155111) | Unichain Sepolia (1301) |
|---|---|---|
| RuleHook | [`0xdD61…10c0`](https://sepolia.etherscan.io/address/0xdD61B518BAAA3ae17a0f1A974344Ab2cF02510c0) | [`0x3B30…10c0`](https://sepolia.uniscan.xyz/address/0x3B307713fC01c4DB28988947e40BDf925B8610c0) |
| SharedPositions | [`0xb7a0…1Abd`](https://sepolia.etherscan.io/address/0xb7a00E15D68befF559D34E16fb07446FDb941Abd) | [`0xA577…74ED`](https://sepolia.uniscan.xyz/address/0xA57776e1E38d91B240Ddfd494af968dae60874ED) |
| ConditionalOrders | [`0x696A…01A5`](https://sepolia.etherscan.io/address/0x696A16088f60e6E68a170417B36723F71A7801A5) | [`0xf07d…B198`](https://sepolia.uniscan.xyz/address/0xf07dAab59A25EcB63D8908E8d252A6E34441B198) |
| Rules | [`0x3688…D0c0`](https://sepolia.etherscan.io/address/0x3688c68A65DC28213A924226B49Cbf3fA7a2D0c0) | [`0x1441…A011`](https://sepolia.uniscan.xyz/address/0x14410620eC37E22d3221291D28C09c239a9CA011) |
| PriceFeeds | [`0x7317…6D63`](https://sepolia.etherscan.io/address/0x7317D0c6587916B45DF6ccc33bD8A09cd08e6D63) | [`0xBfD7…bF70`](https://sepolia.uniscan.xyz/address/0xBfD7b0A1dfa03934dB3f9dFcC001439692B7bF70) |

Deployed 2026-12-03 and source-verified on both. The version at submission and all
full addresses, tokens, pools and faucets: [`deployments/README.md`](deployments/README.md).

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

## Partner integrations

**Chainlink Data Feeds** decide which prices can be trusted:

| Where | What it does |
|---|---|
| `src/PriceFeeds.sol` (`priceOf`, `pairTick`, `_price`, `_sequencerUp`) | Reads each token's Chainlink USD feed (`latestRoundData`), rejects stale or invalid answers, turns two feeds into a pair price, and optionally checks an L2 sequencer uptime feed. |
| `src/Rules.sol` (`checkPrice`, `_cond` with `CHECK_LINK`, `swapLimit`) | A pool's price counts only within the pair's band of Chainlink; the "Chainlink price" condition reads the feed directly; every swap a step makes is limited to the owner's slippage from Chainlink. |
| `script/sepolia/Net.sol`, `script/sepolia/02_DeployCore.s.sol` | The feed addresses per testnet (from Chainlink's published lists) and their heartbeats. |

**Unichain**: the full set of contracts, the hook included, is deployed on Unichain Sepolia (addresses under [Deployed](#deployed)). `script/sepolia/Net.sol` holds its network settings, and the app's network menu switches to it. No Unichain-only features are used.

No other partner integrations. The assistant uses Google Gemini through a server route (`frontend/app/api/assistant`); it is not a hookathon partner integration.

## Credits

- `test/utils/Deployers.sol`, `test/utils/BaseTest.sol` and `test/utils/libraries/EasyPosm.sol` come from Uniswap's [v4-template](https://github.com/uniswapfoundation/v4-template) (test scaffolding: deploying the v4 contracts and minting positions in tests).
- Libraries: [Uniswap v4 core and periphery](https://github.com/Uniswap), [OpenZeppelin uniswap-hooks](https://github.com/openzeppelin/uniswap-hooks) (`BaseHook`), [hookmate](https://github.com/akshatmittal/hookmate) (canonical v4 addresses and artifacts), [forge-std](https://github.com/foundry-rs/forge-std).
- The backtest replays public Ethereum mainnet Uniswap v3 swap data.
- Everything else (the hook, the vault, the rules engine, the price guard, the backtest engine, the builder and the app) was written for this hookathon, from 19 November 2026.

## Repository layout

```
src/                 RuleHook, SharedPositions, ConditionalOrders, Rules, PriceFeeds, libraries/, interfaces/, examples/DepegCondition
test/                Foundry tests; utils/RuleSetup.sol sets up a pool, feeds and two LPs
audits/              what the AI audit agents found, and what was done about it
script/sepolia/      01 tokens · 02 core · 03 pools · 05 faucet · ForkMarket · rehearse-fork.sh
frontend/            Next.js app
  components/        StrategyEditor (builder), Assistant, Backtest, landing/, slides/, docs/
  lib/               rules.ts (the strategy model and its validation), chain, pools, positions
  api/               backtest engine (Python, numpy), its tests, and mainnet swap histories (_data/*.npz)
  scripts/           arb, keeper, demo-orders, check-rules, parity helpers, sync
  public/shots/      the screenshots in this README
deployments/         addresses written by the deploy scripts, both chains
```
