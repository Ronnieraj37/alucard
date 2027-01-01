# Deploying Alucard

| Piece | Where | Cost |
|---|---|---|
| App (`frontend/`), with the assistant and the interest list | Vercel, Hobby plan | free |
| Backtest and wallet check (`frontend/api/backtest.py`, `wallet.py`) | the same Vercel project (Python functions) | free |
| Bot: keeper, and arbitrage on a testnet (`frontend/scripts/bot/`) | any host that runs a container all day | the host, and the bot's gas |
| Keeper, one round at a time | GitHub Actions, every few hours in practice (`.github/workflows/keeper.yml`) | free on a public repo |
| Contracts (`src/`) | section 4 | gas |

Keys live only in git-ignored files (`.env`, `frontend/.env.local`) or in the hosts' secret settings.

## 0. The code

The repository is github.com/Ronnieraj37/alucard. `frontend/api/_data/` (~35 MB of swap history) is committed: the
backtest needs it.

## 1. Vercel (the app and its functions)

1. vercel.com, New Project, import the GitHub repo.
2. **Root Directory: `frontend`**. Framework preset: Next.js (detected).
3. Environment variables (Production and Preview):
   - `NEXT_PUBLIC_RPC_URL`: your Alchemy Sepolia URL (`https://eth-sepolia.g.alchemy.com/v2/<key>`). The wallet check uses the
     same key to list a wallet's positions on Ethereum, Base and Arbitrum. Event logs are read from a public Sepolia node in
     50,000-block chunks, because free Alchemy keys answer only 10 blocks per log query; `NEXT_PUBLIC_LOGS_RPC_URL` sets another.
   - `GEMINI_API_KEYS`: for the assistant, separated by commas. Without it the assistant says it is not set up.
   - `RESEND_API_KEY`: for the interest list. `WAITLIST_FROM` and `RESEND_SEGMENT_ID` are optional.

   WalletConnect needs no variable: its project ID is public and stands in `frontend/lib/wagmi.ts`. On dashboard.reown.com,
   allow only your own domain to use it.
4. Deploy. Vercel builds the Next.js app and, from the same folder, the Python functions `api/backtest.py` and `api/wallet.py`
   (`requirements.txt` installs numpy; `vercel.json` bundles `api/_data` and allows 60 s per request).
5. Check after the first deploy:
   - `https://<your-app>.vercel.app/api/backtest` answers `{"ok":true,"pools":[...]}`
   - Pool, New position, pick a pair, **Attach a plan**, choose one, **Test it**: results appear in a second or two.
   - Paste a wallet on the home page: its positions are listed.
6. In the Alchemy dashboard, restrict the key to your Vercel domain (it is visible in the browser).

Every push to the main branch redeploys. After a new contract deployment: `cd frontend && npm run sync`, commit, push.

## 2. The bot

One process per chain, in a loop: on a testnet it first trades the pools onto Chainlink's price unless started with `--no-arb`,
then it runs every rule that is due and moves trailing stops along. When a pool is more than 2% from Chainlink (0.5% for two stablecoins),
plans there wait, and the app shows a notice on the deposit and position pages. It keeps no state: stop it, move it or run two of
them, and nothing is lost. It sends a transaction only when a simulation says it works and the gas it gets back covers it.

```bash
cd frontend
CHAIN=sepolia npm run bot -- --dry --once                     # what is due; needs no key, sends nothing
CHAIN=sepolia KEEPER_PRIVATE_KEY=0x... npm run bot            # every 12 s
```

All day, on any host that runs a container (a small server, Railway, Fly, Render):

```bash
docker build -f Dockerfile.bot -t alucard-bot .
docker run -d --restart always -e CHAIN=sepolia -e KEEPER_PRIVATE_KEY -e RPC_URL -p 8790:8790 alucard-bot
```

On Render, `render.yaml` does the same as a background worker: New > Blueprint, choose the repository, fill in the two
secrets.

- **The key**: a new account with a little ETH and nothing else. The bot has no special rights, so a stolen key costs only
  that ETH. Do not use the deployer's key or the owner of the price list. The arbitrage on a testnet uses
  test tokens only, which the bot mints; it never sells ETH.
