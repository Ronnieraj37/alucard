# Security

Alucard runs on testnets only and has had no professional audit. Do not use these contracts with real money.

## Reporting a problem

Please report it privately. Message [@alucard_finance](https://x.com/alucard_finance) on X, say only that you found a
problem, and we agree on where to send the details. Do not open a public issue for something that could put users' positions
at risk.

Useful to include: the contract and function, what an attacker does step by step, what is lost, and a Foundry test if you
have one (`test/shared/AutopilotFixture.sol` sets up Uniswap v4, pools and the Autopilot).

There is no bug bounty yet.

## What is covered

The contracts in `src/` (except `src/testnet/`), `script/DeployBase.s.sol`, and the app in `frontend/`.
Not covered: Uniswap's, Chainlink's and OpenZeppelin's own code, and test tokens.

What must always hold, who is trusted, the known limits and how to run the tests are in
[`audits/README.md`](audits/README.md). A known limit listed there is not a new finding; a way to make it worse is.
