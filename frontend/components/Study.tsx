"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CHAINS, type ChainId } from "@/lib/chain";
import Endings from "@/components/Endings";
import type { PricePath } from "@/lib/replay";
import { PATHS, ROWS, pct, stat, study } from "@/lib/study";
import twins from "@/lib/twins.json";
import { FEE_TEXT } from "@/lib/facts";

const NAME: Record<string, { name: string; what: string }> = {
  alone: { name: "As it was", what: "no rule" },
  hold: { name: "Just holding", what: "the same tokens, no pool" },
  trailingStop: { name: "Trailing stop", what: "sell for USDC when ETH falls 5% from its high" },
  stopLoss: { name: "Stop loss", what: "sell for USDC when ETH falls below the range" },
  exitRange: { name: "Exit out of range", what: "take both tokens out when the price leaves the range" },
  follow: { name: "Auto re-range", what: "move the range to the price whenever it leaves" },
  compoundFees: { name: "Compound", what: "put fees back once they reach 0.5%" },
};
const ORDER = ["alone", "hold", "trailingStop", "stopLoss", "exitRange", "follow", "compoundFees"];
const RULES = ORDER.slice(2);
const LIMIT = 25; // the chart runs from -25% to +25%

const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const money = (n: number) => `$${n.toLocaleString("en-US")}`;

/** The study, as a section of the docs (it used to be its own page, /study, which now leads here). */
export default function Study() {
  const alone = stat("alone");
  const trail = stat("trailingStop");
  return (
    <div className="study mt-6 flex flex-col gap-10">
      <p>
        We took {study.picked} real ETH/USDC 0.05% positions from Uniswap on Ethereum, all sharing that one pool and the same six months ({day(study.from_)} to {day(study.to)} 2026), and replayed every swap once as they were, once as just holding, and once with five rules. No single rule helped in every market: what mattered was where ETH ended relative to the range.
      </p>

      <ByPath />

      <section>
        <div className="card mb-3 p-5 sm:p-6">
          <h3>Every one of them</h3>
          <p className="mb-5 mt-1 text-[13px] text-[var(--muted)]">One line per position, from the worst ending to the best. Pick a rule to see what it would have changed.</p>
          <Endings />
          <div className="mt-4">
            <Link href="/backtest" className="text-[13px] font-medium text-[var(--ink)] underline underline-offset-4 hover:text-[var(--glow)]">
              Try this on your position →
            </Link>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Headline label="A bad ending (1 in 20 was worse)" from={alone.p[0]} to={trail.p[0]} />
          <Headline label="A good ending (1 in 20 was better)" from={alone.p[4]} to={trail.p[4]} />
        </div>
      </section>

      <Spread />
      <Find />
      <Twins />

      <section className="text-[13.5px] leading-relaxed text-[var(--muted)]">
        <h3>How it was done</h3>
        <ul className="flex list-disc flex-col gap-1.5 pl-5">
          <li>
            <b className="font-medium text-[var(--ink2)]">Every position that fits, none picked by hand:</b> opened in range with $10,000 or more, held at least 3 days, never
            resized. That was decided before we saw a result.
          </li>
          <li>
            <b className="font-medium text-[var(--ink2)]">Checked against what happened:</b> for {study.check.within5} of the {study.check.n} closed positions with real fees, the replay&apos;s fees are
            within 5% of what the owner really collected.
          </li>
          <li>Each ends when its owner really closed it, or on {day(study.to)}. Money a rule took out earlier waits, in the tokens it left in, until then.</li>
          <li>Costs are in: our fees ({FEE_TEXT}), the gas of every run and its swaps. Results are in dollars, so they include what ETH itself did.</li>
          <li>It is one pool over six months. Another market would give other numbers, and the past does not tell you what comes next.</li>
        </ul>
        <p className="mt-3">
          The scripts and the data are{" "}
          <a className="underline underline-offset-2 hover:text-[var(--ink)]" href="https://github.com/Ronnieraj37/alucard/tree/main/frontend/scripts/study" target="_blank" rel="noreferrer">
            on GitHub
          </a>
          .
        </p>
      </section>
    </div>
  );
}