- **RPC_URL**: a server-side key, not the one in the browser.
- **Is it alive?** `GET /` on port 8790 answers 200 while rounds succeed and 503 when none has for two minutes. Point an
  uptime monitor at it.
- **Anyone can run one.** Whoever runs a rule gets its gas back plus 20%.

**What runs today:** GitHub Actions, with the secrets `KEEPER_PRIVATE_KEY` and `SEPOLIA_RPC_URL` and the variable `KEEPER_ENABLED` =
`true`. It asks for a round every five minutes, but GitHub starts one only every 4 to 7 hours, and one after each push to main. So a stop
can wait for hours: enough for a testnet, not for real money. When a bot runs all day, change `KEEPER_LOOKS` in `frontend/lib/facts.ts`,
which the app and the docs quote.

## Local development

```bash
cd frontend
npm install
npm run setup:api     # once: Python venv with numpy for the backtest API
npm run dev:api       # terminal 1: backtest API on 127.0.0.1:8787, wallet API on 127.0.0.1:8788
npm run dev           # terminal 2: app on localhost:3000 (forwards /api/backtest and /api/wallet to terminal 1)
```

## 3. The backtest

- **Our pools** ("Chainlink path"): built at request time from the chain: every round of the two tokens'
  Chainlink feeds (via `Prices`, read with Multicall3 `eth_call`s), the pool's fee tier, and the arbitrage trades
  that keep the pool on that price. `frontend/api/_chain.py`; the pool list is `api/_data/deployment.json`, written by
  `npm run sync`. Optional Vercel variable `RPC_URL` (server-side); otherwise `NEXT_PUBLIC_RPC_URL`, then a public node.
  Checks: `cd frontend && .venv/bin/python -I api/test_chain_history.py`.
- **Mainnet data** (the default): every swap of seven mainnet Uniswap v3 pools, 2026-04-05 to 2026-10-03: ETH/USDC 0.05% (1M) and
  0.30%, WBTC/USDC 0.30%, WBTC/WETH 0.05%, USDC/USDT 0.01%, DAI/USDC 0.01%, LINK/WETH 0.30%. Exported from the separate
  `lp_study` research code (not in this repository) into `frontend/api/_data/*.npz`.
- **Engine**: `frontend/api/_engine.py` (numpy only) decodes the exact words the app signs and runs them the way
  `Autopilot.sol` does: conditions on the pool's price, holds, keeper delay, take out, the run's cost, swap with
  slippage limit, put back or follow, moves and the way back, repeat.
  Fees use lp_study's validated swap replay.
