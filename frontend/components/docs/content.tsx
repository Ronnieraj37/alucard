"use client";

import { SUPPORTED, GAS_FAUCETS } from "@/lib/chain";
import { ArrowLeftRight, KeyRound, Layers, ShieldCheck } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { DEPLOYMENTS } from "@/lib/deployments";
import { BAND, FEE, GAS_LIMIT, KEEPER_LOOKS, KEEPER_MARGIN_PCT, MIN_POSITION_USD } from "@/lib/facts";
import { POOLS } from "@/lib/pools";
import { Callout, Cards, Code, Dev, Kbd, Section, Shot, Steps } from "./ui";
import { Architecture, BitMap, Decoder, RangeSides } from "./visuals";

// the study carries its own data (about 50 KB): it loads with its section, not with the rest of the docs
const Study = dynamic(() => import("@/components/Study"));

const A = ({ a, explorer }: { a: string; explorer: string }) => (
  <a href={`${explorer}/address/${a}`} target="_blank" rel="noreferrer" className="font-mono text-[12.5px]">
    {a.slice(0, 6)}…{a.slice(-4)}
  </a>
);

const Rows = ({ rows }: { rows: [string, string][] }) => (
  <table>
    <tbody>
      {rows.map(([f, d]) => (
        <tr key={f}>
          <td>
            <code>{f}</code>
          </td>
          <td>{d}</td>
        </tr>
      ))}
    </tbody>
  </table>
);

export type DocSection = { id: string; title: string; group: "guide" | "dev"; keywords: string; render: () => React.ReactNode };

