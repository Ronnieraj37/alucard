"use client";

// The home page: a planet whose ring is a position, with one plan playing out in it. Then the parts a plan is made of, that
// plan on real swaps, how a run works, and what it costs. The full story (why v4, the trust model) is in the docs.
import { motion, useScroll, useSpring } from "framer-motion";
import { ArrowRight, Pause, Play, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { Mark } from "@/components/Mark";
import { PARTS, P_MAX, P_MIN } from "@/components/cosmos/sim";
import { useSky } from "@/components/cosmos/useSky";
import examples from "@/lib/examples.json";
import { FEE, KEEPER_MARGIN_PCT, MIN_POSITION_USD } from "@/lib/facts";
import { POOLS } from "@/lib/pools";
import { type ReplayRange, historiesFor, rangeTicks } from "@/lib/replay";
import { type Action, type Lane, type Rules, type Trigger, describeBack, describeLane, emptyLane, isValid, newPlan, validate } from "@/lib/rules";
import { pack } from "@/lib/share";
import { pct, study } from "@/lib/study";

const EASE = [0.22, 1, 0.36, 1] as const;
const GITHUB = "https://github.com/Ronnieraj37/alucard";
const rise = (delay: number) => ({ initial: { opacity: 0, y: 22, filter: "blur(8px)" }, animate: { opacity: 1, y: 0, filter: "blur(0px)" }, transition: { duration: 1.1, delay, ease: EASE } });

function Nav() {
  return (
    <header className="lo-nav">
      <div className="lo-nav-in">
        <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="Alucard home">
          <Mark size={26} />
          <span className="text-[15px] font-semibold tracking-tight">Alucard</span>
        </Link>
        <nav className="flex items-center gap-0.5">
          <Link href="/backtest" className="lo-navlink max-[360px]:hidden">
            Backtest
          </Link>
          <Link href="/compare" className="lo-navlink max-[440px]:hidden">
            Compare
          </Link>
          <Link href="/docs" className="lo-navlink max-[520px]:hidden">
            Docs
          </Link>
          <a href={GITHUB} target="_blank" rel="noreferrer" className="lo-navlink max-sm:hidden">
            GitHub
          </a>
          <Link href="/pool/new" className="lo-btn lo-btn-primary lo-btn-sm ml-1">
            Open the app
          </Link>
        </nav>
      </div>
    </header>
  );
}

// ---------------------------------------------------------------- parts: pick one condition and one step

const pool = POOLS.find((p) => p.base.symbol === "ETH" && p.quote.symbol === "USDC") ?? POOLS[0];
const price = historiesFor(pool)[0].last;
const range: ReplayRange = { loPct: -10, hiPct: 10 };
const ticks = rangeTicks(pool, price, range);
const level = Math.round((price * 0.88) / 10) * 10;

const WHEN: [string, Partial<Lane> & { trigger: Trigger }][] = [
  ["ETH drops below a price", { trigger: { kind: "price", price: level } }],
  ["It stays there for 30 minutes", { trigger: { kind: "price", price: level }, holdMinutes: 30 }],
  ["Chainlink agrees", { trigger: { kind: "price", price: level }, trigger2: { kind: "chainlink", price: level }, combine: "and" }],
  ["It leaves my range", { trigger: { kind: "leave", bufferPct: 1 } }],
  ["It falls 5% from its high", { trigger: { kind: "trail", trailPct: 5 } }],
  ["A day has passed", { trigger: { kind: "timer", hours: 24 }, repeat: true }],
  ["The fees reach 0.5%", { trigger: { kind: "fees", feesPct: 0.5 }, repeat: true }],
];
const THEN: [string, Action[]][] = [
  ["Move it to another pool, then back", [{ kind: "move" }]],
  ["Sell all of it", [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }]],
  ["Take out a quarter", [{ kind: "withdraw", pct: 25 }]],
  ["Move the range to the price", [{ kind: "follow", widthPct: 5 }]],
  ["Put the fees back in", [{ kind: "readd" }]],
  ["Send me the fees", [{ kind: "collect" }]],
];
/** The rule two parts make, or null when the contract would not take it. */
function make(when: number, then: number): Rules | null {
  const [w, actions] = [WHEN[when][1], THEN[then][1]];
  const moves = actions[0].kind === "move";
  const once = moves || actions[0].kind === "withdraw"; // money that has left does not leave again
  const down: Lane = { ...w, actions, repeat: !once && (!!w.repeat || actions[0].kind === "follow") };
  const r: Rules = { down, up: emptyLane(), ...(moves ? { plan: newPlan("down", pool) } : {}) };
  return isValid(validate(pool, r, ticks)) ? r : null;
}

