# Testnet deployments

Alucard is deployed on **Ethereum Sepolia** (chain id 11155111) and **Unichain Sepolia** (chain id 1301), with the same
contracts, its own test tokens and pools on each. The JSON files next to this README (`<chain>-core.json`, `-tokens.json`,
`-pools.json`, `-faucet.json`) are written by the deploy scripts and read by the frontend (`frontend/scripts/sync.mjs`).
The app switches between them from the network menu in the header, and follows the wallet's network.

## Ethereum Sepolia

| Contract | Address |
|---|---|
| ConditionalOrders (positions with a strategy) | [`0x696A16088f60e6E68a170417B36723F71A7801A5`](https://sepolia.etherscan.io/address/0x696A16088f60e6E68a170417B36723F71A7801A5) |
| Rules (pool table, conditions, Chainlink check) | [`0x3688c68A65DC28213A924226B49Cbf3fA7a2D0c0`](https://sepolia.etherscan.io/address/0x3688c68A65DC28213A924226B49Cbf3fA7a2D0c0) |
| RuleHook (hook: limit orders) | [`0xdD61B518BAAA3ae17a0f1A974344Ab2cF02510c0`](https://sepolia.etherscan.io/address/0xdD61B518BAAA3ae17a0f1A974344Ab2cF02510c0) |
| SharedPositions (shared exits, withdrawn by the hook) | [`0xb7a00E15D68befF559D34E16fb07446FDb941Abd`](https://sepolia.etherscan.io/address/0xb7a00E15D68befF559D34E16fb07446FDb941Abd) |
| PriceFeeds (token list, Chainlink USD feeds, 200-tick band, 50 for stablecoin pairs) | [`0x7317D0c6587916B45DF6ccc33bD8A09cd08e6D63`](https://sepolia.etherscan.io/address/0x7317D0c6587916B45DF6ccc33bD8A09cd08e6D63) |
| Example condition contract: yes while USDC is below $0.99 (`DepegCondition`) | [`0x7413758858d1eCEBa0925066b190C70027D0E118`](https://sepolia.etherscan.io/address/0x7413758858d1eCEBa0925066b190C70027D0E118) |
| USDT mock feed ($1: no Chainlink USDT feed here) | [`0x15C8A66A00421D24e7172bf8Cc8CA4E674b8d6E4`](https://sepolia.etherscan.io/address/0x15C8A66A00421D24e7172bf8Cc8CA4E674b8d6E4) |
| Uniswap v4 PoolManager | [`0xE03A1074c86CFeDd5C142C4F04F1a1536e203543`](https://sepolia.etherscan.io/address/0xE03A1074c86CFeDd5C142C4F04F1a1536e203543) |
| Uniswap v4 PositionManager | [`0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4`](https://sepolia.etherscan.io/address/0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4) |
| Swap router (hookmate) | [`0xf13D190e9117920c703d79B5F33732e10049b115`](https://sepolia.etherscan.io/address/0xf13D190e9117920c703d79B5F33732e10049b115) |
| Test faucet (`drip()`: every test token in one call) | [`0xE991cFD1A6EF2f42CdD2A1633a5605D5ea5d18fF`](https://sepolia.etherscan.io/address/0xE991cFD1A6EF2f42CdD2A1633a5605D5ea5d18fF) |

Deployed from block 12261329. Test tokens (open mint, no value):

| Token | Decimals | Address |
|---|---|---|
| tWETH | 18 | [`0x4119A4dab16764aD6056DD6C7f744F6cd8d9B4Ca`](https://sepolia.etherscan.io/address/0x4119A4dab16764aD6056DD6C7f744F6cd8d9B4Ca) |
| tWBTC | 8 | [`0x3630EEB9719BCabC532f049Ef663991f4E110E74`](https://sepolia.etherscan.io/address/0x3630EEB9719BCabC532f049Ef663991f4E110E74) |
| tUSDC | 6 | [`0x5B7E3901456fEd7158D583FBaA9736fff611Fc5b`](https://sepolia.etherscan.io/address/0x5B7E3901456fEd7158D583FBaA9736fff611Fc5b) |
| tUSDT | 6 | [`0x9289d26a4B38d3CBCc25471f1e69cbbc8d4a8121`](https://sepolia.etherscan.io/address/0x9289d26a4B38d3CBCc25471f1e69cbbc8d4a8121) |
| tDAI | 18 | [`0x58e283AFE1Db9704EB73cFBB0032b8DEBeC9b719`](https://sepolia.etherscan.io/address/0x58e283AFE1Db9704EB73cFBB0032b8DEBeC9b719) |
| tLINK | 18 | [`0xCe340f6faE8c61787f4Af123a97e344b53122510`](https://sepolia.etherscan.io/address/0xCe340f6faE8c61787f4Af123a97e344b53122510) |

| Index | Pool | Fee | Hook |
|---|---|---|---|
| 1 | WETH / USDC | 0.3% | RuleHook |
| 2 | WBTC / USDC | 0.3% | RuleHook |
| 3 | WETH / WBTC | 0.05% | RuleHook |
| 4 | USDC / USDT | 0.01% | RuleHook |
| 5 | LINK / WETH | 1% | RuleHook |
| 6 | DAI / USDC | 0.01% | RuleHook |
| 7 | WETH / USDC | 0.05% | none |
| 8 | ETH / USDC | 0.3% | RuleHook |

## Unichain Sepolia

| Contract | Address |
|---|---|
| ConditionalOrders (positions with a strategy) | [`0xf07dAab59A25EcB63D8908E8d252A6E34441B198`](https://sepolia.uniscan.xyz/address/0xf07dAab59A25EcB63D8908E8d252A6E34441B198) |
| Rules (pool table, conditions, Chainlink check) | [`0x14410620eC37E22d3221291D28C09c239a9CA011`](https://sepolia.uniscan.xyz/address/0x14410620eC37E22d3221291D28C09c239a9CA011) |
| RuleHook (hook: limit orders) | [`0x3B307713fC01c4DB28988947e40BDf925B8610c0`](https://sepolia.uniscan.xyz/address/0x3B307713fC01c4DB28988947e40BDf925B8610c0) |
| SharedPositions (shared exits, withdrawn by the hook) | [`0xA57776e1E38d91B240Ddfd494af968dae60874ED`](https://sepolia.uniscan.xyz/address/0xA57776e1E38d91B240Ddfd494af968dae60874ED) |
| PriceFeeds (token list, Chainlink USD feeds, 200-tick band, 50 for stablecoin pairs) | [`0xBfD7b0A1dfa03934dB3f9dFcC001439692B7bF70`](https://sepolia.uniscan.xyz/address/0xBfD7b0A1dfa03934dB3f9dFcC001439692B7bF70) |
| Example condition contract: yes while USDC is below $0.99 (`DepegCondition`) | [`0x4db67C3F76d6153631Bb0a52d2a09F51d4D8455b`](https://sepolia.uniscan.xyz/address/0x4db67C3F76d6153631Bb0a52d2a09F51d4D8455b) |
| DAI mock feed ($1: no Chainlink DAI feed here) | [`0x95f9ACE4b9480B3712DF0A56013568693dDFe36E`](https://sepolia.uniscan.xyz/address/0x95f9ACE4b9480B3712DF0A56013568693dDFe36E) |
| Uniswap v4 PoolManager | [`0x00B036B58a818B1BC34d502D3fE730Db729e62AC`](https://sepolia.uniscan.xyz/address/0x00B036B58a818B1BC34d502D3fE730Db729e62AC) |
| Uniswap v4 PositionManager | [`0xf969Aee60879C54bAAed9F3eD26147Db216Fd664`](https://sepolia.uniscan.xyz/address/0xf969Aee60879C54bAAed9F3eD26147Db216Fd664) |
| Swap router (hookmate) | [`0x9cD2b0a732dd5e023a5539921e0FD1c30E198Dba`](https://sepolia.uniscan.xyz/address/0x9cD2b0a732dd5e023a5539921e0FD1c30E198Dba) |
| Test faucet (`drip()`: every test token in one call) | [`0x5BDF7BbA1EEb414A47761772c92F2c0F66F70746`](https://sepolia.uniscan.xyz/address/0x5BDF7BbA1EEb414A47761772c92F2c0F66F70746) |

Deployed from block 69424033. Test tokens (open mint, no value):

| Token | Decimals | Address |
|---|---|---|
| tWETH | 18 | [`0x196d4119944CD005AD917466B8e2e2Ec018FA547`](https://sepolia.uniscan.xyz/address/0x196d4119944CD005AD917466B8e2e2Ec018FA547) |
| tWBTC | 8 | [`0xb62D0cDd1ac95b4C443674c5DE4CcB60838CF0C6`](https://sepolia.uniscan.xyz/address/0xb62D0cDd1ac95b4C443674c5DE4CcB60838CF0C6) |
| tUSDC | 6 | [`0xE6548fDD1a8eEe78012d0E3e8A1e0ACb7788AC40`](https://sepolia.uniscan.xyz/address/0xE6548fDD1a8eEe78012d0E3e8A1e0ACb7788AC40) |
| tUSDT | 6 | [`0xae24032c24438f3fd689C9b76d704fe036C88F5f`](https://sepolia.uniscan.xyz/address/0xae24032c24438f3fd689C9b76d704fe036C88F5f) |
| tDAI | 18 | [`0x018b59D2b831955371320812693D54e51E563223`](https://sepolia.uniscan.xyz/address/0x018b59D2b831955371320812693D54e51E563223) |
| tLINK | 18 | [`0xA10746e38636d122eE47F9fC5330ca7b0DbE78D2`](https://sepolia.uniscan.xyz/address/0xA10746e38636d122eE47F9fC5330ca7b0DbE78D2) |

| Index | Pool | Fee | Hook |
|---|---|---|---|
| 1 | WETH / USDC | 0.3% | RuleHook |
| 2 | WBTC / USDC | 0.3% | RuleHook |
| 3 | WETH / WBTC | 0.05% | RuleHook |
| 4 | USDC / USDT | 0.01% | RuleHook |
| 5 | LINK / WETH | 1% | RuleHook |
| 6 | DAI / USDC | 0.01% | RuleHook |
| 7 | WETH / USDC | 0.05% | none |
| 8 | ETH / USDC | 0.3% | RuleHook |

Pools start at the chain's Chainlink prices with the deployer's liquidity; `frontend/scripts/arb.ts` keeps them on
Chainlink (`CHAIN=unichain` for Unichain). A strategy step runs only while its pool is within 200 ticks (~2%) of Chainlink.

Chainlink feeds on Unichain Sepolia (24 h heartbeat): ETH / USD `0xd9c93081210dFc33326B2af4C2c11848095E6a9a`, BTC / USD
`0x2AF69319fACBbc1ad77d56538B35c1f9FFe86dEF`, LINK / USD `0x331b7521a8985dbDdA5CF4FCDB57EC25465C55cB`, USDC / USD
`0x25DdD2fEd0d51fe79d292Da47dd9f10AbdB4b3EC`, USDT / USD `0xd391fB4c7D0B88dc44530E785246112388AFA98F` (`script/sepolia/Net.sol`).

## Re-running

The deployer key is read from `.env` (`PRIVATE_KEY`, never committed). Sepolia now charges far more gas for creating
contracts and storage than Foundry's local simulation assumes, so every command adds `--gas-estimate-multiplier 1000`
(gas is ~17 wei there, so this costs nothing). Without it, deployments run out of gas. Sepolia also caps one
transaction at about 16.7M gas, so for calls with a large estimate use
`--gas-estimate-multiplier 300` instead, or the transaction is refused before it is sent.

```bash
forge script script/sepolia/01_DeployTokens.s.sol --rpc-url $SEPOLIA_RPC --private-key $PRIVATE_KEY --broadcast --slow --gas-estimate-multiplier 1000
forge script script/sepolia/02_DeployCore.s.sol   --rpc-url $SEPOLIA_RPC --private-key $PRIVATE_KEY --broadcast --slow --gas-estimate-multiplier 1000
forge script script/sepolia/03_CreatePools.s.sol  --rpc-url $SEPOLIA_RPC --private-key $PRIVATE_KEY --broadcast --slow --gas-estimate-multiplier 1000
```

After a new deployment: `cd frontend && npm run sync`.

## Before gas refunds

The first version with shared exits, replaced on 2026-12-03 (later the same day) by the contracts above. Positions there
can still be closed on chain.

| Contract | Ethereum Sepolia | Unichain Sepolia |
|---|---|---|
| RuleHook | [`0x154022eb24Fb11B513B10f1187c4DB4B41f790C0`](https://sepolia.etherscan.io/address/0x154022eb24Fb11B513B10f1187c4DB4B41f790C0) | [`0xDbAC7dfdf1Fc18b929CA8CEb54DD5dDE883310C0`](https://sepolia.uniscan.xyz/address/0xDbAC7dfdf1Fc18b929CA8CEb54DD5dDE883310C0) |
| SharedPositions | [`0x9d7AF1778bBE0b258a888b74bB19290d4A7ab790`](https://sepolia.etherscan.io/address/0x9d7AF1778bBE0b258a888b74bB19290d4A7ab790) | [`0x088b0C3018c61D4a0573C5CEB345a8a221cb8349`](https://sepolia.uniscan.xyz/address/0x088b0C3018c61D4a0573C5CEB345a8a221cb8349) |
| ConditionalOrders | [`0xDf6A964B8AF2Fdc20D186F1B73487Ab0e3986731`](https://sepolia.etherscan.io/address/0xDf6A964B8AF2Fdc20D186F1B73487Ab0e3986731) | [`0x555Fa495A3e0E854971605D84fb7723f8f762C2C`](https://sepolia.uniscan.xyz/address/0x555Fa495A3e0E854971605D84fb7723f8f762C2C) |
| Rules | [`0x66d29Bcba49e67Dd909FA4E6bA6EFC1438b37230`](https://sepolia.etherscan.io/address/0x66d29Bcba49e67Dd909FA4E6bA6EFC1438b37230) | [`0xA71309b9A0101002bbFcC3c7825e0bB563EbC740`](https://sepolia.uniscan.xyz/address/0xA71309b9A0101002bbFcC3c7825e0bB563EbC740) |
| PriceFeeds | [`0xfA2dD68236b06263B3fbD0FA2CC8ED31109453C4`](https://sepolia.etherscan.io/address/0xfA2dD68236b06263B3fbD0FA2CC8ED31109453C4) | [`0xC6ea825076b7A38eAb0c4ad20319Ea681eED231F`](https://sepolia.uniscan.xyz/address/0xC6ea825076b7A38eAb0c4ad20319Ea681eED231F) |

## The version at submission

Replaced on 2026-12-03 by the version that added shared exits. Positions there can still be closed on chain.

| Contract | Ethereum Sepolia | Unichain Sepolia |
|---|---|---|
| RuleHook | [`0xA7dF334eFF77A458697e9fF72B8507d141bF90C0`](https://sepolia.etherscan.io/address/0xA7dF334eFF77A458697e9fF72B8507d141bF90C0) | [`0x965e49E4CD721367eB7BD7c63BF460C2eCcc10c0`](https://sepolia.uniscan.xyz/address/0x965e49E4CD721367eB7BD7c63BF460C2eCcc10c0) |
| ConditionalOrders | [`0xC239325252865b1BEEECBC08052D47bC3a3Bad83`](https://sepolia.etherscan.io/address/0xC239325252865b1BEEECBC08052D47bC3a3Bad83) | [`0x950a1a1BCb4807783255A7f47E1F99ae4928208b`](https://sepolia.uniscan.xyz/address/0x950a1a1BCb4807783255A7f47E1F99ae4928208b) |
| Rules | [`0xC27fF2783C186aE380928b199D741222296dBA84`](https://sepolia.etherscan.io/address/0xC27fF2783C186aE380928b199D741222296dBA84) | [`0xE8ec6326D90148D09820b75Ea83d27C345c06ae5`](https://sepolia.uniscan.xyz/address/0xE8ec6326D90148D09820b75Ea83d27C345c06ae5) |
| PriceFeeds | [`0x20dE4fb4f59DDD3c52560dEb74eA73f86e76DF6d`](https://sepolia.etherscan.io/address/0x20dE4fb4f59DDD3c52560dEb74eA73f86e76DF6d) | [`0x3FffF954c2A03c2bDF58a726900c3fD8B534dB0E`](https://sepolia.uniscan.xyz/address/0x3FffF954c2A03c2bDF58a726900c3fD8B534dB0E) |

## Live examples (2026-12-03)

`frontend/scripts/demo-orders.ts` on both chains, from the deployer's wallet (the app's "See live example positions"):
#1 holds USDC above the range and comes back centred on a 1% turn, #2 a stop loss confirmed for 15 minutes, #3 sends the
fees out every 2 minutes, 3 times, #4 leaves if USDC loses its peg (its own condition contract, `src/examples/DepegCondition.sol`), and one shared exit at the edges of a ±1% range. Their
ranges are tight, so real ETH moves trigger them while the keeper runs (`npx tsx scripts/arb.ts --keep`, or the GitHub
Actions keeper).

