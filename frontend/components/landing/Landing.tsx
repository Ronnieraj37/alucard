"use client";

// The landing page. One story, in the order the pitch tells it: liquidity sits idle because a position can't be told
// anything; v4 hooks make it possible; here is what you can tell it; build it in a minute; see it run; replay it on real
// history before you commit; what you are trusting. Cosmos styling, shared with the app: void, glass, nebula.
import { motion, useInView, useScroll, useTransform, type MotionValue } from "framer-motion";
import { ArrowRight, Check, Eye, KeyRound, LineChart, Repeat, ShieldCheck, Sparkles, Timer, TriangleAlert, Users, Wand2, Zap } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Mark } from "@/components/Mark";
import { DEPLOYMENTS } from "@/lib/deployments";

const EASE = [0.22, 1, 0.36, 1] as const;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function Rise({ children, delay = 0, className = "" }: { children: React.ReactNode; delay?: number; className?: string }) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 24, filter: "blur(6px)" }}
      whileInView={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      viewport={{ once: true, margin: "-80px" }}
      transition={{ duration: 0.9, delay, ease: EASE }}
    >
      {children}
    </motion.div>
  );
}

function Kicker({ icon: Icon, children }: { icon: typeof Zap; children: React.ReactNode }) {
  return (
    <p className="lo-kicker">
      <Icon className="h-3.5 w-3.5" /> {children}
    </p>
  );
}

// ---------------------------------------------------------------- nav

function Nav() {
  return (
    <header className="lo-nav">
      <div className="lo-nav-in">
        <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="Alucard home">
          <Mark size={26} />
          <span className="text-[15px] font-semibold tracking-tight">Alucard</span>
        </Link>
        <nav className="flex items-center gap-0.5">
          <a href="#how" className="lo-navlink max-md:hidden">
            How it works
          </a>
          <a href="#backtest" className="lo-navlink max-md:hidden">
            Backtest
          </a>
          <a href="#trust" className="lo-navlink max-md:hidden">
            Trust
          </a>
          <Link href="/docs" className="lo-navlink max-[380px]:hidden">
            Docs
          </Link>
          <Link href="/pool/new" className="lo-btn lo-btn-primary lo-btn-sm ml-1">
            Open the app
          </Link>
        </nav>
      </div>
    </header>
  );
}

// ---------------------------------------------------------------- the planet: follows the page as you scroll

function Planet() {
  const { scrollYProgress } = useScroll();
  const y = useTransform(scrollYProgress, [0, 0.15, 1], ["0vh", "18vh", "40vh"]);
  const x = useTransform(scrollYProgress, [0, 0.15, 0.6, 1], ["0vw", "8vw", "-46vw", "-20vw"]);
  const scale = useTransform(scrollYProgress, [0, 0.15, 1], [1, 1.35, 0.9]);
  const opacity = useTransform(scrollYProgress, [0, 0.12, 0.9, 1], [1, 0.35, 0.3, 0.7]);
  const tilt = useTransform(scrollYProgress, [0, 1], [72, 58]);
  return (
    <motion.div className="lo-planet" style={{ x, y, scale, opacity }} aria-hidden="true">
      <div className="lo-glow" />
      {[0, 1, 2].map((k) => (
        <Ring key={k} k={k} tilt={tilt} />
      ))}
      <div className="lo-body" />
    </motion.div>
  );
}

function Ring({ k, tilt }: { k: number; tilt: MotionValue<number> }) {
  const transform = useTransform(tilt, (t) => `rotateX(${t}deg) rotateY(-14deg)`);
  return (
    <motion.div className={`lo-ring r${k}`} style={{ transform }}>
      <div className="lo-ring-spin">
        <i />
      </div>
    </motion.div>
  );
}

// ---------------------------------------------------------------- hero

