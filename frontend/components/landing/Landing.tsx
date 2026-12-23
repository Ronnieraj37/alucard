"use client";

// The home page: the wallet check over a still planet; then a plan playing out in the planet's ring, how the check works,
// and what it costs. The full story (why v4, the trust model, how a run works) is in the docs.
import { motion } from "framer-motion";
import { ArrowRight, Pause, Play, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Mark } from "@/components/Mark";
import Waitlist from "@/components/Waitlist";
import { looksLikeWallet, useConnected, walletPath } from "@/components/WalletCheck";
import { PARTS, P_MAX, P_MIN } from "@/components/cosmos/sim";
import { useSky } from "@/components/cosmos/useSky";
import { CONTACT_X, FEE, MIN_POSITION_USD } from "@/lib/facts";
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
          <Link href="/wallet" className="lo-navlink">
            Check
          </Link>
          <Link href="/docs" className="lo-navlink">
            Docs
          </Link>
          <a href={GITHUB} target="_blank" rel="noreferrer" className="lo-navlink max-[380px]:hidden">
            GitHub
          </a>
        </nav>
      </div>
    </header>
  );
}

const STEPS = [
  { t: "Every position it held", d: "Uniswap v3 and v4, open and closed, on Ethereum, Base and Arbitrum. Read from the chain: nothing to connect or sign." },
  { t: "Its own pool, its own dates", d: "Replayed on the pool's real prices and fees. If our replay misses the fees it really earned by more than 20%, we show nothing." },
  { t: "Each plan, the same money", d: "Stops, trailing stops, taking profit, moving the range. Gas, swaps and our fees are counted." },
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
            Most LPs pick a range and wait. When the price leaves, the fees stop. A plan says what happens then. The check shows which plan would have done most for each of your positions.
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
      <p className="lo-p">Plans run on a testnet for now, with free test tokens, and have not been audited yet. Leave your email to hear when there is something new to try.</p>
      <div className="lo-wrap">
        <Waitlist home />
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
  const [page, canvas, stage, demo] = [useRef<HTMLDivElement>(null), useRef<HTMLCanvasElement>(null), useRef<HTMLElement>(null), useRef<HTMLElement>(null)];
  const sky = useSky(canvas, page, stage, demo);
  const { label } = sky;
  return (
    <div className="lo-page" ref={page}>
      <canvas ref={canvas} className="lo-sky" aria-hidden="true" />
      <Nav />
      <section className="lo-hero" ref={stage} data-pose="hero">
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
            Paste a wallet. We replay each of its Uniswap positions on its pool&apos;s real history, with and without a plan.
          </motion.p>
          <motion.div {...rise(0.45)}>
            <WalletForm />
          </motion.div>
        </div>
      </section>

      {/* the plan plays only while this screen is in view */}
      <section className="lo-demo" ref={demo} data-pose="demo">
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
        <div className="lo-wrap lo-demo-copy">
          <h2 className="lo-h2">
            Then give the next one <em>a plan.</em>
          </h2>
          <p className="lo-p mt-5">
            Rules on your own Uniswap position, run by a bot when the price gets there. <Link href="/pool/new">Open a position with a plan</Link>.
          </p>
        </div>
        <div className="lo-wrap">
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
        </div>
      </section>
      <Check />
      <Costs />
      <Footer />
    </div>
  );
}