export const SECTIONS: DocSection[] = [
  // ================================================================ guide
  {
    id: "overview",
    title: "What Alucard does",
    group: "guide",
    keywords: "intro overview uniswap v4 strategy automate move pool nft wallet",
    render: () => (
      <Section id="overview" title="What Alucard does" lead="Your Uniswap position stays in your wallet. You write down what should happen when the price moves.">
        <p>
          While the price is inside your range you earn fees. When it leaves, you stop, and nothing changes until you act. A <strong>plan</strong> is what to do
          then: once its condition is true, anyone can run its steps on-chain.
        </p>
        <table>
          <thead>
            <tr>
              <th>If…</th>
              <th>…then</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>ETH falls out of my range</td><td>Move the money into the USDT/USDC pool, and bring it back once ETH is back in my range.</td></tr>
            <tr><td>It leaves my range, either way</td><td>Follow it: open a new range around the price.</td></tr>
            <tr><td>ETH rises 10%</td><td>Withdraw 25% to my wallet, again every 5% higher, four times.</td></tr>
            <tr><td>ETH falls 8% from its best price</td><td>Withdraw everything and sell it for USDC.</td></tr>
          </tbody>
        </table>
        <Callout kind="warn" title="Testnet">
          Plans run on test networks, with tokens that have no value. The contracts have not been audited. Alucard does not pick plans or claim
          that one beats holding.
        </Callout>
      </Section>
    ),
  },
  {
    id: "getting-started",
    title: "Getting started",
    group: "guide",
    keywords: "wallet connect sepolia faucet test tokens metamask walletconnect reown",
    render: () => (
      <Section id="getting-started" title="Getting started">
        <Steps
          items={[
            <>
              <strong>Connect a wallet</strong> with <Kbd>Connect</Kbd>. The app offers to switch it to a test network it runs on.
            </>,
            <>
              <strong>Get test ETH</strong> for network fees. It is free: <a href={GAS_FAUCETS[11155111]} target="_blank" rel="noreferrer">ethereum.org lists the faucets</a>.
            </>,
            <>
              <strong>Get test tokens</strong> with <Kbd>Faucet</Kbd> in the header (on a phone, in the wallet menu).
            </>,
            <>
              <strong>Open a position</strong> under <Link href="/pool/new">New position</Link>, or add a plan to one you have under <Link href="/pool">Pool</Link>.
            </>,
          ]}
        />
      </Section>
    ),
  },
  {
    id: "positions",
    title: "Opening a position",
    group: "guide",
    keywords: "add liquidity position range deposit nft plain swap one token zap route",
    render: () => (
      <Section id="positions" title="Opening a position" lead="Put in one token, or both in any mix.">
        <Steps
          items={[
            <>Pick a pair and a range: ±2%, ±5%, ±15%, full, or your own two prices.</>,
            <>
              Type what you want to put in. If it does not fit the range, the app swaps part of it first, by the best route through our test pools, and shows
              what that costs.
            </>,
            <>Attach a plan, now or later. Without one it is a plain Uniswap position.</>,
            <>Confirm. It is one confirmation if your wallet can bundle steps, otherwise a few the first time (Uniswap&apos;s token approvals, the swap, the position).</>,
          ]}
        />
        <p>A little stays in your wallet, so the position still opens if the price moves while you confirm. The page shows how much.</p>
      </Section>
    ),
  },
  {
    id: "existing",
    title: "Positions you already have",
    group: "guide",
    keywords: "existing position add strategy attach subscribe nft import v4 uniswap app",
    render: () => (
      <Section id="existing" title="Positions you already have" lead="A plan can be added to a Uniswap v4 position on Sepolia at any time, wherever you opened it.">
        <p>
          Open it from <Link href="/pool">Pool</Link> and press <Kbd>Add a plan</Kbd>. Nothing is closed or moved. If it is missing from the list, open it by its number.
        </p>
        <p>It needs:</p>
        <ul>
          <li>two tokens on our price list, each with a Chainlink price. Today: ETH and the test WETH, WBTC, USDC and USDT;</li>
          <li>a pool without a hook (a custom contract some v4 pools run);</li>
          <li>
            a value of <strong>${MIN_POSITION_USD} or more</strong>, or running it would cost too much.
          </li>
        </ul>
        <p>
          Uniswap v3 positions, and positions on other networks, cannot have a plan. You can still <Link href="/wallet">check</Link> what one would have done.
        </p>
      </Section>
    ),
  },
  {
    id: "custody",
    title: "Who holds what",
    group: "guide",
    keywords: "custody approval nft wallet unsubscribe revoke permission transfer stop",
    render: () => (
      <Section id="custody" title="Who holds what" lead="You hold the position. One contract gets permission to do what your plan says, and you can take that back.">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Where the money is</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Normally</td><td>In your Uniswap position, in your wallet.</td></tr>
            <tr><td>Moved to another pool</td><td>In a second Uniswap position, also in your wallet.</td></tr>
            <tr><td>Waiting in plain tokens</td><td>In Uniswap&apos;s own contract, as a balance in your name. <Link href="/pool">Pool</Link> shows it, with a button to take it out.</td></tr>
          </tbody>
        </table>
        <h3>What you approve</h3>
        <p>
          The Autopilot contract, for that one position. A plan that follows the price opens new positions for you, so it needs permission for all your Uniswap v4
          positions; the app asks for that only then. No admin can change the contract. A plan is refused while anyone else is approved for the position.
        </p>
        <h3>How to stop</h3>
        <ul>
          <li>
            <Kbd>Take it off</Kbd> on the position&apos;s page. The position stays as it is.
          </li>
          <li>Or without us: unsubscribe or transfer the NFT. Both end the plan at Uniswap&apos;s contract.</li>
          <li>Taking the approval back only pauses it: approve again, and it can run again.</li>
        </ul>
      </Section>
    ),
  },
  {
    id: "strategies",
    title: "Plans",
    group: "guide",
    keywords: "strategy rules condition trigger steps repeat side move another pool come back template take profit stop loss follow compound",
    render: () => (
      <Section id="strategies" title="Plans" lead="Two sides: one if the price falls, one if it rises. Each side is: when this is true, do these steps.">
        <RangeSides />
        <Shot src="/shots/editor.jpg" alt="The plan builder: the position at the top, a side for a fall and one for a rise" caption="The builder. Each card is one step; click it to change it, and + to add one." />
        <h3>Conditions</h3>
        <table>
          <tbody>
            <tr><td>Leaves my range</td><td>The price is past the edge, optionally by some more.</td></tr>
            <tr><td>Reaches a price</td><td>In this pool, in another pool, or on Chainlink.</td></tr>
            <tr><td>Turns from its best price</td><td>A trailing stop: x% down from the highest price seen, or up from the lowest.</td></tr>
            <tr><td>On a timer</td><td>A set time since the side last ran.</td></tr>
            <tr><td>Fees earned</td><td>They reach x% of the position.</td></tr>
            <tr><td>Fee rate falls</td><td>They earn less than x% a year. Only to leave.</td></tr>
            <tr><td>My own condition</td><td>A contract that answers true or false: see <a href="#cards">Your own condition</a>.</td></tr>
          </tbody>
        </table>
        <p>
          A side can have two, joined by “and” or “or”. <strong>Only if it lasts</strong> asks for up to 1,440 minutes in a row first.
        </p>
        <h3>Steps</h3>
        <table>
          <tbody>
            <tr><td>Withdraw</td><td>1% to 100%, to your wallet.</td></tr>
            <tr><td>Swap</td><td>What was withdrawn into one token, within your slippage limit.</td></tr>
            <tr><td>Follow the price</td><td>Everything into a new range around the price.</td></tr>
            <tr><td>Compound</td><td>Earned fees back into the same range.</td></tr>
            <tr><td>Send fees to wallet</td><td>They go to you.</td></tr>
            <tr><td>Move the money</td><td>Everything into another pool, or into plain tokens, until it comes back.</td></tr>
            <tr><td>Repeat</td><td>Run again next time, up to 127 times or without a limit. A price level steps on after each run.</td></tr>
          </tbody>
        </table>
        <h3>Move, and come back</h3>
        <p>
          The other pool must share a token with yours. The money goes into a second position there, in a range you choose. It comes back into the same range you
          left once the price is back in it (if you like, also after a turn or some time), or at a price you choose.
        </p>
        <h3>When Chainlink must agree</h3>
        <ul>
          <li>
            Nothing that swaps or puts money in runs while the pool is more than about {BAND.pct}% from Chainlink&apos;s price ({BAND.stablePct}% for two stablecoins).
          </li>
          <li>A side that repeats, follows, compounds or moves also waits until Chainlink&apos;s price is past the level.</li>
          <li>
            An exit that runs once does not wait for that, so a small push of the pool can trigger it early. Add the Chainlink price with “and” to rule it out.
          </li>
        </ul>
        <h3>What does not fit together</h3>
        <p>
          The builder greys out what cannot work and says why. A plan has two sides, so a stop, a profit target and compounding cannot all be on at once. The main
          rules:
        </p>
        <details>
          <summary>Refused by the contract too</summary>
          <ul>
            <li>Repeat after withdrawing everything: nothing is left.</li>
            <li>Repeat “leaves my range” without following the price: it would fire again straight away.</li>
            <li>Repeat your own condition alone: join it with a timer.</li>
            <li>Swap without a withdraw before it, or before putting the tokens back.</li>
            <li>Follow, compound or move together with other steps.</li>
            <li>Move on one side and follow on the other.</li>
            <li>Two trailing stops on one side.</li>
            <li>“Only if it lasts” with your own condition.</li>
            <li>A way out and a way back that are true at the same price (not judged when joined by “and”).</li>
            <li>A move into a pool with no token in common.</li>
          </ul>
        </details>
        <details>
          <summary>Stopped by the builder only</summary>
          <ul>
            <li>A way back that is already true when the money arrives.</li>
            <li>“Leaves my range” with a way back while the price is still outside it.</li>
            <li>Two price conditions on pools quoted the opposite way round.</li>
          </ul>
        </details>
        <p>
          The templates are starting points, not advice. A plan has no end date unless you set one under <Kbd>Settings</Kbd>. It ends when both sides are off.
        </p>
      </Section>
    ),
  },
  {
    id: "costs",
    title: "What it costs",
    group: "guide",
    keywords: "fee cost gas price protocol keeper cap minimum cents",
    render: () => (
      <Section id="costs" title="What it costs" lead="We charge nothing until something runs. Then the gas of that run, and a small fee, both taken from what it moves.">
        <table>
          <thead>
            <tr>
              <th>Our fee</th>
              <th>Of</th>
              <th>On $10,000</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>{FEE.exitPct}%</td><td>what an exit takes out, also into plain tokens that wait</td><td>${Math.round(100 * FEE.exitPct)}</td></tr>
            <tr><td>{FEE.movePct}%</td><td>what goes into a new range or another pool, or comes back</td><td>${Math.round(100 * FEE.movePct)}</td></tr>
            <tr><td>{FEE.feesPct}%</td><td>the fees, when only fees are put back or collected</td><td></td></tr>
          </tbody>
        </table>
        <p>Never more than ${FEE.capUsd} a run.</p>
        <h3>Gas</h3>
        <p>
          A fixed amount for each kind of run, at the network&apos;s price at that moment, plus {KEEPER_MARGIN_PCT}% for whoever runs it.
        </p>
        <table>
          <thead>
            <tr>
              <th>Run</th>
              <th>Gas</th>
              <th>At 1 gwei</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Withdraw, or collect fees</td><td>480,000</td><td>$0.84</td></tr>
            <tr><td>Withdraw and sell</td><td>620,000</td><td>$1.08</td></tr>
            <tr><td>Compound</td><td>750,000</td><td>$1.31</td></tr>
            <tr><td>Move, come back, or follow the price</td><td>1,250,000</td><td>$2.18</td></tr>
          </tbody>
        </table>
        <p>
          With ETH at $1,450 and the {KEEPER_MARGIN_PCT}% included. Your own condition contract adds 200,000. Exits that run together pay less each. Where storing something new
          costs more, as on Sepolia since its Glamsterdam upgrade, the contract measures the extra and adds it.
        </p>
        <h3>Limits</h3>
        <ul>
          <li>
            <strong>Yours</strong> (<Kbd>Settings</Kbd>): the most a run may cost in gas. The app suggests ten times today&apos;s price. Above it, the run waits.
          </li>
          <li>Gas is never more than {GAS_LIMIT.ofMovedPct}% of what a run moves, or {GAS_LIMIT.ofFeesPct}% of the fees when only fees move.</li>
        </ul>
      </Section>
    ),
  },
  {
    id: "cards",
    title: "Your own condition",
    group: "guide",
    keywords: "custom condition contract callback isMet external when plugin developer paste address",
    render: () => (
      <Section id="cards" title="Your own condition" lead="Paste the address of any contract that answers true or false, and it decides when a side runs.">
        <Code lang="solidity">{`interface IAlucardCondition {
    /// true = the step may run now
    function isMet(address autopilot, uint256 positionId, bool upper) external view returns (bool);
}`}</Code>
        <ul>
          <li>
            <strong>It only decides when.</strong> The steps and every limit stay with Autopilot. It cannot move money.
          </li>
          <li>
            <strong>Read-only, 200,000 gas.</strong> Only a clean <code>true</code> counts. An error or any other answer means “not now”.
          </li>
          <li>
            <strong>One contract per plan.</strong> It is told which position and which side asks. The position&apos;s number changes when a plan follows the price.
          </li>
        </ul>
        <Callout kind="warn" title="Read a contract before you use it">
          It can say yes at a bad moment, or never. One behind a proxy can change later (the builder warns). A plan that uses one cannot be replayed.
        </Callout>
        <Dev>
          <p>
            <code>Config.condition</code>, and a side with <code>checker = 8</code>, <code>value = 0</code>, <code>checkPool = 0</code>. <code>RuleBook.met</code> refuses to
            start without enough gas for the call (<code>LowGas</code>), so a keeper cannot starve it into “false”.
          </p>
        </Dev>
      </Section>
    ),
  },
  ...(SUPPORTED.includes(97)
    ? [
        {
          id: "private",
          title: "Loans and hidden plans",
          group: "guide" as const,
          keywords: "borrow loan venus health liquidation hidden encrypted zama fhe order limit stop private zcash near bnb",
          render: () => (
            <Section id="private" title="Loans and hidden plans" lead="On BNB Chain's testnet: borrow against dollars, and keep what you wait for to yourself.">
              <h3>A loan that defends itself</h3>
              <p>
                Under <Link href="/borrow">Borrow</Link> you put in dollars, borrow BNB against them, and both go into a Uniswap position. If BNB rises, the loan gets heavier while the
                position turns into dollars; at your level it closes and those dollars back the loan. If BNB falls, it turns into BNB, which pays the loan back. Neither needs a swap.
              </p>
              <p>
                <strong>Health</strong> is what backs the loan, as the lender counts it, over what you owe. At 1.00 it can be liquidated. A loan can still lose money: before fees and
                interest it loses when BNB moves far either way.
              </p>
              <h3>Hide a plan</h3>
              <p>
                On a public chain everyone can read when a plan will act, and trade against it. With <strong>Hide my conditions</strong> on, its conditions, their numbers, “and” or “or”, and
                which side is used are encrypted on your device with Zama&apos;s FHE and stored that way. What it does stays public, and two plans that do the same look the same. The contract compares it with public
                numbers without decrypting it and gives one answer: due, or not yet. You can read your own with one signature, change it, and let another wallet read it until a day you choose.
              </p>
              <p>
                Every condition about the position or its pair can be hidden, not one about another pool or your own contract. Prices are Chainlink&apos;s. A price level cannot move after each run, “only if it lasts” works for leaving the range,
                and a repeating plan runs at most once an hour.
              </p>
              <h3>Hidden orders</h3>
              <p>
                Under <Link href="/orders">Orders</Link> you deposit a token and give up to four steps: take-profits, a stop-loss, or both. Whichever comes first leaves nothing for the other. Others see
                the deposit, not the prices, the sizes, which step is a stop, or whether all of it is meant to trade. What has not traded can be taken back any time.
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Hidden</th>
                    <th>Public</th>
                  </tr>
                </thead>
                <tbody>
                  <tr><td>When a plan acts, and on what</td><td>The position, and what the plan does</td></tr>
                  <tr><td>An order&apos;s prices and sizes, and which is a stop</td><td>Who, the deposit, and each trade</td></tr>
                  <tr><td>The health at which a loan is protected</td><td>The loan, its health now, and a public level under the hidden one</td></tr>
                </tbody>
              </table>
              <h3>Who may check</h3>
              <p>
                By default anyone may ask, and each “not yet” is public: a small hint. You can name one keeper instead. Then only it and you may ask, and a “not yet” stays with whoever asked. That
                keeper never sees your numbers and cannot move your money, but if it is off, only you can step in.
              </p>
              <Callout kind="warn" title="What to know">
                An answer usually takes seconds, sometimes much longer; a price that comes and goes meanwhile is missed. If answers do not come, a loan is still protected at its public level, but
                hidden plans and orders wait. Once something is due, the yes is public for a few seconds before it runs: what that can cost you is limited by your slippage. A limit order fills
                at your price or better before the pool&apos;s fee, or not at all. A stop cannot promise its price.
              </Callout>
              <p>
                <Link href="/proof">Check it yourself</Link>: what anyone can read of all this, without a wallet.
              </p>
              <h3>Backup money</h3>
              <p>
                Any wallet can add dollars to a loan. They can only help it or go to its owner, so a wallet nobody connects with you can do it. Paying in Zcash through NEAR Intents is a
                price preview here: it pays out on real networks only.
              </p>
              <p>The lender on this testnet is our stand-in for Venus, which has no working test market for it.</p>
            </Section>
          ),
        },
      ]
    : []),
  {
    id: "assistant",
    title: "The assistant",
    group: "guide",
    keywords: "assistant ai gemini chat describe natural language build strategy ask",
    render: () => (
      <Section id="assistant" title="The assistant" lead="Describe a plan in words; it fills in the same steps you could pick by hand.">
        <p>
          In the builder, press <Kbd>Ask Alucard</Kbd> (or <Kbd>⌘K</Kbd>): “if ETH drops out of my range, move it into USDT/USDC and come back when it&apos;s back
          in range”. If something is missing it asks. Then it lists the steps, with <Kbd>Undo</Kbd> and <Kbd>Test it</Kbd>.
        </p>
        <p>
          It can misunderstand, so read the steps. What it writes passes the same checks as a plan made by hand, and it never signs anything. Your words go to
          Google&apos;s Gemini.
        </p>
      </Section>
    ),
  },
  {
    id: "backtest",
    title: "Checking a wallet, testing a plan",
    group: "guide",
    keywords: "backtest history replay results wallet check positions best plan",
    render: () => (
      <Section id="backtest" title="Checking a wallet, testing a plan" lead="What a plan would have done with real positions, and with the one you are making.">
        <h3>Checking a wallet</h3>
        <p>
          <Link href="/wallet">Paste an address or ENS name</Link>. Its newest Uniswap v3 and v4 positions on Ethereum, Base and Arbitrum are listed, open and closed, up to 40 on
          each network. Each is replayed on its own pool&apos;s history with 12 plans.
        </p>
        <ul>
          <li>
            <strong>What it really made</strong> is read from the chain: money out, what is still in, and the fees, less the money put in, each in dollars of its own day.
          </li>
          <li>
            <strong>Each plan</strong> gets the same money, range and dates, and pays gas at that day&apos;s price, the swaps&apos; costs and our fees. Prices are read about every 15
            minutes (up to 4,000 times), so a stop&apos;s exact fill is an estimate.
          </li>
          <li>
            <strong>The best plan is picked afterwards.</strong> With 12 to choose from, one often beats doing nothing in the past. That says little about the next months.
          </li>
          <li>
            <strong>No result</strong> when the replay misses the real fees by more than 20%, or for: pairs without a dollar coin, ETH or BTC; hooks that change swaps, and fees that
            change or are over 3%; positions opened outside their range, under $100, or open for less than an hour; pools almost nobody traded in.
          </li>
        </ul>
        <h3>Testing a plan</h3>
        <p>
          <Kbd>Test it</Kbd> in the builder replays your plan on every swap of the Ethereum mainnet Uniswap v3 pool of the same pair, from 5 April to 3 October 2026, next to
          the same position without a plan and to just holding. Your range and prices keep their distance from the price. <strong>Every 30 days</strong> repeats it from each
          week&apos;s start. <strong>Chainlink path</strong> uses your own test pool instead, rebuilt from Chainlink&apos;s prices.
        </p>
        <Callout title="Does the replay run what the contract runs?">
          500 random plans on four made-up price paths each run at the same swaps in both, and end within 0.1% of the same money (
          <code>test/autopilot/Autopilot.parity.t.sol</code>). Not in that test: moves into another pool, conditions on another pool, your own condition, and the price of gas.
        </Callout>
        <Callout kind="warn" title="What a replay cannot tell you">
          The past does not predict the future. Chainlink&apos;s past prices are not in the data, so the pool&apos;s own price from two minutes before stands in. Gas is one fixed price. A
          keeper runs each step 12 seconds after it is due; today&apos;s testnet keeper is much slower. Not counted: fees earned in the pool a move goes into, and your own swaps moving later
          prices.
        </Callout>
      </Section>
    ),
  },
  {
    id: "study",
    title: "Real results",
    group: "guide",
    keywords: "study research results evidence real lp positions replay trailing stop ethereum",
    render: () => (
      <Section id="study" title="What real LPs would have got" lead="Real Uniswap positions, replayed with and without a plan. Every result is shown, good and bad.">
        <Study />
      </Section>
    ),
  },
  {
    id: "keepers",
    title: "Who runs the steps",
    group: "guide",
    keywords: "keeper execute bot arbitrage run earn",
    render: () => (
      <Section id="keepers" title="Who runs the steps" lead="A blockchain does nothing by itself: someone has to send the transaction.">
        <p>
          <strong>Anyone</strong> can run a step whose condition is true, from the <Link href="/keeper">Keeper</Link> page or with a bot, and gets its gas back plus {KEEPER_MARGIN_PCT}%. The
          contract checks the condition, the price and your limits again itself.
        </p>
        <Callout kind="warn" title="On testnet, our own keeper is slow">
          It looks {KEEPER_LOOKS}, not all day. A ready step can wait that long, and is skipped if the price has moved back by then. A trailing stop&apos;s best price and the
          start of “only if it lasts” are also noted only when a keeper looks. Run your own step, or your own bot, to be faster.
        </Callout>
        <Dev title="Run a keeper">
          <Code lang="bash">{`cd frontend && npm install
CHAIN=sepolia RPC_URL=https://... KEEPER_PRIVATE_KEY=0x... npm run bot   # looks every 12 s
npm run bot -- --dry      # says what is due, sends nothing, needs no key
npm run bot -- --once     # one round, for a scheduler`}</Code>
          <p>
            It asks <code>Scanner.scan</code> what is due, runs exits of one pool together (<code>runTogether</code>) and skips what would lose it money. On a testnet it also trades the
            pools back to Chainlink&apos;s price, unless started with <code>--no-arb</code>.
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "safety",
    title: "Safety and limits",
    group: "guide",
    keywords: "safety security manipulation flash loan slippage expiry payout withdraw chainlink pushed price admin",
    render: () => (
      <Section id="safety" title="Safety and limits" lead="What protects your position, and what does not.">
        <Cards
          items={[
            { icon: ShieldCheck, title: "Checked against Chainlink", text: `A pool's price counts only within about ${BAND.pct}% of Chainlink's (${BAND.stablePct}% for two stablecoins).` },
            { icon: ArrowLeftRight, title: "Swaps have a limit", text: "A swap fills within your slippage of the better of the two prices, or the whole step waits." },
            { icon: Layers, title: "Failed payouts are kept", text: "If a transfer to you fails, it is kept for you to withdraw to any address." },
            { icon: KeyRound, title: "No admin over your plan", text: "Fees, limits and the contract are fixed. The price list's owner can only add tokens and allow hooks." },
          ]}
        />
        <Callout kind="warn" title="What can still go wrong">
          <ul>
            <li>The contracts have not been audited.</li>
            <li>A stop is not a guaranteed price. A fast fall can pass it, and a sale that does not fit your slippage waits.</li>
            <li>A push inside the allowed band can trigger a one-time exit early, and whoever pushes can gain up to your slippage from its sale.</li>
            <li>A step runs late, or not at all, if nobody runs it, gas is above your limit, or gas is over {GAS_LIMIT.ofMovedPct}% of what it moves.</li>
            <li>No fresh Chainlink price means no step runs. You can always withdraw yourself, at Uniswap.</li>
            <li>A position that falls under ${MIN_POSITION_USD} after its plan was set keeps the plan, but keepers are not paid enough to run it.</li>
          </ul>
        </Callout>
        <p>
          The full list for reviewers is in <a href="https://github.com/Ronnieraj37/alucard/blob/main/audits/README.md" target="_blank" rel="noreferrer">audits/README.md</a>.
        </p>
      </Section>
    ),
  },
  {
    id: "faq",
    title: "FAQ",
    group: "guide",
    keywords: "faq questions help support problem bug report contact",
    render: () => (
      <Section id="faq" title="FAQ">
        <h3>Can I change or remove a plan?</h3>
        <p>
          Yes, with <Kbd>Edit</Kbd> or <Kbd>Take it off</Kbd>. While the money is away it cannot be edited: wait until it is back, or take the plan off. Then the money
          stays where it is, in your name.
        </p>
        <h3>Why does a ready step not run?</h3>
        <p>Nobody has run it yet, the pool is too far from Chainlink&apos;s price, or selling now would go past your slippage. The page shows the reason.</p>
        <h3>Why did following the price give me a new NFT?</h3>
        <p>A Uniswap position&apos;s range cannot change, so a new one is opened in your wallet and the plan goes with it.</p>
        <h3>Something does not work. Where do I say so?</h3>
        <p>
          Open an issue on <a href="https://github.com/Ronnieraj37/alucard/issues" target="_blank" rel="noreferrer">GitHub</a>. If it could put other people&apos;s positions at risk, do not
          post it: <a href="https://github.com/Ronnieraj37/alucard/blob/main/SECURITY.md" target="_blank" rel="noreferrer">tell us privately</a>.
        </p>
      </Section>
    ),
  },

  // ================================================================ developer
  {
    id: "architecture",
    title: "Architecture",
    group: "dev",
    keywords: "architecture contracts flow diagram autopilot rulebook prices poolmanager subscriber",
    render: () => (
      <Section dev id="architecture" title="Architecture" lead="Who calls what, and where the money is.">
        <Architecture />
        <Rows
          rows={[
            ["Autopilot", "Keeps the rules and runs them. Uniswap's PositionManager tells it when a position is subscribed, unsubscribed, transferred or burned (ISubscriber). No admin."],
            ["RuleBook", "Is a condition true, is a pool's price near Chainlink, is a rule valid; swap limits and amounts. Holds nothing."],
            ["Prices", "The tokens and their Chainlink feeds, and what a run is paid for gas. Its owner can only add."],
            ["Steps", "A library Autopilot runs: take out, swap, put in, open."],
            ["Scanner", "Read-only: which rules are due, a page at a time."],
          ]}
        />
        <h3>Life of a rule</h3>
        <Steps
          items={[
            <>
              The owner approves Autopilot for the NFT and calls <code>positionManager.subscribe(id, autopilot, abi.encode(Config))</code>. Autopilot checks the rule and the
              position&apos;s value, and stores it.
            </>,
            <>
              Anyone calls <code>run(id, upper, payTo)</code> once <code>whyNot(id, upper)</code> is 0.
            </>,
            <>
              Inside one <code>unlock</code>: take out through the PositionManager → fee and gas → sell (optional) → put back, open a new range or enter the
              other leg (optional) → pay the owner.
            </>,
            <>The rule ends when both sides are off, the position is empty, or the owner ends it.</>,
          ]}
        />
      </Section>
    ),
  },
  {
    id: "addresses",
    title: "Addresses",
    group: "dev",
    keywords: "addresses deployment sepolia etherscan pools tokens",
    render: () => (
      <Section dev id="addresses" title="Addresses" lead="Test networks only. Source of truth: deployments/sepolia-v2.json.">
        {DEPLOYMENTS.map((d) => (
          <div key={d.id}>
            <h3>
              {d.label} (chain id {d.id})
            </h3>
            <table>
              <tbody>
                {(
                  [
                    ["Autopilot", d.core.autopilot],
                    ["RuleBook", d.core.ruleBook],
                    ["Prices", d.core.prices],
                    ["Scanner", d.core.scanner],
                    ["TestFaucet", d.core.faucet],
                    ["Uniswap PoolManager", d.core.poolManager],
                    ["Uniswap PositionManager", d.core.positionManager],
                    ["Swap router (hookmate)", d.core.swapRouter],
                    ["Permit2", d.core.permit2],
                    ...Object.entries(d.tokens).map(([sym, a]) => [`Test ${sym}`, a]),
                  ] as [string, string | undefined][]
                ).map(
                  ([n, a]) =>
                    a && (
                      <tr key={n}>
                        <td>{n}</td>
                        <td>
                          <A a={a} explorer={d.explorer} />
                        </td>
                      </tr>
                    ),
                )}
              </tbody>
            </table>
          </div>
        ))}
        <h3>Pools this app opens positions in</h3>
        <p>A plan works in any other hookless pool of listed tokens too.</p>
        <table>
          <thead>
            <tr>
              <th>Index</th>
              <th>Pool</th>
              <th>Spacing</th>
            </tr>
          </thead>
          <tbody>
            {POOLS.map((p) => (
              <tr key={p.index}>
                <td>{p.index}</td>
                <td>
                  {p.base.symbol} / {p.quote.symbol} · {p.key.fee / 10_000}%
                </td>
                <td>{p.key.tickSpacing}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    ),
  },
  {
    id: "storage",
    title: "Rule storage",
    group: "dev",
    keywords: "storage layout bits slot packing orderstate word side edge checker value checkpool combine hold trail memo runsleft",
    render: () => (
      <Section dev id="storage" title="Rule storage" lead="Four storage slots per rule: two for its settings, and one 256-bit word for each side.">
        <h3>Slots 0 and 3: settings</h3>
        <BitMap which="slot0" />
        <BitMap which="slot3" />
        <h3>Slots 1 and 2: one word per side</h3>
        <p>
          Slot 1 is the lower side (fires when the tick falls), slot 2 the upper side (fires when it rises, or on time). Each word holds everything its own
          check needs, so checking one side never reads the other. Every side has room for two conditions (A and B, joined by and / or), a hold, a trailing
          stop and a run limit.
        </p>
        <BitMap which="side" />
        <p>A rule that moves keeps its second leg (<code>Plan</code>) apart: the parking position, its two sides, and the amounts while waiting.</p>
        <Callout kind="note">
          In code the struct fields are <code>uint8</code>/<code>uint16</code> (Solidity has no 6-bit type); <code>encodeSide</code> packs them to the widths above
          and reverts <code>FieldTooLarge</code> rather than letting a value spill into its neighbour. A fuzz test changes one field at a time and checks
          nothing else moves.
        </Callout>
        <h3>Decode a word</h3>
        <Decoder />
      </Section>
    ),
  },
  {
    id: "encoding",
    title: "Encoding a plan",
    group: "dev",
    keywords: "encoding encoderules side lane orientation baseis0 tick price checker actions validate",
    render: () => (
      <Section dev id="encoding" title="Encoding a plan" lead="How the editor’s cards become contract sides (lib/rules.ts).">
        <h3>Lanes and sides</h3>
        <p>
          The UI speaks in the base token’s price (“if WETH falls”). Ticks measure token1 per token0, so when the base token is token1 a falling base price is a
          rising tick. The app picks the base by a fixed ranking (USDC, USDT, DAI, WETH, ETH, WBTC, LINK: the earlier one is the quote).
        </p>
        <Code lang="ts">{`contractSide(pool, lane) = (lane === "up") === pool.baseIs0 ? "upper" : "lower"
// a "price in another pool" trigger uses the WATCHED pool's orientation
tick(price) = log(t1per0 * 10^(dec1 - dec0)) / log(1.0001),  t1per0 = baseIs0 ? price : 1 / price`}</Code>
        <h3>Blocks to fields</h3>
        <table>
          <thead>
            <tr>
              <th>Block</th>
              <th>Fields</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Leaves my range (+x%)</td>
              <td>
                <code>checker=1</code>, <code>value = ticks(x%)</code>; with repeating Follow, at least one spacing
              </td>
            </tr>
            <tr>
              <td>Price reaches P</td>
              <td>
                <code>checker=2</code>, <code>value = tick(P)</code>, <code>checkPool = 0</code>
              </td>
            </tr>
            <tr>
              <td>Price in pool #n reaches P</td>
              <td>
                <code>checker=2</code>, <code>value</code> = tick in pool n, <code>checkPool = n</code>
              </td>
            </tr>
            <tr>
              <td>Chainlink price reaches P</td>
              <td>
                <code>checker=5</code>, <code>value = tick(P)</code> of the pair&apos;s Chainlink price (<code>Prices.pairTick</code>),{" "}
                <code>checkPool</code> = the pool whose pair it reads (0 = own)
              </td>
            </tr>
            <tr>
              <td>My own condition</td>
              <td>
                <code>checker=8</code>, <code>value = 0</code>, <code>checkPool = 0</code>; the address is <code>Config.condition</code>
              </td>
            </tr>
            <tr>
              <td>Every h hours</td>
              <td>
                <code>checker=3</code>, <code>value = h × 60</code>
              </td>
            </tr>
            <tr>
              <td>Trailing stop (x%)</td>
              <td>
                <code>checker=4</code>, <code>value</code> = ticks for a move of x%; the best tick seen (near Chainlink) is kept in <code>best</code> and raised by <code>poke</code>
              </td>
            </tr>
            <tr>
              <td>Second condition (and / or)</td>
              <td>
                <code>checker2</code>, <code>value2</code>, <code>checkPool2</code> like condition A; <code>combine</code> 1 = and, 2 = or
              </td>
            </tr>
            <tr>
              <td>Only if it lasts m minutes</td>
              <td>
                <code>holdMinutes = m</code> (1–1,440): the condition must have been true since <code>armedAt</code> (set by the first <code>poke</code> that
                sees it true, cleared by one that sees it false) for m minutes
              </td>
            </tr>
            <tr>
              <td>Fees earned x% / fees dry up y% a year</td>
              <td>
                <code>checker=6</code>, <code>value = x × 100</code> (bps of the position); <code>checker=7</code> (lower side only, must leave),{" "}
                <code>value = y × 100</code>, from the fees since the last collection (at least an hour)
              </td>
            </tr>
            <tr>
              <td>Move the money</td>
              <td>
                bit 4 with remove 100% and keep fees (leaving a held token: bit 4 alone), always <code>repeat</code>; swap bit when it must sell into the shared
                token. The place is <code>Config.legs</code> (1 = wait, 2 = the position <code>parkId</code>),
                its ways back in <code>awayLower</code> / <code>awayUpper</code>
              </td>
            </tr>
            <tr>
              <td>Withdraw x% / Send fees</td>
              <td>
                bit 1 (remove), <code>removeBps = x × 100</code>; “send fees” clears bit 0 (otherwise set)
              </td>
            </tr>
            <tr>
              <td>Convert to T</td>
              <td>
                bit 2, <code>swapToToken1 = (T is token1)</code>
              </td>
            </tr>
            <tr>
              <td>Compound / Follow (w%)</td>
              <td>
                bit 3, <code>addMode</code> 0 / 1; Follow also sets remove 100% and <code>shape</code> = ⌈ticks(w)/spacing⌉ (upper: bits 0–10, lower: 11–21)
              </td>
            </tr>
            <tr>
              <td>Repeat</td>
              <td>
                <code>repeat</code>; a repeating price level stores its step in <code>shape</code> (except with Follow, whose width is there); a run limit goes in <code>runsLeft</code>
              </td>
            </tr>
          </tbody>
        </table>
        <h3>Validation (RuleBook.checkRule)</h3>
        <ul>
          <li>Swap and add together are rejected. A side that removes everything and adds nothing cannot repeat.</li>
          <li>TICK, LINK and TRAIL may read any pool in the table (LINK reads that pool&apos;s pair on Chainlink).</li>
          <li>A repeating TICK side without add needs a step; a re-centre needs remove 100% and both widths, and cannot repeat on a price level.</li>
          <li>Holds are at most a day. APR only on the lower word, of a side that leaves.</li>
          <li>Moves need a second leg; a held-token leg only moves; a move into another pair must swap into the shared token.</li>
          <li>
            <code>Steps.checkNeeds</code> then checks the approvals, the position&apos;s value, and that a way out and a way back are not both true at one price.
          </li>
        </ul>
      </Section>
    ),
  },
  {
    id: "execution",
    title: "A run, step by step",
    group: "dev",
    keywords: "run execution flow whynot group together charge",
    render: () => (
      <Section dev id="execution" title="A run, step by step" lead="What Autopilot._runOne does, in order.">
        <Code lang="text">{`1  whyNot(id, upper): has a rule, not expired, side on, NFT still the owner's and subscribed,
   approved, a minute since the last run, hold lasted, pool near Chainlink (an exit without a
   sale may go by Chainlink's price alone), condition true (at Chainlink's price too if it repeats or moves)
2  take out removeBps of the liquidity and all fees (PositionManager)
3  fee = ${FEE.exitPct}% of an exit (also into waiting tokens), ${FEE.movePct}% of a move into a range, ${FEE.feesPct}% of fees when only they move, max $${FEE.capUsd};  gas = units x price x ${1 + KEEPER_MARGIN_PCT / 100}, under the owner's limit and ${GAS_LIMIT.ofMovedPct}%, and ${GAS_LIMIT.ofFeesPct}% when only fees move
4  fees the rule does not keep -> owner
5  swap (bit 2): all of one token, limit = owner's slippage from the better of pool and Chainlink
6  move (bit 4): check the other pool, swap to its range's mix, put in; or keep as ERC-6909
7  add (bit 3): same range, or a new position around the price (the rule moves to it)
8  side: lastRun = now; repeat ? (price level steps on) : off.  Both off or empty -> rule ends
9  the rest -> owner`}</Code>
        <p>
          <code>runTogether(ids, upper, payTo)</code> does this for many exits in one pool with a single swap: everyone gets the same price, the strictest slippage
          counts for all, and rules that cannot run are skipped. It always runs in a transaction of its own.
        </p>
        <p>
          A payout that fails is kept in <code>owed[owner][currency]</code>; the owner takes it with <code>withdraw(currency, to)</code>.
        </p>
      </Section>
    ),
  },
  {
    id: "backtest-api",
    title: "Backtest API",
    group: "dev",
    keywords: "backtest api engine python vercel numpy request response",
    render: () => (
      <Section dev id="backtest-api" title="Backtest API" lead="A Vercel Python function in the same project as the app.">
        <Code lang="http">{`GET /api/backtest?q=<base64url(JSON)>     # cached: a year for mainnet history, an hour for our pools
POST /api/backtest  (JSON body)            # same, not cached`}</Code>
        <Code lang="json">{`{
  "pool": "eth_usdc_005",                     // or eth_usdc_030, wbtc_usdc_030, wbtc_eth_005, usdc_usdt_001,
                                              // dai_usdc_001, link_eth_030, or "sepolia:<pool index>"
  "start": 1775347200, "days": 90,            // or "mode": "windows" (every 30-day window, weekly)
  "depositUsd": 10000,
  "range": { "loPct": -5, "hiPct": 5 } | { "full": true },       // or "ticks": [lo, hi], a real position's own
  "order": { "lower", "upper", "home", "away", "awayLower", "awayUpper" },  // the sides as packed words
  "refTick": 0, "homeIndex": 1, "spacing": 60, "baseIs0": true,         // where the levels were made
  "gasUsdPerM": 2, "slippagePct": 1, "delaySec": 12,
  "maxCostUsd": 20,                           // the owner's limit: a run above it waits
  "pokeSec": 0                                // how often a trailing high or a wait is noted (0 = every swap)
}`}</Code>
        <p>
          The engine (<code>frontend/api/_engine.py</code>, numpy only) decodes the order words and runs the contract’s steps on each recorded swap. Chainlink&apos;s past
          prices are not in the data: a recorded pool must be within the band of its own price two minutes before instead. Price levels move with the history (a level x%
          from today stays x% from the start), mirrored when the history lists the tokens the other way round. A keeper runs a set delay after a condition holds, and only
          if it still holds. Fees:
        </p>
        <Code lang="text">{`fee earned on a swap = fee_LP × overlap_fraction × L_position / (L_pool + L_position)
overlap_fraction ∈ [0, 1]: share of the swap's input that traded inside your range`}</Code>
        <p>
          Our test pools (<code>sepolia:&lt;index&gt;</code>, <code>frontend/api/_chain.py</code>) have no traders, so their history is worked out from every round of the two
          tokens&apos; Chainlink feeds. An arbitrageur trades the pool to the edge of its fee band around that price, so the fees are a lower bound:
        </p>
        <Code lang="text">{`pool price after a round = Chainlink × (1 − fee)  if Chainlink rose past the band
                         = Chainlink / (1 − fee)  if it fell past it (no trade inside the band)
fee earned = L_position × overlap_fraction × Δ × fee / (1 − fee)
Δ = change of √P (token1 in) or of 1/√P (token0 in)`}</Code>
        <p>
          Data: <code>frontend/api/_data/*.npz</code>. Checks: <code>test/autopilot/Autopilot.parity.t.sol</code> (2,000 replays against the contracts) and{" "}
          <code>frontend/api/test_chain_history.py</code> (our test pools). The wallet check has its own function, <code>/api/wallet</code> (<code>frontend/api/_lp.py</code>), on
          the same engine.
        </p>
      </Section>
    ),
  },
  {
    id: "reference",
    title: "Function reference",
    group: "dev",
    keywords: "functions abi events reference api run subscribe",
    render: () => (
      <Section dev id="reference" title="Function reference">
        <h3>For owners</h3>
        <Rows
          rows={[
            ["positionManager.subscribe(id, autopilot, config)", "Attach a rule (approve Autopilot for the NFT first)."],
            ["positionManager.unsubscribe(id)", "End it."],
            ["setRule(id, config)", "Replace it while the money is home."],
            ["cashOut(currencies, to)", "Take out tokens a rule was waiting in (your own ERC-6909 balance in the PoolManager)."],
            ["withdraw(currency, to)", "Take a payout that could not be sent."],
          ]}
        />
        <h3>For anyone</h3>
        <Rows
          rows={[
            ["run(id, upper, payTo)", "Run one side. payTo gets the gas payment."],
            ["runTogether(ids, upper, payTo)", "Run exits of one pool with one swap."],
            ["poke(id, upper)", "Note a trailing stop's best price, or when a hold's condition was first true. Unpaid."],
            ["collect(currency)", "Send the protocol's fees to the treasury."],
            ["RuleBook.registerPool(key)", "Add a pool of listed tokens (attaching a rule does it too)."],
            ["Prices.measureStorage()", "Measure what storing something new costs on this chain. It only goes up."],
          ]}
        />
        <h3>For the price list&apos;s owner</h3>
        <Rows
          rows={[
            ["Prices.list(token, feed, maxAge, stable)", "Add a token. It cannot be changed or removed."],
            ["RuleBook.allowHook(hook)", "Allow pools with this hook, for good."],
          ]}
        />
        <h3>Views</h3>
        <Rows
          rows={[
            ["whyNot(id, upper) → bytes4", "The error run would give now; 0 = it can run."],
            ["ruleOf(id) / planOf(id)", "The rule and its second leg."],
            ["count() / ids(from, size)", "All positions with a rule."],
            ["Scanner.scan(autopilot, from, size)", "What is due, for both sides."],
            ["Prices.runCost(run, asks, members)", "What a run is paid now, in USD with 8 decimals. asks: it uses the owner's own condition."],
            ["RuleBook.checkRule(home, away, legs, sides)", "Reverts unless a rule is valid."],
          ]}
        />
        <h3>Events</h3>
        <p>
          <code>RuleSet · RuleEnded · Ran · Followed · Poked · PayoutHeld</code>
        </p>
      </Section>
    ),
  },
  {
    id: "local-dev",
    title: "Run it locally",
    group: "dev",
    keywords: "local development commands tests forge npm deploy anvil fork",
    render: () => (
      <Section dev id="local-dev" title="Run it locally">
        <Code lang="bash">{`git submodule update --init --recursive
cd frontend && npm install && npm run setup:api && cd ..
forge test                                   # contract tests (Autopilot.parity needs the npm install)

# the whole product on a local copy of the chain
anvil --fork-url "$SEPOLIA_RPC" --port 8547  # terminal 1
script/rehearse-fork.sh                   # terminal 2: deploys, opens, runs and closes positions

cd frontend
npm run dev:api                              # terminal 3: the backtest and wallet APIs
npm run dev                                  # terminal 4: http://localhost:3000`}</Code>
      </Section>
    ),
  },
];
