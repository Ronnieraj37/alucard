# Security

Alucard runs on testnets only and has had no professional audit. Do not use these contracts with real money.

## Reporting a problem

Please report it privately. Message [@alucard_finance](https://x.com/alucard_finance) on X, say only that you found a
problem, and we agree on where to send the details. Do not open a public issue for something that could put users' positions
at risk.

Useful to include: the contract and function, what an attacker does step by step, what is lost, and a Foundry test if you
have one (`test/shared/AutopilotFixture.sol` sets up Uniswap v4, pools and the Autopilot).

There is no bug bounty yet.

## If a problem is found

1. Positions are ordinary Uniswap NFTs in their owners' wallets. Ending a plan (`unsubscribe`) and withdrawing happen at Uniswap's
   contract and need nothing from ours. Tokens a plan waits with are in the owner's name in the PoolManager.
2. The price list's owner calls `Prices.stop(until, exitsToo)`: runs that put money in or move it wait, or all runs do, and no new
   plan starts. The app then says so on the pool pages. It ends by itself at `until`.
3. The fix is deployed next to the old contracts, with the old address in `deployments/previous.json`. The app shows each plan that is
   still on them, and its owner moves it with one button. Nobody can do that for them.

## What is covered

The contracts in `src/` (except `src/testnet/`), `script/DeployBase.s.sol`, and the app in `frontend/`.
Not covered: Uniswap's, Chainlink's and OpenZeppelin's own code, and test tokens.

What must always hold, who is trusted, the known limits and how to run the tests are in
[`audits/README.md`](audits/README.md). A known limit listed there is not a new finding; a way to make it worse is.
