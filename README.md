<div align="center">

<img src="frontend/app/icon.svg" width="72" alt="Alucard" />

# Alucard

**Give your liquidity a plan.**<br/>
Paste a wallet and see what the best plan would have made with each of its real Uniswap positions. Then decide where your money goes when the price leaves your Uniswap v4 range, and what brings it back.

[Check a wallet](https://www.alucard.finance) · [App](https://www.alucard.finance/pool/new) · [Security notes](audits/README.md) · [Deployments](deployments/README.md)

</div>

> **Status.** Testnet only, not audited. Plans run on Ethereum Sepolia with test tokens ([addresses](deployments/README.md)). Our own keeper there only looks every few hours. Version 1 (hackathon) is in git history (`2e2928f`).

## What it does

Exits, new ranges and compounding are not new: other tools do them today, with real money. Alucard joins them into one **plan**: what to do if the price falls, what to do if it rises, and what brings the money back.

- **One example plan:** *When ETH drops below 2,000 and stays there for 30 minutes, move everything into USDC/USDT and earn there. Come back to my same range once ETH is 1% back inside it. Meanwhile, if ETH rises past 2,600, take out 25% of what is left every 5% higher, up to four times.*
- **Check a wallet:** paste any address. Its newest Uniswap v3 and v4 positions on Ethereum, Base and Arbitrum (up to 40 on each), open or closed, are replayed on their own pools' real history with 12 plans, next to what they really made. The best plan is picked in hindsight, and the page says so. Positions the replay cannot follow well enough get no result.
- **Replay before signing:** test your own plan swap by swap next to the same position without a plan and next to just holding. Leaving low and coming back higher locks in a loss, and the replay shows it.
- **On existing or new positions:** attach a plan to a Uniswap v4 position on Sepolia, wherever it was opened, if both tokens are on our price list and the pool has no hook. Change it or take it off. An assistant can draft the steps; only you sign.
- **Limits today:** five tokens on the price list and five pools to open positions in; two sides per plan, two conditions per side; a plan that asks your own condition contract cannot be replayed, and re-ranging needs your approval for all your v4 positions.

Alucard does not pick strategies or promise returns.

## How it works

1. Your position is an ordinary Uniswap v4 NFT in your wallet. You approve `Autopilot` for it and attach a plan with Uniswap's own `subscribe`.
2. When a condition is due, anyone calls `run`. The contract checks everything again itself: the condition, the pool's price against Chainlink, your approval and your limits.
3. The run happens in one transaction: take out, charge, swap if needed, and put back, move, or pay you.
4. Transferring the NFT or unsubscribing ends the rule at Uniswap's contract. Taking the approval back pauses it: approving again lets it run.

| While the rule is | The money is in |
|---|---|
| watching | your position, in your wallet |
| parked in another pool | a second Uniswap position, also in your wallet |
| waiting in plain tokens | Uniswap's PoolManager, as a balance in your name |

**What it costs.** We charge nothing for opening or holding a position. A run pays a fee and its gas, with
20% on top for whoever runs it. The fee is 0.15% of what an exit takes out (also into waiting plain tokens), 0.05% of what moves to another range or pool, or
2% of the fees when only fees are reinvested or collected, and never more than $100. Gas is a fixed amount per kind of run, under the limit you set and never over 10% of
what moves. Positions under $10 cannot have a rule.

## The contracts

| Contract | What it does |
|---|---|
| [`Autopilot`](src/Autopilot.sol) | Stores the rules and runs them. The only contract you approve. |
| [`RuleBook`](src/RuleBook.sol) | Says when a rule is due and which rules are valid, and computes swap limits and ranges. |
| [`Steps`](src/libraries/Steps.sol) | A library Autopilot runs: take out, swap, put in, open. |
| [`MixPlanner`](src/libraries/MixPlanner.sol) | Where a deposit's swap must stop, along the pool's liquidity. |
| [`Prices`](src/Prices.sol) | The tokens and their Chainlink feeds. Feeds can be added, never changed or removed. |
| [`Scanner`](src/lens/Scanner.sol) | Read-only: which rules are due. |

They use [`OrderState`](src/libraries/OrderState.sol) (packs one side of a rule into 256 bits),
[`PriceMath`](src/libraries/PriceMath.sol) and [`IAlucardCondition`](src/interfaces/IAlucardCondition.sol) (for a condition
contract of your own). `src/testnet/` holds test tokens, a faucet and a mock feed. Nothing is upgradeable. The price list's owner
can stop runs in an emergency (`Prices.stop`), and can never move money or change a plan.

Trust assumptions and known limits: [`audits/README.md`](audits/README.md).

## Run it locally

```bash
git submodule update --init --recursive
cd frontend && npm install && npm run setup:api && cd ..
forge test                                   # one test compares the contract with the app's code, so it needs the npm install
```

What GitHub checks, and the same checks here:

| When | What | Here |
|---|---|---|
| every push | contracts: size limit and all tests | `forge build --sizes src && forge test` |
| every push | known kinds of contract bugs | `python3 script/slither.py` |
| every push | types, the app's numbers against the contracts, the Python services | `cd frontend && npm run check` |
| every push | a production build, and every page in Chrome | `cd frontend && npm run build && npm start`, then `npm run test:pages` |
| after each deployment of the site, and daily | the live site, with one real wallet check | `BASE_URL=https://www.alucard.finance npm run test:pages` |
| daily | the contracts on Sepolia are the ones in `src/` | `forge build src && cd frontend && npm run check:live` |
| weekly | 25 times more random actions, and real pools on a copy of Base | see `.github/workflows/weekly.yml` |

The whole product on a local copy of Sepolia:

```bash
anvil --fork-url "$SEPOLIA_RPC" --port 8547  # terminal 1
script/rehearse-fork.sh                   # terminal 2: deploys, opens positions, moves the market, runs the rules
cd frontend && npm run dev:api               # terminal 3: the backtest
cd frontend && npm run dev                   # terminal 4: http://localhost:3000
```

## Layout

```
src/                Autopilot, RuleBook, Prices (the contracts)
src/interfaces/     one interface per contract, with its errors, events and docs
src/base/           ReentrancyLock
src/libraries/      Steps (run by delegatecall), MixPlanner, OrderState, PriceMath
src/lens/           Scanner (read-only, for keepers)
src/testnet/        test tokens, faucet, mock feed (not for a mainnet)
test/               unit and fuzz tests per contract and library
test/autopilot/     Autopilot tests, one file per topic (Autopilot.<topic>.t.sol)
test/invariant/     invariant tests, and the handler that drives them
test/shared/        the test world (AutopilotFixture); test/mocks/ the stand-ins
script/             deploy, and the rehearsal on a fork
frontend/           the app, the bot (scripts/bot), the backtest and the wallet check (api)
audits/             scope, trust assumptions and known limits for reviewers
deployments/        addresses
```

## Credits

Started from Uniswap's [v4-template](https://github.com/uniswapfoundation/v4-template). Built on
[Uniswap v4](https://github.com/Uniswap), [OpenZeppelin](https://github.com/openzeppelin/uniswap-hooks),
[hookmate](https://github.com/akshatmittal/hookmate) and [forge-std](https://github.com/foundry-rs/forge-std). The backtest
replays public Ethereum mainnet swap data. Wallets connect through
[Reown AppKit](https://github.com/reown-com/appkit): Portions © 2025 Reown, Inc. All Rights Reserved.
