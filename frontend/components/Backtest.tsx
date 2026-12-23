"use client";

// A plan replayed on real swaps: its settings, and what came out. The editor opens it over the steps; the public
// wallet check (components/WalletReport.tsx) replays real positions with api/wallet.py instead.
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronDown, Info, Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type PublicClient } from "viem";
import { usePublicClient } from "wagmi";
import { CHAIN_ID, CHAINS } from "@/lib/chain";
import { type Pool, fmt } from "@/lib/pools";
import { DATA_END, DATA_START, type PricePath, type ReplayInput, type ReplayRange, type Single, type Windows, historiesFor, replay } from "@/lib/replay";
import { type Advanced, type Rules, LANES, atPrices, describeBack, describeLane, laneTitle, rescale } from "@/lib/rules";

// Series colors: validated with the dataviz palette checker (contrast, chroma, color-blind separation).
const C_RULES = "#f7a8cf"; // pink: the position with its rules
const C_PLAIN = "#7d7a9c"; // grey violet: the same position without rules
const C_HOLD = "#ffb46b"; // ember: just holding the tokens
const DAY = 86_400;

/** What is replayed on: the history, the period and the deposit. */
export type Period = { history: string; days: number; month: number; windows: boolean; deposit: number };
export const firstPeriod = (pool: Pool): Period => ({ history: historiesFor(pool)[0]?.key ?? "own", days: 90, month: 0, windows: false, deposit: 10_000 });
// our own pools: the last 180 days, ending at the last full hour (so a repeated backtest within the hour is cached)
const startOf = (p: Period) => (p.history === "own" ? Math.floor(Date.now() / 3_600_000) * 3600 - 180 * DAY : DATA_START) + p.month * 30 * DAY;

export function useReplay(o: { pool: Pool; price: number; range: ReplayRange; rules: Rules; advanced: Advanced; period: Period; enabled?: boolean }) {
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient | undefined;
  const { pool, price, range, rules, advanced, period } = o;
  const input: ReplayInput = { pool, price, range, rules, advanced, history: period.history, start: startOf(period), days: period.days, deposit: period.deposit, windows: period.windows };
  return useQuery({
    retry: 1,
    enabled: (o.enabled ?? true) && price > 0,
    queryKey: ["backtest", pool.index, price, JSON.stringify([range, rules, advanced.slippagePct, advanced.expiryDays, period]), input.start],
    staleTime: Infinity,
    refetchInterval: false, // the same replay always gives the same answer
    queryFn: () => replay(client, input),
  });
}

const label = (fee: number) => `Mainnet ${fee / 10_000}%`;

