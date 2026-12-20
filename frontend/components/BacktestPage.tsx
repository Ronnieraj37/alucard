"use client";

// The public backtest: a position and a plan on the left, what they would have done on real swaps on the right. No
// wallet. The whole request is in the address, so a link shows the same thing to anybody.
import { ArrowRight, Check, Link2, Loader2, Search, Sparkles, Workflow } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { type Period, Control, PeriodFields, ReplayResult, RulesInWords, firstPeriod, useReplay } from "@/components/Backtest";
import StrategyEditor from "@/components/StrategyEditor";
import { POOLS, type Pool, fmt, priceRange } from "@/lib/pools";
import { type RealPosition, lookUp } from "@/lib/mainnet";
import { type ReplayRange, historiesFor, rangeTicks } from "@/lib/replay";
import { type Advanced, type Rules, DEFAULT_ADVANCED, TEMPLATES, allErrors, inPool, isValid, validate } from "@/lib/rules";
import { pack, unpack } from "@/lib/share";

const name = (p: Pool) => `${p.base.symbol} / ${p.quote.symbol}`.replace("WETH", "ETH");
/** One pool per pair (for ETH the one that holds plain ETH, so that a plan says "ETH"). */
const PAIRS = POOLS.filter((p) => historiesFor(p).length && (POOLS.find((q) => name(q) === name(p) && q.base.symbol === "ETH") ?? POOLS.find((q) => name(q) === name(p))) === p)
  .sort((a, b) => Number(name(b) === "ETH / USDC") - Number(name(a) === "ETH / USDC"));
const START = PAIRS[0];
const RANGES: [string, ReplayRange][] = [
  ["±5%", { loPct: -5, hiPct: 5 }],
  ["±10%", { loPct: -10, hiPct: 10 }],
  ["±20%", { loPct: -20, hiPct: 20 }],
  ["Full", { full: true }],
];
const PLANS = ["plan", "ladder", "compoundFees", "stopLoss", "trailingStop", "follow"];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type State = { pool: Pool; price: number; range: ReplayRange; rules: Rules; advanced: Advanced; template: string | null; period: Period };

/** A template for a pair and range; null where it makes no sense (leaving a full range, say). */
function build(id: string, pool: Pool, price: number, range: ReplayRange): Rules | null {
  const ticks = rangeTicks(pool, price, range);
  const r = TEMPLATES.find((t) => t.id === id)?.build(pool, price, ticks);
  return r && isValid(validate(pool, r, ticks)) ? r : null;
}

function begin(pool: Pool, range: ReplayRange, template: string): Pick<State, "pool" | "price" | "range" | "rules" | "template"> {
  const price = historiesFor(pool)[0].last;
  const id = [template, ...PLANS].find((t) => build(t, pool, price, range))!;
  return { pool, price, range, rules: build(id, pool, price, range)!, template: id };
}

