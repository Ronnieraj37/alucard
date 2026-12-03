"use client";

import { type CSSProperties, type ReactNode } from "react";
import { HookFilm } from "./HookFilm";
import { useCount } from "./useTimeline";

/* ------------------------------------------------------------------ helpers */

const d = (ms: number): CSSProperties => ({ ["--d" as string]: `${ms}ms` });

function Head({ eyebrow, title, width = 1700 }: { eyebrow: string; title: ReactNode; width?: number }) {
  return (
    <>
      <p className="s-eyebrow in">{eyebrow}</p>
      <h2 className="s-title in" style={{ ...d(90), maxWidth: width }}>
        {title}
      </h2>
    </>
  );
}

function Count({ to, dp = 0, prefix = "", suffix = "", delay = 0, duration = 1400 }: { to: number; dp?: number; prefix?: string; suffix?: string; delay?: number; duration?: number }) {
  const v = useCount(to, delay, duration);
  return (
    <>
      {prefix}
      {v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}
      {suffix}
    </>
  );
}

/** A planet with rings turning around it: the cover and the close. */
function Orbit({ size = 680 }: { size?: number }) {
  return (
    <div className="ob" style={{ width: size, height: size }} aria-hidden="true">
      <div className="ob-glow" />
      {[0, 1, 2].map((k) => (
        <div key={k} className={`ob-ring r${k}`}>
          <i />
        </div>
      ))}
      <div className="ob-planet" />
    </div>
  );
}

/* ------------------------------------------------------------------ 1 · cover */