export function PeriodFields({ pool, value: v, onChange }: { pool: Pool; value: Period; onChange: (p: Period) => void }) {
  const own = v.history === "own";
  const set = (x: Partial<Period>) => onChange({ ...v, ...x });
  const months = v.days === 90 ? 4 : 6;
  const items = [
    ...historiesFor(pool).map((h) => ({ id: h.key, label: label(h.fee), title: "Every real swap of this pool on Ethereum mainnet" })),
    { id: "own", label: "Chainlink path", title: "This pool, rebuilt from its tokens' Chainlink prices: only the arbitrage that follows them" },
  ];
  return (
    <>
      <Control label="Swaps of">
        <Seg value={v.history} onChange={(history) => set({ history, month: history === "own" ? Math.max(0, 6 - Math.round(v.days / 30)) : 0 })} items={items} />
      </Control>
      <Control label="Period">
        <Seg
          value={v.windows ? "all" : String(v.days)}
          onChange={(id) => (id === "all" ? set({ windows: true }) : set({ windows: false, days: Number(id), month: own ? 6 - Math.round(Number(id) / 30) : 0 }))}
          items={[
            { id: "30", label: "30 days" },
            { id: "90", label: "90 days" },
            { id: "180", label: "180 days" },
            { id: "all", label: "Every 30 days", title: "A replay that starts every week and runs for 30 days" },
          ]}
        />
      </Control>
      {!v.windows && v.days < 180 && (
        <Control label="Starting">
          <select className="input !w-auto !py-1.5 text-[13px]" aria-label="Start date" value={v.month} onChange={(e) => set({ month: Number(e.target.value) })}>
            {Array.from({ length: months }, (_, month) => (
              <option key={month} value={month}>
                {new Date(startOf({ ...v, month }) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}
              </option>
            ))}
          </select>
        </Control>
      )}
      <Control label="Deposit">
        <div className="relative">
          <span className="absolute left-2.5 top-1.5 text-[13px] text-[var(--muted)]">$</span>
          <input
            className="input !w-[110px] !py-1.5 !pl-5 text-[13px]"
            aria-label="Deposit in dollars"
            inputMode="numeric"
            value={v.deposit}
            onChange={(e) => set({ deposit: Math.min(1e9, Number(e.target.value.replace(/\D/g, "")) || 0) })}
          />
        </div>
      </Control>
    </>
  );
}

/** Over the editor: the plan being built, replayed. `onSeen` tells the editor which plan was tested. */
export default function Backtest({
  pool,
  price,
  range,
  rules,
  advanced,
  fingerprint,
  useLabel,
  onSeen,
  onUse,
  onClose,
}: {
  pool: Pool;
  price: number;
  range: ReplayRange;
  rules: Rules;
  advanced: Advanced;
  fingerprint?: string;
  useLabel: string;
  onSeen: (approx: boolean) => void;
  onUse: () => void;
  onClose: () => void;
}) {
  const [period, setPeriod] = useState(() => firstPeriod(pool));
  const q = useReplay({ pool, price, range, rules, advanced, period, enabled: period.deposit > 0 });
  const seen = !!q.data;
  const approx = !!q.data && "approximated" in q.data && q.data.approximated.length > 0;
  useEffect(() => {
    if (seen) onSeen(approx);
  }, [seen, approx]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[var(--paper)]">
      <div className="ed-top">
        <button className="ed-ghost" onClick={onClose}>
          <ArrowLeft className="h-4 w-4" /> Back to the steps
        </button>
        <div className="min-w-0 flex-1 truncate text-[12px] text-[var(--muted)]">
          {fingerprint && <span>Plan #{fingerprint}</span>}
        </div>
        {seen && (
          <button className="btn btn-dark !px-4 !py-2 text-[13px]" onClick={onUse}>
            {useLabel}
          </button>
        )}
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[1100px] flex-col gap-4 p-4 sm:py-6">
          <div className="card flex flex-wrap items-end gap-4 p-3">
            <PeriodFields pool={pool} value={period} onChange={setPeriod} />
          </div>
          <ReplayResult q={q} pool={pool} price={price} rules={rules} own={period.history === "own"} />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- pieces

export function Control({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="label mb-1">{label}</div>
      {children}
    </div>
  );
}

export function Seg({ value, onChange, items }: { value: string; onChange: (v: string) => void; items: { id: string; label: string; title?: string }[] }) {
  return (
    <div className="flex max-w-full overflow-x-auto rounded-[10px] bg-[var(--line2)] p-0.5" role="radiogroup">
      {items.map((it) => (
        <button
          key={it.id}
          role="radio"
          aria-checked={value === it.id}
          title={it.title}
          onClick={() => onChange(it.id)}
          className={`shrink-0 rounded-[8px] px-2.5 py-1 text-[12px] font-medium ${value === it.id ? "bg-[var(--white)] text-[var(--ink)] shadow-sm" : "text-[var(--muted)] hover:text-[var(--ink)]"}`}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

/** The plan in words. */
export function RulesInWords({ pool, rules, range }: { pool: Pool; rules: Rules; range?: [number, number] }) {
  const say = (t: string) => (range ? atPrices(pool, t, range) : t);
  return (
    <div className="flex flex-col gap-1.5 text-[13.5px] leading-relaxed text-[var(--ink2)]">
      {LANES.map((l) => {
        const t = describeLane(pool, l, rules[l], rules.plan);
        return t ? (
          <p key={l}>
            <span className={`font-semibold ${l === "up" ? "text-[var(--sage)]" : "text-[var(--rose)]"}`}>{laneTitle(pool, l, rules[l])}: </span>
            {say(t)}
          </p>
        ) : null;
      })}
      {rules.plan &&
        describeBack(pool, rules.plan).map((t) => (
          <p key={t}>
            <span className="font-semibold text-[var(--ink)]">Coming back: </span>
            {say(t)}
          </p>
        ))}
    </div>
  );
}

const usd = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", Math.abs(n) >= 1000 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => (Math.abs(n) < 0.005 ? "$0.00" : `${n > 0 ? "+" : "−"}${usd(Math.abs(n))}`);
const share = (n: number) => `${Math.abs(n) < 0.0005 ? "" : n > 0 ? "+" : "−"}${Math.abs(n * 100).toFixed(1)}%`;
const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const tone = (n: number) => (Math.abs(n) < 0.005 ? "text-[var(--muted)]" : n > 0 ? "text-[var(--sage)]" : "text-[var(--rose)]");
const long = (s: number) => (s < 5400 ? `${Math.max(1, Math.round(s / 60))} min` : s < 2 * DAY ? `${Math.round(s / 3600)} h` : `${Math.round(s / DAY)} days`);

/** Loading, an error, or what came out. */
export function ReplayResult({ q, pool, price, rules, own }: { q: ReturnType<typeof useReplay>; pool: Pool; price: number; rules: Rules; own: boolean }) {
  if (q.isLoading)
    return (
      <div className="card flex items-center justify-center gap-2 p-16 text-[13px] text-[var(--muted)]" role="status">
        <Loader2 className="h-4 w-4 animate-spin" /> {own ? "Reading Chainlink history and replaying…" : "Replaying every swap…"}
      </div>
    );
  if (q.error && !q.data) {
    const text = (q.error as Error).message;
    return (
      <div className="card p-5" role="alert">
        {/cannot be replayed|cannot follow/.test(text) && <span className="pill amber mb-2">Cannot be replayed</span>}
        <p className="text-[14px] text-[var(--ink2)]">{text}</p>
        {!/cannot be replayed|cannot follow/.test(text) && (
          <button className="btn btn-light mt-3 !rounded-full" onClick={() => q.refetch()} disabled={q.isFetching}>
            {q.isFetching && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Try again
          </button>
        )}
      </div>
    );
  }
  if (!q.data) return null;
  return "windows" in q.data ? <WindowsResult r={q.data} base={pool.base.symbol} /> : <SingleResult r={q.data} pool={pool} price={price} rules={rules} own={own} />;
}

/** How much of the replay matches the contract, in one label and, if approximated, why. */
function Coverage({ approximated }: { approximated: string[] }) {
  const exact = approximated.length === 0;
  return (
    <details className="max-w-[26rem] text-[12.5px] leading-relaxed text-[var(--muted)]">
      <summary className={`pill ${exact ? "sage" : "amber"} mb-1.5 cursor-pointer list-none gap-1`}>
        {exact && <Check className="h-3 w-3" />}
        {exact ? "Fully replayed" : "Approximated"}
        <ChevronDown className="h-3 w-3" />
      </summary>
      {exact ? (
        <p>Contract rule types replayed on real swaps (with gas at 1 gwei and ETH at $2,000, not your gas limit, and the pool&apos;s price two minutes before in place of Chainlink&apos;s).</p>
      ) : (
        approximated.map((t) => <p key={t}>{t}</p>)
      )}
    </details>
  );
}

const WENT: Record<PricePath, (b: string) => string> = {
  above: (b) => `${b} ended above the range`,
  inside: (b) => `${b} stayed inside the range`,
  returned: (b) => `${b} left the range and came back`,
  below: (b) => `${b} ended below the range`,
};

function SingleResult({ r, pool, price, rules, own }: { r: Single; pool: Pool; price: number; rules: Rules; own: boolean }) {
  const [vsPlain, vsHold] = [r.rules.final - r.noRules.final, r.rules.final - r.hold.final];
  const ran = r.rules.runs > 0;
  const rows = [
    { name: "With the plan", color: C_RULES, final: r.rules.final, fees: r.rules.fees, cost: r.rules.keeperPaid },
    { name: "No plan", color: C_PLAIN, final: r.noRules.final, fees: r.noRules.fees, cost: 0 },
    { name: "Just holding", color: C_HOLD, final: r.hold.final, fees: 0, cost: 0 },
  ];
  // the levels as they were in that period: they keep their distance from the price
  const then = useMemo(() => rescale(pool, rules, r.entryPrice / price), [pool, rules, r.entryPrice, price]);
  return (
    <>
      <div className="card flex flex-wrap items-start justify-between gap-x-10 gap-y-4 p-5 sm:p-6">
        <div className="min-w-[260px] flex-1">
          <p className="text-[13px] text-[var(--muted)]">
            {day(r.start)} to {day(r.end)}: {WENT[r.path](r.base)}, from {fmt(r.entryPrice)} to {fmt(r.endPrice)} {r.quote}
          </p>
          {ran ? (
            <>
              <h2 className="mt-2 text-[26px] font-medium leading-[1.15] tracking-tight sm:text-[30px]">
                The plan ended at {usd(r.rules.final)}
              </h2>
              <p className="mt-2 text-[14.5px] text-[var(--ink2)]">
                <span className={tone(vsPlain)}>{usd(Math.abs(vsPlain))} {vsPlain >= 0 ? "more" : "less"}</span> than the same position with no plan,{" "}
                <span className={tone(vsHold)}>{usd(Math.abs(vsHold))} {vsHold >= 0 ? "more" : "less"}</span> than holding the tokens.
              </p>
            </>
          ) : (
            <>
              <h2 className="mt-2 text-[26px] font-medium leading-[1.15] tracking-tight text-[var(--amber)] sm:text-[30px]">It never ran</h2>
              <p className="mt-2 text-[14.5px] text-[var(--ink2)]">
                {r.rules.refused ? "Its conditions were met, but every run had to wait (see below)" : "Its conditions were never met in this period"}, so the result is the same as with no plan: {usd(r.rules.final)}.
              </p>
            </>
          )}
        </div>
        <Coverage approximated={r.approximated} />
      </div>

      <div className="card overflow-x-auto p-5">
        <table className="w-full min-w-[560px] text-[13.5px]">
          <thead>
            <tr className="text-left text-[12px] text-[var(--muted)]">
              <th className="pb-2 font-normal">From {usd(r.deposit)}</th>
              <th className="pb-2 text-right font-normal">Ended at</th>
              <th className="pb-2 text-right font-normal">Fees earned</th>
              <th className="pb-2 text-right font-normal">Paid for runs</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map((x) => (
              <tr key={x.name} className="border-t border-[var(--line2)]">
                <td className="py-2.5">
                  <span className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: x.color }} />
                  {x.name}
                </td>
                <td className="py-2.5 text-right font-semibold">
                  {usd(x.final)} <span className="ml-1 font-normal text-[var(--muted)]">{share(x.final / r.deposit - 1)}</span>
                </td>
                <td className="py-2.5 text-right text-[var(--ink2)]">{x.fees ? signed(x.fees) : "–"}</td>
                <td className="py-2.5 text-right text-[var(--ink2)]">{x.cost ? signed(-x.cost) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card p-5">
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[14px] font-semibold">Value over time</h3>
          <div className="text-[12px] text-[var(--muted)]">
            {r.swaps.toLocaleString("en-US")} {r.source === "recorded" ? "real swaps of " : "arbitrage swaps of "}
            {r.address ? (
              <a className="underline decoration-[var(--line)] underline-offset-4 hover:decoration-[var(--glow)]" href={`https://etherscan.io/address/${r.address}`} target="_blank" rel="noreferrer">
                {r.poolLabel}
              </a>
            ) : (
              r.poolLabel
            )}
          </div>
        </div>
        <Legend />
        <LineChart
          t={r.series.t}
          series={[
            { name: "With the plan", color: C_RULES, values: r.series.rules },
            { name: "No plan", color: C_PLAIN, values: r.series.noRules },
            { name: "Just holding", color: C_HOLD, values: r.series.hold, dashed: true },
          ]}
          markers={r.events.map((e) => e.t)}
          format={usd}
          height={240}
        />
        <h3 className="mb-1 mt-6 text-[14px] font-semibold">
          {r.base} price and the range
        </h3>
        <p className="mb-2 text-[12px] text-[var(--muted)]">
          In range {Math.round(r.rules.timeInRange * 100)}% of the time with the plan, {Math.round(r.noRules.timeInRange * 100)}% without.
        </p>
        <LineChart t={r.series.t} series={[{ name: `${r.base} price`, color: "#c3bce6", values: r.series.price }]} band={{ lo: r.series.lo, hi: r.series.hi }} markers={r.events.map((e) => e.t)} format={(n) => fmt(n)} height={170} />
      </div>

      <details className="card p-5" open={r.rules.refused > 0 || r.poolShare > 0.01}>
        <summary className="cursor-pointer text-[14px] font-semibold">
          What it did, {r.rules.runs === 1 ? "1 run" : `${r.rules.runs} runs`}
        </summary>
        <div className="h-3" />
        <RulesInWords pool={pool} rules={then} range={[r.range.lo, r.range.hi]} />
        {!own && <p className="mt-2 text-[12px] text-[var(--muted)]">At the prices of {day(r.start)}: your levels keep their distance from the price.</p>}
        {r.events.length > 0 && (
          <div className="mt-4 max-h-[280px] overflow-auto text-[13px]">
            <table className="w-full">
              <thead className="text-left text-[12px] text-[var(--muted)]">
                <tr>
                  <th className="py-1 font-normal">When</th>
                  <th className="py-1 font-normal">{r.base} price</th>
                  <th className="py-1 font-normal">What happened</th>
                </tr>
              </thead>
              <tbody>
                {r.events.map((e, i) => (
                  <tr key={i} className="border-t border-[var(--line2)]">
                    <td className="py-2 pr-4">{new Date(e.t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })}</td>
                    <td className="py-2 pr-4 tabular-nums">{fmt(e.price)}</td>
                    <td className="py-2 text-[var(--ink2)]">{e.note.filter(Boolean).join(", ") || "ran"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-3 flex flex-col gap-1 text-[12.5px] text-[var(--muted)] empty:hidden">
          {r.rules.away && <p>At the end the money was still moved.</p>}
          {r.rules.refused > 0 && (
            <p className="text-[var(--amber)]">
              It was due but had to wait, {long(r.rules.waitedSec)} in all
              {r.rules.unpaid === r.rules.refused
                ? ": the gas was more than 10% of what it would have moved."
                : ": its swap would have gone past your slippage limit, or it was not worth its gas yet. If that is long, raise the slippage limit or use a smaller position."}
            </p>
          )}
          {r.slowPokes && Math.abs(r.slowPokes.final - r.rules.final) >= 1 && <p>If its best price were noted only once an hour, it would have ended at {usd(r.slowPokes.final)}.</p>}
          {r.poolShare > 0.01 && (
            <p className="text-[var(--amber)]">
              This deposit would be {Math.round(r.poolShare * 100)}% of the pool&apos;s liquidity at the price. That much would move the market itself, so expect less than this.
            </p>
          )}
        </div>
      </details>
      <Assumptions items={r.caveats} />
    </>
  );
}

function WindowsResult({ r, base }: { r: Windows; base: string }) {
  const rows = r.windows;
  const pct = (v: number) => share(v / r.deposit - 1);
  return (
    <>
      <div className="card flex flex-wrap items-start justify-between gap-x-10 gap-y-4 p-5 sm:p-6">
        <div className="min-w-[260px] flex-1">
          <p className="text-[13px] text-[var(--muted)]">
            {r.count} periods of {r.windowDays} days, one starting every week. They overlap: about {r.independent} of them are independent.
          </p>
          {r.fired ? (
            <>
              <h2 className="mt-2 text-[26px] font-medium leading-[1.15] tracking-tight sm:text-[30px]">
                It ran in {r.fired} and ended higher than no plan in {r.firedBeatNoRules}
              </h2>
              <p className="mt-2 text-[14.5px] text-[var(--ink2)]">
                When it ran, it made <span className={tone(r.firedMeanVsNoRules)}>{signed(r.firedMeanVsNoRules)}</span> on average next to no plan: {signed(r.worstVsNoRules)} at worst, {signed(r.bestVsNoRules)} at best. It beat holding in {r.firedBeatHold} of {r.fired}.
              </p>
            </>
          ) : (
            <h2 className="mt-2 text-[26px] font-medium leading-[1.15] tracking-tight text-[var(--amber)] sm:text-[30px]">It never ran, in any of them</h2>
          )}
        </div>
        <Coverage approximated={r.approximated} />
      </div>

      <div className="card overflow-x-auto p-5">
        <h3 className="text-[14px] font-semibold">It depends on where the price goes</h3>
        <p className="mb-3 mt-0.5 text-[12.5px] text-[var(--muted)]">The average result of the periods that ended the same way.</p>
        <table className="w-full min-w-[520px] text-[13.5px]">
          <thead>
            <tr className="text-left text-[12px] text-[var(--muted)]">
              <th className="pb-2 font-normal">When</th>
              <th className="pb-2 text-right font-normal">Periods</th>
              <th className="pb-2 text-right font-normal">With the plan</th>
              <th className="pb-2 text-right font-normal">No plan</th>
              <th className="pb-2 text-right font-normal">Just holding</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {r.paths.map((x) => (
              <tr key={x.path} className="border-t border-[var(--line2)]">
                <td className="py-2.5">{WENT[x.path](base)}</td>
                <td className="py-2.5 text-right text-[var(--muted)]">{x.count}</td>
                <td className="py-2.5 text-right font-semibold">{pct(x.rules)}</td>
                <td className="py-2.5 text-right text-[var(--ink2)]">{pct(x.noRules)}</td>
                <td className="py-2.5 text-right text-[var(--ink2)]">{pct(x.hold)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card p-5">
        <h3 className="mb-1 text-[14px] font-semibold">Each period&apos;s end value, by the day it started</h3>
        <Legend />
        <LineChart
          t={rows.map((w) => w.start)}
          series={[
            { name: "With the plan", color: C_RULES, values: rows.map((w) => w.rules) },
            { name: "No plan", color: C_PLAIN, values: rows.map((w) => w.noRules) },
            { name: "Just holding", color: C_HOLD, values: rows.map((w) => w.hold), dashed: true },
          ]}
          format={usd}
          height={240}
          dots
        />
      </div>
      <Assumptions items={r.caveats} />
    </>
  );
}

function Legend() {
  return (
    <div className="mb-2 flex flex-wrap gap-4 text-[12px] text-[var(--muted)]">
      {(
        [
          ["With the plan", C_RULES, false],
          ["No plan", C_PLAIN, false],
          ["Just holding", C_HOLD, true],
        ] as const
      ).map(([n, c, d]) => (
        <span key={n} className="flex items-center gap-1.5">
          <svg width="18" height="6" aria-hidden="true">
            <line x1="0" y1="3" x2="18" y2="3" stroke={c} strokeWidth="2" strokeDasharray={d ? "4 3" : undefined} />
          </svg>
          {n}
        </span>
      ))}
    </div>
  );
}

function Assumptions({ items }: { items: string[] }) {
  return (
    <details className="px-1 pb-6 text-[12.5px] leading-relaxed text-[var(--muted)]">
      <summary className="cursor-pointer">
        <Info className="mr-1.5 inline h-3.5 w-3.5" />
        What this replay assumes. The past does not tell you what comes next.
      </summary>
      <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5">
        {items.map((c) => (
          <li key={c}>{c}</li>
        ))}
        <li>
          The record ends on {day(DATA_END)} 2026. Pools here are on {CHAINS[CHAIN_ID].label}, where nobody trades, so the swaps are mainnet&apos;s.
        </li>
      </ul>
    </details>
  );
}

// ---------------------------------------------------------------- chart (plain SVG, crosshair tooltip)

type S = { name: string; color: string; values: number[]; dashed?: boolean };

export function LineChart({
  t,
  series,
  band,
  markers = [],
  format,
  height,
  dots,
}: {
  t: number[];
  series: S[];
  band?: { lo: (number | null)[]; hi: (number | null)[] };
  markers?: number[];
  format: (n: number) => string;
  height: number;
  dots?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver((e) => setW(e[0].contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);

  const pad = { l: 64, r: 12, t: 8, b: 22 };
  const { x, y, yTicks, xTicks } = useMemo(() => {
    const all = series.flatMap((s) => s.values).concat(band ? (band.lo.concat(band.hi).filter((v) => v !== null) as number[]) : []);
    let lo = Math.min(...all);
    let hi = Math.max(...all);
    if (band) {
      // keep the price readable when the range is far wider than the price move (full range)
      const p = series[0].values;
      const pl = Math.min(...p);
      const ph = Math.max(...p);
      lo = Math.max(lo, pl - (ph - pl) * 0.6);
      hi = Math.min(hi, ph + (ph - pl) * 0.6);
    }
    const span = hi - lo || Math.abs(hi) * 0.01 || 1;
    lo -= span * 0.06;
    hi += span * 0.06;
    const t0 = t[0];
    const t1 = t[t.length - 1];
    const x = (v: number) => pad.l + ((v - t0) / (t1 - t0 || 1)) * (w - pad.l - pad.r);
    const y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (height - pad.t - pad.b);
    const yTicks = Array.from({ length: 4 }, (_, i) => lo + ((hi - lo) * (i + 0.5)) / 4);
    const xTicks = Array.from({ length: 5 }, (_, i) => t0 + ((t1 - t0) * i) / 4);
    return { x, y, yTicks, xTicks };
  }, [series, band, t, w, height, pad.l, pad.r, pad.t, pad.b]);

  const path = (vals: (number | null)[]) =>
    vals.reduce((d, v, i) => (v === null ? d : d + `${d === "" || vals[i - 1] === null ? "M" : "L"}${x(t[i]).toFixed(1)},${y(v).toFixed(1)}`), "");

  const bandPath = band
    ? (() => {
        const segs: string[] = [];
        let top: string[] = [];
        let bot: string[] = [];
        const flush = () => {
          if (top.length) segs.push(`M${top.join("L")}L${bot.reverse().join("L")}Z`);
          top = [];
          bot = [];
        };
        band.lo.forEach((lo, i) => {
          const hi = band.hi[i];
          if (lo === null || hi === null) return flush();
          top.push(`${x(t[i]).toFixed(1)},${y(hi).toFixed(1)}`);
          bot.push(`${x(t[i]).toFixed(1)},${y(lo).toFixed(1)}`);
        });
        flush();
        return segs.join("");
      })()
    : "";

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    let best = 0;
    let bd = Infinity;
    t.forEach((v, i) => {
      const d = Math.abs(x(v) - px);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    setHover(best);
  };

  return (
    <div ref={ref} className="relative w-full">
      <svg width={w} height={height} onMouseMove={onMove} onMouseLeave={() => setHover(null)} className="block">
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={w - pad.r} y1={y(v)} y2={y(v)} stroke="var(--line2)" />
            <text x={pad.l - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--muted)">
              {format(v)}
            </text>
          </g>
        ))}
        {xTicks.map((v, i) => (
          <text key={v} x={x(v)} y={height - 6} textAnchor={i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"} fontSize="11" fill="var(--muted)">
            {day(v)}
          </text>
        ))}
        {bandPath && <path d={bandPath} fill={C_RULES} opacity={0.12} />}
        {markers.map((m, i) => (
          <line key={i} x1={x(m)} x2={x(m)} y1={pad.t} y2={height - pad.b} stroke={C_RULES} strokeOpacity={0.25} strokeDasharray="2 3" />
        ))}
        {series.map((s) => (
          <path key={s.name} d={path(s.values)} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray={s.dashed ? "5 4" : undefined} strokeLinejoin="round" />
        ))}
        {dots &&
          series.map((s) => s.values.map((v, i) => <circle key={`${s.name}${i}`} cx={x(t[i])} cy={y(v)} r={4} fill={s.color} stroke="white" strokeWidth={2} />))}
        {hover !== null && (
          <g>
            <line x1={x(t[hover])} x2={x(t[hover])} y1={pad.t} y2={height - pad.b} stroke="var(--muted2)" />
            {series.map((s) => (
              <circle key={s.name} cx={x(t[hover])} cy={y(s.values[hover])} r={4} fill={s.color} stroke="white" strokeWidth={2} />
            ))}
          </g>
        )}
      </svg>
      {hover !== null && (
        <div
          className="pointer-events-none absolute top-1 rounded-[8px] border border-[var(--line)] bg-[var(--white)] px-2.5 py-1.5 text-[12px] shadow-sm"
          style={{ left: Math.min(Math.max(x(t[hover]) + 10, 0), w - 190) }}
        >
          <div className="mb-0.5 text-[var(--muted)]">{new Date(t[hover] * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</div>
          {series.map((s) => (
            <div key={s.name} className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
              <span className="text-[var(--muted)]">{s.name}</span>
              <span className="ml-auto font-semibold">{format(s.values[hover])}</span>
            </div>
          ))}
          {band && band.lo[hover] !== null && (
            <div className="text-[var(--muted)]">
              range {fmt(band.lo[hover]!)}–{fmt(band.hi[hover]!)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
