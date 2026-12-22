"use client";

// The home page: a planet whose ring is a position, with one plan playing out in it. Then the parts a plan is made of, that
// plan on real swaps, how a run works, and what it costs. The full story (why v4, the trust model) is in the docs.
import { motion, useScroll, useSpring } from "framer-motion";
import { ArrowRight, Pause, Play, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { Mark } from "@/components/Mark";
import { looksLikeWallet, useConnected, walletPath } from "@/components/WalletCheck";
import { PARTS, P_MAX, P_MIN } from "@/components/cosmos/sim";
import { useSky } from "@/components/cosmos/useSky";
import { CONTACT_X, FEE, KEEPER_MARGIN_PCT, MIN_POSITION_USD } from "@/lib/facts";
import { POOLS } from "@/lib/pools";
import { type ReplayRange, historiesFor, rangeTicks } from "@/lib/replay";
import { type Action, type Lane, type Rules, type Trigger, describeBack, describeLane, emptyLane, isValid, newPlan, validate } from "@/lib/rules";
import { pack } from "@/lib/share";
import { study } from "@/lib/study";

const month = (sec: number) => new Date(sec * 1000).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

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
          <Link href="/pool" className="lo-navlink max-[360px]:hidden">
            Pool
          </Link>
          <Link href="/docs" className="lo-navlink max-[440px]:hidden">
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
              <Link href={`/pool/new?p=${pack({ pool, price, range, rules })}`} className="lo-btn lo-btn-ghost lo-btn-sm">
                Use this plan <ArrowRight className="h-4 w-4" />
              </Link>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- what checking a wallet does

const STEPS = [
  { t: "Every position it held", d: "Uniswap v3 and v4, open and closed, on Ethereum, Base and Arbitrum. Read from the chain: no wallet connection, nothing to sign." },
  { t: "Its own pool, its own dates", d: "We read the pool at hundreds to thousands of moments of the position's life: the price, and the fees inside its range. Without a plan, our replay must come within 20% of the fees it really earned, or we say so and show nothing. If it was sent to another wallet, we stop there." },
  { t: "The plan that did best", d: "The same money, the same range, the same days, with each of our ready-made plans: stops, trailing stops, taking profit in steps, moving the range. Gas, swaps and our fees are paid." },
];

function Check() {
  return (
    <section className="lo-sec" data-pose="far">
      <div className="lo-wrap">
        <div className="lo-two">
          <h2 className="lo-h2">
            A position&apos;s range is one choice. <em>A plan is the rest.</em>
          </h2>
          <p className="lo-p">
            Most LPs pick a range and wait. The price leaves, the fees stop, and the position sits there. A plan says what happens then: sell, take profit, follow the price, come back. The check shows, position by position, which plan
            would have made the most of yours.
          </p>
        </div>
        <ol className="lo-panel lo-steps">
          {STEPS.map((x, i) => (
            <li key={x.t}>
              <b>
                <i>{i + 1}</i>
                {x.t}
              </b>
              <span>{x.d}</span>
            </li>
          ))}
        </ol>
        <p className="lo-fine">The best plan is picked after the fact, on the real prices. It shows what a plan can do, not what one will do next.</p>
        <div className="flex flex-wrap gap-x-8">
          <Link href="/pool/new" className="lo-more">
            Open a position with a plan <ArrowRight className="h-4 w-4" />
          </Link>
          <Link href="/docs#study" className="lo-more">
            {study.picked} real positions ({month(study.from_)} to {month(study.to)}), with our rules on them
          </Link>
        </div>
      </div>
    </section>
  );
}

function WalletForm() {
  const router = useRouter();
  const mine = useConnected();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!looksLikeWallet(t)) return setError("Paste a wallet address (0x…), an ENS name or a Uniswap position link.");
    router.push(walletPath(t));
  };
  return (
    <form action="/wallet" className="lo-check" onSubmit={go} noValidate>
      <label htmlFor="wallet" className="sr-only">
        Wallet, ENS name or Uniswap position link
      </label>
      <input
        id="wallet"
        name="w"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        placeholder="Wallet, ENS name or Uniswap position link"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={!!error}
        aria-describedby="wallet-note"
      />
      <button type="submit" className="lo-btn lo-btn-primary">
        Check wallet <ArrowRight className="h-4 w-4" />
      </button>
      <p id="wallet-note" className={error ? "bad" : undefined}>
        {error ?? "Read-only. Nothing to connect, nothing to sign."}
        {mine && !error && (
          <>
            {" "}
            <button type="button" className="underline underline-offset-4" onClick={() => router.push(`/wallet/${mine}`)}>
              Check my connected wallet
            </button>
          </>
        )}
      </p>
    </form>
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

function Footer() {
  return (
    <footer className="lo-end" data-pose="horizon">
      <h2 className="lo-h2">
        Set it in <em>orbit.</em>
      </h2>
      <p className="lo-p">See what a plan would have done for your positions, then give your next one a plan. Plans run on a testnet for now, with free test tokens, and have not been audited yet.</p>
      <div className="lo-wrap">
        <WalletForm />
      </div>
      <div className="lo-wrap lo-foot">
        <span className="flex items-center gap-2 text-[var(--ink)]">
          <Mark size={20} /> Alucard
        </span>
        <nav className="flex flex-wrap gap-x-5 gap-y-2" aria-label="Footer">
          <Link href="/pool">Pool</Link>
          <Link href="/docs">Docs</Link>
          <Link href="/keeper">Run rules for others</Link>
          <a href={GITHUB} target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a href={CONTACT_X} target="_blank" rel="noreferrer">
            Contact us on X
          </a>
        </nav>
      </div>
      <p className="lo-wrap mt-6 text-[12px] text-[var(--muted2)]">Uniswap is a trademark of Uniswap Labs. Alucard is independent and not affiliated with or endorsed by Uniswap Labs.</p>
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
            For Uniswap LPs · Ethereum, Base, Arbitrum
          </motion.p>
          <motion.h1 className="lo-h1" {...rise(0.1)}>
            What did your
            <br />
            liquidity <em>leave behind?</em>
          </motion.h1>
          <motion.p className="lo-lead" {...rise(0.3)}>
            Paste a wallet. We replay each of its Uniswap positions, open or closed, on its own pool&apos;s real history, and show what the best plan would have made.
          </motion.p>
          <motion.div {...rise(0.45)}>
            <WalletForm />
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
      <Check />
      <Run />
      <Costs />
      <Footer />
    </div>
  );
}
