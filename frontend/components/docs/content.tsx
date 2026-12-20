"use client";

import { GAS_FAUCETS } from "@/lib/chain";
import { ArrowLeftRight, Bot, FlaskConical, KeyRound, Layers, ShieldCheck, Target, Wallet, Waypoints } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { DEPLOYMENTS } from "@/lib/deployments";
import { BAND, FEE, GAS_LIMIT, KEEPER_MARGIN_PCT, MIN_POSITION_USD } from "@/lib/facts";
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
      <Section id="overview" title="What Alucard does" lead="Your Uniswap position stays in your wallet. You tell it what to do when the price moves, and it gets done.">
        <h3>The problem</h3>
        <p>
          On Uniswap you pick a price range and your money sits there. While the price is inside the range you earn fees. When it leaves, you stop earning,
          and your position has turned into the token that fell. Nothing changes until you notice and act yourself, at any hour.
        </p>
        <h3>The idea</h3>
        <p>
          You attach a <strong>plan</strong> to the position: when to act, what to do, where the money goes, and what brings it back. When a condition comes
          true, its steps run on-chain. It works for positions you open here and for ones you already have.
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
            <tr><td>It leaves my range (either way)</td><td>Follow it: open a new range around the price.</td></tr>
            <tr><td>ETH rises 10%</td><td>Withdraw 25% to my wallet, again every 5% higher, four times.</td></tr>
            <tr><td>ETH falls 8% from its best price</td><td>Withdraw everything and sell it for USDC (a trailing stop).</td></tr>
            <tr><td>It leaves my range, and stays out for 30 minutes</td><td>Withdraw (a quick wick does not count).</td></tr>
          </tbody>
        </table>
        <Cards
          items={[
            { icon: Wallet, title: "You keep the position", text: "It is an ordinary Uniswap NFT in your own wallet, before, during and after.", href: "#custody" },
            { icon: KeyRound, title: "Works with what you have", text: "Add a plan to any Uniswap v4 position in a supported pool, whenever you like.", href: "#existing" },
            { icon: Waypoints, title: "Move to another pool and back", text: "Earn in a stablecoin pool while ETH is out of range, and come back by your own rule.", href: "#strategies" },
            { icon: FlaskConical, title: "Check a wallet", text: "See what the best plan would have made with each of your real Uniswap positions.", href: "#backtest" },
            { icon: Bot, title: "Anyone can run a step", text: "No company in the middle: whoever runs a step that is due gets its gas paid, and a margin.", href: "#keepers" },
            { icon: Target, title: "Limit orders", text: "Sell at a price you choose, and earn pool fees while it fills.", href: "#limit-orders" },
          ]}
        />
        <Callout kind="note">
          Alucard does not pick plans or claim that one beats holding. It gives you the parts, lets you test them on history, and runs what you build.
        </Callout>
        <Callout kind="warn" title="Testnet">
          Alucard runs on test networks with test tokens that have no value. The contracts have not been audited yet.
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
      <Section id="getting-started" title="Getting started" lead="Three minutes from zero to your first position.">
        <Steps
          items={[
            <>
              <strong>Connect a wallet</strong> with <Kbd>Connect</Kbd>. Wallets connect through WalletConnect&apos;s window (browser wallets, phone wallets by QR code or link), and the app offers to switch to Ethereum Sepolia if needed.
            </>,
            <>
              <strong>Get test ETH</strong> for network fees. It is free: <a href={GAS_FAUCETS[11155111]} target="_blank" rel="noreferrer">ethereum.org lists the Sepolia faucets</a>.
            </>,
            <>
              <strong>Get test tokens</strong> with <Kbd>Faucet</Kbd> in the header: one transaction gives you some of each.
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
            <>Pick a pair, then a range: a preset (±2%, ±5%, ±15%, full) or your own low and high price.</>,
            <>
              Type what you want to put in. A range needs the two tokens in a certain ratio, so if yours differ the app swaps just enough first. It compares
              its routes, also through two pools, takes the best one, and shows you what the swap costs. <Kbd>Match without swapping</Kbd> fills in the other token instead.
            </>,
            <>
              Add a plan if you like, now or later. Without one it is a plain Uniswap position, and using Alucard for it is free.
            </>,
            <>
              Confirm. With a wallet that can bundle steps it is one confirmation. Otherwise the first time takes a few (Uniswap&apos;s own token approvals, the
              swap, the position), and fewer afterwards.
            </>,
          ]}
        />
        <p>
          A little (around 1 to 4%) can stay in your wallet: the position is sized so that it still opens if the price moves slightly while you confirm. The page
          shows how much before you sign.
        </p>
        <Dev>
          <p>
            Minted on Uniswap&apos;s <code>PositionManager</code> in one <code>multicall</code>: Permit2 signature, mint, approve, <code>subscribe</code>. Quotes
            come from Uniswap&apos;s <code>V4Quoter</code> (<code>lib/quote.ts</code>); the swap size from <code>lib/mix.ts</code>.
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "existing",
    title: "Positions you already have",
    group: "guide",
    keywords: "existing position add strategy attach subscribe nft import v4 uniswap app",
    render: () => (
      <Section id="existing" title="Positions you already have" lead="A plan can be added to a Uniswap v4 position at any time, wherever you opened it.">
        <p>
          <Link href="/pool">Pool</Link> lists the Uniswap v4 positions in your wallet. Open one and press <Kbd>Add a plan</Kbd>. Nothing is closed or
          moved, and the range, liquidity and NFT stay the same. If one is missing from the list, open it by its number.
        </p>
        <h3>What is needed</h3>
        <ul>
          <li>Both tokens have a Chainlink price on our list. The contracts use it to ignore prices someone pushed.</li>
          <li>The pool has no hook (a custom contract some v4 pools run), unless we added that hook.</li>
          <li>
            The position is worth <strong>${MIN_POSITION_USD} or more</strong>. Below that, a run would cost more than it is worth to you, and nobody would watch it.
          </li>
        </ul>
        <p>Positions that cannot have a plan are listed with the reason. Uniswap v3 positions are not supported.</p>
      </Section>
    ),
  },
  {
    id: "custody",
    title: "Who holds what",
    group: "guide",
    keywords: "custody approval nft wallet unsubscribe revoke permission transfer stop",
    render: () => (
      <Section id="custody" title="Who holds what" lead="You hold the position. You give one contract permission to do what your plan says, and you can take it back.">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Where the money is</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Normally</td><td>In your Uniswap position, in your wallet.</td></tr>
            <tr><td>Moved to another pool</td><td>In a second Uniswap position, also in your wallet. It is opened with the plan, holding about a cent.</td></tr>
            <tr><td>Waiting in plain tokens</td><td>In Uniswap&apos;s own contract, as a balance in your name. <Link href="/pool">Pool</Link> shows it, with a button to take it out.</td></tr>
          </tbody>
        </table>
        <h3>What you approve</h3>
        <p>
          The contract gets permission for that position only. A plan that follows the price opens new positions for you, which needs permission for all your
          Uniswap v4 positions; the app asks for it only then. Nobody else may be approved for the position when a plan is added: they could change it. The contract can use the permission only to run a rule you set, and no admin can change it.
          Every permission a plan needs is asked for before the plan is attached: the contract refuses a plan that could never run, so you are
          never shown as covered when you are not. If you remove “follow the price”, you can take the wider permission back in your wallet.
        </p>
        <h3>How to stop</h3>
        <ul>
          <li>
            <Kbd>Take it off</Kbd> on the position&apos;s page. The position stays exactly as it is.
          </li>
          <li>Or without us: unsubscribe or transfer the NFT. Each ends the plan, at Uniswap&apos;s contract.</li>
          <li>Taking the approval back only pauses it: if you approve again, it runs again.</li>
          <li>You can add or remove liquidity in any Uniswap app while a plan is on.</li>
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
      <Section id="strategies" title="Plans" lead="Two sides: what happens if the price falls, and what happens if it rises. Each side is: when this is true, do these steps.">
        <RangeSides />
        <Shot src="/shots/editor.jpg" alt="The plan builder: the position at the top, a plan for a fall and one for a rise" caption="The builder with the “Leave, earn, come back” template. Each card is one step; click it to open its settings." />
        <p>
          The builder shows the plan as a flow: your position at the top, branching into the two sides, each a short chain of step cards read top to
          bottom. Click a step to open its settings; the <Kbd>+</Kbd> at the end of a side only offers what fits after the steps above it, and greys out
          the rest with the reason. Or describe it to the
          assistant (<Kbd>⌘K</Kbd>): it asks back when something is missing, then fills in the same steps; nothing is signed until you save.
        </p>
        <h3>When: conditions</h3>
        <table>
          <thead>
            <tr>
              <th>Condition</th>
              <th>True when</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Leaves my range</td><td>The price is past your range’s edge, optionally by an extra margin.</td></tr>
            <tr><td>Reaches a price</td><td>The price drops below (falls side) or rises above (rises side) a price you choose.</td></tr>
            <tr><td>Turns from its best price</td><td>A trailing stop: the price falls x% from its highest (or rises x% from its lowest) since the side started.</td></tr>
            <tr><td>Price in another pool</td><td>The same, watching another pool’s price.</td></tr>
            <tr><td>My own condition</td><td>Any contract that answers true or false, pasted by its address (see <a href="#cards">Your own condition</a>).</td></tr>
            <tr><td>Chainlink price</td><td>Chainlink’s (the market’s) price drops below or rises above a level. A push of the pool cannot fire it; add it with “and” to a pool level to have Chainlink confirm it.</td></tr>
            <tr><td>On a timer</td><td>A set time has passed since the side last ran.</td></tr>
            <tr><td>Fees earned</td><td>The fees since they were last collected reach x% of the position.</td></tr>
            <tr><td>Fee rate falls</td><td>Those fees, as a yearly rate, are below x% (after at least an hour).</td></tr>
          </tbody>
        </table>
        <p>
          Add <strong>a second condition</strong> (both, or either one), and <strong>only if it lasts</strong>: the condition must stay true for that many
          minutes in a row (up to a day) before the step runs, so a short wick does not count.
        </p>
        <h3>When Chainlink must agree</h3>
        <ul>
          <li>
            A pool&apos;s price counts only within about {BAND.pct}% of Chainlink&apos;s ({BAND.stablePct}% for two stablecoins). Further off, nothing that swaps or puts money in runs.
          </li>
          <li>
            <strong>An exit that runs once</strong> needs only the pool past your level, inside that band. A small push can trigger it early. To rule that out, add the
            Chainlink price with “and”.
          </li>
          <li>
            <strong>A side that repeats, follows the price, compounds or moves</strong> runs only once Chainlink&apos;s price is past the level too, so pushes cannot wear it down.
          </li>
          <li>
            <strong>A withdrawal without a sale</strong> is never held back by a pushed pool: far from Chainlink, it goes by Chainlink&apos;s price.
          </li>
          <li>
            A trailing stop&apos;s best price and the start of “only if it lasts” are noted by an unpaid check (poke). Today our bot sends it; a brief move between two
            checks can be missed.
          </li>
        </ul>
        <h3>Then: steps</h3>
        <table>
          <thead>
            <tr>
              <th>Step</th>
              <th>Effect</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Move the money</td><td>Everything goes to another place until it comes back by itself: see below.</td></tr>
            <tr><td>Withdraw</td><td>Take some or all of the liquidity out to your wallet.</td></tr>
            <tr><td>Swap</td><td>Swap what was withdrawn into one token at once, never worse than your slippage limit.</td></tr>
            <tr><td>Follow the price</td><td>Move the whole position into a new range around the price (±x%), swapped to the mix it needs.</td></tr>
            <tr><td>Compound</td><td>Put earned fees back into the same range.</td></tr>
            <tr><td>Send fees to wallet</td><td>Fees go to you instead of staying in the position.</td></tr>
            <tr><td>Repeat</td><td>Run again the next time, optionally a set number of times; a price level steps after each run.</td></tr>
          </tbody>
        </table>
        <h3>Move to another pool, and back</h3>
        <p>A move takes everything out of your range and puts it somewhere else until your own condition brings it back:</p>
        <ul>
          <li>
            <strong>Into another pool</strong> that shares a token with yours, another pair or the same pair at another fee. The money is swapped into the
            shared token on the way and goes into a second position of yours there, in a range you choose (±%) when you save.
          </li>
          <li>
            <strong>Wait in plain tokens</strong>: no pool; they are kept in Uniswap&apos;s own contract, in your name.
          </li>
          <li>
            <strong>Come back when</strong>: the price is back in your range (optionally a margin inside it), turns x% from its low or high, after a time, or at
            a price.
          </li>
          <li>
            <strong>Back into</strong> your position, in the same range. Its own sides then start again.
          </li>
        </ul>
        <p>
          If both sides move the money, they share the same place and both ways back watch it, so each way back must not be true the moment the money arrives
          (the editor tells you when one would be).
        </p>
        <h3>What you can combine</h3>
        <ul>
          <li><strong>Each side:</strong> one condition, or two joined with <em>and</em> (both) or <em>or</em> (either), plus optionally “only if it lasts” (1 to 1,440 minutes in a row).</li>
          <li><strong>Steps, in order:</strong> withdraw (1% to 100%) → swap what was withdrawn to one token → send fees to your wallet or compound them; or re-range the whole position around the price; or move everything (a move is always alone).</li>
          <li><strong>Repeat</strong> with an optional run limit (1 to 127). A repeating price level steps by the % you set after each run (a ladder); a trailing stop starts again from the price after the run; each run takes its share of what is left; a side runs at most once a minute.</li>
          <li><strong>Both sides</strong> can be used at once: for example a stop below and take-profit steps above, or re-range both ways.</li>
          <li><strong>Not together:</strong> a plan has two sides, so a stop, a profit target and compounding cannot all be on at once.</li>
          <li><strong>Following the price moves the range itself</strong>, so a side that watches “leaves my range” follows the new range too.</li>
        </ul>
        <h3>What is refused, and why</h3>
        <p>The builder greys these out with the reason, and the contract refuses them too:</p>
        <table>
          <thead>
            <tr>
              <th>Combination</th>
              <th>Why it is refused</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Repeat after withdrawing everything</td><td>Nothing is left to repeat on.</td></tr>
            <tr><td>Repeat “leaves my range” without re-ranging</td><td>The range does not move, so it would fire again straight away.</td></tr>
            <tr><td>Repeat a fixed price level on a re-ranging side</td><td>The level cannot step (the side’s step setting holds the range widths), so it would fire again straight away.</td></tr>
            <tr><td>“Or” with a repeating “leaves my range”</td><td>Either condition alone fires, so it would fire again straight away. Use “and”.</td></tr>
            <tr><td>Swap without a withdraw before it</td><td>There is nothing to swap.</td></tr>
            <tr><td>Swap, then put the tokens back in</td><td>Contradictory: re-ranging and compounding keep the tokens in the pool.</td></tr>
            <tr><td>Re-range plus withdraw or compound</td><td>Re-ranging already moves everything.</td></tr>
            <tr><td>Move plus other steps</td><td>A move takes everything.</td></tr>
            <tr><td>Move on one side, follow the price on the other</td><td>The move comes back into a fixed range, which following would leave behind.</td></tr>
            <tr><td>“Fees earn less than” without leaving</td><td>It is a reason to leave: withdraw everything or move.</td></tr>
            <tr><td>Two trailing stops on one side</td><td>One “best price” per side.</td></tr>
            <tr><td>Two price conditions on pools quoted the opposite way</td><td>“Falls” would mean the opposite in one of them.</td></tr>
            <tr><td>A move into a pool with no token in common</td><td>It would need two swaps (planned, not yet supported).</td></tr>
            <tr><td>A way back already true when the money arrives</td><td>The money would come straight back; the builder says which level to use instead. (Builder only.)</td></tr>
            <tr><td>“Leaves my range” with a way back that ignores the range</td><td>The money could come back while the price is still outside, and leave again, paying for two swaps each time. (Builder only.)</td></tr>
            <tr><td>“Or” with a price level that steps</td><td>The other condition would move the level too.</td></tr>
            <tr><td>Withdraw less than 1%</td><td>It would cost you more than it does.</td></tr>
            <tr><td>Your own condition with “only if it lasts”</td><td>Your contract can do that waiting itself.</td></tr>
            <tr><td>Your own condition, repeating alone</td><td>Nothing would stop it: join it with a timer.</td></tr>
            <tr><td>A run limit without repeat</td><td>It only means something when the side repeats.</td></tr>
          </tbody>
        </table>
        <h3>Templates</h3>
        <p>
          Starting points, not advice: leave, earn and come back while selling on the way up; leave and come back; hold the stable token and come back on a turn, take profit, stop loss, confirmed stop
          loss (30 minutes), trailing stop, auto re-range, compound daily, compound when fees add up, leave when fees dry up, take profit in steps, exit both
          ways. Everything stays editable.
        </p>
        <p>
          A plan has no end date unless you set one under Settings. When both sides have run and are off, it ends, and whatever is left in the position stays
          yours.
        </p>
        <Dev>
          <p>
            In storage each side is one 256-bit slot; the UI’s “falls/rises” sides map to the contract’s lower/upper sides through the pool’s token order. A
            move is the rule’s second leg (<code>Plan</code>): see <a href="#storage">Rule storage</a> and <a href="#encoding">Encoding a plan</a>.
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "costs",
    title: "What it costs",
    group: "guide",
    keywords: "fee cost gas price protocol keeper cap minimum cents",
    render: () => (
      <Section id="costs" title="What it costs" lead="Nothing until something runs. Then the gas of that run, and a small fee.">
        <ul>
          <li>
            <strong>Our fee, by what the run does, and never more than ${FEE.capUsd}:</strong> {FEE.exitPct}% of what an exit takes out, also into plain tokens that wait to come back (${Math.round(100 * FEE.exitPct)} on $10,000), {FEE.movePct}% of what moves
            when it goes into a new range or another pool, or comes back (${Math.round(100 * FEE.movePct)} on $10,000), and {FEE.feesPct}% of the fees when only fees are put back or collected.
          </li>
          <li>
            <strong>The run&apos;s gas, plus {KEEPER_MARGIN_PCT}%</strong> for whoever runs it. It is a fixed amount of gas for each kind of step, at the network&apos;s price at
            that moment, so nobody can charge you more.
          </li>
        </ul>
        <table>
          <thead>
            <tr>
              <th>Step</th>
              <th>Gas you pay for</th>
              <th>At 1 gwei</th>
              <th>At 0.005 gwei</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Withdraw</td><td>480,000</td><td>$0.84</td><td>$0.004</td></tr>
            <tr><td>Withdraw and sell</td><td>620,000</td><td>$1.08</td><td>$0.005</td></tr>
            <tr><td>Reinvest or collect fees</td><td>750,000</td><td>$1.31</td><td>$0.007</td></tr>
            <tr><td>Move, come back, or follow the price</td><td>1,250,000</td><td>$2.18</td><td>$0.011</td></tr>
          </tbody>
        </table>
        <p>
          On a network where storing something new costs more, as on Sepolia since its Glamsterdam upgrade, the extra is added for the 3 to 14 things a run
          stores. The contract measures it, so nobody can set it.
        </p>
        <p>
          With ETH at $1,450 and the 20% included. 1 gwei is a normal day on Ethereum; 0.005 gwei is typical of a layer 2, which also adds a small fee for its
          data. When several stops in one pool run together, each pays much less.
        </p>
        <h3>Your limits</h3>
        <ul>
          <li>
            <strong>Most a run may cost</strong> (Settings): the app suggests ten times today&apos;s price, so your stop still runs on a busy day. You pay the real
            cost, never the limit. If gas is above it, keepers may wait.
          </li>
          <li>Gas is never more than {GAS_LIMIT.ofMovedPct}% of what a run moves.</li>
          <li>Fees are collected or reinvested only once the run&apos;s gas is {GAS_LIMIT.ofFeesPct}% of them or less; our {FEE.feesPct}% fee comes on top.</li>
        </ul>
        <p>Both are taken from what the run moves. You never have to keep a balance with us.</p>
      </Section>
    ),
  },
  {
    id: "limit-orders",
    title: "Limit orders",
    group: "guide",
    keywords: "limit order sell price fill cancel swap",
    render: () => (
      <Section id="limit-orders" title="Swaps and limit orders" lead="Sell now at the best price we find, or later at a price you choose.">
        <p>
          <Link href="/swap">Swap</Link> compares the pools of a pair and routes through two pools, and takes the best. A swap that would give 0.5% less than
          quoted does not happen.
        </p>
        <Steps
          items={[
            <>
              For a limit order, switch to <Kbd>Limit</Kbd> and choose what to sell and the price.
            </>,
            <>The app opens a very narrow Uniswap position at that price, in your wallet. As the price moves through it, your tokens are sold, and you earn the pool&apos;s fees on them.</>,
            <>Once the price is through, a keeper takes it out and the tokens arrive in your wallet. Cancel any time before.</>,
          ]}
        />
        <Callout kind="note">
          If the price turns back before a keeper has run, part of the sale reverses. Keepers look every few seconds, so this needs a very quick spike. It costs the same as
          any withdrawal, and needs ${MIN_POSITION_USD} or more.
        </Callout>
      </Section>
    ),
  },
  {
    id: "cards",
    title: "Your own condition",
    group: "guide",
    keywords: "custom condition contract callback isMet external when plugin developer paste address",
    render: () => (
      <Section id="cards" title="Your own condition" lead="Paste any contract that answers true or false, and it decides when a side runs.">
        <p>
          The built-in conditions cover prices, ranges, time and fees. For anything else, a depeg, volatility, another protocol&apos;s state, write a
          contract with one function and paste its address into <Kbd>My own condition</Kbd> in the builder. The builder checks it as you paste: that it
          is an address, that a contract is there on this network, that it answers <code>isMet</code>, what it answers right now, and whether it is an
          upgradeable proxy. Combine it with any built-in condition using “and” / “or”.
        </p>
        <Code lang="solidity">{`interface IAlucardCondition {
    /// true = the step may run now
    function isMet(address autopilot, uint256 positionId, bool upper) external view returns (bool);
}`}</Code>
        <ul>
          <li>
            <strong>It only decides when.</strong> What the step does, and every guard on it (the Chainlink band, swaps that wait rather than sell into a
            push, your cost limit, once a minute at most), stays with Autopilot. It cannot move money.
          </li>
          <li>
            <strong>Read-only, 200,000 gas.</strong> It is called with <code>staticcall</code>. Only a clean <code>true</code> counts: a revert,
            running out of gas, a write or any other answer means “not now”.
          </li>
          <li>
            <strong>One address per position.</strong> Every side asks the same contract, which is told which side asks. The position&apos;s number changes when a rule
            follows the price.
          </li>
          <li>
            <strong>An example</strong>: read USDC&apos;s Chainlink feed and return <code>price &gt; 0 &amp;&amp; price &lt; 0.99e8</code>.
          </li>
        </ul>
        <Callout kind="warn" title="Read a contract before you use it">
          It can say yes at a bad moment or never; one that reads a price someone can push can be pushed; one behind a proxy can change later (the builder
          warns). A backtest cannot run its code on past prices, so a plan that uses one cannot be replayed.
        </Callout>
        <Dev>
          <p>
            <code>Config.condition</code> (0 = none; it must be a contract). A side uses it as <code>checker = 8</code>, <code>value = 0</code>, <code>checkPool = 0</code>.{" "}
            <code>RuleBook.met</code> calls <code>isMet</code> with <code>RuleBook.CONDITION_GAS</code> and refuses to start without enough gas for it (
            <code>LowGas</code>), so a keeper cannot starve it into “false”.
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "assistant",
    title: "The assistant",
    group: "guide",
    keywords: "assistant ai gemini chat describe natural language build strategy ask",
    render: () => (
      <Section id="assistant" title="The assistant" lead="Describe the plan in words; it fills in the same steps you could pick by hand.">
        <p>
          In the builder, press <Kbd>Ask Alucard</Kbd> (or <Kbd>⌘K</Kbd>) and say what should happen, for example “if ETH drops out of my range, move it
          into USDT/USDC and come back when it&apos;s back in range”. If something it needs is missing (which way, what to do, how much), it asks one
          question with options to click. When it has enough, it fills in the steps and lists them in plain words, with <Kbd>Undo</Kbd> and{" "}
          <Kbd>Test it</Kbd>. A change (“also take 25% profit every 5% up”) keeps the side you did not mention.
        </p>
        <Callout title="It cannot do more than the builder">
          The answer is turned into the builder&apos;s own types (unknown kinds dropped, numbers clamped) and checked with the same validation as a
          hand-built plan; if that refuses it, the assistant is asked once more with the reason. It never signs anything: you read the steps, replay
          them, then save as usual.
        </Callout>
        <Dev>
          <p>
            <code>frontend/app/api/assistant/route.ts</code> calls Gemini on the server (keys in <code>GEMINI_API_KEYS</code>, rotated; an overloaded
            model is skipped). <code>frontend/lib/assistant.ts</code> builds the prompt (the pool, its price and range, the pools a move can use, the
            templates as examples) and <code>coerceRules</code> maps the answer onto <code>Rules</code>.
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "backtest",
    title: "Checking a wallet, testing a plan",
    group: "guide",
    keywords: "backtest history replay results wallet check positions best plan",
    render: () => (
      <Section id="backtest" title="Checking a wallet, testing a plan" lead="See what a plan would have done with your own positions, and test a plan before you use it.">
        <h3>Checking a wallet</h3>
        <p>
          On the <Link href="/">home page</Link>, paste a wallet address or an ENS name. Every Uniswap v3 and v4 position the wallet received on Ethereum, Base and
          Arbitrum is listed, open and closed. For each one the server reads the position&apos;s own pool, at the block it was opened and at hundreds to thousands
          of moments after it, about every 15 minutes (up to 4,000 moments): the price, the pool&apos;s liquidity, its fee counters, the fee counters inside the
          position&apos;s range, and the position&apos;s size, with the exact blocks where money went in or out. Read with free public nodes; no wallet is needed.
        </p>
        <ul>
          <li>
            <strong>What it really made</strong> is exact: money taken out, what is still in it, and the fees it earned (its size times the growth of the fee counter
            inside its range), less the money put in, each in dollars of its own day. Checked against the fees really collected on chain for closed positions: the
            same to the last unit.
          </li>
          <li>
            <strong>Each plan</strong> (12: one of each ready-made plan that needs no second pool, and a stop joined with taking profit in steps; on a range wider
            than 50% either side, such as a full range, &ldquo;leaves my range&rdquo; becomes 10% below or above the price it started at) is replayed with the
            same money in the same range, through the same engine as below. Money goes in at the same times as yours; when you took some out, the replay takes the same
            part of everything it has then, so a plan still pays every later step&apos;s gas in full. It pays gas at that day&apos;s base fee, the swaps&apos; costs and
            our fees.
          </li>
          <li>
            <strong>Fees</strong>: a plan that keeps the position&apos;s range earns from the pool&apos;s own fee counter for that range, so without a plan the replay
            earns what the position really earned. A plan that moves the range earns an estimate from the pool&apos;s total fees; when that estimate misses the real
            fees by more than 20%, those plans are left out. A plan that did better by less than these gaps is not shown as better.
          </li>
          <li>
            <strong>The best plan is picked after the fact.</strong> With 12 plans to choose from, one often beats doing nothing on past prices. It shows what a plan
            could have done, not what one will do next.
          </li>
          <li>
            <strong>Not compared</strong>: pairs with neither a dollar coin, ETH nor BTC (no reliable dollar price), pools whose hook changes what swaps move or
            whose fee changes from swap to swap, positions opened outside their range (orders to swap at a price), with less than $100 in them, open for less than an
            hour, or that reached the wallet already closed. A position the wallet sent on is followed only until it left. Prices between two moments, and a stop&apos;s exact fill, are estimates.
          </li>
        </ul>
        <h3>Testing a plan</h3>
        <p>
          In the builder, <Kbd>Test it</Kbd> replays the plan you are making. The engine takes the exact words the contract would store and replays them swap by swap:
          conditions, waits, the keeper&apos;s delay, withdrawals, swaps with your slippage limit, re-ranges, moves and the way back, repeats, gas and our fee.
        </p>
        <ul>
          <li>
            <strong>Real mainnet swaps of your pair</strong> (the default): a testnet pool has no traders, so the replay uses every swap of the Ethereum
            mainnet Uniswap v3 pool with the same two tokens: ETH/USDC 0.05% and 0.30%, WBTC/USDC, WBTC/WETH, USDC/USDT, DAI/USDC, LINK/WETH, from 5 April
            to 3 October 2026 (up to a million swaps). Real prices, real volume, real fees. Your range and price levels keep their distance from the price.
          </li>
          <li>
            <strong>Chainlink path</strong>: your own pool&apos;s price rebuilt from its tokens&apos; Chainlink rounds on the chain you are on, with only the
            arbitrage trades that follow it (fees are a lower bound).
          </li>
          <li>
            <strong>Shown next to</strong> the same position without the plan and simply holding the tokens, in USD at each moment&apos;s prices.
            Alucard does not rate plans; the numbers are for you to judge.
          </li>
          <li>
            <strong>Every 30 days</strong> repeats the test from each week&apos;s start, and groups the results by what the price did: ended above the range, stayed
            inside, left and came back, or ended below. The periods overlap, so the page says how many independent ones they amount to.
          </li>
          <li>
            <strong>A label says how close the replay is</strong>: fully replayed, or approximated and why. A plan that asks your own contract cannot be replayed at all.
          </li>
          <li>
            <strong>What waited is shown too</strong>: how often a step was due but could not run, for how long, and whether it never ran at all.
          </li>
          <li>
            <strong>Fast:</strong> 180 days of a million swaps replay in about 0.2 seconds.
          </li>
        </ul>
        <Callout title="How we know it runs what the contract runs">
          500 random plans, each on four made-up price paths, run on both the engine and the contracts: every step runs at the same swap, and what the
          owner ends with is required to agree within 0.1% for every case, with the largest measured gap about 0.002% (<code>test/autopilot/Autopilot.parity.t.sol</code>).
          Plans that sell, trailing stops and fee conditions are in it. It leaves out moves into another pool, conditions on another pool, your own condition contract
          and the price of gas.
        </Callout>
        <Callout kind="warn" title="What a backtest cannot tell you">
          The past does not predict the future. Gas is counted at one fixed price, and your gas limit is not applied. Chainlink&apos;s past prices are not in the data: the pool&apos;s own price stands in for them, and a
          price that jumps away from where it was two minutes before runs nothing. The real feed updates on about a 0.5% move or hourly, so a real step can come later. Not counted: fees earned in
          the pool a move goes into, liquidity added or removed between swaps, and your own swaps moving later prices.
        </Callout>
        <Dev>
          <p>
            Runs on the server (numpy, no GPU needed: it is a chain of decisions, each depending on the last), not in your browser: see{" "}
            <a href="#backtest-api">Backtest API</a>. Tests: <code>frontend/api/test_chain_history.py</code>.
          </p>
        </Dev>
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
          We run a keeper that checks every plan every few seconds. But it has no special rights: <strong>anyone</strong> can run a step whose condition is
          true, from the <Link href="/keeper">Keeper</Link> page or with their own bot, and gets the gas and the {KEEPER_MARGIN_PCT}% margin. If our keeper stops, others can
          carry on, and you can always run your own step.
        </p>
        <p>The contract checks everything again itself: the condition, the price against Chainlink, your limits. A keeper only chooses when to ask.</p>
        <Dev title="Run a keeper">
          <Code lang="bash">{`cd frontend && npm install
CHAIN=sepolia RPC_URL=https://... KEEPER_PRIVATE_KEY=0x... npm run bot
npm run bot -- --dry      # says what is due, sends nothing, needs no key
npm run bot -- --once     # one round, for a scheduler`}</Code>
          <p>
            It asks <code>Scanner.scan</code> what is due (no index or event history needed), runs stops in the same pool together with <code>runTogether</code>,
            skips what would lose it money, and keeps its tip under the base fee: a higher one is not paid back. On testnets it also keeps the
            pools at Chainlink&apos;s price unless started with <code>--no-arb</code>. When a pool is more than {BAND.pct}% from Chainlink ({BAND.stablePct}% for two stablecoins), plans there wait, and the app shows a notice on the deposit and position pages.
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
      <Section id="safety" title="Safety and limits" lead="What protects your position, and what to be aware of.">
        <Cards
          items={[
            { icon: ShieldCheck, title: "Prices near Chainlink only", text: `A pool's price counts only within about ${BAND.pct}% of Chainlink's (${BAND.stablePct}% for two stablecoins). Pushing a pool further fires nothing.` },
            { icon: ArrowLeftRight, title: "Never sells into a push", text: "Every swap must fill within your slippage of Chainlink's price, or the whole step waits and the position stays as it is." },
            { icon: Layers, title: "Payouts are never stuck", text: "If a transfer to you fails, it is kept for you to withdraw to any address." },
            { icon: KeyRound, title: "No admin over your rules", text: "Fees, limits and the contract are fixed. The owner can only add tokens and hooks to the list, never change or remove one." },
          ]}
        />
        <h3>What could go wrong, and what stops it</h3>
        <table>
          <thead>
            <tr>
              <th>Risk</th>
              <th>What stops it</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Someone pushes the pool to fire your stop</td><td>Far from Chainlink, nothing that swaps runs. Inside the band a push can trigger an exit early, and whoever pushes can gain up to your slippage from its sale. Add the <strong>Chainlink price</strong> condition with “and” to rule it out.</td></tr>
            <tr><td>Someone trades around the step&apos;s swap</td><td>The swap stops at your slippage from the better of the pool&apos;s and Chainlink&apos;s price.</td></tr>
            <tr><td>Someone pushes the price before money goes back into a pool</td><td>Liquidity is added only while the pool is within your slippage of Chainlink&apos;s price; otherwise the step waits. Taking money out is never held back by this.</td></tr>
            <tr><td>Someone pushes the pool to move your trailing stop or start a hold</td><td>A trailing stop remembers the worse of the pool&apos;s and Chainlink&apos;s price, and a hold starts or resets only when both agree.</td></tr>
            <tr><td>The pool you move into was pushed</td><td>It is checked against Chainlink too, before anything goes in.</td></tr>
            <tr><td>A keeper overcharges</td><td>Gas is a fixed amount per kind of step, at most three times the block&apos;s base fee, under your limit and under {GAS_LIMIT.ofMovedPct}% of what moves.</td></tr>
            <tr><td>You sell or transfer the NFT</td><td>The rule ends with the transfer. The new owner starts without one.</td></tr>
            <tr><td>Chainlink stops, or a layer 2 halts</td><td>No fresh price means no step runs, also in the first hour after a layer 2 comes back. You can always withdraw yourself.</td></tr>
            <tr><td>Your own condition contract misbehaves</td><td>It is only asked yes or no, read-only and with limited gas. It cannot move money.</td></tr>
          </tbody>
        </table>
        <Callout kind="warn" title="Known limits">
          The contracts have not been audited yet. A step whose own sale would move the pool by more than your slippage waits until you raise it. Keeper
          transactions are public, so others can trade just before or after them, within these limits. A step can run late if no keeper is watching or gas is above your limit, and a step waits when its gas would be over {GAS_LIMIT.ofMovedPct}% of what it moves. A position that falls under ${MIN_POSITION_USD} after its plan was set keeps the plan, but keepers are not paid enough to run it. A very fast
          fall can pass your price before a step runs: a stop is not a guaranteed price.
        </Callout>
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
        <h3>Do I have to deposit anything with Alucard?</h3>
        <p>No. The position stays in your wallet. See <a href="#custody">Who holds what</a>.</p>
        <h3>Can I change or remove a plan?</h3>
        <p>
          Yes, at any time, with <Kbd>Edit</Kbd> or <Kbd>Take it off</Kbd>. While the money is away in another pool or waiting, it cannot be edited: wait until
          it is back, or take the plan off. Then the money stays where it is now, in your name.
        </p>
        <h3>Why does a ready step say it cannot run yet?</h3>
        <p>
          Usually the pool&apos;s price is too far from Chainlink&apos;s, or selling now would go past your slippage. The page shows the reason, and keepers keep trying.
        </p>
        <h3>What happens if nobody runs a step?</h3>
        <p>It stays ready. If the price has moved back by the time someone does, it does not run.</p>
        <h3>Why did following the price give me a new NFT?</h3>
        <p>A Uniswap position&apos;s range cannot change, so a new one is opened in your wallet, the old one is closed, and the plan goes with it.</p>
        <h3>Something does not work. Where do I say so?</h3>
        <p>
          Open an issue on <a href="https://github.com/Ronnieraj37/alucard/issues" target="_blank" rel="noreferrer">GitHub</a>. If it could put other people&apos;s positions at risk, please report it{" "}
          <a href="https://github.com/Ronnieraj37/alucard/blob/main/SECURITY.md" target="_blank" rel="noreferrer">privately</a>.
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
            ["RuleBook", "Is a condition true, is a pool's price near Chainlink, is a rule valid; swap limits and amounts. Holds nothing. Pools register themselves when a rule uses them."],
            ["Prices", "The tokens and their Chainlink feeds. Add only."],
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
      <Section dev id="addresses" title="Addresses" lead="Source of truth: deployments/*-v2.json.">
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
          <li>Actions must include remove, keep-fees or add; swap and add together are rejected.</li>
          <li>A side that removes everything and adds nothing cannot repeat: nothing would be left to run on.</li>
          <li>TIME needs value &gt; 0; EDGE needs value ≥ 0; TICK, LINK and TRAIL may read any pool in the table (LINK reads that pool's pair on Chainlink).</li>
          <li>A repeating TICK side without add needs a step; a re-centre needs remove 100% and both widths, and cannot repeat on a price level.</li>
          <li>Holds are at most a day. APR only on the lower side of a side that leaves.</li>
          <li>Moves need a second leg; a held-token leg only moves; a move into another pair must swap into the shared token; an edit keeps a way to the other leg.</li>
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
  "pool": "sepolia:<pool index>" | "eth_usdc_030" | "eth_usdc_005",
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
          The engine (<code>frontend/api/_engine.py</code>, numpy only) decodes the order words and runs the contract’s steps on each recorded swap.
          For the Chainlink check, a recorded pool must be within the band of its own price two minutes before: traders bring a pool back to the market within seconds, so a
          price one swap threw off runs nothing, as on chain. Price levels move with the history (a level x% from
          today stays x% from the start), mirrored when the history lists the tokens the other way round; re-centre widths keep their width in price on
          another fee tier. A keeper runs a set delay after a condition holds, at the price after that swap, and only if it still holds; a hold needs the
          condition true at every swap for its whole time. Fees follow lp_study’s validated
          replay:
        </p>
        <Code lang="text">{`fee earned on a swap = fee_LP × overlap_fraction × L_position / (L_pool + L_position)
overlap_fraction ∈ [0, 1]: share of the swap's input that traded inside your range`}</Code>
        <p>
          Our pools (<code>sepolia:&lt;index&gt;</code>, <code>frontend/api/_chain.py</code>): the pool and its tokens come from{" "}
          <code>api/_data/deployment.json</code> (written by <code>npm run sync</code>); each token&apos;s Chainlink feed from <code>Prices</code>; every
          round of both feeds is read with <code>eth_call</code> through Multicall3, so free RPC plans work. The pair&apos;s price after each round is the
          ratio of the two. An arbitrageur trades the pool to the edge of its fee band around that price; every unit of liquidity in range earns the same
          fee per move:
        </p>
        <Code lang="text">{`pool price after a round = Chainlink × (1 − fee)  if Chainlink rose past the band
                         = Chainlink / (1 − fee)  if it fell past it (no trade inside the band)
fee earned = L_position × overlap_fraction × Δ × fee / (1 − fee)
Δ = change of √P (token1 in) or of 1/√P (token0 in)`}</Code>
        <p>
          Data: <code>frontend/api/_data/*.npz</code>, exported by <code>lp_study/export_backtest.py</code>. Checks:{" "}
          <code>test/autopilot/Autopilot.parity.t.sol</code> (2,000 replays against the contracts) and{" "}
          <code>frontend/api/test_chain_history.py</code> (our pools: the pool stays in its fee band, fees match the trades and do not depend on the
          pool&apos;s size).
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
            ["poke(id, upper)", "Remember a trailing stop's best price, or when a hold's condition was first true. Unpaid."],
            ["collect(currency)", "Send the protocol's fees to the treasury."],
            ["RuleBook.registerPool(key)", "Add a pool of listed tokens (rules do it by themselves)."],
          ]}
        />
        <h3>Views</h3>
        <Rows
          rows={[
            ["whyNot(id, upper) → bytes4", "The error run would give now; 0 = it can run."],
            ["ruleOf(id) / planOf(id)", "The rule and its second leg."],
            ["count() / ids(from, size)", "All positions with a rule."],
            ["Scanner.scan(autopilot, from, size)", "What is due, for both sides."],
            ["Prices.gasCost(units)", "What a run is paid now, in USD with 8 decimals."],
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
npm run dev:api                              # the backtest API
npm run dev                                  # http://localhost:3000`}</Code>
      </Section>
    ),
  },
];