function Parts() {
  const [when, setWhen] = useState(1);
  const [then, setThen] = useState(0);
  const fits = useMemo(() => THEN.map((_, i) => !!make(when, i)), [when]);
  const rules = make(when, then);
  const pickWhen = (i: number) => {
    setWhen(i);
    if (!make(i, then)) setThen(Math.max(0, THEN.findIndex((_, k) => make(i, k))));
  };
  const words = rules && [describeLane(pool, "down", rules.down, rules.plan), ...(rules.plan ? describeBack(pool, rules.plan) : [])].filter((x) => !!x).map((x) => x!.replace(/\.$/, "") + ".");
  return (
    <section className="lo-sec" data-pose="side">
      <div className="lo-wrap">
        <h2 className="lo-h2">
          Pick a when. <em>Pick a then.</em>
        </h2>
        <p className="lo-p mt-6">Join two conditions on each side of the price, wait until the price has stayed there, sell in steps, or move the money to another Uniswap pool until the price is back.</p>
        <div className="lo-panel lo-parts">
          <fieldset>
            <legend>When</legend>
            {WHEN.map(([t], i) => (
              <button key={t} type="button" aria-pressed={when === i} onClick={() => pickWhen(i)}>
                {t}
              </button>
            ))}
          </fieldset>
          <fieldset>
            <legend>Then</legend>
            {THEN.map(([t], i) => (
              <button key={t} type="button" aria-pressed={then === i} disabled={!fits[i]} onClick={() => setThen(i)}>
                {t}
              </button>
            ))}
          </fieldset>
          <div className="lo-sentence">
            <p aria-live="polite">{words?.join(" ")}</p>
            {rules && (
              <Link href={`/backtest?p=${pack({ pool, price, range, rules, days: 180 })}`} className="lo-btn lo-btn-ghost lo-btn-sm">
                Replay it <ArrowRight className="h-4 w-4" />
              </Link>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the plan on real swaps (scripts/examples.ts)

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const LINES = [
  ["With the plan", "#f7a8cf"],
  ["No plan", "#9a96bd"],
  ["Just holding", "#ffb46b"],
] as const;
const ENDED: Record<string, string> = { above: "ended above the range", inside: "stayed inside it", returned: "left and came back", below: "ended below the range" };

function Period({ title, r }: { title: string; r: typeof examples.best }) {
  const all = r.lines.flat();
  const [lo, hi] = [Math.min(...all), Math.max(...all)];
  const ends = [r.plan, r.none, r.hold];
  return (
    <figure className="lo-period">
      <figcaption>
        <b>{title}</b>
        <span>
          {day(r.start)} to {day(r.end)}, ETH from {usd(r.from)} to {usd(r.to)}
        </span>
      </figcaption>
      <svg viewBox="0 0 400 130" preserveAspectRatio="none" aria-hidden="true">
        {[2, 1, 0].map((i) => (
          <polyline
            key={i}
            fill="none"
            stroke={LINES[i][1]}
            strokeWidth={i ? 1.5 : 2.5}
            strokeDasharray={i === 2 ? "5 4" : undefined}
            vectorEffect="non-scaling-stroke"
            points={r.lines[i].map((v, k) => `${((k / (r.lines[i].length - 1)) * 400).toFixed(1)},${(125 - ((v - lo) / (hi - lo)) * 120).toFixed(1)}`).join(" ")}
          />
        ))}
      </svg>
      <dl>
        {LINES.map(([n, c], i) => (
          <div key={n}>
            <dt>
              <i style={{ background: c }} /> {n}
            </dt>
            <dd>{usd(ends[i])}</dd>
          </div>
        ))}
      </dl>
    </figure>
  );
}

function Replayed() {
  return (
    <section className="lo-sec" data-pose="far">
      <div className="lo-wrap">
        <div className="lo-two">
          <h2 className="lo-h2">
            It helps on some paths, <em>and costs on others.</em>
          </h2>
          <p className="lo-p">
            A plan like the one above, on {usd(examples.deposit)} of ETH/USDC, replayed on every real swap of {examples.count} periods of 30 days. It acted in {examples.ran} and ended higher than no plan in {examples.better}. Leaving low and coming back higher locks in a loss, and
            a price that goes back and forth can repeat it.
          </p>
        </div>
        <div className="lo-panel lo-replayed">
          <Period title="Where it helped most" r={examples.best} />
          <Period title="Where it cost most" r={examples.worst} />
          <div className="lo-table-wrap">
            <table>
              <caption>On average, when ETH</caption>
              <thead>
                <tr>
                  <th />
                  {LINES.map(([n]) => (
                    <th key={n}>{n}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {examples.paths.map((p) => (
                  <tr key={p.path}>
                    <th scope="row">
                      {ENDED[p.path]} <small>{p.count} periods</small>
                    </th>
                    {[p.plan, p.none, p.hold].map((v, i) => (
                      <td key={i}>{pct(v)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <p className="lo-fine">
          <span className="mr-2 inline-flex items-center rounded-full bg-[var(--amber-lt)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--amber)]">Approximated</span>
          April to October 2026, one pool. The periods overlap: about {examples.independent} are independent. Fees earned in the other pool are not counted. The past does not tell you what comes next.
        </p>
        <div className="flex flex-wrap gap-x-8">
          <Link href="/backtest" className="lo-more">
            Replay it on your own position <ArrowRight className="h-4 w-4" />
          </Link>
          <Link href="/compare" className="lo-more">
            Next to Revert, Krystal and Aperture <ArrowRight className="h-4 w-4" />
          </Link>
          <Link href="/docs#study" className="lo-more">
            {study.picked} real positions, with our rules on them
          </Link>
        </div>
      </div>
    </section>
  );
}

const RUN = [
  { t: "The price gets there", d: "A pool's price counts only while it is near Chainlink's. A small push inside that band can still trip a price rule early, so a plan can ask for time, or for Chainlink's own price." },
  { t: "The plan is due", d: "Our bot looks at every plan every few seconds. It has no special rights." },
  { t: "Anyone runs it", d: `Whoever does is paid the gas and ${KEEPER_MARGIN_PCT}% on top. Trailing stops and waits also need someone to note the price in between. Nobody is paid for that: today our bot does it.` },
  { t: "The contract does what you signed", d: "It checks everything again first. Tokens go to your wallet or into your next position, never to us." },
];

function Run() {
  const ref = useRef<HTMLOListElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start 0.75", "end 0.5"] });
  const fill = useSpring(scrollYProgress, { stiffness: 120, damping: 28 });
  return (
    <section className="lo-sec" data-pose="near">
      <div className="lo-wrap">
        <h2 className="lo-h2">
          The price moves. <em>Your position answers.</em>
        </h2>
        <ol className="lo-run" ref={ref}>
          <motion.i style={{ scaleY: fill }} aria-hidden="true" />
          {RUN.map((r) => (
            <motion.li key={r.t} initial={{ opacity: 0.25 }} whileInView={{ opacity: 1 }} viewport={{ margin: "0px 0px -42% 0px" }} transition={{ duration: 0.5 }}>
              <h3>{r.t}</h3>
              <p>{r.d}</p>
            </motion.li>
          ))}
        </ol>
        <p className="lo-p mt-12">
          The position stays your own Uniswap NFT, in your own wallet. You approve Alucard for that one position. Only a plan that re-ranges asks for all your Uniswap v4 positions, because each new range is a new position. You can cancel either approval at any time.
        </p>
      </div>
    </section>
  );
}

const COSTS = [
  { n: "0", u: "", t: "Open it, keep it, take it off", d: "The position stays your own Uniswap NFT, in your own wallet." },
  { n: "0.05", u: "%", t: "It re-ranges or changes pool", d: "Of what moves, each way." },
  { n: "0.15", u: "%", t: "It gets you out", d: "To your wallet, or into plain tokens. Of what is taken out." },
  { n: "2", u: "%", t: "Only fees move", d: "Of those fees, and nothing of the position." },
];

function Costs() {
  return (
    <section className="lo-sec" data-pose="side">
      <div className="lo-wrap">
        <h2 className="lo-h2">
          Nothing happens, <em>nothing to pay.</em>
        </h2>
        <p className="lo-p mt-6">
          We take a fee only when a plan runs, and never more than ${FEE.capUsd} for one run. The gas of that run comes on top, up to the limit you sign. The contract fixes all of it, so nobody can raise it later.
        </p>
        <dl className="lo-costs lo-panel">
          {COSTS.map((c) => (
            <div key={c.t}>
              <dd>
                {c.n}
                <small>{c.u}</small>
              </dd>
              <dt>{c.t}</dt>
              <p>{c.d}</p>
            </div>
          ))}
        </dl>
        <p className="lo-fine">
          For positions worth ${MIN_POSITION_USD} or more, in pools of tokens with a Chainlink price. <Link href="/docs#existing">Is mine supported?</Link>
        </p>
      </div>
    </section>
  );
}

const ASK = "If ETH drops below 2,300 for an hour, move everything into USDC/USDT, and come back when it is in my range again";
function Words() {
  const router = useRouter();
  const [text, setText] = useState("");
  return (
    <form
      className="lo-words lo-panel"
      onSubmit={(e) => {
        e.preventDefault();
        router.push(`/backtest?ask=${encodeURIComponent(text.trim() || ASK)}`);
      }}
    >
      <textarea rows={2} aria-label="Your plan, in words" placeholder={ASK} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
      <button className="lo-btn lo-btn-primary lo-btn-sm">
        Make it a plan <ArrowRight className="h-4 w-4" />
      </button>
    </form>
  );
}

function Footer() {
  return (
    <footer className="lo-end" data-pose="horizon">
      <h2 className="lo-h2">
        Set it in <em>orbit.</em>
      </h2>
      <p className="lo-p">Say what you want in your own words, and see it as steps. It runs on a testnet, with free test tokens, and has not been audited yet.</p>
      <Words />
      <div className="lo-wrap lo-foot">
        <span className="flex items-center gap-2 text-[var(--ink)]">
          <Mark size={20} /> Alucard
        </span>
        <nav className="flex flex-wrap gap-x-5 gap-y-2" aria-label="Footer">
          <Link href="/backtest">Backtest</Link>
          <Link href="/compare">Compare</Link>
          <Link href="/docs">Docs</Link>
          <Link href="/keeper">Run rules for others</Link>
          <a href={GITHUB} target="_blank" rel="noreferrer">
            GitHub
          </a>
        </nav>
      </div>
    </footer>
  );
}

export default function Landing() {
  const [page, canvas, stage] = [useRef<HTMLDivElement>(null), useRef<HTMLCanvasElement>(null), useRef<HTMLElement>(null)];
  const sky = useSky(canvas, page, stage);
  const { label } = sky;
  return (
    <div className="lo-page" ref={page}>
      <canvas ref={canvas} className="lo-sky" aria-hidden="true" />
      <Nav />
      <section className="lo-hero" ref={stage} data-pose="hero">
        <div className="lo-marks" aria-hidden="true">
          <span ref={label("lo")} className="range">
            <b ref={label("loT")} />
          </span>
          <span ref={label("hi")} className="range">
            <b ref={label("hiT")} />
          </span>
          <span ref={label("line")} className="rule">
            <b ref={label("lineT")} />
          </span>
          <span ref={label("line2")} className="rule">
            <b ref={label("line2T")} />
          </span>
          <span ref={label("wallet")} className="mid">
            <b ref={label("walletT")} />
          </span>
          <span ref={label("price")} className="price">
            <b>
              ETH <i ref={label("priceT")} />
            </b>
          </span>
        </div>
        <div className="lo-wrap lo-hero-copy">
          <motion.p className="lo-eyebrow" {...rise(0)}>
            Testnet · not audited yet
          </motion.p>
          <motion.h1 className="lo-h1" {...rise(0.1)}>
            Give your
            <br />
            liquidity <em>a plan.</em>
          </motion.h1>
          <motion.p className="lo-lead" {...rise(0.3)}>
            Decide where your money goes when the price leaves, and what brings it back. Set your own prices, join conditions, move between pools and return.
          </motion.p>
          <motion.div className="mt-8 flex flex-wrap gap-3" {...rise(0.45)}>
            <Link href="/pool/new" className="lo-btn lo-btn-primary">
              Build a plan <ArrowRight className="h-4 w-4" />
            </Link>
            <Link href="/backtest" className="lo-btn lo-btn-ghost">
              See one replayed
            </Link>
          </motion.div>
        </div>

        <motion.div className="lo-wrap" {...rise(0.7)}>
          <div className="lo-dock lo-panel">
            <ol className="lo-plan" aria-label="A plan">
              {PARTS.map((r) => (
                <li key={r.id}>
                  <button type="button" data-on={sky.part === r.id} aria-pressed={sky.part === r.id} title="Play this part" onClick={() => sky.play(r.id)}>
                    <b>{r.name}</b>
                    <span>{r.what}</span>
                  </button>
                </li>
              ))}
            </ol>
            <div className="lo-say">
              <p aria-live={sky.playing ? "off" : "polite"}>{sky.text}</p>
              <label>
                <span>Move the price</span>
                <input
                  ref={label("slider")}
                  type="range"
                  min={P_MIN + 10}
                  max={P_MAX - 10}
                  step={10}
                  defaultValue={2400}
                  onChange={(e) => sky.hold(Number(e.target.value))}
                  onPointerUp={sky.release}
                  onBlur={sky.release}
                />
              </label>
              <span className="lo-key">
                <i className="usdc" /> USDC <i className="eth" /> ETH <small>A simulation with made-up prices</small>
              </span>
              <span className="ml-auto flex">
                {sky.ran && (
                  <button type="button" onClick={() => sky.play()} aria-label="Start again">
                    <RotateCcw className="h-4 w-4" />
                  </button>
                )}
                {!sky.still && (
                  <button type="button" onClick={sky.toggle} aria-label={sky.playing ? "Pause the animation" : "Play the animation"}>
                    {sky.playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  </button>
                )}
              </span>
            </div>
          </div>
        </motion.div>
      </section>
      <Parts />
      <Replayed />
      <Run />
      <Costs />
      <Footer />
    </div>
  );
}
