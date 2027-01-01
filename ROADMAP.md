# Roadmap

**Version 2 (now).** Positions stay in the owner's wallet, rules work on positions people already have, anyone can run them.
The contracts are live on Ethereum Sepolia, with test tokens. Nothing is on a mainnet.

**Done**

- Reviews by several AI tools, and the fixes (not an audit; see [`audits/README.md`](audits/README.md)).
- The contracts with those fixes, measured storage gas and the current fees and an emergency stop, deployed on Sepolia (2027-01-01).

**Before mainnet**

1. The bot running all day on Sepolia. Today GitHub runs one round every few hours.
2. An external audit.
3. Swaps through Uniswap's Trading API when opening a position, for real liquidity.
4. A multisig as the owner of the price list, and as the treasury.

**Later, if users ask for it**

- Alerts when a rule runs or waits.
- Private transactions for the keeper.
- More conditions: volatility, volume, another pool's fee rate.
- Moves between pools that share no token.
- Simple exits inside swaps, through a hook, as an extra trigger next to keepers.
