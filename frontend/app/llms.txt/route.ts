import { SUPPORTED } from "@/lib/chain";
import { FEE, KEEPER_LOOKS, KEEPER_MARGIN_PCT, MIN_POSITION_USD } from "@/lib/facts";

// What Alucard is, for readers that are programs (llmstxt.org). Say the limits as plainly as the features.
export const dynamic = "force-static";

const SITE = "https://www.alucard.finance";
const BNB = SUPPORTED.includes(97)
  ? `
## Loans, hidden plans and hidden orders (BNB Chain's testnet)

- Put in dollars, borrow BNB against them, and provide both as liquidity in one step. At a chosen loan health the position closes and all of it goes to the loan.
- Hidden plans: every condition of a plan (price, range, trailing, fees, fee rate, timer, time outside the range), its numbers, "and" or "or", and which side is used are encrypted on the owner's device (Zama FHE). What the plan does stays public.
- Hidden orders: a deposit and up to four steps, take-profits and a stop-loss in one order. Prices, sizes and which step is a stop are encrypted.
- The contract compares them with public numbers without decrypting them, and gives one answer. By default anyone may ask and answers are public; an owner can name one keeper, and then only the one who asked reads a "not yet".
- Answers take seconds or longer, so a short price spike can be missed.
- The lender there is a labelled stand-in for Venus. Paying in Zcash through NEAR Intents is a price preview only.
`
  : "";
const TEXT = `# Alucard

> Give a Uniswap v4 position a plan: when to act, what to do, where the money goes, and what brings it back. Replay that plan on real swaps before signing it. Testnet only, not audited.

Example of one plan: when ETH drops below 2,180 and stays there for 30 minutes, move everything into USDC/USDT and earn there; come back to the same range once ETH is 1% inside it. Meanwhile, if ETH rises, sell 25% at 2,620, then 25% of what is left every 5% higher.

## What a plan can do

- Two sides: one if the price falls, one if it rises. Each side has one or two conditions (joined with "and" or "or"), and steps.
- Conditions: a price, leaving the range, a trailing stop, a price in another pool, Chainlink's price, a timer, fees earned, a falling fee rate, or the owner's own contract. Optionally only if it lasts 1 to 1,440 minutes.
- Steps: withdraw 1% to 100%, sell it into one token, open a new range around the price, put fees back, send fees to the wallet, repeat.
- Or move everything: into another pool that shares a token, or into plain tokens, and back into the same range by the owner's own condition.
- It can be added to a Uniswap v4 position that already exists on Ethereum Sepolia. The position NFT stays in the owner's wallet.
- Anyone can run a plan that is due. They are paid its gas and ${KEEPER_MARGIN_PCT}% on top, from what the run moves.

## What it costs

Alucard charges nothing until something runs. Then the gas, and ${FEE.exitPct}% of an exit, ${FEE.movePct}% of what goes into another range or pool, or ${FEE.feesPct}% of fees put back, never more than $${FEE.capUsd} a run. Positions from $${MIN_POSITION_USD}.
${BNB}
## Checking a wallet

- ${SITE} takes a wallet address or ENS name and lists its newest Uniswap v3 and v4 positions on Ethereum, Base and Arbitrum (up to 40 on each), open and closed. For each it shows what the position really made (read from the chain), and what each of 12 ready-made plans would have made with the same money, range and dates on the position's own pool history. The best plan is picked after the fact; no wallet is needed. ${SITE}/wallet/<address> opens a wallet directly.
- A position whose replay without a plan does not earn within 20% of its real fees gets no result.

## Testing a plan

- In the builder, "Test it" replays a plan on every swap of the mainnet Uniswap v3 pool of the same pair from 5 April to 3 October 2026, next to the same position without a plan and to just holding.
- Approximated: Chainlink's past prices (the pool's own price stands in), trailing highs (noted at every swap), gas (one fixed price), and the second pool of a move (its fees are not counted).
- Cannot be replayed: plans that ask the owner's own condition contract.
- Alucard does not recommend plans and does not say that a plan earns more than doing nothing. In its own study many rules did worse than no rule.

## Limits today

- Plans run only on test networks, with test tokens. Not audited. Not for real money.
- Our own keeper there looks ${KEEPER_LOOKS}, so a step that is due can wait that long unless someone else runs it.
- Uniswap v4 only, in pools of listed tokens with a Chainlink price. Two sides for each plan, two conditions for each side.
- A stop is not a guaranteed price. A sale that does not fit the owner's slippage waits. A small push inside the allowed band around Chainlink can trigger an exit early.

## Pages

- [Check a wallet](${SITE}): what the best plan would have made with a wallet's real positions
- [New position](${SITE}/pool/new): open a position with a plan (wallet needed)
${SUPPORTED.includes(97) ? `- [Borrow](${SITE}/borrow): loans with a position that defends them\n- [Hidden orders](${SITE}/orders): limit and stop orders whose prices and sizes are encrypted\n- [Check it yourself](${SITE}/proof): what anyone can read of them, and a recorded run, without a wallet\n` : ""}- [Docs](${SITE}/docs): how it works, costs, safety, contract addresses
- [Keeper](${SITE}/keeper): run plans that are due
- [Source code](https://github.com/Ronnieraj37/alucard)
`;

export const GET = () => new Response(TEXT, { headers: { "content-type": "text/plain; charset=utf-8" } });
