"use client";

// The home page. Short on purpose: what Alucard is, how it works, and where to go next.
// The full story (the problem, why v4, the backtest numbers, the trust model) lives in Docs and the pitch slides.
import { motion, useScroll, useTransform, type MotionStyle } from "framer-motion";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Mark } from "@/components/Mark";

const EASE = [0.22, 1, 0.36, 1] as const;

function Nav() {
  return (
    <header className="lo-nav">
      <div className="lo-nav-in">
        <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="Alucard home">
          <Mark size={26} />
          <span className="text-[15px] font-semibold tracking-tight">Alucard</span>
        </Link>
        <nav className="flex items-center gap-0.5">
          <Link href="/docs" className="lo-navlink max-[380px]:hidden">
            Docs
          </Link>
          <a href="https://github.com/Ronnieraj37/alucard" target="_blank" rel="noreferrer" className="lo-navlink max-sm:hidden">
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

/** The planet lives in a fixed box as wide as the page content, which clips it, so it can never leave the screen. As
 *  you scroll it slides from beside the headline to the bottom edge, and its body fades until only the rings show. */
function Planet() {
  const { scrollYProgress } = useScroll();
  const p = useTransform(scrollYProgress, [0, 0.85], [0, 1], { clamp: true });
  const body = useTransform(p, [0.2, 0.9], [1, 0]);
  return (
    <div className="lo-sky" aria-hidden="true">
      <motion.div className="lo-planet" style={{ "--p": p } as unknown as MotionStyle}>
        <motion.div className="lo-glow" style={{ opacity: body }} />
        {[0, 1, 2].map((k) => (
          <div key={k} className={`lo-ring r${k}`}>
            <div className="lo-ring-spin">
              <i />
            </div>
          </div>
        ))}
        <motion.div className="lo-body" style={{ opacity: body }} />
      </motion.div>
    </div>
  );
}

function Hero() {
  return (
    <section className="lo-hero">
      <div className="lo-wrap lo-hero-grid">
        <div className="lo-hero-copy">
          <motion.p className="lo-eyebrow" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 1, ease: EASE }}>
            Uniswap v4 · live on testnet
          </motion.p>
          <motion.h1 className="lo-h1" initial={{ opacity: 0, y: 24, filter: "blur(8px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }} transition={{ duration: 1.1, delay: 0.1, ease: EASE }}>
            Your liquidity,
            <br />
            <em>with your rules.</em>
          </motion.h1>
          <motion.p className="lo-lead" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 1, delay: 0.3, ease: EASE }}>
            Decide what your Uniswap position should do when the price moves. Test it on real past trades, then let it run on its own.
          </motion.p>
          <motion.div className="mt-9 flex flex-col gap-3 sm:flex-row" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.9, delay: 0.5 }}>
            <Link href="/pool/new" className="lo-btn lo-btn-primary">
              Open the app <ArrowRight className="h-4 w-4" />
            </Link>
            <Link href="/docs" className="lo-btn lo-btn-ghost">
              Read the docs
            </Link>
          </motion.div>
        </div>
      </div>
    </section>
  );
}

/** A falling price, drawn: at each level, the position does what its owner decided. */
function PricePicture() {
  return (
    <div className="lo-panel lo-swap" role="img" aria-label="The price falls through two levels. At the first, the edge of the range, the money moves into a stablecoin pool. At the second, a stop, everything is sold for USDC.">
      <svg className="lo-swap-line" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 10 C 22 8, 34 34, 50 44 S 78 80, 100 90" />
      </svg>
      <span className="lo-swap-tag">ETH falls</span>
      <div className="lo-level l1">
        <span>
          <b>Out of my range</b>
          <i>wait in USDT/USDC</i>
        </span>
      </div>
      <div className="lo-level l2">
        <span>
          <b>My stop</b>
          <i>sell for USDC</i>
        </span>
      </div>
    </div>
  );
}

const WHO = [
  {
    who: "You keep the position",
    what: "It is an ordinary Uniswap NFT in your own wallet. Add a strategy to one you already have, or open a new one with either token. Take the strategy off whenever you like.",
    paid: "Nothing to deposit with us",
  },
  {
    who: "Anyone can run it",
    what: "Our keeper checks every strategy every few seconds. It has no special rights: anyone can run a step that is due, and the contract checks it again against Chainlink.",
    paid: "Costs its gas and 0.05% of what it moves, $20 at most",
  },
];

function HowItWorks() {
  return (
    <section className="lo-about">
      <div className="lo-wrap">
        <div className="lo-how">
          <div>
            <p className="lo-eyebrow">How it works</p>
            <h2 className="lo-h2">
              The price moves. <em>Your position answers.</em>
            </h2>
            <p className="lo-about-p">
              Stop a loss, take profit in steps, follow the price, reinvest your fees, or move into another pool and come back. You decide once; it happens on-chain
              when the time comes.
            </p>
          </div>
          <PricePicture />
        </div>
        <div className="lo-who">
          {WHO.map((w) => (
            <div key={w.who}>
              <h3>{w.who}</h3>
              <p>{w.what}</p>
              <span>{w.paid}</span>
            </div>
          ))}
        </div>
        <p className="lo-fine">
          For positions worth $10 or more in pools of tokens with a Chainlink price. <Link href="/docs#existing">Is mine supported?</Link> We also replayed 508 real LP
          positions with five of these rules: <Link href="/study">see what changed, for better and worse</Link>.
        </p>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="lo-wrap lo-foot">
      <span className="flex items-center gap-2 text-[var(--ink)]">
        <Mark size={20} /> Alucard
      </span>
      <span>Testnet only, with free test tokens. Not audited yet</span>
      <span className="flex gap-5">
        <Link href="/study" className="hover:text-[var(--ink)]">
          Study
        </Link>
        <Link href="/docs" className="hover:text-[var(--ink)]">
          Docs
        </Link>
        <a href="https://github.com/Ronnieraj37/alucard" target="_blank" rel="noreferrer" className="hover:text-[var(--ink)]">
          GitHub
        </a>
      </span>
    </footer>
  );
}

export default function Landing() {
  return (
    <div className="lo-page">
      <Planet />
      <Nav />
      <Hero />
      <HowItWorks />
      <Footer />
    </div>
  );
}
