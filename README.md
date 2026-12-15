<div align="center">

<img src="frontend/app/icon.svg" width="72" alt="Alucard" />

# Alucard

**Your Uniswap v4 position, with your own rules.**<br/>
The position stays in your wallet. You say what should happen, and anyone can run it when it is due.

[App](https://www.alucard.finance) · [Security notes](audits/README.md) · [Deployments](deployments/README.md) · [Deploying](DEPLOY.md) · [Roadmap](ROADMAP.md)

</div>

> **Status.** Testnet only, not audited. This is version 2. Its contracts are live on Ethereum Sepolia
> ([addresses](deployments/README.md)). Version 1, the hackathon version, is in git history (commit `2e2928f`).

## What it does

A Uniswap position has two buttons, add and remove. When the price leaves your range it stops earning, and nothing
happens unless you are watching. Alucard lets you attach a rule to the position:

- *If ETH falls out of my range,* hold USDC, and come back once ETH is back in my range.
- *If it leaves my range,* open a new range around the price.
- *If ETH rises 10%,* take 25% out, and again every 5% higher.
- *Put my fees back in* whenever there are enough of them to be worth the gas.

It works on positions you already have, can be added, changed or removed at any time, and costs nothing until it runs.
Alucard does not pick strategies or promise returns.

## How it works

1. Your position is an ordinary Uniswap v4 NFT in your wallet. You approve `Autopilot` for it and attach a rule with
   Uniswap's own `subscribe`.
2. When the rule is due, anyone calls `run`. The contract checks everything again itself: the condition, the pool's price
   against Chainlink, your approval and your limits.
3. The run happens in one transaction: take out, charge, swap if needed, and put back, move, or pay you.
4. Transferring the NFT, unsubscribing or taking the approval back ends the rule, at Uniswap's contract.

| While the rule is | The money is in |
|---|---|
| watching | your position, in your wallet |
| parked in another pool | a second Uniswap position, also in your wallet |
| waiting in plain tokens | Uniswap's PoolManager, as a balance in your name |

**What it costs.** Opening and holding a position is free. A run pays a fee and its gas, with
20% on top for whoever runs it. The fee is 0.15% of what an exit takes out, 0.05% of what moves to another range or pool, or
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
contract of your own). `src/testnet/` holds test tokens, a faucet and a mock feed. Nothing is upgradeable or pausable.

Trust assumptions and known limits: [`audits/README.md`](audits/README.md).

## Run it locally

```bash
git submodule update --init --recursive
cd frontend && npm install && npm run setup:api && cd ..
forge test                                   # one test compares the contract with the app's code, so it needs the npm install
```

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
src/reactive/       a backup keeper that Reactive Network wakes up (nothing depends on it)
src/testnet/        test tokens, faucet, mock feed (not for a mainnet)
test/               unit and fuzz tests per contract and library
test/autopilot/     Autopilot tests, one file per topic (Autopilot.<topic>.t.sol)
test/invariant/     invariant tests, and the handler that drives them
test/shared/        the test world (AutopilotFixture); test/mocks/ the stand-ins
script/             deploy, and the rehearsal on a fork
frontend/       the app, the bot (scripts/bot), the backtest (api)
audits/         scope, trust assumptions and known limits for reviewers
deployments/    addresses
```

## Credits

`test/utils/` comes from Uniswap's [v4-template](https://github.com/uniswapfoundation/v4-template). Built on
[Uniswap v4](https://github.com/Uniswap), [OpenZeppelin](https://github.com/openzeppelin/uniswap-hooks),
[hookmate](https://github.com/akshatmittal/hookmate) and [forge-std](https://github.com/foundry-rs/forge-std). The backtest
replays public Ethereum mainnet swap data. Wallets connect through
[Reown AppKit](https://github.com/reown-com/appkit): Portions © 2025 Reown, Inc. All Rights Reserved.
