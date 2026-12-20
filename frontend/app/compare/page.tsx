import type { Metadata } from "next";
import Link from "next/link";
import { FEE, KEEPER_MARGIN_PCT } from "@/lib/facts";

const title = "Alucard next to Revert, Krystal and Aperture · Alucard";
const description = "What other tools for Uniswap liquidity do, from their own documentation, what they do better, and what Alucard adds. Dated and linked.";
export const metadata: Metadata = { title, description, alternates: { canonical: "/compare" }, openGraph: { title, description, url: "/compare" } };

// Read on this day, from the pages linked in the table. Nothing here was tested in their apps. Read them again before
// changing a line, and change the date.
const READ = "20 December 2026";
const R = "https://docs.revert.finance/revert";
const K = "https://docs.krystal.app";
const A = "https://docs.aperture.finance/docs";

const S = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer" className="underline decoration-white/25 underline-offset-2 hover:decoration-white">
    {children}
  </a>
);

const ROWS: [string, React.ReactNode, React.ReactNode, React.ReactNode, React.ReactNode][] = [
  [
    "Where it runs",
    <>Sepolia, a test network. Uniswap v4, five listed pools.</>,
    <>
      Live, with real money: Uniswap v3, <S href={`${R}/position-analytics/uniswap-v4-positions`}>v4</S> (analytics and managing a position) and <S href={`${R}/aerodrome`}>Aerodrome</S>.
    </>,
    <>
      Live, with real money: <S href="https://krystal.app">10 chains and more than 10 exchanges</S>, Uniswap v3 and v4 among them.
    </>,
    <>
      Live, with real money: <S href={`${A}/liquidity-intents/supported-amms-and-networks`}>Uniswap v3 on eight networks</S>, PancakeSwap v3 and Aerodrome.
    </>,
  ],
  [
    "Audit",
    <>None yet.</>,
    <>
      <S href={`${R}/resources/security`}>Several, with links</S>.
    </>,
    <>Not on the pages we read.</>,
    <>
      <S href={`${A}/transparency/security-audit`}>Yes, for its v3 automation</S>.
    </>,
  ],
  [
    "Leave at a price",
    <>At a price, past the range, on a trailing stop and more. All of it or a part, in steps.</>,
    <>
      <S href={`${R}/auto-exit`}>At a price</S>, and into one token if you like.
    </>,
    <>
      <S href={`${K}/products/liquidity-management/lp-transactions/auto-exit`}>At a lower and an upper price</S>, with a time buffer.
    </>,
    <>
      <S href={`${A}/liquidity-intents/automated-position-closure-prescheduled-position-close`}>On a price, the mix of tokens or a time</S>, with a time buffer.
    </>,
  ],
  [
    "New range",
    <>Around the price, in a width you set.</>,
    <>
      <S href={`${R}/auto-range`}>Around the price, in the same width</S>.
    </>,
    <>
      <S href={`${K}/products/liquidity-management/lp-transactions/auto-rebalance`}>In a range you set</S>, once or again and again.
    </>,
    <>
      <S href={`${A}/liquidity-intents/recurring-rebalance-strategy`}>Once or again and again</S>, with a different action above and below.
    </>,
  ],
  [
    "Put fees back",
    <>Yes.</>,
    <>
      <S href={`${R}/auto-compounder`}>Yes</S>.
    </>,
    <>
      <S href={`${K}/products/liquidity-management/lp-transactions/auto-compound`}>Yes</S>, by amount or time.
    </>,
    <>
      <S href={`${A}/liquidity-intents/lp-tooling-and-automation`}>Yes</S>.
    </>,
  ],
  ["Move to another pool, and come back by itself", <>Yes, or wait in plain tokens.</>, "Not on the pages we read.", "Not on the pages we read.", "Not on the pages we read."],
  ["Two conditions joined with “and” or “or”", <>Yes, two for each side.</>, "Not on the pages we read.", "Not on the pages we read.", "Not on the pages we read."],
  [
    "Test on the past",
    <>
      <Link href="/backtest" className="underline decoration-white/25 underline-offset-2 hover:decoration-white">
        The whole plan
      </Link>
      {", on every swap of six months, for the pairs we list."}
    </>,
    <>
      <S href={`${R}/playbooks/backtest-before-funding`}>A range</S>, on <S href={`${R}/technical-docs/backtester`}>periodic snapshots</S> of the pool you pick.
    </>,
    <>
      <S href="https://krystal.app">“Simulate your earnings”</S>. We found no details.
    </>,
    "Not on the pages we read.",
  ],
  [
    "Fee, besides gas",
    <>
      {FEE.exitPct}% of an exit, {FEE.movePct}% of a new range or pool, {FEE.feesPct}% of fees put back. At most ${FEE.capUsd} a run.
    </>,
    <>
      <S href={`${R}/auto-exit`}>0.15% of the position, or 2% of its uncollected fees</S>. Auto-compound: <S href={`${R}/auto-compounder`}>2%</S> of the fees.
    </>,
    <>
      <S href={`${K}/ecosystem/fees`}>0.01% to 0.05% of the position</S> for an exit or a new range, 2% of the fees it compounds.
    </>,
    <>
      <S href={`${A}/transparency/fees`}>0.15% of the position and $0.15</S> for a new range, about 3% of the fees it compounds.
    </>,
  ],
  [
    "Where it swaps",
    <>Only in the pool of the position.</>,
    <>
      <S href={`${R}/auto-exit`}>Through 0x</S>, across many exchanges.
    </>,
    "Not on the pages we read.",
    <>
      <S href={`${A}/liquidity-intents/liquidity-source`}>Through 1inch</S>, across many exchanges.
    </>,
  ],
];