function Headline({ label, from, to }: { label: string; from: number; to: number }) {
  return (
    <div className="card p-5">
      <div className="text-[13px] text-[var(--muted)]">{label}</div>
      <div className="mt-2 flex items-baseline gap-3">
        <span className="text-[22px] text-[var(--muted)]">{pct(from)}</span>
        <span className="text-[var(--muted)]" aria-label="became">
          →
        </span>
        <span className="text-[34px] font-medium leading-none">{pct(to)}</span>
      </div>
      <div className="mt-2 text-[12.5px] text-[var(--muted)]">without a rule → with a 5% trailing stop</div>
    </div>
  );
}

/** Where the positions ended: 9 in 10 inside the bar, half inside its thick part, the line is the middle one. */
function Spread() {
  const x = (v: number) => `${((Math.max(-LIMIT, Math.min(LIMIT, v)) + LIMIT) / (2 * LIMIT)) * 100}%`;
  const [on, setOn] = useState<string | null>(null);
  const ticks = [-20, -10, 0, 10, 20];
  return (
    <section>
      <h3>How they ended, in dollars</h3>
      <p className="mt-1 text-[13px] text-[var(--muted)]">9 in 10 positions are inside the bar, half are inside its thick part. The white line is the middle one.</p>
      <div className="card mt-4 p-4 sm:p-5">
        <div className="flex flex-col">
          {ORDER.map((id) => {
            const s = stat(id);
            const rule = id !== "alone" && id !== "hold";
            const color = rule ? "var(--accent)" : "var(--muted2)";
            return (
              <button
                key={id}
                type="button"
                onMouseEnter={() => setOn(id)}
                onMouseLeave={() => setOn(null)}
                onFocus={() => setOn(id)}
                onBlur={() => setOn(null)}
                aria-label={`${NAME[id].name}: 9 in 10 ended between ${pct(s.p[0])} and ${pct(s.p[4])}, the middle one at ${pct(s.p[2])}`}
                className={`relative grid w-full grid-cols-1 items-center gap-x-4 gap-y-1 rounded-lg px-1 py-2 text-left sm:grid-cols-[168px_1fr] ${on === id ? "bg-white/5" : ""}`}
              >
                <span className="min-w-0">
                  <span className="block text-[13.5px] leading-tight">{NAME[id].name}</span>
                  <span className="block text-[12px] leading-snug text-[var(--muted)]">{NAME[id].what}</span>
                </span>
                <span className="relative block h-8">
                  {ticks.map((t) => (
                    <span key={t} className="absolute inset-y-[-8px] w-px" style={{ left: x(t), background: t === 0 ? "rgba(255,255,255,.28)" : "var(--line2)" }} />
                  ))}
                  <span className="absolute top-1/2 h-[4px] -translate-y-1/2 rounded-full" style={{ left: x(s.p[0]), width: `calc(${x(s.p[4])} - ${x(s.p[0])})`, background: color, opacity: 0.75 }} />
                  <span className="absolute top-1/2 h-[14px] -translate-y-1/2 rounded-[4px]" style={{ left: x(s.p[1]), width: `calc(${x(s.p[3])} - ${x(s.p[1])})`, background: color }} />
                  <span className="absolute top-1/2 h-[20px] w-[2px] -translate-x-1/2 -translate-y-1/2 bg-white" style={{ left: x(s.p[2]), boxShadow: "0 0 0 2px var(--white)" }} />
                </span>
                {on === id && (
                  <span className="pointer-events-none absolute right-2 top-full z-10 -mt-1 rounded-lg border border-[var(--line)] bg-[var(--white2)] px-3 py-2 text-[12px] leading-relaxed shadow-xl">
                    <b className="font-medium">{pct(s.p[0])}</b> to <b className="font-medium">{pct(s.p[4])}</b> for 9 in 10 · middle <b className="font-medium">{pct(s.p[2])}</b> · worst{" "}
                    <b className="font-medium">{pct(s.worst)}</b>
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-1 gap-x-4 px-1 sm:grid-cols-[168px_1fr]" aria-hidden="true">
          <span className="max-sm:hidden" />
          <span className="relative block h-5 text-[12px] text-[var(--muted)]">
            {ticks.map((t) => (
              <span key={t} className="absolute top-1 -translate-x-1/2" style={{ left: x(t) }}>
                {pct(t, 0)}
              </span>
            ))}
          </span>
        </div>
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[520px] text-[13px]">
          <thead>
            <tr className="text-left text-[12px] text-[var(--muted)]">
              <th className="py-2 font-normal">Compared with no rule</th>
              <th className="py-2 text-right font-normal">Better</th>
              <th className="py-2 text-right font-normal">About the same</th>
              <th className="py-2 text-right font-normal">Worse</th>
              <th className="py-2 text-right font-normal">Worst ending</th>
            </tr>
          </thead>
          <tbody>
            {RULES.map((id) => {
              const s = stat(id);
              return (
                <tr key={id} className="border-t border-[var(--line2)]">
                  <td className="py-2">{NAME[id].name}</td>
                  <td className="py-2 text-right">{s.better}</td>
                  <td className="py-2 text-right">{study.picked - s.better - s.worse}</td>
                  <td className="py-2 text-right">{s.worse}</td>
                  <td className="py-2 text-right">{pct(s.worst)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-[12px] text-[var(--muted)]">
          Number of positions, of {study.picked}. Without a rule the worst ended at {pct(stat("alone").worst)}.{" "}
          <Link href="/backtest" className="font-medium text-[var(--ink2)] underline underline-offset-4 hover:text-white">
            Try this on your position →
          </Link>
        </p>
      </div>
    </section>
  );
}

const PATH_LABEL: Record<PricePath, string> = {
  above: "Ended above it",
  inside: "Stayed inside it",
  returned: "Left and came back",
  below: "Ended below it",
};

function ByPath() {
  return (
    <section>
      <h3>By where the price went</h3>
      <p className="mt-1 text-[13px] text-[var(--muted)]">
        The average result of the {study.picked} positions, in dollars, by what the price did while each was open, seen from its range. One pool, and the same six months for all.
      </p>
      <div className="card mt-4 hidden overflow-x-auto p-4 sm:p-5 md:block">
        <table className="w-full text-[13px] tabular-nums">
          <thead>
            <tr className="text-right align-bottom text-[12px] text-[var(--muted)]">
              <th className="py-2 text-left font-normal">The price</th>
              {PATHS.map(({ path }) => (
                <th key={path} className="py-2 font-normal">
                  {PATH_LABEL[path]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="border-t border-[var(--line2)] text-right text-[var(--muted)]">
              <td className="py-2.5 text-left">Positions</td>
              {PATHS.map(({ path, count }) => (
                <td key={path}>{count}</td>
              ))}
            </tr>
            {ORDER.map((id) => (
              <tr key={id} className="border-t border-[var(--line2)] text-right text-[var(--ink2)]">
                <td className="py-2.5 text-left font-medium text-[var(--ink)]">{NAME[id].name}</td>
                {PATHS.map(({ path, mean }) => (
                  <td key={path}>{pct(mean[id])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex flex-col gap-3 md:hidden">
        {PATHS.map(({ path, count, mean }) => (
          <div key={path} className="card p-4 text-[13px] tabular-nums">
            <div className="flex items-baseline justify-between font-medium">
              <span>{PATH_LABEL[path]}</span>
              <span className="text-[12px] text-[var(--muted)]">{count} positions</span>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5">
              {ORDER.map((id) => (
                <div key={id} className="flex justify-between gap-2 border-t border-[var(--line2)] pt-1">
                  <dt className="text-[var(--muted)]">{NAME[id].name}</dt>
                  <dd className="text-[var(--ink2)]">{pct(mean[id])}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
      <p className="mt-2.5 text-[12px] text-[var(--muted)]">Nobody knows beforehand which of these the price will do. These are past results.</p>
    </section>
  );
}

/** Look a position up by its number, or browse all of them. */
function Find() {
  const [rule, setRule] = useState("trailingStop");
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const k = study.rules.indexOf(rule);
  const found = q.trim() ? ROWS.filter((r) => String(r.id).startsWith(q.trim().replace("#", ""))) : ROWS;
  const shown = all ? found : found.slice(0, 10);
  return (
    <section>
      <h3>Was yours one of them?</h3>
      <p className="mt-1 text-[13px] text-[var(--muted)]">Look it up by its number: the token ID of a Uniswap v3 position.</p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <input className="input !w-44" inputMode="numeric" aria-label="Position number" placeholder="e.g. 1357144" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input !w-auto" aria-label="Rule to compare with" value={rule} onChange={(e) => setRule(e.target.value)}>
          {RULES.map((id) => (
            <option key={id} value={id}>
              {NAME[id].name}
            </option>
          ))}
        </select>
      </div>
      {found.length === 0 ? (
        <p className="mt-4 text-[13px] text-[var(--muted)]">Not in this replay. It covers ETH/USDC 0.05% on Ethereum only, with the limits listed below.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[600px] text-[13px]">
            <thead>
              <tr className="text-left text-[12px] text-[var(--muted)]">
                <th className="py-2 font-normal">Position</th>
                <th className="py-2 font-normal">Range</th>
                <th className="py-2 text-right font-normal">Size</th>
                <th className="py-2 text-right font-normal">Held</th>
                <th className="py-2 text-right font-normal">As it was</th>
                <th className="py-2 text-right font-normal">{NAME[rule].name}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="border-t border-[var(--line2)]">
                  <td className="py-2">
                    <a className="hover:underline" href={`https://app.uniswap.org/positions/v3/ethereum/${r.id}`} target="_blank" rel="noreferrer">
                      #{r.id}
                    </a>
                    <span className="ml-2 text-[12px] text-[var(--muted)]">{day(r.opened)}</span>
                  </td>
                  <td className="py-2 text-[var(--ink2)]">{r.hi > 100_000 ? "very wide" : `${money(r.lo)} – ${money(r.hi)}`}</td>
                  <td className="py-2 text-right">{money(r.usd)}</td>
                  <td className="py-2 text-right">{Math.round(r.days)} days</td>
                  <td className="py-2 text-right">{pct(r.alone)}</td>
                  <td className="py-2 text-right">
                    {pct(r.with[k])}
                    <span className="ml-1.5 text-[12px] text-[var(--muted)]">{r.runs[k] === 0 ? "never ran" : r.runs[k] === 1 ? "ran once" : `ran ${r.runs[k]}×`}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {found.length > shown.length && (
        <button className="btn btn-light mt-3 !rounded-full" onClick={() => setAll(true)}>
          Show all {found.length}
        </button>
      )}
      <div className="mt-3">
        <Link href="/backtest" className="text-[13px] font-medium text-[var(--ink)] underline underline-offset-4 hover:text-[var(--glow)]">
          Try this on your position →
        </Link>
      </div>
    </section>
  );
}

/** Copies of real positions on the testnet, with rules on them. */
function Twins() {
  const chain = CHAINS[twins.chainId as ChainId];
  return (
    <section>
      <h3>Copies on the testnet</h3>
      <p className="mt-1 text-[13px] text-[var(--muted)]">
        On {day(twins.at)} we copied the {twins.list.length} newest positions of that pool to {chain.label}: the same range, about {`1/${twins.scale}`} of the size, with a rule on each. Nobody trades on
        a testnet, so they earn almost nothing; watch them to see the rules act.
      </p>
      <div className="list mt-4">
        {twins.list.map((t) => (
          <Link key={t.twin} href={`/pool/${t.twin}`}>
            <div className="row">
              <div className="min-w-0 flex-1">
                <div className="text-[14px]">{NAME[t.rule].name}</div>
                <div className="truncate text-[12px] text-[var(--muted)]">{NAME[t.rule].what}</div>
              </div>
              <div className="shrink-0 text-right text-[12px] text-[var(--muted)]">
                copy of #{t.real}
                <br />
                {money(t.usd)} on mainnet
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted)]" />
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