function Hero() {
  return (
    <section className="lo-hero">
      <div className="lo-hero-copy">
        <motion.p className="lo-eyebrow" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 1.2, ease: EASE }}>
          Uniswap v4 hook · live on Sepolia and Unichain
        </motion.p>
        <motion.h1 className="lo-h1" initial={{ opacity: 0, y: 30, filter: "blur(10px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }} transition={{ duration: 1.2, delay: 0.15, ease: EASE }}>
          Your liquidity,
          <br />
          <em>with your rules.</em>
        </motion.h1>
        <motion.p className="lo-lead" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 1.1, delay: 0.4, ease: EASE }}>
          Write what your position should do: park in another pool while ETH falls and come back by your own rule, re-range, take profit, leave when fees
          dry up, or fire on your own contract. Replay it on real mainnet swaps first. Then any keeper runs it on-chain, and the money never leaves Uniswap v4.
        </motion.p>
        <motion.div className="mt-9 flex flex-col gap-3 sm:flex-row" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 1, delay: 0.65 }}>
          <Link href="/pool/new" className="lo-btn lo-btn-primary">
            Build a strategy <ArrowRight className="h-4 w-4" />
          </Link>
          <a href="#problem" className="lo-btn lo-btn-ghost">
            Why it matters
          </a>
        </motion.div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the problem, and why

function Problem() {
  return (
    <section id="problem" className="lo-sec">
      <div className="lo-wrap grid items-center gap-14 lg:grid-cols-[1.05fr_1fr]">
        <Rise className="min-w-0">
          <Kicker icon={TriangleAlert}>The problem</Kicker>
          <h2 className="lo-h2">
            A third of the liquidity is <em>asleep.</em>
          </h2>
          <p className="lo-p">
            When the price leaves your range, two things happen at once: you stop earning fees, and the pool has already swapped your whole position into the
            token that fell. Nothing changes until you notice and act yourself, at any hour.
          </p>
          <p className="lo-p">
            <b>Why is it so common?</b> Because in the Uniswap app a position has two buttons: add and remove. There is nothing to set and nothing to trigger.
          </p>
          <div className="lo-two">
            <span>Add liquidity</span>
            <span>Remove liquidity</span>
            <i>
              When ETH leaves my range… <b>no such setting</b>
            </i>
          </div>
        </Rise>
        <Rise delay={0.12} className="min-w-0">
          <OutOfRange />
        </Rise>
      </div>
      <div className="lo-wrap mt-14 grid gap-4 sm:grid-cols-2">
        <Rise>
          <div className="lo-stat">
            <b>~30%</b>
            <span>
              of the capital in concentrated-liquidity pools sat out of range, on average over 26 weeks of 2026.{" "}
              <a className="lo-link" href="https://www.theblock.co/news/defi/2026-07-16-dune-research-finds-85-of-concentrated-defi-liquidity-is-underutilized-with-150m-in-annual-fees-foregone-408591" target="_blank" rel="noreferrer">
                Dune, via The Block
              </a>
            </span>
          </div>
        </Rise>
        <Rise delay={0.08}>
          <div className="lo-stat">
            <b>~4 in 10</b>
            <span>
              positions in Uniswap v3’s largest ETH/USDC pool were out of range when CrocSwap counted them in 2022.{" "}
              <a className="lo-link" href="https://crocswap.medium.com/impermanent-loss-and-jit-liquidity-in-the-uniswap-eth-usdc-0-3-pool-8fc58c755d7" target="_blank" rel="noreferrer">
                CrocSwap
              </a>
            </span>
          </div>
        </Rise>
      </div>
    </section>
  );
}

