"use client";

// Home: check a wallet, see a plan at work, what it costs, leave an email. Everything else is in the docs.
import { ArrowRight, Loader2, Pause, Play } from "lucide-react";
import Link from "next/link";
import { SUPPORTED } from "@/lib/chain";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Mark } from "@/components/Mark";
import Waitlist from "@/components/Waitlist";
import { looksLikeWallet, useConnected, walletPath } from "@/components/WalletCheck";
import { PARTS } from "@/components/cosmos/sim";
import { useSky } from "@/components/cosmos/useSky";
import { CONTACT_X, FEE } from "@/lib/facts";

const GITHUB = "https://github.com/Ronnieraj37/alucard";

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
          <Link href="/pool" className="lo-navlink">
            Pool
          </Link>
          {SUPPORTED.includes(97) && (
            <Link href="/borrow" className="lo-navlink">
              Borrow
            </Link>
          )}
          <Link href="/docs" className="lo-navlink">
            Docs
          </Link>
        </nav>
      </div>
    </header>
  );
}

function WalletForm() {
  const router = useRouter();
  const mine = useConnected();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [opening, start] = useTransition(); // until the report's page is there
  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!looksLikeWallet(t)) return setError("Paste a wallet address (0x…), an ENS name or a Uniswap position link.");
    start(() => router.push(walletPath(t)));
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
        placeholder="Wallet address or ENS name"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={!!error}
        aria-describedby="wallet-note"
      />
      <button type="submit" className="lo-btn lo-btn-primary" disabled={opening}>
        Check wallet {opening ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Opening" /> : <ArrowRight className="h-4 w-4" />}
      </button>
      <p id="wallet-note" className={error ? "bad" : undefined}>
        {error ?? "Nothing to connect or sign."}
        {mine && !error && (
          <>
            {" "}
            <button type="button" className="underline underline-offset-4" disabled={opening} onClick={() => start(() => router.push(`/wallet/${mine}`))}>
              Check my connected wallet
            </button>
          </>
        )}
      </p>
    </form>
  );
}

const COSTS = [
  { n: "0", u: "", t: "to add and keep a plan" },
  { n: "0.05", u: "%", t: "when it moves your range or pool" },
  { n: "0.15", u: "%", t: "when it takes you out" },
  { n: "2", u: "%", t: "of the fees it puts back" },
];

export default function Landing() {
  const [canvas, horizon, pin, demo] = [useRef<HTMLCanvasElement>(null), useRef<HTMLCanvasElement>(null), useRef<HTMLDivElement>(null), useRef<HTMLElement>(null)];
  const sky = useSky(canvas, horizon, pin, demo);
  const { label } = sky;
  return (
    <div className="lo-page">
      <Nav />
      <div className="lo-stage">
        <div className="lo-pin" ref={pin} data-act={sky.act}>
          <canvas ref={canvas} className="lo-sky" aria-hidden="true" />
          <section className="lo-hero" inert={sky.act === "plan"}>
            <div className="lo-wrap lo-hero-copy">
              <h1 className="lo-h1">
                What did your
                <br />
                liquidity <em>leave behind?</em>
              </h1>
              <p className="lo-lead">See how your Uniswap positions did, and how a plan would have changed it.</p>
              <WalletForm />
            </div>
          </section>

          <section className="lo-demo" ref={demo} inert={sky.act === "hero"}>
            <div className="lo-marks" aria-hidden="true">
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
                Give the next one <em>a plan.</em>
              </h2>
            </div>
            <div className="lo-wrap lo-dock-wrap">
              <p className="lo-say" aria-live={sky.playing ? "off" : "polite"}>
                {sky.text}
              </p>
              <div className="lo-plan" role="group" aria-label="A plan, in four parts">
                {PARTS.map((r) => (
                  <button key={r.id} type="button" data-on={sky.part === r.id} aria-pressed={sky.part === r.id} onClick={() => sky.play(r.id)}>
                    {r.name}
                  </button>
                ))}
                {!sky.still && (
                  <button type="button" className="icon" onClick={sky.toggle} aria-label={sky.playing ? "Pause the animation" : "Play the animation"}>
                    {sky.playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  </button>
                )}
              </div>
              <p className="lo-note">
                A simulation. <Link href="/pool/new">Try it on testnet</Link>
              </p>
            </div>
          </section>
        </div>
      </div>

      <section className="lo-sec lo-wrap">
        <h2 className="lo-h2">
          Nothing happens, <em>nothing to pay.</em>
        </h2>
        <dl className="lo-costs">
          {COSTS.map((c) => (
            <div key={c.t}>
              <dd>
                {c.n}
                <small>{c.u}</small>
              </dd>
              <dt>{c.t}</dt>
            </div>
          ))}
        </dl>
        <p className="lo-note">
          Never more than ${FEE.capUsd} a run, plus its gas. <Link href="/docs#costs">How fees work</Link>
        </p>
      </section>

      <footer className="lo-end">
        <canvas ref={horizon} className="lo-sky-end" aria-hidden="true" />
        <div className="lo-end-copy">
          <h2 className="lo-h2">
            Set it in <em>orbit.</em>
          </h2>
          <p className="lo-p">On testnet today. Get an email when there is something new.</p>
          <Waitlist home />
        </div>
        <div className="lo-wrap lo-foot">
          <nav aria-label="Footer">
            <Link href="/keeper">Keeper</Link>
            <a href={GITHUB} target="_blank" rel="noreferrer">
              GitHub
            </a>
            <a href={CONTACT_X} target="_blank" rel="noreferrer">
              X
            </a>
          </nav>
          <p>Not affiliated with Uniswap Labs. Uniswap is their trademark.</p>
        </div>
      </footer>
    </div>
  );
}
