# Roadmap

**Version 2 (now).** Positions stay in the owner's wallet, rules work on positions people already have, anyone can run them.
Contracts, app, backtest, keeper and arbitrage bot are built, tested on a local fork, and the contracts are live on Sepolia.

**Before mainnet**

1. Reviews by several AI tools, and fixes.
2. The bot running all day on Sepolia (the contracts are deployed there).
3. The contracts with measured storage gas and the new fees, deployed and watched on Sepolia (see `audits/README.md`).
4. An external audit.
5. Swaps through Uniswap's Trading API when opening a position, for real liquidity.
6. A multisig as the owner of the price list, and as the treasury.

**Later, if users ask for it**

- Simple exits inside swaps, through a hook, as an extra trigger next to keepers.
- Alerts when a rule runs or waits.
- Private transactions for the keeper.
- More conditions: volatility, volume, another pool's fee rate.
- Moves between pools that share no token.