function Cover() {
  return (
    <div className="cv">
      <div className="cv-text">
        <p className="s-eyebrow in">Uniswap Hook Incubator · Active management</p>
        <h1 className="cv-title in" style={d(120)}>
          Alu<em>card</em>
        </h1>
        <p className="s-lead in" style={{ ...d(260), maxWidth: 800 }}>
          Your Uniswap position, with your own rules. It runs on-chain while you’re away.
        </p>
        <div className="cv-tags in" style={d(420)}>
          {["Uniswap v4 hook", "Any pool, Chainlink-checked", "Live on Sepolia and Unichain"].map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
      </div>
      <div className="in-scale" style={d(150)}>
        <Orbit />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ 2 · the problem, and why */

function Problem({ step }: { step: number }) {
  const facts = [
    ["$0", "in fees, out of range"],
    ["100%", "in the token that fell"],
    ["24/7", "someone has to watch"],
  ];
  return (
    <>
      <Head eyebrow="The problem" title={<>A third of the liquidity is <em>asleep.</em></>} />
      <div className="pb">
        <div className="pb-left">
          <p className="num pb-big in" style={d(250)}>
            <Count to={29.4} dp={1} suffix="%" delay={250} />
          </p>
          <p className="s-lead in" style={d(400)}>
            of concentrated liquidity sat out of range, earning nothing
          </p>
          <div className="pb-facts">
            {facts.map(([n, t], k) => (
              <div key={n} className="in" style={d(650 + k * 140)}>
                <p className="num">{n}</p>
                <p>{t}</p>
              </div>
            ))}
          </div>
          <p className="s-small in" style={d(1100)}>
            Dune, Jan–Jun 2026, via The Block
          </p>
        </div>
        {step >= 1 && (
          <div className="pb-why in">
            <p className="pb-why-h">Why? On Uniswap, a position has two buttons.</p>
            <div className="uni">
              <div className="uni-top">
                <span>ETH / USDC · 0.3%</span>
                <span className="uni-out">● Out of range</span>
              </div>
              <div className="uni-btns">
                <span>Add liquidity</span>
                <span>Remove liquidity</span>
              </div>
              <div className="uni-none in" style={d(500)}>
                <span>When the price leaves my range…</span>
                <b>no such setting</b>
              </div>
            </div>
            <p className="pb-why-s in" style={d(700)}>
              Nothing to set, nothing to trigger. If you are not watching, nothing happens.
            </p>
          </div>
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 3 · the idea */

const IDEA = [
  { tag: "Move and return", when: "the price falls out of my range", then: "Park it in a stablecoin pool. Bring it back when the price recovers." },
  { tag: "Leave when fees dry up", when: "fees earn less than 10% a year", then: "Take my liquidity out." },
  { tag: "Your own condition", when: "my contract says yes", then: "Anything you can write: a depeg, volatility." },
];

function Idea() {
  return (
    <>
      <Head eyebrow="Alucard" title={<>If this happens, <em>do that.</em></>} />
      <div className="us-grid">
        {IDEA.map((u, k) => (
          <div key={u.tag} className="us-card in" style={d(260 + k * 140)}>
            <p className="us-tag">{u.tag}</p>
            <p className="us-when">
              <span>If</span> {u.when},
            </p>
            <p className="us-then">{u.then}</p>
          </div>
        ))}
      </div>
      <p className="s-lead in" style={{ ...d(900), marginTop: 56 }}>
        Re-range, take profit, trailing stops, compound: any mix, on both sides.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------ 4 · how it compares */

// from each project's public docs (README, "How it compares")
const VS: [string, string, string, string, string][] = [
  ["Exit, re-range, compound", "Yes", "Exit only", "Managed for you", "Yes"],
  ["Move to another pool, come back by your rule", "—", "—", "—", "Yes"],
  ["Your own condition, as a contract", "—", "—", "—", "Yes"],
  ["Replay the whole strategy first", "—", "—", "—", "Yes"],
  ["Exits and limit orders inside the swap itself", "—", "—", "—", "Yes, our hook"],
  ["Audited, on mainnet", "Yes", "Yes", "Yes", "Not yet"],
];

function Why() {
  return (
    <>
      <Head eyebrow="How it compares" title={<>Presets exist. <em>Your rules don’t.</em></>} />
      <div className="vs">
        <div className="vs-r h in" style={d(200)}>
          <span />
          <span>Revert, Krystal</span>
          <span>KyberSwap</span>
          <span>LP vaults</span>
          <span>Alucard</span>
        </div>
        {VS.map((r, k) => (
          <div key={r[0]} className={`vs-r in ${r[4] === "Not yet" ? "no" : ""}`} style={d(300 + k * 110)}>
            {r.map((c, i) => (
              <span key={i}>{c}</span>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 5 · when: from one price to anything */

const WHEN: { t: string; s: string; at: number }[] = [
  { t: "This pool’s price", s: "drops below a price you set", at: 0 },
  { t: "Leaves my range", s: "or moves 2% past it", at: 0 },
  { t: "Another pool’s price", s: "any pool, any pair of listed tokens", at: 1 },
  { t: "Chainlink’s price", s: "the market price of the pair", at: 1 },
  { t: "A turn from the high", s: "falls 8% from its best", at: 2 },
  { t: "A timer", s: "every 24 hours", at: 2 },
  { t: "Fees earned", s: "0.5% of the position", at: 2 },
  { t: "Fee rate", s: "earns less than 10% a year", at: 2 },
  { t: "Your own contract", s: "anything that says yes", at: 3 },
];

function When({ step }: { step: number }) {
  const lines = ["Start with this pool’s price.", "Then point it at another pool.", "Then time, fees, a turn.", "Or anything at all."];
  return (
    <>
      <Head eyebrow="When" title={<>{lines[Math.min(step, 3)].split(" ").slice(0, -1).join(" ")} <em>{lines[Math.min(step, 3)].split(" ").slice(-1)}</em></>} />
      <div className="wh">
        {WHEN.map((w) => (
          <div key={w.t} className={`wh-tile ${w.at <= step ? "on" : ""} ${w.at === step ? "new" : ""} ${w.at === 3 ? "own" : ""}`}>
            <b>{w.t}</b>
            <span>{w.s}</span>
          </div>
        ))}
      </div>
      <p className="s-small in" style={{ ...d(600), marginTop: 36 }}>
        Two conditions per side, with and / or.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------ 6 · your own condition */

function Cards() {
  return (
    <>
      <Head eyebrow="Your own condition" title={<>Anything that answers <em>yes or no.</em></>} />
      <pre className="cd-code in" style={d(250)}>
        <span className="k">interface</span> IAlucardCondition {"{\n"}
        {"  "}
        <span className="k">function</span> <span className="f">isMet</span>(address vault, uint256 orderId, bool upper){"\n"}
        {"    "}external view returns (<span className="k">bool</span>);{"\n"}
        {"}"}
      </pre>
      <div className="cd-uses">
        {["A stablecoin depeg", "Volatility", "A DAO vote", "Gas price", "Any on-chain signal"].map((u, k) => (
          <span key={u} className="in" style={d(500 + k * 90)}>
            {u}
          </span>
        ))}
      </div>
      <p className="s-lead in" style={{ ...d(1000), marginTop: 44 }}>
        Paste its address. It only decides <b>when</b>; it can’t touch your money.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------ 8 · build a strategy */

type StLine = { side: "down" | "up"; k: string; title: string; sub: string };

const ST_LINES: StLine[] = [
  { side: "down", k: "When", title: "Leaves my range", sub: "WETH leaves the range below" },
  { side: "down", k: "Then", title: "Into USDT / USDC", sub: "Swap to USDC, then a ±0.2% range" },
  { side: "down", k: "Return", title: "When WETH is back", sub: "Into the same range" },
  { side: "up", k: "When", title: "Reaches a price", sub: "WETH rises above 1,790 USDC" },
  { side: "up", k: "Then", title: "Withdraw 25%", sub: "To your wallet" },
  { side: "up", k: "Again", title: "At most four times", sub: "The price steps 5% further each time" },
];

function Side({ name, tone, lines }: { name: string; tone: "down" | "up"; lines: StLine[] }) {
  return (
    <div className="st-col">
      <p className={`st-side ${tone}`}>{name}</p>
      {lines.map((l) => (
        <div key={l.title} className="st-line">
          <span className="st-k">{l.k}</span>
          <span>
            <h3>{l.title}</h3>
            <p>{l.sub}</p>
          </span>
        </div>
      ))}
    </div>
  );
}

function Build({ step }: { step: number }) {
  const down = step >= 1 ? ST_LINES.filter((l) => l.side === "down") : [];
  const up = step >= 2 ? ST_LINES.filter((l) => l.side === "up") : [];
  return (
    <>
      <Head eyebrow="Build it" title={<>Two sides. <em>Pick what happens.</em></>} />
      <div className="st">
        <Side name="If WETH falls" tone="down" lines={down} />
        <Side name="If WETH rises" tone="up" lines={up} />
        <p className="st-words in" key={step}>
          {step === 0 && "Cards, or one sentence to the assistant. The builder only offers what fits."}
          {step === 1 && "Falls out of range: move into USDT/USDC, come back when WETH is back."}
          {step >= 2 && "Rises: take 25% profit, up to four times. That is the whole strategy."}
        </p>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 9 · your position, at a glance */

const PS_STEPS = [
  { badge: "● In range", tone: "ok", line: "In range, earning fees. Watching: WETH leaves my range below.", price: 1712, down: "Watching", back: "—" },
  { badge: "● Out of range", tone: "warn", line: "Out of range: not earning fees. Watching: WETH leaves my range below.", price: 1671, down: "Ready: a keeper runs it now", back: "—" },
  { badge: "● Moved to USDT/USDC", tone: "blue", line: "Moved to USDT/USDC, earning fees there. Watching: WETH is back in my range.", price: 1642, down: "Ran 2 min ago: moved into USDT/USDC", back: "Waiting: WETH 1,642, back above 1,703" },
  { badge: "● In range", tone: "ok", line: "In range, earning fees. Watching: WETH leaves my range below.", price: 1712, down: "Watching (ready for next time)", back: "Ran 1 min ago: back into the same range" },
];

function Position({ step }: { step: number }) {
  const st = PS_STEPS[Math.min(step, PS_STEPS.length - 1)];
  const lo = 1686;
  const hi = 1727;
  const x = (v: number) => ((v - 1620) / (1760 - 1620)) * 100;
  return (
    <>
      <Head eyebrow="Your position" title={<>Always know <em>what happens next.</em></>} />
      <div className="ps">
        <div className="ps-card in" style={d(200)}>
          <div className="ps-top">
            <span className="ps-pair">WETH / USDC · 0.3%</span>
            <span className={`ps-badge ${st.tone}`}>{st.badge}</span>
          </div>
          <p className="ps-line">{st.line}</p>
          <div className="ps-bar">
            <i className="ps-range" style={{ left: `${x(lo)}%`, width: `${x(hi) - x(lo)}%` }} />
            <b className="ps-dot" style={{ left: `${x(st.price)}%` }}>
              <em>{st.price.toLocaleString("en-US")}</em>
            </b>
          </div>
          <div className="ps-rows">
            <div>
              <span>If WETH falls · move into USDT/USDC</span>
              <b className={step === 1 ? "go" : ""}>{st.down}</b>
            </div>
            <div>
              <span>Way back · when WETH is back in my range</span>
              <b>{st.back}</b>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 10 · the backtest */

function Backtest({ step }: { step: number }) {
  const flow = [
    ["Every real swap", "Ethereum mainnet ETH/USDC, swap by swap"],
    ["Your rules, as the contract runs them", "Same steps, same order: money within 0.1%"],
    ["What it costs", "Fees earned and paid, keeper fees, slippage"],
  ];
  return (
    <>
      <Head eyebrow="The backtest" title={step === 0 ? <>Is your strategy <em>any good?</em></> : <>Replay it on <em>real history.</em></>} />
      {step === 0 && (
        <p className="s-lead in" style={{ ...d(300), marginTop: 40, maxWidth: 1100 }}>
          You built a strategy. Before any money moves, you should know how it would have done.
        </p>
      )}
      {step === 1 && (
        <div className="bt-flow">
          {flow.map(([h, t], k) => (
            <div key={h} className="bt-step in" style={d(150 + k * 220)}>
              <span className="bt-n">{k + 1}</span>
              <b>{h}</b>
              <span>{t}</span>
            </div>
          ))}
        </div>
      )}
      {step >= 2 && (
        <div className="bt-res in" style={d(100)}>
          <div className="bt-nums">
            <div>
              <p className="num">9 of 22</p>
              <span>monthly windows where a step ran</span>
            </div>
            <div>
              <p className="num glow">7 of 9</p>
              <span>of those beat the same position without it: the May–June fall</span>
            </div>
            <div>
              <p className="num">2 of 9</p>
              <span>lost, in choppy June</span>
            </div>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/shots/backtest-windows.jpg" alt="The app's backtest over every 30-day window: a step ran in 9 of 22; when it ran it beat no strategy 7 of 9" />
          <p>
            “Move to USDT/USDC while out of range”, $10,000 on mainnet ETH/USDC 0.30%, 5 Apr – 3 Oct 2026. Over all 180 days, which ended in a recovery, it
            trailed: $10,241 vs $10,604 without it, $11,481 holding. It does what you tell it; the replay shows when that helps.
          </p>
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ 11 · built */

function Proof() {
  const nums: [number, string, string][] = [
    [48181, "", "strategy shapes: the builder and the contract agree on every one"],
    [0.1, "%", "the replay ends within this of the contract’s money"],
    [244, "", "contract tests, attacks included"],
  ];
  return (
    <>
      <Head eyebrow="Built" title={<>Live on Sepolia <em>and Unichain.</em></>} />
      <div className="tri">
        {nums.map(([n, sfx, t], k) => (
          <div key={t} className="in" style={d(300 + k * 160)}>
            <p className={`num tri-n ${k === 0 ? "glow" : ""}`}>
              <Count to={n} dp={n < 1 ? 1 : 0} suffix={sfx} delay={300 + k * 160} />
            </p>
            <p className="s-lead">{t}</p>
          </div>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 12 · next */

function Next() {
  const items = ["An audit, then mainnet", "Bring the positions you already hold", "A gallery of strategies, ranked by their replays"];
  return (
    <>
      <Head eyebrow="What’s next" title={<>From testnet <em>to every LP.</em></>} />
      <div className="nx">
        {items.map((t, k) => (
          <p key={t} className="nx-row in" style={d(300 + k * 160)}>
            <span className="num">{String(k + 1).padStart(2, "0")}</span>
            {t}
          </p>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 13 · close */

function Close() {
  return (
    <div className="cv">
      <div className="cv-text">
        <p className="s-eyebrow in">Alucard</p>
        <h1 className="cl-title in" style={d(120)}>
          Set your strategy. <em>Then put it down.</em>
        </h1>
        <div className="cl-links in" style={d(360)}>
          <p className="cl-url">alucard.finance</p>
          <p>Live on Ethereum Sepolia and Unichain Sepolia</p>
          <p>github.com/Ronnieraj37/alucard</p>
        </div>
        <p className="s-lead in" style={d(520)}>
          Thank you.
        </p>
      </div>
      <div className="in-scale" style={d(200)}>
        <Orbit size={560} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ backup: for questions */

const ATTACKS = [
  ["Push the pool to fire your stop", "A pool’s price counts only within ~2% of Chainlink (0.5% for stablecoins)"],
  ["Push it a little, then sell you cheap", "Every swap must fill within your slippage of Chainlink, or the step waits"],
  ["Reset your “only if it lasts”", "Only prices near Chainlink, in every pool the side reads, can restart it"],
  ["Overcharge as the keeper", "The fee is yours to set: at most 1% of what the step moves, whatever the gas"],
  ["Steer the feeds, or pause everyone", "No instant admin power: every change waits two days; no upgrades, no pause"],
  ["Act on an old price, or an L2 outage", "No step runs without a fresh price; cancelling always works"],
];

function Attacks() {
  return (
    <>
      <Head eyebrow="Reviewed, attacked, fixed" title={<>Every attack, <em>and what stops it.</em></>} />
      <div className="ls">
        <div className="ls-h in" style={d(200)}>
          <span>The attack</span>
          <span>What stops it</span>
        </div>
        {ATTACKS.map(([a, b], k) => (
          <div key={a} className="ls-row in" style={d(320 + k * 120)}>
            <span className="ls-them">{a}</span>
            <span className="ls-us">{b}</span>
          </div>
        ))}
      </div>
      <p className="s-small in" style={{ ...d(1200), marginTop: 28 }}>
        Each one is a test the attacker must lose (test/Manipulation.t.sol, Safety.t.sol, Conditions.t.sol). Not audited yet.
      </p>
    </>
  );
}

function Landscape() {
  const rows = [
    ["What you can set", "Presets (Revert, Krystal); price and time exits (KyberSwap)", "Your own strategy: conditions, steps, moves to another pool and back, your own condition contract"],
    ["Positions you already hold", "Yes", "Not yet: create it through Alucard"],
    ["Where it runs", "The platform’s own vaults or pools", "Any Uniswap v4 pool of listed tokens, with or without our hook"],
    ["What it trusts", "The pool price, or the operator", "A pool’s price only near Chainlink; no step sells into a push"],
    ["Who runs it", "The platform’s own bot", "Any keeper, paid the fee you set"],
    ["Before you commit", "No replay of your strategy", "Replay on real history, exactly as the contract runs"],
  ];
  return (
    <>
      <Head eyebrow="What exists today" title={<>Presets elsewhere. <em>Yours here.</em></>} />
      <div className="ls three">
        <div className="ls-h in" style={d(200)}>
          <span />
          <span>Today’s LP automation tools</span>
          <span>Alucard</span>
        </div>
        {rows.map((r, k) => (
          <div key={r[0]} className="ls-row in" style={d(320 + k * 130)}>
            <span className="ls-k">{r[0]}</span>
            <span className="ls-them">{r[1]}</span>
            <span className="ls-us">{r[2]}</span>
          </div>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ the deck */

export type Slide = {
  id: string;
  title: string;
  C: (p: { step: number }) => ReactNode;
  notes: string;
  /** parts revealed one click at a time */
  steps?: number;
  /** after the close: for questions */
  backup?: boolean;
};

export const SLIDES: Slide[] = [
  {
    id: "cover",
    title: "Alucard",
    C: Cover,
    notes: "Hi, I’m Roshan. This is Alucard: your Uniswap position, with your own rules, running on-chain while you’re away.",
  },
  {
    id: "problem",
    title: "The problem",
    C: Problem,
    steps: 2,
    notes: "In the first half of 2026, about 30% of concentrated liquidity sat out of range, earning nothing. Out of range you earn no fees, the pool has turned your whole position into the token that fell, and someone has to watch. [click] Why is it so common? Because on Uniswap a position has two buttons: add and remove. There is nothing to set and nothing to trigger. If you aren’t watching, nothing happens.",
  },
  {
    id: "idea",
    title: "The idea",
    C: Idea,
    notes: "So I wanted to tell my position what to do. If the price falls out of my range, park it in a stablecoin pool and bring it back when the price recovers. If fees earn less than 10% a year, take my liquidity out. Or my own condition.",
  },
  {
    id: "compare",
    title: "How it compares",
    C: Why,
    notes: "I looked for a way to do this. Revert and Krystal give presets: exit, re-range, compound. KyberSwap’s Smart Exit only exits, on price and time. Vaults run someone else’s strategy. We found none that moves into another pool and comes back by your own rule, takes your own condition contract, replays the whole strategy first, or does it inside the swap. They are audited and on mainnet; we are not yet.",
  },
  {
    id: "hook",
    title: "How the hook works",
    C: HookFilm,
    notes: "(The film plays by itself, 42 seconds. R replays, P pauses.) Here is our hook. One person places a limit order at 1,650. 500 LPs want out below 1,600; they share one position. The hook, our contract on the pool, remembers both levels. Then someone makes an ordinary swap, and the price falls through both. Before that swap ends, Uniswap calls our hook: it fills the limit order, checks Chainlink, and withdraws the whole group in one go, so it costs the same for one LP or 500. The trader gets most of the gas back. And that’s the system: exits run inside swaps, longer strategies run through keepers, Chainlink guards both.",
  },
  {
    id: "when",
    title: "When",
    C: When,
    steps: 4,
    notes: "So: when. The simplest trigger is this pool’s price, or leaving my range. [click] But it doesn’t have to be our pool: point it at the price in another pool, or at Chainlink. [click] Then time, fees earned, the fee rate, a turn from the high. [click] And if none of those is enough…",
  },
  {
    id: "own",
    title: "Your own condition",
    C: Cards,
    notes: "…write your own. Implement one function that answers yes or no, and paste the contract’s address. It can read any external factor: a depeg, volatility, a vote. Unlimited possibilities, and it only decides when; it can’t touch the money.",
  },
  {
    id: "build",
    title: "Build it",
    C: Build,
    steps: 3,
    notes: "Building one takes a minute. Take a WETH/USDC position as an example. [click] If WETH falls out of the range, move into USDT/USDC, and come back when it’s back. [click] If it rises, take 25% profit, up to four times. That’s the whole strategy. A step can also wait until its condition has lasted, so a wick doesn’t fire it. You can also just say it to the assistant.",
  },
  {
    id: "position",
    title: "Your position",
    C: Position,
    steps: 4,
    notes: "And you always know what it’s doing. In range, earning. [click] The price falls out: the side is ready, any keeper runs it. [click] Now the money is in USDT/USDC, earning there, and you can see how far WETH is from coming back. [click] WETH recovers: back in the same range, ready for next time.",
  },
  {
    id: "backtest",
    title: "The backtest",
    C: Backtest,
    steps: 3,
    notes: "So how do you know a strategy is any good? [click] We built a backtesting engine: every real mainnet swap, your rules exactly as the contract runs them, within 0.1% of the contract’s money, with fees, keeper fees and slippage. [click] Honest result for the move template: across 22 monthly windows a step ran in 9, and won 7 of them, all in the May–June fall. It lost two in choppy June, and over the full 180 days it trailed. It does what you tell it; the replay shows you when that helps.",
  },
  {
    id: "proof",
    title: "Built",
    C: Proof,
    notes: "It’s live on Ethereum Sepolia and Unichain Sepolia. The builder and the contract agree on every one of 48,181 strategy shapes, the replay matches the contract within 0.1%, and there are 244 contract tests, attacks included.",
  },
  {
    id: "next",
    title: "What’s next",
    C: Next,
    notes: "Next: an audit and mainnet; bringing positions people already hold; and a gallery where strategies are ranked by how they replay.",
  },
  {
    id: "close",
    title: "Thank you",
    C: Close,
    notes: "That’s Alucard: set your strategy once, then put it down. It’s live at alucard.finance on Sepolia and Unichain Sepolia, the code is public, and I’m happy to show the app or the backtest live. Thank you.",
  },
  {
    id: "attacks",
    backup: true,
    title: "Every attack, and what stops it",
    C: Attacks,
    notes: "For questions on safety: every attack we know of became a test the attacker must lose. A pool’s price only counts near Chainlink, every swap fills within your slippage or waits, the keeper fee is yours and capped, admin changes wait two days, and nothing runs on an old price. Not audited yet; that’s next.",
  },
  {
    id: "landscape",
    backup: true,
    title: "What exists today",
    C: Landscape,
    notes: "For questions on alternatives: today’s tools give a short menu inside their own vaults, run by their own bot, with no replay. Alucard runs your own strategy on any v4 pool of listed tokens, any keeper can run it, and you replay it first.",
  },
];
