# Testnet deployments

**Version 2 is live on Ethereum Sepolia** (deployed 2026-12-14, not audited; older than the fixes of 2026-12-18 in
[`audits/README.md`](../audits/README.md)). `script/Deploy.s.sol` writes
`<chain>-v2.json` here, and `npm run sync` (in `frontend/`) reads it into the app. How to deploy: [`DEPLOY.md`](../DEPLOY.md).

Version 2 reuses the test tokens (open mint, no value) and the faucet (`drip()` gives every token in one call).

## Ethereum Sepolia (11155111)

| | Address |
|---|---|
| Autopilot | [`0x4cFCd8f64358e6fC7F1955B1A7534478eDCd479F`](https://sepolia.etherscan.io/address/0x4cFCd8f64358e6fC7F1955B1A7534478eDCd479F) |
| RuleBook | [`0x2E94dc8B398763900cA9625065CBc66CC7CD77AC`](https://sepolia.etherscan.io/address/0x2E94dc8B398763900cA9625065CBc66CC7CD77AC) |
| Prices | [`0x50E71D5f00118bc960339c7c8E8679AC1Ed38721`](https://sepolia.etherscan.io/address/0x50E71D5f00118bc960339c7c8E8679AC1Ed38721) |
| Scanner | [`0xc9832f10d6EB2E222ea1D6107bec84d482763427`](https://sepolia.etherscan.io/address/0xc9832f10d6EB2E222ea1D6107bec84d482763427) |
| Faucet | [`0xE991cFD1A6EF2f42CdD2A1633a5605D5ea5d18fF`](https://sepolia.etherscan.io/address/0xE991cFD1A6EF2f42CdD2A1633a5605D5ea5d18fF) |
| ReactiveKeeper (backup) | [`0x9AffDCA4016517E0FdF0BB2BE614FBEf3580394E`](https://sepolia.etherscan.io/address/0x9AffDCA4016517E0FdF0BB2BE614FBEf3580394E) |
| ReactiveClock (on Reactive's Lasna testnet) | [`0x196d4119944CD005AD917466B8e2e2Ec018FA547`](https://lasna.reactscan.net/address/0x196d4119944CD005AD917466B8e2e2Ec018FA547) |
| tWETH | [`0x4119A4dab16764aD6056DD6C7f744F6cd8d9B4Ca`](https://sepolia.etherscan.io/address/0x4119A4dab16764aD6056DD6C7f744F6cd8d9B4Ca) |
| tWBTC | [`0x3630EEB9719BCabC532f049Ef663991f4E110E74`](https://sepolia.etherscan.io/address/0x3630EEB9719BCabC532f049Ef663991f4E110E74) |
| tUSDC | [`0x5B7E3901456fEd7158D583FBaA9736fff611Fc5b`](https://sepolia.etherscan.io/address/0x5B7E3901456fEd7158D583FBaA9736fff611Fc5b) |
| tUSDT | [`0x9289d26a4B38d3CBCc25471f1e69cbbc8d4a8121`](https://sepolia.etherscan.io/address/0x9289d26a4B38d3CBCc25471f1e69cbbc8d4a8121) |
| tDAI | [`0x58e283AFE1Db9704EB73cFBB0032b8DEBeC9b719`](https://sepolia.etherscan.io/address/0x58e283AFE1Db9704EB73cFBB0032b8DEBeC9b719) |
| tLINK | [`0xCe340f6faE8c61787f4Af123a97e344b53122510`](https://sepolia.etherscan.io/address/0xCe340f6faE8c61787f4Af123a97e344b53122510) |

An earlier version 2 (0.05% fee, also 2026-12-14) is at [`0xB43f…1021`](https://sepolia.etherscan.io/address/0xB43fEf06B29bA4A99EC3FCe7c07dB7fF103F1021). Nothing uses it any more; positions with a rule there are
ordinary Uniswap positions, and their owner can put a rule on them again in the app.

## Unichain Sepolia (1301)

| | Address |
|---|---|
| Faucet | [`0x5BDF7BbA1EEb414A47761772c92F2c0F66F70746`](https://sepolia.uniscan.xyz/address/0x5BDF7BbA1EEb414A47761772c92F2c0F66F70746) |
| tWETH | [`0x196d4119944CD005AD917466B8e2e2Ec018FA547`](https://sepolia.uniscan.xyz/address/0x196d4119944CD005AD917466B8e2e2Ec018FA547) |
| tWBTC | [`0xb62D0cDd1ac95b4C443674c5DE4CcB60838CF0C6`](https://sepolia.uniscan.xyz/address/0xb62D0cDd1ac95b4C443674c5DE4CcB60838CF0C6) |
| tUSDC | [`0xE6548fDD1a8eEe78012d0E3e8A1e0ACb7788AC40`](https://sepolia.uniscan.xyz/address/0xE6548fDD1a8eEe78012d0E3e8A1e0ACb7788AC40) |
| tUSDT | [`0xae24032c24438f3fd689C9b76d704fe036C88F5f`](https://sepolia.uniscan.xyz/address/0xae24032c24438f3fd689C9b76d704fe036C88F5f) |
| tDAI | [`0x018b59D2b831955371320812693D54e51E563223`](https://sepolia.uniscan.xyz/address/0x018b59D2b831955371320812693D54e51E563223) |
| tLINK | [`0xA10746e38636d122eE47F9fC5330ca7b0DbE78D2`](https://sepolia.uniscan.xyz/address/0xA10746e38636d122eE47F9fC5330ca7b0DbE78D2) |

## Version 1

The hackathon contracts stay on both testnets, and positions there can still be closed. Their code and every address are in
git history: [`deployments/README.md` at `2e2928f`](https://github.com/Ronnieraj37/alucard/blob/2e2928f44c7cb3329bdcdc9f796b40854aa2682d/deployments/README.md).