- **Checks**: `forge test --match-path test/autopilot/Autopilot.parity.t.sol` (2,000 replays: the engine runs each rule at the same moments as the
  contract and ends with the same money, required within 0.1% for every case with a largest measured gap of about 0.002%; without other pools, an owner's own condition and the price of gas) and `frontend/api/test_chain_history.py`.
- **Caching**: requests are GETs. Mainnet history never changes: a one-year CDN cache. Our pools: one hour.

## 4. Deploying the contracts

`script/Deploy.s.sol` deploys `Prices` (and lists the tokens), `RuleBook`, `Autopilot` and `Scanner`, and opens ordinary
Uniswap pools of the test tokens at today's Chainlink price. It writes `deployments/<chain>-v2.json`. Test tokens and the
faucet are reused.

1. Rehearse on a local fork. Nothing is sent to Sepolia, and throwaway keys are used:
   ```bash
   set -a; source .env; set +a
   anvil --fork-url "$SEPOLIA_RPC" --port 8547      # terminal 1
   script/rehearse-fork.sh                       # terminal 2
   ```
   It deploys, opens positions with the app's own code, moves the market and lets the bot run the rules.
2. The real one:
   ```bash
   TREASURY=0x... forge script script/Deploy.s.sol --rpc-url "$SEPOLIA_RPC" --broadcast --slow -g 900 --private-key "$PRIVATE_KEY"
   ```
   `TREASURY` is where our fee goes, **for good**: there is no way to change it. If it stops half way, repeat with
   `--resume`. `-g 900` is needed: Sepolia has the Glamsterdam upgrade, where creating a contract costs about 7 times the
   gas Foundry estimates. Unused gas is not charged. Then check that `storageGas()` on `Prices` is about 88,000 on Sepolia
   (0 on a chain without the upgrade). If it is 0 there, call `measureStorage()` once: anyone can, and it only goes up.
3. Add the Autopilot it replaces to `deployments/previous.json`: the app then offers to move the plans that are on it.
   `cd frontend && npm run sync`, commit `deployments/`, `frontend/lib/generated/` and `frontend/api/_data/deployment.json`,
   push. After a rehearsal, run `npm run sync` too: the rehearsal leaves the app pointing at the fork.
4. Start the bot (section 2).

Who can do what afterwards: the owner of `Prices` can list a token that is not listed yet. Nobody can change or remove a
listed price, or touch a position. The owner can also stop runs in an emergency:

```bash
cast send <Prices> "stop(uint40,bool)" $(( $(date +%s) + 604800 )) false --rpc-url "$SEPOLIA_RPC" --private-key "$PRIVATE_KEY"   # a week, exits go on; "true": exits too; until 0: go on
```

On a mainnet, make that owner a multisig.

### Base (mainnet, after the audit)

`script/DeployBase.s.sol` makes no tokens or pools and puts in no money. It lists ETH, WETH, cbBTC, USDC and USDT with
Chainlink's Base feeds, passes `Prices` Base's sequencer uptime feed and L1 fee oracle, deploys, and registers the
existing pools of those tokens. Before sending anything it checks every address (feed description, decimals and a fresh
answer; the sequencer up; token symbols and decimals) and stops on any mismatch; afterwards it checks ETH is priced
like Chainlink. Rehearse it on a fork first, without `--broadcast` (nothing is sent):

```bash
mkdir -p deployments/fork
TREASURY=0x... PRICES_OWNER=0x... OUT_DIR=./deployments/fork forge script script/DeployBase.s.sol --fork-url https://mainnet.base.org
```

```bash
TREASURY=0x... PRICES_OWNER=0x... forge script script/DeployBase.s.sol --rpc-url "$BASE_RPC" --broadcast --slow --verify --private-key "$PRIVATE_KEY"
```

`PRICES_OWNER` (a multisig) is then offered the price list and takes it with `acceptOwnership()`. Both addresses are
required: without them the script stops before it sends anything.

**Which pools.** A pool is registered only if it holds at least `MIN_DEPTH_USD` (default $100,000) within about 1% of
its price: a shallow pool moves a lot for little money, so a rule there would often wait (the owner's slippage stops it)
or rebalance at a poor price. Anyone can register any other pool of listed tokens later, so this is only where the app
starts. On a Base fork on 2026-12-13, of the 22 standard pools (no hook) of these tokens that exist, only ETH/cbBTC 0.05%
passed (about $640,000); ETH/USDC 0.3% had about $35,000, ETH/USDC 0.05% about $10,700, USDC/cbBTC 0.3% about $13,000.
Most of Base's liquidity for these pairs is elsewhere (Uniswap v3, and v4 pools with hooks). Decide the threshold, and
whether to allow pools with a given hook (`RuleBook.allowHook`: the price list's owner, for good, so only a hook that cannot
harm a position), at deploy time with fresh numbers.

Feed ages: ETH/USD and cbBTC/USD answered at least every 20 minutes over their last 24 updates, so an answer older than an
hour is not used; USDC/USD and USDT/USD answer daily, so 26 hours.

### Before a mainnet

- An external audit of `src/`.
- Swaps in the app: it routes through its own pools. Real liquidity needs Uniswap's Trading API (a key).
- No mocks, no faucet, no arbitrage bot.

The v1 contracts (the hackathon version) stay on the testnets. Their code and addresses are in git history
(commit `2e2928f`); positions there can be closed with the app of that commit.
