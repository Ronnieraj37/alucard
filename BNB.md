# Alucard on BNB Chain: private plans, loans and limit orders

Work for the BNB Privacy Hackathon (15 December 2026 to 15 January 2027), on the branch `bnb-private`. Testnet work, not
audited, not deployed yet.

**The idea.** Alucard gives a Uniswap position a plan: when to act, and what to do. On a public chain everyone can read that
plan and trade against it. Here the *when* is encrypted: every condition, its number, "and" or "or", even which side of the
price it watches. The contract compares it with public numbers while it stays encrypted and learns one bit: due, or not yet.
It works on ordinary Uniswap v4 positions, on limit orders, and on a loan whose borrowed BNB is itself a position that pays it
back.

## For the judges

| Question | Where to look |
|---|---|
| Why does it need FHE? | A contract has to compare secret conditions with public numbers and act on the result, for owners who trust nobody with them. A hash cannot be compared, and a server that knows the numbers is what this avoids. `SealedPlans._compare`, `HiddenOrders._count` |
| What breaks if it is public? | The protection itself. A stop, an exit or a loan's level that everyone can read is a price to push the market to. [What each secret is worth to others](#what-is-private-and-what-is-not) |
| Who can decrypt what? | [The table](#who-can-decrypt-what) |
| Can I check it without a wallet? | The app's `/proof` page, or `npm run verify:bnb` in `frontend/`: both read the chain, neither needs a key |
| Can I see it act? | `/proof` has a ready-made position with a hidden timer of a minute |
| Is a hidden rule the same as a public one? | A fuzz test runs both through the same market and wants the same answer each time: `testFuzz_theHiddenRule_saysWhatThePublicOneSays` |
| What still leaks? | [Listed](#what-is-private-and-what-is-not), with [the limits](#known-limits) |
| What was there before the hackathon? | [Next section](#what-existed-before-and-what-is-new) |
| What is missing for real money? | [Path to mainnet](#path-to-mainnet) |

## What existed before, and what is new

**Before:** Alucard itself. Rules on Uniswap v4 positions (`Autopilot`, `RuleBook`, `Prices`, `Steps`, `Scanner`), its app,
its backtest and its keeper bot. None of those contracts is changed here.

**New, on this branch:**

| | |
|---|---|
| `src/loans/LoanDesk.sol`, `LoanDesks.sol` | An account that borrows from Venus, puts both tokens in a Uniswap v4 position, and uses what the position's rule pays out for the loan |
| `src/sealed/SealedPlans.sol` | When a plan acts, encrypted: seven kinds of condition, joined by "and" or "or", for both sides and both legs |
| `src/sealed/Keepers.sol` | An owner's choice of who may ask: anyone, or one keeper who keeps each "not yet" to itself |
| `src/sealed/SealedLevels.sol` | One encrypted level, and what yes/no answers have told the public about it |
| `src/sealed/SealedHealth.sol` | The loan health at which a desk protects itself, encrypted, with a public floor |
| `src/sealed/HiddenOrders.sol` | A stop-loss and take-profits in one order: a deposit and four steps, whose prices, sizes and directions are encrypted |
| `src/testnet/TestVenus.sol` | A labelled stand-in for Venus, only for BNB Chain's testnet |
| `src/lens/PrivateLens.sol` | Reads all of it in one call, for the app and the bot |
| `script/DeployBnbTestnet.s.sol` | Everything for that testnet, Uniswap v4 included |
| `frontend/app/borrow`, `app/orders`, `components/private` | Loans, hidden orders, "Hide my conditions" for any plan, who may check, and "What others can see" |
| `frontend/lib/hidden.ts` | Splits a plan into what everyone sees and what is encrypted, and puts it together again for its owner |
| `frontend/lib/zama.ts`, `lib/desk.ts`, `lib/private.ts`, `lib/ask.ts` | Encryption in the browser, loan sizing, and asking |
| `frontend/app/proof`, `lib/proof.ts`, `scripts/verify-bnb.ts` | Checks anyone can run without a wallet, on a page and from the command line |
| `frontend/scripts/bot/live-proof.ts` | Records one whole round trip with real decryption, every transaction of it |
| `frontend/scripts/bot/private.ts` | The keeper's part: asks, brings answers back, runs plans, protects loans, fills orders |
| `frontend/scripts/bot/reserve.ts` | An agent that tops a loan up from a private NEAR Intents balance |
| `frontend/app/api/topup` | A live price for paying in Zcash through NEAR Intents (preview only) |

## How the loan and the position help each other

Supply USDT, borrow BNB, provide both as liquidity. When BNB falls, the position turns into BNB, which pays the BNB loan
back. When BNB rises, it turns into USDT, which becomes collateral. Neither needs a swap. It cushions a fall and gives up part
of a rise: before fees, a 12 to 14% move either way costs about 3% of the money put in.

## How a whole plan is hidden

For each side of a rule the contract reads seven public meters, each made so that more means nearer: the price, how far it is
outside the range, how far it turned back from its best, fees earned, time, time outside the range, and how little the fees
earn. Every side stores two groups of seven encrypted levels and is due when all seven meters reach the levels of one group.
A condition that is not used has level 0, a group that is not used a level nothing reaches. So "and" is one group, "or" is two,
and **two hidden plans that do the same look the same from outside**, whatever they wait for. A side that is not used gets the
same public steps as the other one.

- **One question, one bit.** 14 comparisons and 13 joins on encrypted numbers, about 1.5M of the 20M HCU a transaction may use.
- **A yes never goes stale into a mistake.** It is kept with the meters it was about and counts only while every meter is at
  least there again. A price that came back means no run. Asked a little behind the market, it survives a small bounce.
- **A plan can follow the price.** The position is then replaced by a new NFT; the run goes through `SealedPlans`, which moves
  the plan along in the same transaction. Nobody can leave it behind.
- **Proof and run are one transaction**, so nobody steps in between them.

## What is private, and what is not

| | Hidden | Public |
|---|---|---|
| Plan | which conditions, their numbers, "and"/"or", which side | the position, what the plan does, that a repeating one runs at most once an hour |
| Order | the prices, the sizes, which step is a stop and which a take-profit, how many there are, how much is meant to trade | who, which token, the deposit, each trade |
| Loan protection | the health at which it acts, until it does | the loan, its health now, and an emergency floor |

If they were public while they wait: a stop or an exit is a price to push the market to, and buy cheap there. A take-profit is a
price to sell just under. A size tells how much comes, so others trade first. A loan's level says how little is missing.

### Who can decrypt what

| | Everyone | The keeper you name | You | A wallet you let |
|---|---|---|---|---|
| A plan's conditions, an order's prices and sizes, a loan's level | no | no | yes | yes, until the day you choose |
| "Not yet" | yes, or no if you name a keeper | yes | yes, if you asked | no |
| "Due", and how much | yes, once it is to be acted on | yes | yes | yes |
| Can change it, or move the money | no | no | yes | no |

You let a wallet read at Zama's own access list, for a time, and can stop it. It holds for a contract, so for all your plans, or
all your orders. What someone has read, they know.

What still tells something:

- **Answers.** By default anyone may ask, and each "not yet" is public: at these numbers it is not due. An owner who names one
  keeper closes that: only the two may ask, and only the one who asked can read the answer. The keeper then learns those
  answers and must be running; it never sees a level and cannot move money.
- **The yes.** A contract only accepts a public answer, so a yes is public for a few seconds before the run. What that can cost
  is limited by the owner's slippage against Chainlink.
- **After the fact.** A run shows that the conditions were met then. A plan that repeats shows it each time.
- **Liquidity already in a pool** cannot be hidden: a limit order made of one tick of liquidity shows its price and size to
  everyone. So these orders wait outside the pool.

## One order, both ways

A stop-loss for everything and take-profits for everything can be in one order: whichever comes first leaves nothing for the
other. Whether a step waits for a rise or a fall is part of its encrypted price, one hidden number limits both sides together,
and a keeper always asks about both. So from outside there is a deposit, and nothing says if it is a stop, a take-profit, both,
or how much of it is meant to trade.

## Zcash and NEAR: what works today, and what does not

- The loan page asks NEAR Intents for the live price of a top-up in Zcash, Bitcoin or NEAR. It stops there. NEAR Intents pays
  out on real networks, and a testnet loan has no address on one: money sent for it would be lost.
- The reserve agent (`RESERVE_*` in `scripts/bot/reserve.ts`) is written and tested against a simulated service. It has not
  moved real money. Private quotes need a partner key from NEAR Intents.

## Run the tests

```bash
git submodule update --init --recursive
(cd fhevm && npm ci)                          # Zama's libraries
forge test
BNB_RPC=https://bsc-rpc.publicnode.com forge test --match-path test/loans/LoanDesk.fork.t.sol -vv
BNB_TESTNET_RPC=https://bsc-testnet-rpc.publicnode.com forge test --match-path test/loans/BnbTestnet.fork.t.sol -vv
```

The first of the last two runs against the real Uniswap v4, Venus and Chainlink on a local copy of BNB Chain.

The app's own code and the bot, from a deposit to a protected loan, orders filled step by step and hidden plans that act, on a
local copy of the testnet (nothing is sent to a real network):

```bash
anvil --fork-url https://bsc-testnet-rpc.publicnode.com --port 8549 --chain-id 97
script/rehearse-bnb.sh
(cd frontend && npm run test:hidden)          # hidden levels against the public rule, for thousands of plans
```

Encryption is real there: Zama's service makes and proves every input, and Zama's own access list says who may read an answer.
Decryption is simulated, because Zama's key holders do not know a local copy. The full round trip, with real decryption, needs the testnet deployment.

## Known limits

- An answer needs seconds to be decrypted, and someone to ask. A price that comes and goes in between is missed.
- A limit order fills with a swap, so it pays the pool's fee (a one-tick order earns it). It waits when the pool cannot fill
  all of it at the proven price or better.
- A desk supplies one stablecoin and borrows one token. On BNB Chain, Aave gives USDT no borrowing power; Venus does.
- When Venus refuses USDT (a pause, a full cap), the money waits in the desk and does not count as collateral yet.
- On the testnet the loans use `TestVenus`: Venus's own testnet has no room to borrow BNB and made-up prices.
- Zama's answers usually take seconds, but its testnet service has been slow or down for hours at a time. A loan then still has
  its public floor; hidden plans and orders wait.
- Without a named keeper, anyone can ask, and choose when. After the market has passed a level, repeated questions can find it.
- Hidden conditions read Chainlink's price of the position's own pair. A price in another pool, an own condition contract, a
  price level that steps after each run, and "only if it lasts" for anything but leaving the range cannot be hidden.
- A trailing stop's best price and the time outside the range are as noted by whoever asks or calls `note`, not continuous.
- Storing a plan costs about 3.7M gas and placing an order 1.1M; a question 0.9M or 0.65M. Small on BNB Chain, not free. A keeper asks when the price
  comes nearer, and every 30 minutes for plans that may wait for a time.

## Path to mainnet

Nothing here is ready for real money. In this order:

| | Today | For mainnet |
|---|---|---|
| Zama on BNB Chain | testnet | its mainnet there, planned for 2027 |
| Contracts | reviewed by AI models and Slither, not audited | an outside audit |
| Loans | a stand-in for Venus on the testnet; the same contract passes its tests on a copy of BNB Chain with the real Venus, Uniswap v4 and Chainlink | the real Venus, with limits per loan at first |
| Keepers | one bot of ours, or anyone | several, paid per question. Today a question costs its keeper about 0.9M gas for a plan and 0.65M for one side of an order, and only a run pays it back |
| The yes | public for some seconds before the run | the run sent privately, and a tighter slippage |
| When Zama does not answer | loans have a public floor; plans and orders wait, and their owners can always take the money out | the same, and a public fallback an owner can choose for a plan |

The contracts have no owner and cannot be upgraded, so mainnet is a new deployment.

## Deploy to BNB Chain's testnet

One account with about 0.35 test BNB (0.1 to lend, 0.15 in the pool, the rest gas and room). `KEEPER` is the bot's address,
which the app then offers as the one keeper to name. Rehearse first, then add `--broadcast` and an account of your own keystore (never a key on the command line):

```bash
export BNB_TO_LEND=100000000000000000 BNB_IN_POOL=150000000000000000 KEEPER=<the bot's address>
forge script script/DeployBnbTestnet.s.sol --rpc-url https://bsc-testnet-rpc.publicnode.com --sender <your address>
forge script script/DeployBnbTestnet.s.sol --rpc-url https://bsc-testnet-rpc.publicnode.com --account <name> --sender <your address> --broadcast --slow
# list the new addresses in deployments/README.md too: `npm run check` compares them
cd frontend && npm run sync     # the app and the bot now know BNB Chain: Borrow and Orders appear in the menu
CHAIN=bnb KEEPER_PRIVATE_KEY=0x... npm run prove:live     # one whole round trip with real decryption, recorded for /proof
CHAIN=bnb npm run verify:bnb                              # checks all of it from outside, without a key
```

Then the keeper, all day during judging (it also keeps the pools at Chainlink's price; its account needs a little test BNB):

```bash
CHAIN=bnb KEEPER_PRIVATE_KEY=0x... npm run bot
```

The app reads BNB Chain through `NEXT_PUBLIC_BNB_RPC_URL`, or a public node without it.