export default function BacktestPage() {
  const [s, setS] = useState<State>(() => ({ ...begin(START, RANGES[1][1], "plan"), advanced: DEFAULT_ADVANCED, period: { ...firstPeriod(START), days: 180 } }));
  const [editor, setEditor] = useState(false);
  const [ask, setAsk] = useState<string | undefined>();
  const [ready, setReady] = useState(false); // the address is read first, so a shared link is not replayed twice
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const got = unpack(q.get("p"));
    const tpl = q.get("plan");
    if (got) {
      const first = firstPeriod(got.pool);
      setS((x) => ({
        ...x,
        pool: got.pool,
        price: got.price,
        range: got.range,
        rules: got.rules,
        advanced: got.advanced ?? x.advanced,
        template: PLANS.find((id) => same(build(id, got.pool, got.price, got.range), got.rules)) ?? null,
        period: { ...first, days: got.days ?? 180, month: got.month ?? 0, windows: !!got.windows, deposit: got.deposit ?? first.deposit },
      }));
    } else if (tpl && PLANS.includes(tpl)) setS((x) => ({ ...x, ...begin(x.pool, x.range, tpl) }));
    const words = q.get("ask");
    if (words) {
      setAsk(words.slice(0, 500));
      setEditor(true);
    }
    setReady(true);
  }, []);

  const { pool, price, range, rules, period } = s;
  const ticks = useMemo(() => rangeTicks(pool, price, range), [pool, price, range]);
  const problem = allErrors(validate(pool, rules, ticks))[0];
  const link = pack({ pool, price, range, rules, advanced: s.advanced, days: period.days, month: period.month, windows: period.windows, deposit: period.deposit });
  useEffect(() => {
    if (ready) window.history.replaceState(null, "", `?p=${link}`);
  }, [ready, link]);

  const q = useReplay({ pool, price, range, rules, advanced: s.advanced, period, enabled: ready && !problem && period.deposit > 0 });
  const setPosition = (p: Pool, r: ReplayRange) =>
    setS((x) => ({
      ...x,
      // a plan made by hand stays; a ready-made one is made again for the new range
      ...(x.template || p.index !== x.pool.index ? begin(p, r, x.template ?? "plan") : { range: r }),
      ...(p.index !== x.pool.index ? { period: { ...x.period, ...(({ history }) => ({ history }))(firstPeriod(p)) } } : {}),
    }));
  const [lo, hi] = priceRange(pool, ...ticks);

  return (
    <div className="mx-auto max-w-[1240px] px-4 pb-16 pt-6">
      <div className="bt">
        <aside className="bt-side flex flex-col gap-3">
          <section className="card flex flex-col gap-4 p-5">
            <h2 className="bt-h">The position</h2>
            <Control label="Pair">
              <div className="flex flex-wrap gap-1.5">
                {PAIRS.map((p) => (
                  <button key={p.index} className="chip tap" data-on={p.index === pool.index} onClick={() => setPosition(p, historiesFor(p)[0].key === "usdc_usdt_001" ? { loPct: -0.1, hiPct: 0.1 } : RANGES[1][1])}>
                    {name(p)}
                  </button>
                ))}
              </div>
            </Control>
            <Control label="Range around the price at the start">
              <div className="flex flex-wrap gap-1.5">
                {RANGES.map(([label, r]) => (
                  <button key={label} className="chip tap" data-on={same(r, range)} onClick={() => setPosition(pool, r)}>
                    {label}
                  </button>
                ))}
                {!RANGES.some(([, r]) => same(r, range)) && !("full" in range) && (
                  <span className="chip tap" data-on>
                    {signed(range.loPct)} to {signed(range.hiPct)}
                  </span>
                )}
              </div>
            </Control>
            <Mine
              onFound={(x) => {
                setPosition(PAIRS.find((p) => name(p) === name(x.pool)) ?? x.pool, x.range);
                if (x.usd && x.usd >= 1) setS((y) => ({ ...y, period: { ...y.period, deposit: x.usd! } }));
              }}
            />
          </section>

          <section className="card flex flex-col gap-3 p-5">
            <h2 className="bt-h">The plan</h2>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="A ready-made plan">
              {PLANS.map((id) => {
                const r = build(id, pool, price, range);
                return (
                  <button key={id} role="radio" aria-checked={s.template === id} className="chip tap" data-on={s.template === id} disabled={!r} onClick={() => r && setS((x) => ({ ...x, rules: r, template: id }))}>
                    {inPool(pool, TEMPLATES.find((t) => t.id === id)!.name)}
                  </button>
                );
              })}
              {!s.template && (
                <span className="chip tap" data-on>
                  Your own
                </span>
              )}
            </div>
            <RulesInWords pool={pool} rules={rules} range={"full" in range ? undefined : [lo, hi]} />
            <p className="text-[12px] text-[var(--muted)]">
              With {pool.base.symbol} at {fmt(price)} {pool.quote.symbol}{price === historiesFor(pool)[0].last ? ", where the record ends" : ""}. In the replay the levels keep their distance from the price.
            </p>
            {problem && <p className="text-[13px] text-[var(--amber)]">{problem}</p>}
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-light !px-3.5 !py-2 text-[13px]" onClick={() => (setAsk(undefined), setEditor(true))}>
                <Workflow className="h-4 w-4" /> Change the steps
              </button>
              <button className="btn btn-light !px-3.5 !py-2 text-[13px]" onClick={() => (setAsk(""), setEditor(true))}>
                <Sparkles className="h-4 w-4" /> Say it in words
              </button>
            </div>
          </section>

          <div className="flex gap-2">
            <Link
              href={`/pool/new?p=${link}`}
              className={`btn btn-dark flex-1 !rounded-[14px] !py-3.5 !text-[15px] ${problem ? "pointer-events-none opacity-40" : ""}`}
              aria-disabled={!!problem}
            >
              Use this plan <ArrowRight className="h-4 w-4" />
            </Link>
            <button
              className="btn btn-light !rounded-[14px] !px-4"
              onClick={() => void navigator.clipboard.writeText(`${window.location.origin}/backtest?p=${link}`).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)))}
              aria-label="Copy a link to this replay"
            >
              {copied ? <Check className="h-4 w-4 text-[var(--sage)]" /> : <Link2 className="h-4 w-4" />} {copied ? "Copied" : "Share"}
            </button>
          </div>
        </aside>

        <div className="flex min-w-0 flex-col gap-3">
          <div className="card flex flex-wrap items-end gap-4 p-3.5">
            <PeriodFields pool={pool} value={period} onChange={(p) => setS((x) => ({ ...x, period: p }))} />
          </div>
          {ready && <ReplayResult q={q} pool={pool} price={price} rules={rules} own={period.history === "own"} />}
        </div>
      </div>

      {editor && (
        <StrategyEditor
          pool={pool}
          price={price}
          rangeLabel={"full" in range ? "Full range" : `${fmt(lo)} – ${fmt(hi)} ${pool.quote.symbol}`}
          initialRules={rules}
          initialAdvanced={s.advanced}
          ticks={ticks}
          saveLabel="Replay it"
          ask={ask}
          onClose={() => setEditor(false)}
          onSave={(r, advanced) => {
            setS((x) => ({ ...x, rules: r, advanced, template: PLANS.find((id) => same(build(id, pool, price, range), r)) ?? null }));
            setEditor(false);
          }}
        />
      )}
    </div>
  );
}

