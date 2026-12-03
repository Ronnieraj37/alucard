"use client";

// The home page. Short on purpose: what Alucard is, what its hook does inside a swap, and where to go next.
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
            Built on Uniswap v4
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

/** One swap, drawn: the price falls through two levels, and each one is done as it is crossed. */
function SwapPicture() {
  return (
    <div className="lo-panel lo-swap" role="img" aria-label="One swap moves the price down through two levels. A limit order is filled at the first, a shared exit of 500 LPs is withdrawn at the second.">
      <svg className="lo-swap-line" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 10 C 22 8, 34 34, 50 44 S 78 80, 100 90" />
      </svg>
      <span className="lo-swap-tag">One swap</span>
      <div className="lo-level l1">
        <span>
          <b>Limit order</b>
          <i>filled</i>
        </span>
      </div>
      <div className="lo-level l2">
        <span>
          <b>500 LPs&rsquo; exit</b>
          <i>withdrawn together</i>
        </span>
      </div>
    </div>
  );
}

const WHO = [
  {
    who: "The hook, inside the swap",
    what: "Limit orders and shared exits. They happen in the very swap that crosses your price, with no bot to wait for. Withdrawing one LP or 500 costs the same gas.",
    paid: "No keeper fee inside a swap",
  },
  {
    who: "Keepers, between swaps",
    what: "Everything with a decision in it: move to another pool, wait, come back, re-range. Anyone can run a step once your condition is true.",
    paid: "Paid the fee you set, 0.1% by default",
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
              A swap moves the price. <em>The hook acts on it.</em>
            </h2>
            <p className="lo-about-p">
              Elsewhere, an exit waits for a bot to notice. Our Uniswap v4 hook runs inside every swap in its pools, so your exit happens as the price gets there,
              checked against Chainlink.
            </p>
          </div>
          <SwapPicture />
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
          Up to three groups per swap; the next swap continues. Very small ones wait for anyone to finish them.{" "}
          <Link href="/docs#shared-exits">Read the details</Link>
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
      <span>Testnet only · Sepolia and Unichain Sepolia</span>
      <span className="flex gap-5">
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
