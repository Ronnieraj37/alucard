# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Liquidity providers on Uniswap v4.** They hold concentrated positions and cannot watch the price all day. Their job: write a plan down once (exit, move to another pool and back, follow the price, compound), replay it on history, and have it run within the limits they signed, without handing over their position. Anyone with Uniswap v3 or v4 positions can check first what plans would have done with them.

## Product Purpose

Alucard runs the LP's own strategy on a Uniswap v4 position they hold, new or existing. The position stays an NFT in their wallet; they approve one contract for it and attach a rule. Conditions: pool price, another pool's price, Chainlink's price, time, fees earned, fee rate, trailing, the LP's own condition contract, true for N minutes. Steps: take out, swap to one token, follow the price, compound, send fees out, or move to another pool or plain tokens and come back into the same range. Anyone can run a rule that is due. Alucard does not pick, rate or promise returns for strategies. Success: an LP builds a plan in a minute, replays it on history, and it runs by the same rules as the replay. The result will differ: prices, gas and the keeper's delay do.

## Positioning

- The LP's strategy, not ours: conditions combine with AND/OR, ladders, repeats, moves between pools and back. More options, never advice.
- No central operator: anyone can execute; limits (price, slippage, fee cap, run count) are enforced on-chain.
- Backtest before committing: the backtest engine runs the same steps as the contract, checked run-for-run against it.
- Works on positions people already have; nothing is deposited with Alucard.

## Operating Context

- Ethereum Sepolia only for now; test tokens from the in-app faucet; wallets connect through WalletConnect (Reown AppKit); one confirmation where the wallet can batch.
- Our own keeper runs on GitHub's scheduler, every few hours. Nothing runs all day yet.
- Screens: Home, Check a wallet, Pool (positions, new position), plan builder with its test, Keeper, Docs (with the study), interest list. There is no swap page.

## Capabilities and Constraints

- Contracts: Autopilot, RuleBook, Steps, Prices, Scanner (`src/`); each under 24 KB. Not audited yet.
- Wallet check: the newest 40 v3 and v4 positions of a wallet on each of Ethereum, Base and Arbitrum, with 12 plans, picked in hindsight.
- Testing a plan: every real mainnet swap of the same pair (ETH/USDC, WBTC/USDC, WBTC/WETH, USDC/USDT, DAI/USDC, LINK/WETH), or the pool's own Chainlink price path.
- Assistant: Gemini, server-side; produces only the editor's types, validated like a hand-built strategy; never signs.
- Stack: Next.js, wagmi/viem, Tailwind; Python (numpy) functions for the backtest and the wallet check, a Gemini route and a Resend interest list on Vercel.
- Decided: our fee is 0.15% of an exit, 0.05% of a move or re-range, 2% of fees put back, never more than $100; positions
  from $10; external audit, then mainnet.

## Brand Commitments

- The name **Alucard** is fixed.
- The logo is a crescent moon whose ring is the price range. The mark stands alone.
- Look: a deep void (#05071a), white hairlines, pink (#f7a8cf) for focus, Instrument Serif titles with one italic word, a white pill as the primary button. Planets and glow on the home page only; app pages are plain. Little text everywhere. Tokens live in `frontend/app/globals.css`.

## Evidence on Hand

- Test results and their limits: `audits/README.md` and `forge test`.
- No users, testimonials, TVL or partners yet: never invent them.

## Product Principles

1. The position stays in the owner's wallet; the contract, not a server, enforces every limit.
2. Say exactly what will happen, in plain words, before it happens.
3. Show the evidence (replays, tests) instead of claims. Never claim a strategy beats holding: the LP judges.
4. Honest numbers: label estimates and lower bounds as such.