const signed = (n: number) => `${n < 0 ? "−" : "+"}${Math.abs(n) >= 10 ? Math.abs(n).toFixed(0) : Math.abs(n).toFixed(1)}%`;

/** Start from a real position: its number, as Uniswap shows it. */
function Mine({ onFound }: { onFound: (p: RealPosition) => void }) {
  const [version, setVersion] = useState<3 | 4>(4);
  const [id, setId] = useState("");
  const [state, setState] = useState<{ busy?: boolean; text?: string; bad?: boolean }>({});
  const find = async () => {
    if (!id || state.busy) return;
    setState({ busy: true });
    try {
      const p = await lookUp(version, BigInt(id));
      onFound(p);
      setState({ text: `Loaded #${id}${p.usd ? `, worth about $${p.usd.toLocaleString("en-US")} today` : ""}${p.closed ? ". It is closed, so the deposit stays as it was" : ""}.` });
    } catch (e) {
      const text = (e as Error).message;
      setState({ bad: true, text: /^(There is|That position)/.test(text) ? text : "Ethereum could not be read just now. Try again in a moment." });
    }
  };
  return (
    <Control label="Or a real one, by its number on Ethereum">
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void find();
        }}
      >
        <select className="input !w-auto" aria-label="Uniswap version" value={version} onChange={(e) => setVersion(Number(e.target.value) as 3 | 4)}>
          <option value={4}>v4</option>
          <option value={3}>v3</option>
        </select>
        <input className="input min-w-0 flex-1" inputMode="numeric" aria-label="Position number" placeholder="e.g. 1357144" value={id} onChange={(e) => setId(e.target.value.replace(/\D/g, "").slice(0, 12))} />
        <button className="btn btn-light !px-3" aria-label="Look it up" disabled={!id || state.busy}>
          {state.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
        </button>
      </form>
      {state.text && (
        <p role="status" className={`mt-1.5 text-[12.5px] ${state.bad ? "text-[var(--amber)]" : "text-[var(--muted)]"}`}>
          {state.text}
        </p>
      )}
    </Control>
  );
}
