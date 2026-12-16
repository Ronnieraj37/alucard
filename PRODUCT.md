# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Liquidity providers on Uniswap v4.** They hold concentrated positions and cannot watch the price all day. Every LP has their own strategy. Their job: write it down once (exit, move to another pool and back, follow the price, compound), replay it on history, and trust that it runs exactly as written, without handing over their position.

## Product Purpose

Alucard runs the LP's own strategy on a Uniswap v4 position they hold, new or existing. The position stays an NFT in their wallet; they approve one contract for it and attach a rule. Conditions: pool price, another pool's price, Chainlink's price, time, fees earned, fee rate, trailing, the LP's own condition contract, true for N minutes. Steps: take out, swap to one token, follow the price, compound, send fees out, or move to another pool or plain tokens and come back into the same range. Anyone can run a rule that is due. Alucard does not pick, rate or promise returns for strategies. Success: an LP builds their strategy in a minute, replays it on history, and it runs exactly as the replay said.

## Positioning

- The LP's strategy, not ours: conditions combine with AND/OR, ladders, repeats, moves between pools and back. More options, never advice.
- No central operator: anyone can execute; limits (price, slippage, fee cap, run count) are enforced on-chain.
- Backtest before committing: the backtest engine runs the same steps as the contract, checked run-for-run against it.
- Works on positions people already have; nothing is deposited with Alucard.

## Operating Context

- Testnet for now; test tokens from the in-app faucet; any injected wallet, one confirmation where the wallet can batch.
- Screens: Swap and limit orders, Pool (positions, new position), strategy builder, Backtest, Keeper, Docs.

## Capabilities and Constraints

- Contracts: Autopilot, RuleBook, Steps, Prices, Scanner (`src/`); each under 24 KB. Not audited yet.
- Backtest: every real mainnet swap of the same pair (ETH/USDC, WBTC/USDC, WBTC/WETH, USDC/USDT, DAI/USDC, LINK/WETH), or the pool's own Chainlink price path.
- Assistant: Gemini, server-side; produces only the editor's types, validated like a hand-built strategy; never signs.
- Stack: Next.js, wagmi/viem, Tailwind; Python (numpy) backtest function and a Gemini route on Vercel.
- Decided: our fee is 0.15% of an exit, 0.05% of a move or re-range, 2% of fees put back, never more than $100; positions
  from $10; external audit, then mainnet.

## Brand Commitments

- The name **Alucard** is fixed.
- Look: "cosmos", shared by the app, the landing and the pitch deck: a deep void (#05071a), glass panels on a white hairline, a magenta-to-violet nebula for light, pink (#f7a8cf) for focus, Instrument Serif titles with one italic nebula word, mono pink eyebrows, a white pill as the primary button. Tokens live in `frontend/app/globals.css`.

## Evidence on Hand

- Test results and their limits: `audits/README.md` and `forge test`.
- No users, testimonials, TVL or partners yet: never invent them.

## Product Principles

1. The position stays in the owner's wallet; the contract, not a server, enforces every limit.
2. Say exactly what will happen, in plain words, before it happens.
3. Show the evidence (replays, tests) instead of claims. Never claim a strategy beats holding: the LP judges.
4. Honest numbers: label estimates and lower bounds as such.