/** A range, a price that falls out of it, and what that does to the position: a loop. */
function OutOfRange() {
  const [t, setT] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setT(0.8);
    let raf = 0;
    const t0 = performance.now();
    const f = (now: number) => {
      setT(((now - t0) / 7000) % 1);
      raf = requestAnimationFrame(f);
    };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, []);
  const x = t < 0.45 ? 0.55 + 0.12 * Math.sin(t * 18) : Math.max(0.12, 0.55 + 0.12 * Math.sin(0.45 * 18) - (t - 0.45) * 1.6);
  const lo = 0.34;
  const hi = 0.78;
  const inside = x >= lo && x <= hi;
  const eth = inside ? 0.5 + (0.56 - x) * 1.1 : 1;
  const price = Math.round(1500 + x * 1000);
  return (
    <div className="lo-panel lo-oor" aria-label="A price falling out of a range: fees stop and the position becomes all ETH">
      <div className="lo-oor-track">
        <div className="lo-oor-band" style={{ left: `${lo * 100}%`, width: `${(hi - lo) * 100}%` }}>
          <span>your range</span>
        </div>
        <div className={`lo-oor-dot ${inside ? "" : "out"}`} style={{ left: `${x * 100}%` }}>
          <i>ETH ${price.toLocaleString("en-US")}</i>
        </div>
      </div>
      <div className="lo-oor-row">
        <span>Fees</span>
        <b className={inside ? "" : "dead"}>{inside ? "earning" : "$0 an hour"}</b>
      </div>
      <div className="lo-oor-row">
        <span>Your position</span>
        <div className="lo-oor-mix">
          <div style={{ width: `${Math.min(1, Math.max(0, eth)) * 100}%` }} />
        </div>
        <b className={inside ? "" : "dead"}>{Math.round(Math.min(1, eth) * 100)}% ETH</b>
      </div>
      <div className="lo-oor-row">
        <span>Who acts</span>
        <b className={inside ? "" : "dead"}>{inside ? "nobody needs to" : "nobody, unless you’re awake"}</b>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- why v4

function WhyV4() {
  const tried = [
    ["Revert, Krystal", "Exit, re-range, compound: presets (Krystal adds a time buffer)"],
    ["KyberSwap Smart Exit", "Price and time conditions with and / or: exits only"],
    ["LP vaults (Arrakis, Gamma)", "Someone else’s strategy, in their vault"],
  ];
  const v4 = [
    ["One PoolManager holds every pool", "A move into another pool and back settles in one transaction."],
    ["A salt on every position", "One vault keeps each order’s liquidity apart, in any pool."],
    ["A hook inside every swap", "Limit orders fill at the exact price as the swap crosses them, with no keeper."],
  ];
  return (
    <section className="lo-sec">
      <div className="lo-wrap grid items-center gap-12 lg:grid-cols-2">
        <Rise className="min-w-0">
          <Kicker icon={Zap}>What exists</Kicker>
          <h2 className="lo-h2">
            Presets exist. <em>Your rules don’t.</em>
          </h2>
          <div className="lo-tried">
            {tried.map(([h, t]) => (
              <div key={h}>
                <span className="lo-x">✓</span>
                <b>{h}</b>
                <span>{t}</span>
              </div>
            ))}
          </div>
          <p className="lo-p">
            <b>What none of them do:</b> move your position into another pool and bring it back by your own rule, fire on your own condition contract, or
            replay the whole strategy exactly as it will run.
          </p>
        </Rise>
        <Rise delay={0.12} className="min-w-0">
          <div className="lo-panel lo-v4">
            <p className="lo-eyebrow">What Uniswap v4 makes possible</p>
            <div className="lo-v4-list">
              {v4.map(([h, t]) => (
                <div key={h}>
                  <b>{h}</b>
                  <span>{t}</span>
                </div>
              ))}
            </div>
          </div>
        </Rise>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- when: any trigger, even your own

const WHEN = [
  ["This pool’s price", "WETH drops below 1,650"],
  ["Leaves my range", "or moves 2% past it"],
  ["Another pool’s price", "WBTC / USDC rises above 98k"],
  ["Chainlink’s price", "the market price of the pair"],
  ["A turn from the high", "falls 8% from its best"],
  ["A timer", "every 24 hours"],
  ["Fees earned", "0.5% of the position"],
  ["Fee rate", "earns less than 10% a year"],
];

function When() {
  return (
    <section id="how" className="lo-sec">
      <div className="lo-wrap">
        <Rise className="max-w-3xl">
          <Kicker icon={Wand2}>When</Kicker>
          <h2 className="lo-h2">
            Start with a price. <em>Point it anywhere.</em>
          </h2>
          <p className="lo-p">Two conditions per side, joined with and / or. Each side of your position gets its own plan: one for a fall, one for a rise.</p>
        </Rise>
        <div className="lo-when">
          {WHEN.map(([h, s], k) => (
            <Rise key={h} delay={k * 0.05}>
              <div className="lo-tile">
                <b>{h}</b>
                <span>{s}</span>
              </div>
            </Rise>
          ))}
        </div>
        <div className="mt-4 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
          <Rise className="min-w-0">
            <div className="lo-panel lo-own">
              <p className="lo-eyebrow">Or your own condition</p>
              <pre>
                <span className="k">interface</span> IAlucardCondition {"{\n"}
                {"  "}
                <span className="k">function</span> <span className="f">isMet</span>(address vault, uint256 orderId, bool upper){"\n"}
                {"    "}external view returns (<span className="k">bool</span>);{"\n"}
                {"}"}
              </pre>
              <p>Paste its address. A depeg, volatility, a vote: anything on-chain. It only decides when; it can’t touch your money.</p>
            </div>
          </Rise>
          <div className="grid min-w-0 gap-4">
            <Rise delay={0.08}>
              <div className="lo-panel lo-mini">
                <Timer className="h-5 w-5 shrink-0 text-[var(--glow)]" />
                <div>
                  <b>Only if it lasts</b>
                  <p>Someone hits your price for a moment? It won’t run until the condition has held for as long as you say.</p>
                </div>
              </div>
            </Rise>
            <Rise delay={0.14}>
              <div className="lo-panel lo-mini">
                <Repeat className="h-5 w-5 shrink-0 text-[var(--glow)]" />
                <div>
                  <b>Repeat</b>
                  <p>Once, a few times, or forever: take 25% profit every 5% higher, four times, then stop.</p>
                </div>
              </div>
            </Rise>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- build: a sentence becomes cards

const ASK = "If ETH drops out of my range, park it in USDT/USDC and bring it back when ETH is back in range.";
const CARDS = [
  { k: "When", t: "Leaves my range", s: "ETH leaves my range below" },
  { k: "Then move it", t: "Into USDT / USDC · 0.01%", s: "swapped to USDC, a ±0.2% range there" },
  { k: "Come back when", t: "ETH is back in my range", s: "above 1,703 USDC" },
  { k: "Back into", t: "The same range", s: "1,686 – 1,727 USDC" },
];

function Build() {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, margin: "-120px" });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!seen) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setN(ASK.length + 60);
    const id = setInterval(() => setN((x) => (x > ASK.length + 60 ? x : x + 1)), 28);
    return () => clearInterval(id);
  }, [seen]);
  const typed = ASK.slice(0, n);
  const shown = Math.max(0, Math.min(CARDS.length, Math.floor((n - ASK.length - 6) / 10)));
  return (
    <section className="lo-sec">
      <div className="lo-wrap grid items-center gap-14 lg:grid-cols-[1fr_1.15fr]">
        <Rise className="min-w-0">
          <Kicker icon={Sparkles}>Build it</Kicker>
          <h2 className="lo-h2">
            Say it. <em>The cards fill themselves in.</em>
          </h2>
          <p className="lo-p">
            Pick cards by hand, or type what you want and the assistant fills in the same cards. Every card is checked against what the contract allows, so it
            can only build what the chain accepts. Nothing is signed until you save.
          </p>
          <ul className="lo-ticks">
            <li>
              <Check className="h-4 w-4" /> Only options that fit, and a reason for the rest
            </li>
            <li>
              <Check className="h-4 w-4" /> One click to replay it on real swaps
            </li>
          </ul>
        </Rise>
        <div ref={ref} className="lo-panel lo-app min-w-0">
          <div className="lo-ask">
            <Sparkles className="h-4 w-4 shrink-0 text-[var(--glow)]" />
            <span className="min-w-0 flex-1">
              {typed}
              {n < ASK.length && <span className="lo-caret" />}
            </span>
            <span className={`lo-ask-go ${n >= ASK.length ? "on" : ""}`}>Build</span>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <p className="lo-pill down">If ETH falls</p>
              <div className="lo-stack">
                {CARDS.slice(0, shown).map((c) => (
                  <motion.div key={c.t} className="lo-card" initial={{ opacity: 0, y: -8, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.45, ease: EASE }}>
                    <em>{c.k}</em>
                    <b>{c.t}</b>
                    <i>{c.s}</i>
                  </motion.div>
                ))}
              </div>
            </div>
            <div className="min-w-0">
              <p className="lo-pill up">If ETH rises</p>
              <div className="lo-card ghost">Nothing happens</div>
              {shown >= CARDS.length && (
                <motion.div className="lo-sum" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.6 }}>
                  <p className="lo-sum-h">In plain words</p>
                  When ETH leaves my range (below): swap to USDC and move it into USDT / USDC. It comes back into the same range when ETH is back in it.
                  <span className="lo-sum-ok">
                    <ShieldCheck className="h-3.5 w-3.5" /> the contract accepts this
                  </span>
                </motion.div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the move: one position, two homes

const PATH = (() => {
  const pts: [number, number][] = [];
  for (let k = 0; k <= 120; k++) {
    const x = k / 120;
    let y = 0.45 + 0.03 * Math.sin(x * 40);
    if (x > 0.22) y += Math.min(0.32, (x - 0.22) * 2.2);
    if (x > 0.6) y -= Math.min(0.34, (x - 0.6) * 1.6);
    y += 0.012 * Math.sin(x * 97);
    pts.push([x, y]);
  }
  return pts;
})();

function Move() {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start end", "end start"] });
  const p = useTransform(scrollYProgress, [0.18, 0.72], [0, 1], { clamp: true });
  return (
    <section ref={ref} className="lo-sec">
      <div className="lo-wrap">
        <Rise className="max-w-3xl">
          <Kicker icon={Eye}>See it run</Kicker>
          <h2 className="lo-h2">
            It leaves when your range dies. <em>It comes back when it lives.</em>
          </h2>
          <p className="lo-p">
            With a move, the money goes into another Uniswap pool that shares a token, earns there, and comes back by your own rule. Your position page always
            says what it is doing and what comes next.
          </p>
        </Rise>
        <MoveChart p={p} />
      </div>
    </section>
  );
}

function MoveChart({ p }: { p: MotionValue<number> }) {
  const [v, setV] = useState(0);
  useEffect(() => p.on("change", setV), [p]);
  const W = 1000;
  const H = 360;
  const lo = 0.38;
  const hi = 0.52;
  const k = Math.round(v * 120);
  const d = PATH.slice(0, k + 1)
    .map(([x, y], i) => `${i ? "L" : "M"}${x * W},${y * H}`)
    .join(" ");
  const [hx, hy] = PATH[k];
  const out = hy > hi;
  const phase = v < 0.3 ? "In range: earning fees" : v < 0.78 ? "Out of range → moved into USDT / USDC, earning there" : "ETH is back in range → moved back into the same range";
  return (
    <div className="lo-panel lo-chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" aria-label="ETH leaves the range, the money moves to another pool, and comes back">
        <defs>
          <linearGradient id="mvline" x1="0" x2="1">
            <stop offset="0" stopColor="#ffd3ea" />
            <stop offset="0.5" stopColor="#ef7bb4" />
            <stop offset="1" stopColor="#9277f5" />
          </linearGradient>
        </defs>
        <rect x="0" y={lo * H} width={W} height={(hi - lo) * H} className="lo-band" />
        <text x="12" y={lo * H - 10} className="lo-axis">
          your range
        </text>
        <path d={d} fill="none" stroke="url(#mvline)" strokeWidth="2.5" />
        <circle cx={hx * W} cy={hy * H} r="7" className={out ? "lo-orb away" : "lo-orb"} />
        <g transform={`translate(${W - 190} ${H - 92})`} className={`lo-park ${out ? "on" : ""}`}>
          <rect width="170" height="66" rx="12" />
          <text x="16" y="28" className="lo-park-t">
            USDT / USDC · 0.01%
          </text>
          <text x="16" y="48" className="lo-park-s">
            {out ? "your money is here, earning" : "waiting"}
          </text>
        </g>
      </svg>
      <p className="lo-chart-cap">{phase}</p>
    </div>
  );
}

// ---------------------------------------------------------------- the backtest

function Backtest() {
  return (
    <section id="backtest" className="lo-sec">
      <div className="lo-wrap">
        <Rise className="max-w-3xl">
          <Kicker icon={LineChart}>The backtest</Kicker>
          <h2 className="lo-h2">
            Is your strategy any good? <em>Replay it.</em>
          </h2>
          <p className="lo-p">
            Every strategy can be replayed on every real swap of an Ethereum mainnet pool, before any money moves: one period, or every 30-day window. The engine runs your rules the way the
            contract does (we test that it ends within 0.1% of the contract’s money) and counts fees earned, swap costs, keeper fees and slippage.
          </p>
        </Rise>
        <div className="lo-btnums">
          {[
            ["9 of 22", "monthly windows where a step ran"],
            ["7 of 9", "of those beat the same position without it: every window in the May–June fall"],
            ["2 of 9", "lost, in choppy June"],
          ].map(([n, t], k) => (
            <Rise key={n} delay={k * 0.08}>
              <div className="lo-panel lo-btnum">
                <b className={k === 1 ? "hi" : ""}>{n}</b>
                <span>{t}</span>
              </div>
            </Rise>
          ))}
        </div>
        <Rise delay={0.1}>
          <figure className="lo-shot">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/shots/backtest-windows.jpg" alt="The app's backtest over every 30-day window: a step ran in 9 of 22; when it ran it beat no strategy 7 of 9" loading="lazy" />
            <figcaption>
              The app’s own replay of “move to USDT/USDC while out of range”: $10,000 on mainnet ETH/USDC 0.30%, every 30-day window from 5 Apr to 3 Oct 2026.
              Over all 180 days, which ended in a recovery, it trailed: $10,241 against $10,604 without it and $11,481 holding. It does what you tell it; the
              replay shows when that helps.
            </figcaption>
          </figure>
        </Rise>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- trust

function Trust() {
  const rows = [
    { i: KeyRound, h: "Only you can take the money out", b: "Positions are held by the contract per order; cancel at any time, wherever the money is. After expiry anyone can close it, and it still goes to you." },
    { i: Users, h: "Keepers: anyone, paid what you set", b: "Any address can run a step once its condition is true. It earns your keeper fee (0.1% by default, at most 1%) of what the step moves, nothing else." },
    { i: Eye, h: "Chainlink decides what a price is", b: "A pool’s price counts only near Chainlink’s, and every swap fills within your slippage of it or the step waits. With no fresh price, nothing runs; cancelling always works." },
    { i: ShieldCheck, h: "The admin can’t act on the spot", b: "The token list and the price bands are the only settings, and every change waits two days after it is announced. No upgrades, no pause, no fee switch." },
  ];
  return (
    <section id="trust" className="lo-sec">
      <div className="lo-wrap">
        <Rise className="max-w-3xl">
          <Kicker icon={ShieldCheck}>What you are trusting</Kicker>
          <h2 className="lo-h2">
            Four things, <em>said plainly.</em>
          </h2>
        </Rise>
        <div className="mt-12 grid gap-4 md:grid-cols-2">
          {rows.map((r, k) => (
            <Rise key={r.h} delay={k * 0.08}>
              <div className="lo-panel lo-trust">
                <r.i className="h-5 w-5 text-[var(--glow)]" />
                <h3>{r.h}</h3>
                <p>{r.b}</p>
              </div>
            </Rise>
          ))}
        </div>
        <p className="mt-6 text-[14px] text-[var(--muted)]">
          Not audited yet. On testnets nobody arbitrages the pools, so a small bot keeps them on Chainlink, the job arbitrageurs do on mainnet. Every attack we
          know of, and what stops it, is in the{" "}
          <Link href="/docs#safety" className="lo-link">
            docs
          </Link>
          .
        </p>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- proof

function Count({ to }: { to: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useInView(ref, { once: true });
  const [v, setV] = useState(0);
  useEffect(() => {
    if (!seen) return;
    const t0 = performance.now();
    let raf = 0;
    const f = (t: number) => {
      const x = Math.min(1, (t - t0) / 1400);
      setV(Math.round(to * (1 - Math.pow(1 - x, 3))));
      if (x < 1) raf = requestAnimationFrame(f);
    };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, [seen, to]);
  return <span ref={ref}>{v.toLocaleString("en-US")}</span>;
}

function Proof() {
  const rows: [number, string][] = [
    [48181, "strategy shapes where the editor and the contract agree"],
    [2000, "random orders where the backtest fires at the same swaps as the contract"],
    [2000, "of them end within 0.1% of the contract’s money"],
    [161, "contract tests, attacks and fuzzing included"],
  ];
  return (
    <section className="lo-sec">
      <div className="lo-wrap">
        <Rise>
          <h2 className="lo-h2 max-w-3xl">
            The replay is the contract. <em>We checked.</em>
          </h2>
        </Rise>
        <div className="lo-proof">
          {rows.map(([n, t]) => (
            <div key={t}>
              <div className="lo-num">
                <Count to={n} />
              </div>
              <p>{t}</p>
            </div>
          ))}
        </div>
        <p className="mt-6 text-[14px] leading-relaxed text-[var(--muted)]">
          Live on{" "}
          {DEPLOYMENTS.map((d, k) => (
            <span key={d.id}>
              {k > 0 && "; "}
              {d.label}:{" "}
              {(["conditionalOrders", "rules", "ruleHook"] as const).map((n, i) => (
                <span key={n}>
                  {i > 0 && " · "}
                  <a className="lo-link break-all" href={`${d.explorer}/address/${d.core[n]}`} target="_blank" rel="noreferrer">
                    {n === "conditionalOrders" ? "ConditionalOrders" : n === "rules" ? "Rules" : "RuleHook"} {short(d.core[n])}
                  </a>
                </span>
              ))}
            </span>
          ))}
        </p>
      </div>
    </section>
  );
}

function Close() {
  return (
    <section className="lo-sec lo-close">
      <div className="lo-wrap text-center">
        <Rise>
          <h2 className="lo-h2 mx-auto max-w-3xl">
            Set your strategy. <em>Then put it down.</em>
          </h2>
          <p className="lo-p mx-auto">Free test tokens are one click away in the app.</p>
          <div className="mt-10 flex flex-col justify-center gap-3 sm:flex-row">
            <Link href="/pool/new" className="lo-btn lo-btn-primary">
              Build a strategy <ArrowRight className="h-4 w-4" />
            </Link>
            <Link href="/docs" className="lo-btn lo-btn-ghost">
              Read the docs
            </Link>
          </div>
        </Rise>
        <footer className="mt-28 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--line)] pt-6 text-[14px] text-[var(--muted)]">
          <span className="flex items-center gap-2 text-[var(--ink)]">
            <Mark size={20} /> Alucard
          </span>
          <span>Uniswap v4 · Uniswap Hook Incubator</span>
          <span className="flex gap-5">
            <Link href="/swap" className="hover:text-[var(--ink)]">
              App
            </Link>
            <Link href="/docs" className="hover:text-[var(--ink)]">
              Docs
            </Link>
            <Link href="/slides" className="hover:text-[var(--ink)]">
              Pitch
            </Link>
            <a href="https://github.com/Ronnieraj37/alucard" target="_blank" rel="noreferrer" className="hover:text-[var(--ink)]">
              GitHub
            </a>
          </span>
        </footer>
      </div>
    </section>
  );
}

export default function Landing() {
  return (
    <div className="lo-page">
      <Planet />
      <Nav />
      <Hero />
      <Problem />
      <WhyV4 />
      <When />
      <Build />
      <Move />
      <Backtest />
      <Trust />
      <Proof />
      <Close />
    </div>
  );
}