const NAMES = ["Alucard", "Revert", "Krystal", "Aperture"];

export default function Page() {
  return (
    <div className="mx-auto max-w-[1240px] px-4 pb-16 pt-8">
      <h1 className="page-h">Next to other tools</h1>
      <p className="mt-2 max-w-[68ch] text-[15px] leading-relaxed text-[var(--ink2)]">
        Exits, new ranges and compounding are not new: these tools do them today, with real money. Alucard joins them into one plan with a way back, and replays that
        plan before you sign. This is what their own documentation said on {READ}. We did not test their apps, and a thing we did not find there may still exist.
      </p>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Link href="/backtest" className="btn btn-dark">
          Replay a full plan
        </Link>
        <Link href="/pool/new" className="btn btn-light">
          Build one
        </Link>
      </div>

      <div className="card mt-8 hidden overflow-x-auto lg:block">
        <table className="w-full min-w-[820px] table-fixed text-left text-[13.5px] leading-relaxed">
          <thead>
            <tr className="border-b border-[var(--line)] text-[14px]">
              <th className="w-[17%] px-5 py-3.5 font-normal">
                <span className="sr-only">What</span>
              </th>
              {NAMES.map((n, i) => (
                <th key={n} scope="col" className={`px-4 py-3.5 font-semibold ${i === 0 ? "bg-[rgba(224,97,159,0.08)] text-white" : ""}`}>
                  {n}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map(([what, ...cells]) => (
              <tr key={what} className="border-t border-[var(--line2)] align-top">
                <th scope="row" className="px-5 py-3.5 font-medium">
                  {what}
                </th>
                {cells.map((c, i) => (
                  <td
                    key={i}
                    className={`px-4 py-3.5 ${i === 0 ? "bg-[rgba(224,97,159,0.04)] text-[var(--ink)]" : typeof c === "string" ? "text-[var(--muted)]" : "text-[var(--ink2)]"}`}
                  >
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-8 flex flex-col gap-3 lg:hidden">
        {ROWS.map(([what, ...cells]) => (
          <div key={what} className="card p-4">
            <div className="text-[14px] font-semibold text-white">{what}</div>
            <dl className="mt-3 flex flex-col gap-2 text-[13px]">
              {NAMES.map((n, i) => (
                <div key={n} className={`rounded-[10px] px-3 py-2 ${i === 0 ? "bg-[rgba(224,97,159,0.09)] shadow-[inset_0_0_0_1px_rgba(247,168,207,0.28)]" : "bg-white/[0.02]"}`}>
                  <dt className={`font-medium ${i === 0 ? "text-[var(--glow)]" : "text-[var(--muted)]"}`}>{n}</dt>
                  <dd className="mt-0.5 text-[var(--ink2)]">{cells[i]}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>

      <div className="mt-10 grid gap-10 text-[14.5px] leading-relaxed text-[var(--ink2)] md:grid-cols-2">
        <section>
          <h2 className="text-[26px] text-[var(--ink)]">What Alucard adds</h2>
          <ul className="mt-3 flex list-disc flex-col gap-2 pl-5">
            <li>A way back. The money leaves, earns in another pool or waits, and returns to the same range by your own condition.</li>
            <li>One plan for a fall and one for a rise, each with two conditions, a wait and several steps.</li>
            <li>A replay of that whole plan, next to no plan and to just holding, with its worst results too.</li>
            <li>Anyone can run a plan that is due, and gets the gas and {KEEPER_MARGIN_PCT}% on top. It does not need our bot, except to note highs and waits, which is unpaid.</li>
          </ul>
          <p className="mt-4">
            None of this says a plan earns more than doing nothing.{" "}
            <Link href="/backtest" className="underline underline-offset-2">
              Replay yours
            </Link>{" "}
            and judge for yourself.
          </p>
        </section>
        <section>
          <h2 className="text-[26px] text-[var(--ink)]">What they do better</h2>
          <ul className="mt-3 flex list-disc flex-col gap-2 pl-5">
            <li>They work with real money today. Alucard is on a test network and has not been audited.</li>
            <li>They cover Uniswap v3 and many more pools and networks. Krystal and Revert also work with v4 there.</li>
            <li>Revert and Aperture swap across many exchanges. Alucard swaps only in the pool of the position, so a large sale can wait there.</li>
            <li>Krystal&apos;s fee for an exit is lower than ours.</li>
            <li>
              Revert can <S href={`${R}/revert-lend/borrowing`}>lend against a position</S>, and its backtest works on more pools.
            </li>
            <li>Aperture can act on the mix of tokens in a position. Alucard cannot.</li>
          </ul>
        </section>
      </div>
    </div>
  );
}
