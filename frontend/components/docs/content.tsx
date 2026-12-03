"use client";

import { ArrowLeftRight, Bot, FlaskConical, Layers, LineChart, ShieldCheck, Sparkles, Target, Waypoints } from "lucide-react";
import Link from "next/link";
import { DEPLOYMENTS } from "@/lib/deployments";
import { POOLS } from "@/lib/pools";
import { Callout, Cards, Code, Dev, Kbd, Section, Shot, Steps } from "./ui";
import { Architecture, BitMap, Decoder, RangeSides } from "./visuals";

const A = ({ a, explorer }: { a: string; explorer: string }) => (
  <a href={`${explorer}/address/${a}`} target="_blank" rel="noreferrer" className="font-mono text-[12.5px]">
    {a.slice(0, 6)}…{a.slice(-4)}
  </a>
);

export type DocSection = { id: string; title: string; group: "guide" | "dev"; keywords: string; render: () => React.ReactNode };

export const SECTIONS: DocSection[] = [
  // ================================================================ guide
  {
    id: "overview",
    title: "What Alucard does",
    group: "guide",
    keywords: "intro overview hook uniswap v4 strategy automate move pool",
    render: () => (
      <Section id="overview" title="What Alucard does" lead="A Uniswap liquidity position has no settings. Alucard gives it some: your own rules, run on-chain, with the money staying in Uniswap v4.">
        <h3>The problem</h3>
        <p>
          On Uniswap you pick a price range and your money sits there. While the price is inside the range you earn fees. When it leaves the range, two
          things happen at once: you stop earning, and the pool has already swapped your whole position into the token that fell (below the range you hold
          only ETH, above it only USDC). Nothing changes until you notice and act yourself, at any hour. It is common: about 4 in 10 positions in Uniswap
          v3&apos;s largest ETH/USDC pool were out of range in 2022, when{" "}
          <a href="https://crocswap.medium.com/impermanent-loss-and-jit-liquidity-in-the-uniswap-eth-usdc-0-3-pool-8fc58c755d7" target="_blank" rel="noreferrer">
            CrocSwap
          </a>{" "}
          counted them, and about 30% of concentrated-liquidity capital sat out of range over 26 weeks of 2026 (
          <a href="https://www.theblock.co/news/defi/2026-07-16-dune-research-finds-85-of-concentrated-defi-liquidity-is-underutilized-with-150m-in-annual-fees-foregone-408591" target="_blank" rel="noreferrer">
            Dune, via The Block
          </a>
          ).
        </p>
        <p>
          <strong>Why is it so common?</strong> In the Uniswap app a position has two buttons: add and remove. There is nothing to set and nothing to
          trigger, so nothing happens unless you are watching. Automation exists as presets (Revert and Krystal exit, re-range and compound; KyberSwap Smart
          Exit exits on price and time conditions). What none of them do is move your position into another pool and back by your own rule, fire on your
          own condition contract, or replay the whole strategy as it will run. Uniswap v4 makes that practical: one <code>PoolManager</code> holds every
          pool, so a move out and back settles in one transaction, and a salt on every position lets one vault keep each order apart.
        </p>
        <p>
          Some apps add a stop-loss, a limit order or auto-compounding: a few fixed buttons. Alucard lets you write the plan you actually want, as a{" "}
          <strong>strategy</strong> on the position: your own conditions and your own steps. When a condition comes true, any keeper runs the steps on-chain.
          Alucard does not pick a strategy for you or claim one beats holding; it gives you the parts, lets you replay them on real history, and runs what
          you build.
        </p>
        <h3>What you can tell it</h3>
        <table>
          <thead>
            <tr>
              <th>If…</th>
              <th>…then</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>ETH falls out of my range</td><td>Move the money into the USDT/USDC pool, and bring it back once ETH is back in my range.</td></tr>
            <tr><td>It leaves my range (either way)</td><td>Re-centre a new range around the price.</td></tr>
            <tr><td>The fee APR falls below 10%</td><td>Withdraw everything. Fee rates swing, so the threshold is yours.</td></tr>
            <tr><td>ETH rises 10%</td><td>Withdraw 25% to my wallet, again every 5% higher, four times.</td></tr>
            <tr><td>ETH falls 8% from its best price</td><td>Withdraw everything and swap to USDC (a trailing stop).</td></tr>
            <tr><td>A day has passed</td><td>Put the fees back into the position (compound).</td></tr>
            <tr><td>It leaves my range, and stays out for 30 minutes</td><td>Withdraw and hold USDC (“only if it lasts” ignores a quick wick).</td></tr>
          </tbody>
        </table>
        <p>
          Each is built in a minute from cards, or by typing the sentence to the assistant. A position can have one plan for when the price falls and another
          for when it rises, at the same time. See <a href="#strategies">Strategies</a> for every combination and what is refused.
        </p>
        <Cards
          items={[
            { icon: Sparkles, title: "Strategies on your liquidity", text: "Exit, swap, compound, follow the price, take profit in steps. Your conditions, your steps.", href: "#strategies" },
            { icon: Waypoints, title: "Move to another pool and back", text: "Move the whole position into any other pool sharing a token, or hold one token, and come back by your own rule.", href: "#strategies" },
            { icon: Target, title: "Limit orders", text: "Sell at a price you choose. Filled inside other people’s swaps.", href: "#limit-orders" },
            { icon: FlaskConical, title: "Backtests", text: "Replay real swap history with your strategy, exactly as the contract would run it.", href: "#backtest" },
            { icon: Bot, title: "Anyone can run a step", text: "No company in the middle. Whoever runs a step is paid the keeper fee you set, out of what the step moves.", href: "#keepers" },
          ]}
        />
        <Callout kind="warn" title="Testnet">
          Alucard runs on two testnets, Ethereum Sepolia and Unichain Sepolia (pick one in the header), with test tokens (tWETH, tUSDC…) that anyone can mint. They have no value.
        </Callout>
        <Dev>
          <p>
            Five contracts. <code>RuleHook</code> is the Uniswap v4 hook (afterInitialize, beforeSwap, afterSwap): it fills limit orders inside swaps and tells <code>SharedPositions</code> what each swap crossed, which withdraws shared positions there and then. <code>ConditionalOrders</code> holds positions that have a strategy, inside the PoolManager (owner = the contract, salt =
            order id). <code>Rules</code> holds the pool table (any pool of listed tokens) and does conditions, the Chainlink check, validation and price math. <code>PriceFeeds</code> is the Chainlink token list. Each stays
            under the 24 KB size limit. Source: <code>src/</code>, tests: <code>test/</code> (244 Foundry tests).
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "getting-started",
    title: "Getting started",
    group: "guide",
    keywords: "wallet connect sepolia faucet test tokens metamask",
    render: () => (
      <Section id="getting-started" title="Getting started" lead="Three minutes from zero to your first position.">
        <Steps
          items={[
            <>
              <strong>Connect a wallet</strong> (MetaMask or any browser wallet) with <Kbd>Connect</Kbd>. Pick the network in the header: Sepolia or Unichain Sepolia. If the wallet is on another one, the app offers to switch; if it is on either
              of ours, the app follows it.
            </>,
            <>
              <strong>Get testnet ETH</strong> for gas from any public faucet for that network (Unichain Sepolia ETH can also be bridged from Sepolia). Gas costs a tiny fraction of a cent.
            </>,
            <>
              <strong>Get test tokens</strong> with <Kbd>Faucet</Kbd> in the header (or <Kbd>Get test tokens</Kbd> on a new position): one transaction gives 100 tWETH, 5 tWBTC, 500,000 tUSDC, tUSDT and tDAI, and
              20,000 tLINK.
            </>,
            <>
              <strong>Try it</strong>: <Link href="/swap">swap</Link>, place a <Link href="/swap">limit order</Link>, or <Link href="/pool/new">add liquidity</Link> with a
              strategy.
            </>,
          ]}
        />
        <Dev>
          <p>
            The faucet is <code>TestFaucet.drip()</code> (addresses for each network under <a href="#addresses">Addresses</a>). It calls <code>mint(msg.sender, amount)</code> on each open-mint{" "}
            <code>TestToken</code>, so it works with any wallet (no batching support needed).
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "swap",
    title: "Swapping",
    group: "guide",
    keywords: "swap trade quote route slippage",
    render: () => (
      <Section id="swap" title="Swapping" lead="Trade between test tokens in Alucard’s pools.">
        <p>
          Type an amount and the app asks Uniswap’s quoter for the best price across the pools of that pair. When a pair has more than one pool you can pick
          the route; swaps in pools that use Alucard’s hook also fill limit orders and move the prices strategies watch. Swaps accept up to 0.5% slippage.
        </p>
        <Shot src="/shots/swap.jpg" alt="The swap page" />
        <Dev>
          <p>
            Quotes: Uniswap v4 <code>V4Quoter.quoteExactInputSingle</code> via <code>eth_call</code> (the quoter is not a view function). Swaps: hookmate
            router <code>swapExactTokensForTokens(amountIn, amountOutMin, zeroForOne, poolKey, hookData, receiver, deadline)</code> (see <a href="#addresses">Addresses</a>).
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "limit-orders",
    title: "Limit orders",
    group: "guide",
    keywords: "limit order sell price bucket fill claim cancel",
    render: () => (
      <Section id="limit-orders" title="Limit orders" lead="Sell a token when its price reaches a level you choose.">
        <Steps
          items={[
            <>
              On <Link href="/swap">Swap</Link>, switch to <Kbd>Limit</Kbd>, choose what to sell and the price (or tap +1%, +2%, +5%, +10%).
            </>,
            <>The app shows the exact price band your order sells in: one tick spacing, about 0.6% wide in a 0.3% pool.</>,
            <>When someone’s swap moves the price all the way through that band, your order is filled during their swap.</>,
            <>
              Claim the proceeds under <em>Your limit orders</em>. Until it fills you can cancel at any time.
            </>,
          ]}
        />
        <Callout kind="note">
          While the price is inside your band, your order is partly sold and earns pool fees. If the price turns back before crossing the whole band, the
          sale reverses. Only a full cross locks it in.
        </Callout>
        <Callout kind="tip" title="Very small orders">
          Orders below 0.1% of the pool’s active liquidity are not filled inside swaps: swappers only get the gas back, so it is kept small (at
          most 3 fills per swap). Once crossed, anyone can fill them and is paid 0.1% of the order’s proceeds, in the token the order received.
        </Callout>
        <Dev>
          <p>
            Orders at the same price share one Uniswap position (a <em>bucket</em>: range <code>[tickLower, tickLower + spacing]</code>, salt{" "}
            <code>2^255 | epochId</code>). <code>afterSwap</code> walks the hook’s own tick bitmap between the ticks before and after the swap and removes every
            fully crossed bucket in one <code>modifyLiquidity</code>, keeping proceeds as ERC-6909 claims. Details in{" "}
            <a href="#limit-internals">Limit order internals</a>.
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "shared-exits",
    title: "Shared exits",
    group: "guide",
    keywords: "shared exit stop loss take profit bucket group hook swap keeper join leave claim",
    render: () => (
      <Section id="shared-exits" title="Shared exits" lead="Withdraw your liquidity when the price passes a level, inside the swap that crosses it.">
        <p>
          A strategy with several steps needs a keeper. A plain exit does not: LPs who choose the same pool, range and exit prices share one Uniswap
          position, and the hook withdraws all of it in one step inside the swap that crosses the exit price. The cost for that swap is the same for one
          LP or for hundreds. No keeper fee is taken: the swapper gets the gas back from what the group withdrew, at most 0.1% of it.
        </p>
        <Steps
          items={[
            <>
              On <Link href="/pool/new">New position</Link>, in a pool with the hook, choose <Kbd>Build a strategy</Kbd> and the first template, <b>Exit when out of range</b>.
            </>,
            <>
              Or set your own exit price on either side, withdrawing 100%. Today’s price must be between them. The line under the strategy says <b>Runs inside swaps</b>; if
              a step needs a keeper it says <b>Runs through keepers</b> and why. You can also choose keepers yourself.
            </>,
            <>
              Once a swap crosses one, <Link href="/pool">Pool</Link> shows the position as exited: <Kbd>Collect</Kbd> your part of the tokens and the fees. Before
              that you can <Kbd>Withdraw everything</Kbd> at any time.
            </>,
          ]}
        />
        <Callout kind="note" title="When a swap does not do it">
          A swap withdraws at most three groups (limit orders count too); the next swaps do the rest. Groups worth under $100 at Chainlink’s price are not
          done by swaps: anyone can, and our keeper does. Nothing exits while the pool’s price is out of its Chainlink band (about 2%), so a pushed
          price fires nothing.
        </Callout>
        <Callout kind="warn" title="Good to know">
          You receive the tokens the range holds at that moment; they are not swapped to one token. Someone can fill the queue of one price level by putting
          $100 or more into each group ahead of yours (and can take it back later), which delays your exit to later swaps or a <code>run</code> call. A swap that crosses an exit needs a higher gas limit, and
          fails instead of skipping the exit when it has too little.
        </Callout>
        <Dev>
          <p>
            <code>SharedPositions</code> holds one position per group, keyed by pool, range and the two levels (salt = group id). <code>afterSwap</code> calls{" "}
            <code>onSwap</code>, which walks a tick bitmap of levels between the ticks before and after the swap, runs each group with one{" "}
            <code>modifyLiquidity</code> and keeps the proceeds as ERC-6909 claims in the PoolManager. Fees go to the LPs who were in when they were earned (a
            fee-per-liquidity counter). Groups at a level are run first come, first run. A swap through a pool with nothing waiting pays about 10k gas less than
            through one with groups waiting; a run costs about 190k gas, whatever the number of LPs (<code>test/SharedGas.t.sol</code>). On Ethereum Sepolia, which already charges more for
            writing state, a run costs more: the first real one took the whole swap to 672k gas.
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "positions",
    title: "Adding liquidity",
    group: "guide",
    keywords: "add liquidity position range deposit nft plain",
    render: () => (
      <Section id="positions" title="Adding liquidity" lead="A normal Uniswap position, with an optional strategy.">
        <Steps
          items={[
            <>
              <Link href="/pool/new">New position</Link>: pick a pair and fee tier.
            </>,
            <>Set a range with a preset (±2%, ±5%, ±15%, full) or type the low and high price.</>,
            <>Type one amount; the other is filled in from the price and the range.</>,
            <>
              Leave <Kbd>Add a strategy</Kbd> off for a plain Uniswap position, turn it on to build one, or choose a{" "}
              <a href="#shared-exits">shared exit</a>.
            </>,
          ]}
        />
        <Shot src="/shots/new-position.jpg" alt="The new position page" />
        <p>
          Plain positions are ordinary Uniswap NFTs in your wallet. Positions with a strategy are held by the Alucard contract for you; you can edit the
          strategy or withdraw everything at any time from <Link href="/pool">Pool</Link>.
        </p>
        <Shot src="/shots/position.jpg" alt="A position with a strategy" caption="A position page says in one line what it is doing and what it watches, and when each side last ran." />
        <Dev>
          <p>
            No strategy: <code>PositionManager.modifyLiquidities</code> with <code>MINT_POSITION, SETTLE_PAIR, SWEEP</code> through Permit2. With one:{" "}
            <code>ConditionalOrders.createOrder(CreateParams)</code>, where the app sends liquidity plus <code>amount0Max/amount1Max</code> with 2% headroom.
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "strategies",
    title: "Strategies",
    group: "guide",
    keywords: "strategy rules condition trigger steps repeat side move another pool come back template take profit stop loss follow compound",
    render: () => (
      <Section id="strategies" title="Strategies" lead="Two sides: what happens if the price falls, and what happens if it rises. Each side is: when this is true, do these steps.">
        <RangeSides />
        <Shot src="/shots/editor.jpg" alt="The strategy builder: the position at the top, a plan for a fall and one for a rise" caption="The builder with the “move to another pool while out of range” template. Each card is one step; click it to open its settings." />
        <p>
          The builder shows the strategy as a flow: your position at the top, branching into the two sides, each a short chain of step cards read top to
          bottom. Click a step to open its settings; the <Kbd>+</Kbd> at the end of a side only offers what fits after the steps above it, and greys out
          the rest with the reason. The status chip in the top bar says the whole strategy in plain words, or what is left to fix. Or describe it to the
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
            <tr><td>Price in another pool</td><td>The same, watching another Alucard pool’s price.</td></tr>
            <tr><td>My own condition</td><td>Any contract that answers true or false, pasted by its address (see <a href="#cards">Your own condition</a>).</td></tr>
            <tr><td>Chainlink price</td><td>Chainlink’s (the market’s) price drops below or rises above a level. A push of the pool cannot fire it; add it with “and” to a pool level to have Chainlink confirm it.</td></tr>
            <tr><td>On a timer</td><td>A set time has passed since the side last ran.</td></tr>
            <tr><td>Fees earned</td><td>The fees since they were last collected reach x% of the position.</td></tr>
            <tr><td>Fee rate falls</td><td>Those fees, as a yearly rate, are below x% (after at least an hour).</td></tr>
          </tbody>
        </table>
        <p>
          Add <strong>a second condition</strong> (both, or either one), and <strong>only if it lasts</strong>: the condition must stay true for that many
          minutes in a row (up to a day) before the step runs, so a short wick does not count. A price condition is true only when Chainlink&apos;s
          price is past the level too, so nobody can fire it by pushing a pool, and any pool of listed tokens can be watched, with or without our hook.
        </p>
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
            <strong>Into another pool</strong>: any Alucard pool that shares a token with yours, another pair or the same pair at another fee. The money is
            swapped into the shared token on the way and added in a range around that pool’s price (±% you choose).
          </li>
          <li>
            <strong>Hold one token</strong>: no pool; the token is kept for you inside the Uniswap PoolManager.
          </li>
          <li>
            <strong>Come back when</strong>: the price is back in your range (optionally a margin inside it), turns x% from its low or high, after a time, or at
            a price.
          </li>
          <li>
            <strong>Back into</strong>: the same range, or a new range of the same width around the price then. The position’s own sides start again.
          </li>
        </ul>
        <p>
          If both sides move the money, they share the same place and both ways back watch it, so each way back must not be true the moment the money arrives
          (the editor tells you when one would be).
        </p>
        <Callout kind="warn" title="Re-centring and a fixed way back don’t mix">
          <p>
            “The same range” and “back in my range” are fixed from your range when you save (the card shows the price, e.g. “Above 1,574.95 USDC, fixed when
            you save”). If the other side re-centres the range, the money would come back into a range the position has already left, so the builder blocks
            that combination: come back into “a range around the price”, on a price, a turn or a timer.
          </p>
        </Callout>
        <h3>What you can combine</h3>
        <ul>
          <li><strong>Each side:</strong> one condition, or two joined with <em>and</em> (both) or <em>or</em> (either), plus optionally “only if it lasts” (1 to 1,440 minutes in a row).</li>
          <li><strong>Steps, in order:</strong> withdraw (0.01% to 100%) → swap what was withdrawn to one token → send fees to your wallet or compound them; or re-range the whole position around the price; or move everything (a move is always alone).</li>
          <li><strong>Repeat</strong> with an optional run limit (1 to 127). A repeating price level steps by the % you set after each run (a ladder); a trailing stop starts again from the price after the run; a side runs at most once a minute.</li>
          <li><strong>Both sides</strong> can be used at once: for example a stop below and take-profit steps above, or re-range both ways.</li>
          <li><strong>Re-ranging moves the range itself</strong>, so a side that watches “leaves my range” follows the new range on the other side too (tested on the contract and on the backtest engine).</li>
        </ul>
        <h3>What is refused, and why</h3>
        <p>The builder greys these out with the reason, and the contract refuses them too (the two are checked against each other on 48,181 strategy shapes):</p>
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
            <tr><td>“Fees earn less than” without leaving</td><td>It is a reason to leave: withdraw everything or move.</td></tr>
            <tr><td>Two trailing stops on one side</td><td>One “best price” per side.</td></tr>
            <tr><td>Two price conditions on pools quoted the opposite way</td><td>“Falls” would mean the opposite in one of them.</td></tr>
            <tr><td>A move into a pool with no token in common</td><td>It would need two swaps (planned, not yet supported).</td></tr>
            <tr><td>A way back already true when the money arrives</td><td>The money would come straight back; the builder says which level to use instead.</td></tr>
            <tr><td>A run limit without repeat</td><td>It only means something when the side repeats.</td></tr>
          </tbody>
        </table>
        <h3>Templates</h3>
        <p>
          Starting points, not advice: move to another pool while out of range, hold a token and come back on a turn, take profit, stop loss, confirmed stop
          loss (30 minutes), trailing stop, auto re-range, compound daily, compound when fees add up, leave when fees dry up, take profit in steps, exit both
          ways. Everything stays editable.
        </p>
        <p>
          A strategy expires (30 days by default; set under Settings). When both sides have run and are off, the position closes and everything goes to your
          wallet.
        </p>
        <Dev>
          <p>
            In storage each side is one 256-bit slot; the UI’s “falls/rises” sides map to the contract’s lower/upper sides through the pool’s token order. A
            move is the order’s second leg (<code>Plan</code>): see <a href="#storage">Order storage</a> and <a href="#encoding">Encoding a strategy</a>.
          </p>
        </Dev>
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
          upgradeable proxy. Combine it with any built-in condition using “and” / “or”, and with “only if it lasts”.
        </p>
        <Code lang="solidity">{`interface IAlucardCondition {
    /// true = the step may run now
    function isMet(address vault, uint256 orderId, bool upper) external view returns (bool);
}`}</Code>
        <ul>
          <li>
            <strong>It only decides when.</strong> What the step does, and every guard on it (the Chainlink band, swaps that wait rather than sell into a
            push, the keeper fee cap, once a minute at most), stays with the vault. It cannot move money.
          </li>
          <li>
            <strong>Read-only, 200,000 gas.</strong> It is called with <code>staticcall</code>. Only a clean <code>true</code> counts: a revert,
            running out of gas, a write or any other answer means “not now”.
          </li>
          <li>
            <strong>One address per position, nothing else stored.</strong> The order keeps the address in one storage slot, only if it uses one, and
            clears it when it closes. Every side of the position asks the same contract, which is told which side asks. The owner can change it with
            the order&apos;s settings.
          </li>
          <li>
            <strong>An example is deployed</strong> on both testnets: yes while USDC&apos;s Chainlink price is below $0.99 (
            <code>src/examples/DepegCondition.sol</code>; the builder offers it). Copy it to write your own.
          </li>
        </ul>
        <Callout kind="warn" title="Read a contract before you use it">
          It can say yes at a bad moment or never; one that reads a price someone can push can be pushed; one behind a proxy can change later (the builder
          warns). The backtest cannot run its code on history, so a side that uses one is not replayed.
        </Callout>
        <Dev>
          <p>
            <code>CreateParams.condition</code> / <code>UpdateParams.condition</code> sets <code>ConditionalOrders.conditionOf(orderId)</code> (0 =
            none; it must be a contract). A side uses it as <code>checker = 8</code>, <code>value = 0</code>, <code>checkPool = 0</code>.{" "}
            <code>Rules.met</code> calls <code>isMet</code> with <code>Rules.CONDITION_GAS</code> and refuses to start without enough gas for it (
            <code>LowGas</code>), so a keeper cannot starve it into “false”. Tests: <code>test/Conditions.t.sol</code>.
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
      <Section id="assistant" title="The assistant" lead="Describe the strategy in words; it fills in the same steps you could pick by hand.">
        <p>
          In the builder, press <Kbd>Ask Alucard</Kbd> (or <Kbd>⌘K</Kbd>) and say what should happen, for example “if ETH drops out of my range, move it
          into USDT/USDC and come back when it&apos;s back in range”. If something it needs is missing (which way, what to do, how much), it asks one
          question with options to click. When it has enough, it fills in the steps and lists them in plain words, with <Kbd>Undo</Kbd> and{" "}
          <Kbd>Replay on real history</Kbd>. A change (“also take 25% profit every 5% up”) keeps the side you did not mention.
        </p>
        <Callout title="It cannot do more than the builder">
          The answer is turned into the builder&apos;s own types (unknown kinds dropped, numbers clamped) and checked with the same validation as a
          hand-built strategy; if that refuses it, the assistant is asked once more with the reason. It never signs anything: you read the steps, replay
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
    id: "keepers",
    title: "Who runs the steps",
    group: "guide",
    keywords: "keeper execute fee bot arbitrage",
    render: () => (
      <Section id="keepers" title="Who runs the steps" lead="A blockchain does nothing by itself: someone has to send the transaction.">
        <p>
          Anyone can run a step whose condition is true. The contract checks the condition again, checks that the pool&apos;s price is near Chainlink&apos;s,
          runs the steps, and pays the caller your <strong>keeper fee</strong>: a share of what the step moves (0.1% by default, at most 1%), in the
          position&apos;s own tokens, whatever the gas price. A fee of 0 is allowed: then you (or anyone kind) run it.
        </p>
        <p>
          A keeper bot can run every few minutes on a schedule, and the <Link href="/keeper">Keeper</Link> page lets anyone run ready steps by hand.
        </p>
        <Shot src="/shots/keeper.jpg" alt="The keeper page: steps ready to run" />
        <Dev>
          <Code lang="solidity">{`fee   = keeperFeeBps * (tokens the run removed)     // after a swap: of what the swap produced
paid  : to msg.sender, in the pool's two tokens; everything else to the owner`}</Code>
          <p>
            Bot: <code>frontend/scripts/keeper.ts</code>, scheduled by <code>.github/workflows/keeper.yml</code> or run with{" "}
            <code>scripts/arb.ts --keep</code>. It runs each ready step in its own transaction (the fee goes to the caller, so batching through a shared
            multicall would send it there), and pokes trailing stops and holds. Apps should add room to gas estimates: <code>lib/gas.ts</code> adds 30% or at
            least 1.2M (a limit fill or a shared exit can land between the estimate and the block; only gas used is paid). It also runs the shared positions that
            swaps leave (the gas is refunded).
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "backtest",
    title: "Backtesting",
    group: "guide",
    keywords: "backtest history replay results windows",
    render: () => (
      <Section id="backtest" title="Backtesting" lead="See what your strategy would have done on real history before you use it.">
        <p>
          In the builder, press <Kbd>Backtest</Kbd> (or <Kbd>Replay on real history</Kbd> after the assistant builds). The engine takes the exact words the
          contract would store and replays them swap by swap: conditions, holds, the keeper&apos;s delay, withdrawals, swaps with your slippage limit,
          re-ranges, moves and the way back, repeats, and the keeper fee.
        </p>
        <Shot
          src="/shots/backtest.jpg"
          alt="The backtest: the strategy, the same position without it, and just holding"
          caption="One 90-day run of the “move to USDT/USDC while out of range” template ($10,000, ETH/USDC 0.30%, from 5 Apr 2026). One window can flatter or hide a strategy: use “Every 30-day window”. For this template a step ran in 9 of 22 windows, beat no strategy in 7 of those (the May–June fall) and lost 2; over the full 180 days it trailed."
        />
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
            <strong>Shown next to</strong> the same position without the strategy and simply holding the tokens, in USD at each moment&apos;s prices.
            Alucard does not rate strategies; the numbers are for you to judge.
          </li>
          <li>
            <strong>Every 30-day window</strong> repeats the test from each week&apos;s start. The windows overlap, so the page says how many independent
            periods they amount to.
          </li>
          <li>
            <strong>Fast:</strong> 180 days of a million swaps replay in about 0.2 seconds.
          </li>
        </ul>
        <Callout title="How we know it runs what the contract runs">
          On 2,000 random strategies replayed on both, the engine&apos;s steps fire at exactly the same swaps as the contract&apos;s, and what the owner
          ends with matches too: all 2,000 within 0.1% of the contract&apos;s money, 1,987 within 0.01%, the largest gap 0.028%. That test covers
          strategies without swap-to-one-token steps, moves into other pools or fee conditions, on synthetic price paths (
          <code>test/EditorParity.t.sol</code>, run on every change).
        </Callout>
        <Callout kind="warn" title="What a backtest cannot tell you">
          The past does not predict the future. Not modelled: a step waiting for Chainlink&apos;s next update (the replay takes Chainlink to be the pool&apos;s
          price; the real feed updates on about a 0.5% move or hourly), fees earned in the pool a move goes into (the money counts as held there), liquidity added or removed between swaps, and your own
          swaps moving later prices.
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
    id: "safety",
    title: "Safety and limits",
    group: "guide",
    keywords: "safety security manipulation flash loan slippage expiry payout withdraw chainlink pushed price",
    render: () => (
      <Section id="safety" title="Safety and limits" lead="What protects your position, how each attack is stopped, and what to be aware of.">
        <Cards
          items={[
            { icon: ShieldCheck, title: "Prices near Chainlink only", text: "A pool's price counts only within about 2% of Chainlink's (0.5% for two stablecoins). A push further away fires nothing, however long it is held." },
            { icon: ArrowLeftRight, title: "Never sells into a push", text: "Every swap of a step must fill within your slippage of Chainlink's price, or the whole step waits and the position stays as it is." },
            { icon: Layers, title: "Payouts are never stuck", text: "A transfer that fails is held for you to withdraw to any address, and nobody else's order can spend it." },
            { icon: LineChart, title: "Always yours", text: "Cancel and withdraw at any time, wherever the money is. After expiry anyone can close it, and the tokens still go to you." },
          ]}
        />
        <h3>Attacks, and what stops them</h3>
        <table>
          <thead>
            <tr>
              <th>Attack</th>
              <th>What stops it</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Push a pool&apos;s price far to fire someone&apos;s stop</td><td>A pool&apos;s price counts only within the pair&apos;s band of Chainlink (<code>Rules.tickOf</code>); a push further away never makes a condition true, however long it is held. A real move moves Chainlink too and runs at once.</td></tr>
            <tr><td>Push a pool a little (inside the band) to fire a price level</td><td>It can fire a pool-price level, but the step cannot sell into the push: every swap must fill within the owner&apos;s slippage of Chainlink&apos;s price, or the whole step reverts and waits (<code>SlippageLimit</code>), and the position keeps earning. An owner who wants Chainlink itself to confirm adds the <strong>Chainlink price</strong> condition with “and”.</td></tr>
            <tr><td>Use a thin pool someone registered as the trigger</td><td>The same band applies to every pool a condition reads. A pool counts only if both tokens are listed and it has no hook or ours.</td></tr>
            <tr><td>Sandwich or flash-loan the step&apos;s own swap</td><td>Its price limit is the owner&apos;s slippage from the better of the pool&apos;s and Chainlink&apos;s price (<code>Rules.swapLimit</code>); a swap cut short by it makes the step wait. The pool is checked against the band right before the step (<code>Rules.checkPrice</code>).</td></tr>
            <tr><td>Move the money into a pushed pool</td><td>The destination pool is checked the same way before anything is added, and its swap has the same limit.</td></tr>
            <tr><td>Start, skip or reset an “only if it lasts” hold</td><td>A hold starts when <code>poke</code> sees the condition true at a believable price and runs only once it has lasted. A price pushed away from Chainlink, in any pool the side reads, can neither start nor reset it (<code>Rules.canJudge</code>). A push inside the band can make it start again, and because a hold counts from the first true <code>poke</code> and clears only on a false
            one, two in-band pushes N minutes apart can also satisfy it: add the Chainlink price condition when that matters.</td></tr>
            <tr><td>Raise a trailing stop&apos;s best price with a push</td><td><code>poke</code> records a new best price only while the pool is near Chainlink.</td></tr>
            <tr><td>A keeper overcharging</td><td>The fee is the owner&apos;s: a share of what the step moves (at most 1%), whatever the gas price. A side runs at most once a minute.</td></tr>
            <tr><td>Spending ETH held for another owner</td><td>An order in an ETH pool must pay its own ETH (<code>msg.value</code>); held payouts are only withdrawable by their owner.</td></tr>
            <tr><td>Blocking a payout (a wallet that refuses or burns gas)</td><td>ETH is sent with a gas limit; a failed payout is kept as owed for the owner to withdraw anywhere, so the keeper&apos;s run still succeeds.</td></tr>
            <tr><td>An own condition contract that misbehaves</td><td>It is called read-only with 200,000 gas; a revert, a write, running out of gas or any answer but a clean true means “not now”. It only decides when: it cannot move money or skip a guard.</td></tr>
            <tr><td>A strategy that loops or cannot run</td><td>The contract validates every side and every move on creation and update (<code>Rules.checkSide</code>, <code>checkLegs</code>), the same rules the builder shows.</td></tr>
            <tr><td>A stale feed, or an L2 sequencer outage</td><td>A feed older than its heartbeat (plus slack), non-positive or reverting gives no price, and no step runs; with a sequencer uptime feed set, nothing runs while it is down or in the hour after. Cancelling never checks prices.</td></tr>
            <tr><td>The admin changing feeds or bands to steer or pause</td><td>Every change of a listed token&apos;s feed or of a band, tighter or looser, waits two days after it is announced, so owners can leave first. The default band can never be switched off.</td></tr>
            <tr><td>Two stablecoins drifting 1.5% apart unnoticed</td><td>Pairs of stablecoins have their own band of about 0.5% (50 ticks); other pairs use about 2% (200 ticks).</td></tr>
          </tbody>
        </table>
        <Callout kind="warn" title="Known limits">
          Reviewed by AI audit agents only (findings and fixes are in the repository), not by a human auditor; testnets only. Inside the band a push can fire a pool-price level early (add the Chainlink price condition to rule that out); the
          step still cannot sell into it. A step whose own sale moves the pool more than your slippage waits until you raise the slippage (Settings, on an
          open position too); the backtest shows such waits as refused steps. Keeper transactions are public: someone can trade just before or after
          them, within these limits. Limit-order buckets crossed by one swap beyond the first three wait for the next swap or
          anyone&apos;s <code>fillBucket</code> call. The deployer controls the token list and bands, behind the two-day wait.
        </Callout>
        <Dev>
          <p>
            <code>Rules.pricesOf</code> reads a pool&apos;s tick and the pair&apos;s Chainlink tick (<code>PriceFeeds.pairTick</code>), and whether the two
            are within <code>PriceFeeds.bandOf</code> (200 ticks, 50 for two stablecoins). Price conditions are true only when both ticks are past the
            level and the pool is within the band; <code>Rules.checkPrice</code> reverts <code>PriceMoved</code> before every step and before entering
            another pool otherwise, and with no Chainlink price at all. <code>Rules.swapLimit</code> anchors every swap of a step to Chainlink. No price history
            is kept: swaps pay nothing for strategies. A side runs at most once a minute (<code>MIN_GAP</code>). On testnets nobody arbitrages the pools,
            so <code>frontend/scripts/arb.ts</code> keeps every pool on Chainlink. Tests: <code>test/Manipulation.t.sol</code>,{" "}
            <code>Safety.t.sol</code>, <code>KeeperFee.t.sol</code>, <code>Feeds.t.sol</code>; the tests named “inside the band” replay pushes of 1.5%.
          </p>
        </Dev>
      </Section>
    ),
  },
  {
    id: "faq",
    title: "FAQ",
    group: "guide",
    keywords: "faq questions",
    render: () => (
      <Section id="faq" title="FAQ">
        <h3>Can I add a strategy to a position I already have?</h3>
        <p>Not yet. A position gets a strategy when it is created through Alucard. You can withdraw a plain position and create a new one with a strategy.</p>
        <h3>What happens if nobody runs a step?</h3>
        <p>It stays ready. When it runs later, the contract checks the condition again at that moment; if the price has moved back, it does not run.</p>
        <h3>Why does a ready step say it cannot run yet?</h3>
        <p>
          The pool&apos;s price is too far from Chainlink&apos;s (someone pushed it, or arbitrage has not caught up). It runs once they agree again. The position page shows the reason.
        </p>
        <h3>Can I change my strategy?</h3>
        <p>
          Yes. Open the position under <Link href="/pool">Pool</Link> and press <Kbd>Edit strategy</Kbd>. The liquidity and range stay. Where a move goes is
          fixed once created; while the money is moved, you can change when it comes back.
        </p>
        <h3>Which pools can a move go into?</h3>
        <p>Any Alucard pool that shares a token with yours. On mainnet that would be any pool with the hook; on each testnet, the eight pools listed under Addresses.</p>
      </Section>
    ),
  },

  // ================================================================ developer
  {
    id: "architecture",
    title: "Architecture",
    group: "dev",
    keywords: "architecture contracts flow diagram hook conditionalorders poolmanager",
    render: () => (
      <Section dev id="architecture" title="Architecture" lead="Who calls what, and where the money is.">
        <Architecture />
        <table>
          <thead>
            <tr>
              <th>Contract</th>
              <th>Role</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>RuleHook</code>
              </td>
              <td>
                Hook with afterInitialize (numbers the pool for its limit orders), beforeSwap (notes the tick, in transient storage) and afterSwap (fills
                crossed limit buckets, then tells SharedPositions: at most 3 of both). Limit orders: place, cancel, claim, fillBucket.
              </td>
            </tr>
            <tr>
              <td>
                <code>SharedPositions</code>
              </td>
              <td>
                Shared positions with an exit below and / or above: join, leave, claim; onSwap (only the hook) withdraws crossed groups inside the swap, run
                (anyone) the rest. Either way the gas is refunded from the group, at most 0.1% of it.
              </td>
            </tr>
            <tr>
              <td>
                <code>ConditionalOrders</code>
              </td>
              <td>
                Holds positions with a strategy, and the tokens of a move. createOrder, updateOrder, execute (anyone), poke (anyone), cancel, withdraw (held
                payouts).
              </td>
            </tr>
            <tr>
              <td>
                <code>Rules</code>
              </td>
              <td>The pool table (registerPool: any pool of listed tokens, hookless or ours). Is a condition true (met), is the price near Chainlink (checkPrice), is a strategy valid (checkSide, checkLegs), swap limits, ranges.</td>
            </tr>
            <tr>
              <td>
                <code>PriceFeeds</code>
              </td>
              <td>The token list: each token’s Chainlink feed (changes wait 2 days), and how far a pool may be from Chainlink.</td>
            </tr>
            <tr>
              <td>
                <code>OrderState</code>
              </td>
              <td>Library packing one side of a rule into one 256-bit word (one storage slot per side).</td>
            </tr>
          </tbody>
        </table>
        <h3>Life of an order</h3>
        <Steps
          items={[
            <>
              <code>createOrder</code> validates both sides, stores two slots, then <code>unlock</code> → <code>modifyLiquidity(salt = orderId)</code>; the owner settles
              the tokens.
            </>,
            <>
              A keeper sees <code>Rules.canExecute(vault, id, upper) == true</code> and calls <code>execute</code>; the contract asks <code>Rules.met</code>{" "}
              again (a price counts only near Chainlink&apos;s), checks a hold has lasted, then <code>Rules.checkPrice</code>.
            </>,
            <>
              Inside <code>unlockCallback</code>: remove → set the keeper fee aside → swap (optional) → add (optional) → update the side → close or store →
              pay keeper → pay owner.
            </>,
            <>When both sides are off or no liquidity is left, everything is removed and paid to the owner.</>,
            <>
              A side with the move bit takes everything out of the live leg (swapping into the shared token when the other leg is another pair), puts it into the
              other leg (held as ERC-6909 claims while waiting, or swapped to the range&apos;s mix and added), and swaps the legs: the one left keeps its sides
              for the way back.
            </>,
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
      <Section dev id="addresses" title="Addresses" lead="Both testnets, the same contracts and pools on each. Source of truth: deployments/*.json.">
        {DEPLOYMENTS.map((d) => (
          <div key={d.id}>
            <h3>
              {d.label} (chain id {d.id})
            </h3>
            <table>
              <thead>
                <tr>
                  <th>Contract</th>
                  <th>Address</th>
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ["RuleHook", "ruleHook"],
                    ["SharedPositions", "sharedPositions"],
                    ["ConditionalOrders", "conditionalOrders"],
                    ["Rules", "rules"],
                    ["PriceFeeds", "priceFeeds"],
                    ["TestFaucet", "faucet"],
                    ["Uniswap PoolManager", "poolManager"],
                    ["Uniswap PositionManager", "positionManager"],
                    ["Swap router (hookmate)", "swapRouter"],
                    ["Permit2", "permit2"],
                  ] as [string, string][]
                ).map(([n, k]) => (
                  <tr key={n}>
                    <td>{n}</td>
                    <td>
                      <A a={d.core[k]} explorer={d.explorer} />
                    </td>
                  </tr>
                ))}
                {Object.entries(d.tokens).map(([sym, a]) => (
                  <tr key={sym}>
                    <td>Test token t{sym}</td>
                    <td>
                      <A a={a} explorer={d.explorer} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        <h3>Pool table</h3>
        <table>
          <thead>
            <tr>
              <th>Index</th>
              <th>Pool</th>
              <th>Spacing</th>
              <th>Hook</th>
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
                <td>{p.hooked ? "RuleHook" : "none"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    ),
  },
  {
    id: "storage",
    title: "Order storage",
    group: "dev",
    keywords: "storage layout bits slot packing orderstate word side edge checker value checkpool combine hold trail memo runsleft",
    render: () => (
      <Section dev id="storage" title="Order storage" lead="Three storage slots per order: one written once, then one 256-bit word for each side of the rule.">
        <h3>Slot 0: written once</h3>
        <BitMap which="slot0" />
        <h3>Slots 1 and 2: one word per side</h3>
        <p>
          Slot 1 is the lower side (fires when the tick falls), slot 2 the upper side (fires when it rises, or on time). Each word holds everything its own
          check needs, so checking one side never reads the other. Every side has room for two conditions (A and B, joined by and / or), a hold, a trailing
          stop and a run limit.
        </p>
        <BitMap which="side" />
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
    title: "Encoding a strategy",
    group: "dev",
    keywords: "encoding encoderules side lane orientation baseis0 tick price checker actions validate",
    render: () => (
      <Section dev id="encoding" title="Encoding a strategy" lead="How the editor’s cards become contract sides (lib/rules.ts).">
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
                <code>checker=5</code>, <code>value = tick(P)</code> of the pair&apos;s Chainlink price (<code>PriceFeeds.pairTick</code>),{" "}
                <code>checkPool</code> = the pool whose pair it reads (0 = own)
              </td>
            </tr>
            <tr>
              <td>My own condition</td>
              <td>
                <code>checker=8</code>, <code>value = 0</code>, <code>checkPool = 0</code>; the address is the order&apos;s <code>condition</code>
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
                token. The place goes in <code>CreateParams.away</code> (<code>LEG_RANGE</code> / <code>LEG_CENTERED</code> in a pool, <code>LEG_IDLE</code> to hold),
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
        <h3>Validation (Rules.checkSide and Rules.checkLegs)</h3>
        <ul>
          <li>Actions must include remove, keep-fees or add; swap and add together are rejected.</li>
          <li>A side that removes everything and adds nothing cannot repeat: nothing would be left to run on.</li>
          <li>TIME needs value &gt; 0; EDGE needs value ≥ 0; TICK, LINK and TRAIL may read any pool in the table (LINK reads that pool's pair on Chainlink).</li>
          <li>A repeating TICK side without add needs a step; a re-centre needs remove 100% and both widths, and cannot repeat on a price level.</li>
          <li>Holds are at most a day. APR only on the lower side of a side that leaves.</li>
          <li>Moves need a second leg; a held-token leg only moves; a move into another pair must swap into the shared token; an edit keeps a way to the other leg.</li>
        </ul>
        <p>
          <code>scripts/check-rules.ts</code> encodes every template on every pool and dry-runs <code>createOrder</code> against the contract, and{" "}
          <code>test/EditorParity.t.sol</code> checks that the editor accepts exactly what the contract accepts (48,181 cases) and that the backtest engine runs
          orders exactly where the contract does (2,000 orders).
        </p>
      </Section>
    ),
  },
  {
    id: "execution",
    title: "Execution, step by step",
    group: "dev",
    keywords: "execute execution flow wouldrefire close reserve swap add",
    render: () => (
      <Section dev id="execution" title="Execution, step by step" lead="What ConditionalOrders._execute does, in order.">
        <Code lang="text">{`1  side off?                                  -> revert SideOff
2  ran less than a minute ago?                -> revert TooSoon
3  Rules.met: condition true? (prices count only near Chainlink)  -> else ConditionNotMet
3a a hold: true for holdMinutes since armedAt?                    -> else NotHeldLongEnough
3b Rules.checkPrice: the pool's price near Chainlink?             -> else PriceMoved
4  move bit? -> take everything out, swap, (checkPrice of the other pool), enter the other leg, swap legs
5  remove removeBps of liquidity; fees collected with it
6  keeper fee = keeperFeeBps of everything removed; fees not kept -> owner
7  swap (bit 2): all of one token, price limit = price before it -/+ maxSlippage*10
8  add (bit 3): same range, or re-centre: a new range around the price, swapped to its mix
9  side: lastRun = now; repeat ? (TICK without add: value += step) : clear
10 no liquidity left or both sides off -> remove the rest, delete
11 pay the keeper its fee, everything else to the owner`}</Code>
        <p>
          Payouts take the tokens to the contract first and then try to send them (ETH with a 30,000 gas stipend). If a send fails, the amount is recorded in{" "}
          <code>owed[owner][currency]</code> and the owner calls <code>withdraw(currency, to)</code>.
        </p>
      </Section>
    ),
  },
  {
    id: "limit-internals",
    title: "Limit order internals",
    group: "dev",
    keywords: "limit internals bucket epoch fee accounting bitmap backlog dust minfill cap",
    render: () => (
      <Section dev id="limit-internals" title="Limit order internals" lead="Buckets, fair fees, and why swappers never pay for dust.">
        <h3>Epoch (one fill cycle of one bucket)</h3>
        <Code lang="solidity">{`struct Epoch {
  uint128 liquidityTotal; uint128 proceeds0;           // slot 0
  uint128 proceeds1; uint24 poolIndex; int24 tickLower;
  bool sellToken0; bool filled; bool inBitmap;         // slot 1
  uint256 feePerLiq0; uint256 feePerLiq1;              // slots 2-3, Q128
}
struct Share { uint128 liquidity; uint128 debt0; uint128 debt1; }`}</Code>
        <p>
          Fees collected when someone joins or leaves are credited to the holders at that moment through a fee-per-liquidity counter and per-user debt (like
          Uniswap’s feeGrowth), so a newcomer never takes fees earned before they joined. Each fill amount sits in a slot that already holds data, so recording
          a fill rewrites slots (~2.9k gas) instead of creating them (~20k): about 69k gas per bucket filled inside a swap.
        </p>
        <h3>Anti-dust</h3>
        <table>
          <tbody>
            <tr>
              <td>
                <code>MIN_FILL_BPS = 10</code>
              </td>
              <td>A bucket is filled inside swaps only if it holds ≥ 0.1% of the pool’s active liquidity.</td>
            </tr>
            <tr>
              <td>
                <code>MAX_FILLS_PER_SWAP = 3</code>
              </td>
              <td>At most ~210k gas of fills per swap (refunded to the swapper from the orders filled, at most 0.1%); the rest wait in a per-pool backlog that the next swaps finish first.</td>
            </tr>
            <tr>
              <td>
                <code>fillBucket</code>
              </td>
              <td>Anyone fills a crossed bucket and is paid FILL_REWARD_BPS (0.1%) of what it received.</td>
            </tr>
          </tbody>
        </table>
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
  "range": { "loPct": -5, "hiPct": 5 } | { "full": true },
  "order": { "lower", "upper", "home", "away", "awayLower", "awayUpper" },  // the words createOrder gets
  "refTick": 0, "homeIndex": 1, "spacing": 60, "baseIs0": true,         // where the levels were made
  "keeperFeeBps": 10, "slippagePct": 1, "delaySec": 12
}`}</Code>
        <p>
          The engine (<code>frontend/api/_engine.py</code>, numpy only) decodes the order words and runs the contract’s steps on each recorded swap.
          Recorded pools are arbitraged to the market, so the Chainlink check always passes there. Price levels move with the history (a level x% from
          today stays x% from the start), mirrored when the history lists the tokens the other way round; re-centre widths keep their width in price on
          another fee tier. A keeper runs a set delay after a condition holds, at the price after that swap, and only if it still holds; a hold needs the
          condition true at every swap for its whole time. Fees follow lp_study’s validated
          replay:
        </p>
        <Code lang="text">{`fee earned on a swap = fee_LP × overlap_fraction × L_position / (L_pool + L_position)
overlap_fraction ∈ [0, 1]: share of the swap's input that traded inside your range`}</Code>
        <p>
          Our pools (<code>sepolia:&lt;index&gt;</code>, <code>frontend/api/_chain.py</code>): the pool and its tokens come from{" "}
          <code>api/_data/deployment.json</code> (written by <code>npm run sync</code>); each token&apos;s Chainlink feed from <code>PriceFeeds</code>; every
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
          <code>test/EditorParity.t.sol</code> (the engine runs 2,000 random orders exactly where the contract does, run for run) and{" "}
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
    keywords: "functions abi events reference api createorder execute placelimit",
    render: () => (
      <Section dev id="reference" title="Function reference">
        <h3>ConditionalOrders</h3>
        <table>
          <tbody>
            {(
              [
                ["createOrder(CreateParams) payable → orderId", "Add liquidity with a strategy (sides as packed words, an optional second leg). Native ETH as msg.value; extra refunded."],
                ["updateOrder(id, UpdateParams)", "Owner only. New sides for where the money is now; range, liquidity, where a move goes and the side clocks unchanged."],
                ["execute(id, upper)", "Anyone. Runs one side if its condition holds."],
                ["poke(id, upper)", "Anyone. A trailing side remembers a better price; a side with a hold is armed (or disarmed)."],
                ["armedAt(id, upper) view", "When a side's condition was first seen true (0 = not now)."],
                ["cancel(id)", "Owner any time; anyone after expiry. Everything to the owner."],
                ["withdraw(currency, to)", "Collect payouts that could not be sent."],
                ["getOrder(id) / getPlan(id) / ordersOf(owner)", "Views for apps: the order (packed sides), its second leg, an owner's orders."],
                ["Rules.canExecute(vault, id, upper) / orderAmounts(vault, id) / poolState(index)", "Views for keepers and apps."],
                ["Rules.registerPool(key) → index / poolKeyAt(index)", "Anyone. Add a pool strategies can use (two listed tokens; no hook or the limit-order hook)."],
                ["Rules.tickOf(index) → (ok, tick)", "A pool's tick, and whether it is near Chainlink (what conditions read)."],
                ["Rules.checkPrice(key)", "Reverts PriceMoved unless the pool's price is near Chainlink's."],
                ["Rules.encode(side) / decode(word)", "Pack or unpack a side."],
                ["PriceFeeds.setMaxDeviationTicks(ticks)", "Owner. How far a pool's price may be from Chainlink for steps to run (0 = not checked, tests only)."],
              ] as [string, string][]
            ).map(([f, d]) => (
              <tr key={f}>
                <td>
                  <code>{f}</code>
                </td>
                <td>{d}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h3>RuleHook</h3>
        <table>
          <tbody>
            {(
              [
                ["placeLimit(key, tickLower, sellToken0, amount) payable → epochId", "Join or open the bucket at that price."],
                ["cancelLimit(epochId, to) / claimLimit(epochId, to)", "Before / after the fill."],
                ["fillBucket(key, tickLower, sellToken0) → reward", "Fill a crossed bucket no swap filled."],
                ["refunds(payer, token) / claimRefund(token, to)", "Gas refunds for limit orders filled inside your swaps."],
                ["poolKeyAt(index) / poolIndexOf(poolId)", "The pools of this hook, numbered for their limit orders."],
              ] as [string, string][]
            ).map(([f, d]) => (
              <tr key={f}>
                <td>
                  <code>{f}</code>
                </td>
                <td>{d}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h3>SharedPositions</h3>
        <table>
          <tbody>
            {(
              [
                ["join(JoinParams) payable", "Put liquidity into the group of that pool, range and exit levels (opened if new). Today's tick must be between the levels."],
                ["leave(id, to)", "Take everything out before the exit."],
                ["claim(id, to)", "After the exit: your part of the tokens and fees."],
                ["run(id)", "Exit a crossed group that swaps left. Its gas is refunded."],
                ["refunds(payer, token) / claimRefund(token, to)", "Gas refunds for swaps and runs you paid for, kept for you until you collect them."],
                ["refundFor(token0, token1, amount0, amount1, gasUsed)", "The refund: gas at the block's base fee (Chainlink prices), at most 0.1% of the amounts; none without fresh prices."],
                ["refresh(id)", "List or unlist a group for swaps by its value today ($100)."],
                ["bucketInfo(id) / bucketsOf(owner) / shares(id, owner) / claimable(id, owner) / canRun(id)", "What a group holds and who owns it."],
              ] as [string, string][]
            ).map(([f, d]) => (
              <tr key={f}>
                <td>
                  <code>{f}</code>
                </td>
                <td>{d}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h3>Events</h3>
        <p>
          <code>Joined · Left · BucketRun · Claimed</code> (SharedPositions), <code>OrderCreated · OrderExecuted · OrderMoved · OrderUpdated · OrderPoked · OrderClosed · ConditionSet · PayoutHeld · Withdrawn</code> and <code>LimitPlaced · LimitCancelled · BucketFilled · LimitClaimed · FillRewarded · PoolRegistered</code>.
        </p>
      </Section>
    ),
  },
  {
    id: "local-dev",
    title: "Run it locally",
    group: "dev",
    keywords: "local development commands tests forge npm deploy",
    render: () => (
      <Section dev id="local-dev" title="Run it locally">
        <Code lang="bash">{`# contracts
forge test                                   # 244 tests (EditorParity needs the app installed below)

# app + backtest API
cd frontend && npm install && npm run setup:api
npm run dev:api        # terminal 1: Python API on 127.0.0.1:8787
npm run dev            # terminal 2: http://localhost:3000

# checks
npx tsx scripts/check-rules.ts               # encodings vs the live contract
DRY_RUN=1 npx tsx scripts/keeper.ts          # what the keeper would run`}</Code>
        <p>
          Deploying: <code>DEPLOY.md</code>. Contract deployment scripts: <code>script/sepolia/01–05</code> (Sepolia needs{" "}
          <code>--gas-estimate-multiplier</code>; see <code>deployments/README.md</code>).
        </p>
      </Section>
    ),
  },
];
