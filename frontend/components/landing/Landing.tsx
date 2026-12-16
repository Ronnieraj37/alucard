"use client";

// The home page: a planet whose ring is a position you can play with, what a run is, what 508 real positions would have
// got, and what it costs. The full story (why v4, the trust model, the numbers) is in the docs.
import { motion, useScroll, useSpring } from "framer-motion";
import { ArrowRight, Pause, Play, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRef } from "react";
import Endings from "@/components/Endings";
import { Mark } from "@/components/Mark";
import { P_MAX, P_MIN, RULES } from "@/components/cosmos/sim";
import { useSky } from "@/components/cosmos/useSky";
import { pct, stat, study } from "@/lib/study";
import { FEE, KEEPER_MARGIN_PCT, MIN_POSITION_USD } from "@/lib/facts";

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
          <Link href="/study" className="lo-navlink max-sm:hidden">
            Study
          </Link>
          <Link href="/docs" className="lo-navlink max-[380px]:hidden">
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

const RUN = [
  { t: "The price gets there", d: "Chainlink has to agree, so nobody can trip your rule by pushing the pool around for a moment." },
  { t: "The rule is due", d: "Our bot looks at every rule every few seconds. It has no special rights." },
  { t: "Anyone runs it", d: `Whoever does is paid the gas and ${KEEPER_MARGIN_PCT}% on top, so it does not depend on us being awake.` },
  { t: "You get the tokens", d: "The contract checks everything again, does what you signed, and sends the result to your wallet." },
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
      </div>
    </section>
  );
}

function Real() {
  const [a, t] = [stat("alone"), stat("trailingStop")];
  return (
    <section className="lo-sec" data-pose="far">
      <div className="lo-wrap">
        <div className="lo-two">
          <h2 className="lo-h2">
            Smaller losses. <em>Smaller wins.</em>
          </h2>
          <p className="lo-p">
            {study.picked} real Uniswap positions, replayed trade by trade with our rules on them. A trailing stop turned a bad ending from {pct(a.p[0])} into {pct(t.p[0])}, and a good one from{" "}
            {pct(a.p[4])} into {pct(t.p[4])}. No rule was better for most of them.
          </p>
        </div>
        <div className="lo-panel mt-10 p-5 sm:p-8">
          <Endings auto />
        </div>
        <Link href="/study" className="lo-more">
          See every position and how we did it <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
    </section>
  );
}

const COSTS = [
  { n: "0", u: "", t: "Open it, keep it, take it off", d: "The position stays your own Uniswap NFT, in your own wallet." },
  { n: "0.05", u: "%", t: "It re-ranges or changes pool", d: "Of what moves." },
  { n: "0.15", u: "%", t: "It gets you out", d: "Stop loss, trailing stop, take profit. Of what is taken out." },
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
          We take a fee only when a rule runs, and never more than ${FEE.capUsd} for one run. The gas of that run comes on top, up to the limit you sign. The contract fixes all of it, so nobody can raise it later.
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
      <p className="lo-p">Try it with free test tokens. It runs on a testnet and has not been audited yet.</p>
      <Link href="/pool/new" className="lo-btn lo-btn-primary mt-8">
        Open the app <ArrowRight className="h-4 w-4" />
      </Link>
      <div className="lo-wrap lo-foot">
        <span className="flex items-center gap-2 text-[var(--ink)]">
          <Mark size={20} /> Alucard
        </span>
        <nav className="flex flex-wrap gap-x-5 gap-y-2" aria-label="Footer">
          <Link href="/study">Study</Link>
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
          <span ref={label("lo")}>
            <b ref={label("loT")} />
          </span>
          <span ref={label("hi")}>
            <b ref={label("hiT")} />
          </span>
          <span ref={label("line")} className="rule">
            <b ref={label("lineT")} />
          </span>
          <span ref={label("wallet")} className="mid">
            <b>in the wallet, in USDC</b>
          </span>
          <span ref={label("price")} className="price">
            <b>
              ETH <i ref={label("priceT")} />
            </b>
          </span>
        </div>
        <div className="lo-wrap lo-hero-copy">
          <motion.p className="lo-eyebrow" {...rise(0)}>
            Uniswap v4 · live on testnet
          </motion.p>
          <motion.h1 className="lo-h1" {...rise(0.1)}>
            Your liquidity,
            <br />
            <em>with your rules.</em>
          </motion.h1>
          <motion.p className="lo-lead" {...rise(0.3)}>
            Decide what your Uniswap position does when the price moves. Then let it run on its own.
          </motion.p>
          <motion.div className="mt-8 flex flex-wrap gap-3" {...rise(0.45)}>
            <Link href="/pool/new" className="lo-btn lo-btn-primary">
              Open the app <ArrowRight className="h-4 w-4" />
            </Link>
            <Link href="/docs" className="lo-btn lo-btn-ghost">
              Read the docs
            </Link>
          </motion.div>
        </div>

        <motion.div className="lo-wrap" {...rise(0.7)}>
          <div className="lo-dock lo-panel">
            <div className="lo-rules" role="radiogroup" aria-label="Rule to try">
              {RULES.map((r) => (
                <button key={r.id} type="button" role="radio" aria-checked={sky.rule === r.id} onClick={() => sky.choose(r.id)}>
                  <b>{r.name}</b>
                  <span>{r.what}</span>
                </button>
              ))}
            </div>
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
                  <button type="button" onClick={sky.again} aria-label="Start this rule again">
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
      <Run />
      <Real />
      <Costs />
      <Footer />
    </div>
  );
}
