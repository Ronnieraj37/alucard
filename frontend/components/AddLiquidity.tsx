"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, ChevronDown, Droplets, Fuel, Pencil, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { type Abi, type PublicClient, formatUnits } from "viem";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import StrategyEditor from "@/components/StrategyEditor";
import { Menu, PoolIcons, TokenBox, TxLine } from "@/components/ui";
import { runCostNow, smallestSensible, suggestMaxCost, usdOf } from "@/lib/autopilot";
import { faucetAbi, ruleBookAbi } from "@/lib/generated/abis";
import { planMix } from "@/lib/mix";
import { useOpenPosition } from "@/lib/open";
import {
  CORE,
  MIN_POSITION_USD,
  POOLS,
  floorTo,
  fmt,
  liquidityFor,
  maxUsable,
  minUsable,
  poolByIndex,
  priceAtTick,
  priceRange,
  rangeAround,
  sqrtFromX96,
  tickAtPrice,
  toRaw,
} from "@/lib/pools";
import { routeLabel } from "@/lib/quote";
import { type Advanced, type LaneId, type Rules, DEFAULT_ADVANCED, allErrors, backLaneOf, describeLane, emptyRules, has, isValid, laneTitle, validate, whenClause } from "@/lib/rules";
import { useConnectWallet, useTokenBalance, useTx } from "@/lib/tx";

type Preset = "2" | "5" | "15" | "full";

export default function AddLiquidity() {
  const router = useRouter();
  const connectWallet = useConnectWallet();
  const { address, isConnected } = useAccount();
  const client = usePublicClient() as PublicClient;
  const [poolIndex, setPoolIndex] = useState(POOLS[0].index);
  const pool = poolByIndex(poolIndex)!;
  const [poolMenu, setPoolMenu] = useState(false);

  const { data: state } = useReadContract({ address: CORE.ruleBook, abi: ruleBookAbi, functionName: "poolState", args: [poolIndex], query: { refetchInterval: 15_000 } });
  const tick = state ? Number(state[1]) : undefined;
  const sp = state ? sqrtFromX96(state[0]) : undefined;
  const price = tick !== undefined ? priceAtTick(pool, tick) : 0;

  // ---------------- range
  const [preset, setPreset] = useState<Preset | null>("5");
  const [ticks, setTicks] = useState<[number, number] | null>(null);
  useEffect(() => {
    if (tick !== undefined && preset) setTicks(rangeAround(pool, tick, preset === "full" ? "full" : Number(preset)));
  }, [tick === undefined, preset, poolIndex]); // eslint-disable-line react-hooks/exhaustive-deps
  const [tl, tu] = ticks ?? [0, 0];
  const full = !!ticks && tl === minUsable(pool.key.tickSpacing) && tu === maxUsable(pool.key.tickSpacing);
  const [lo, hi] = ticks ? priceRange(pool, tl, tu) : [0, 0];

  const setPrice = (which: "lo" | "hi", text: string) => {
    const v = parseFloat(text);
    if (!(v > 0) || !ticks) return;
    const s = pool.key.tickSpacing;
    const t = tickAtPrice(pool, v);
    const other = tickAtPrice(pool, which === "lo" ? hi : lo);
    const a = Math.max(minUsable(s), floorTo(Math.min(t, other), s));
    const b = Math.min(maxUsable(s), floorTo(Math.max(t, other), s) + s);
    if (b > a) {
      setTicks([a, b]);
      setPreset(null);
    }
  };

  // ---------------- amounts: any of the two, in any mix. What does not fit the range is swapped first.
  const [texts, setTexts] = useState({ base: "", quote: "" });
  const [amtBase, amtQuote] = [parseFloat(texts.base) || 0, parseFloat(texts.quote) || 0];
  const base0 = pool.base.address === pool.token0.address;
  const [raw0, raw1] = base0
    ? [toRaw(amtBase, pool.base.decimals), toRaw(amtQuote, pool.quote.decimals)]
    : [toRaw(amtQuote, pool.quote.decimals), toRaw(amtBase, pool.base.decimals)];
  const balBase = useTokenBalance(pool.base);
  const balQuote = useTokenBalance(pool.quote);
  const entered = amtBase > 0 || amtQuote > 0;
  const short = (balBase !== undefined && toRaw(amtBase, pool.base.decimals) > balBase) || (balQuote !== undefined && toRaw(amtQuote, pool.quote.decimals) > balQuote);

  const plan = useQuery({
    queryKey: ["mix", poolIndex, tl, tu, String(raw0), String(raw1)],
    enabled: entered && !!ticks && tl < tu && !!client,
    staleTime: 10_000,
    refetchInterval: 20_000,
    placeholderData: (x) => x,
    queryFn: async () => {
      const mix = await planMix(client, pool, [tl, tu], raw0, raw1);
      const human = (raw: bigint, t: typeof pool.token0) => Number(raw) / 10 ** t.decimals;
      const [usdIn, usdUsed] = await Promise.all(
        [
          [raw0, raw1],
          [mix.use0, mix.use1],
        ].map(async ([a, b]) => ((await usdOf(client, pool.token0, a)) ?? 0) + ((await usdOf(client, pool.token1, b)) ?? 0)),
      );
      const swap = mix.swap;
      const swapCost = swap ? ((await usdOf(client, swap.tokenIn, swap.amountIn)) ?? 0) - ((await usdOf(client, swap.tokenOut, swap.out)) ?? 0) : 0;
      const [u0, u1] = [human(mix.use0, pool.token0), human(mix.use1, pool.token1)];
      return { mix, usdIn, usdUsed, swapCost, base: base0 ? u0 : u1, quote: base0 ? u1 : u0 };
    },
  });
  const m = entered ? plan.data : undefined;
  /** Fill in the other token so that no swap is needed, as Uniswap does. */
  const match = (side: "base" | "quote") => {
    if (sp === undefined || !ticks) return;
    const [tok, other, amount] = side === "base" ? [pool.base, pool.quote, amtBase] : [pool.quote, pool.base, amtQuote];
    const one = (t: typeof tok) => liquidityFor(sp, tl, tu, 10 ** t.decimals, t.address === pool.token0.address);
    const need = (amount * one(tok)) / one(other);
    if (isFinite(need)) setTexts(side === "base" ? { base: texts.base, quote: trim(need) } : { base: trim(need), quote: texts.quote });
  };

  // ---------------- strategy (optional)
  const [rulesOn, setRulesOn] = useState(false);
  const [rules, setRules] = useState<Rules>(emptyRules());
  const [advanced, setAdvanced] = useState<Advanced>(DEFAULT_ADVANCED);
  const [editor, setEditor] = useState(false);
  const hasRules = !!rules.down.trigger || !!rules.up.trigger;
  // the range can change after the strategy was set (a move coming back "into this range", say): check again
  const ruleCheck = rulesOn && hasRules ? validate(pool, rules, [tl, tu]) : null;
  const ruleProblem = ruleCheck && !isValid(ruleCheck) ? allErrors(ruleCheck)[0] : null;
  useEffect(() => {
    setRules(emptyRules());
  }, [poolIndex]);

  // ---------------- what its runs cost, and the limit the user signs
  const cost = useQuery({ queryKey: ["run-cost", JSON.stringify(rules)], enabled: rulesOn && hasRules && !!client, staleTime: 30_000, queryFn: () => runCostNow(client, rules) });
  const maxCost = advanced.maxCostUsd || suggestMaxCost(cost.data ?? 0);
  const tooSmall = rulesOn && hasRules && !!m && m.usdUsed < MIN_POSITION_USD;
  const thin = rulesOn && hasRules && !!m && !tooSmall && cost.data !== undefined && m.usdUsed < smallestSensible(cost.data);

  // ---------------- submit
  const tx = useTx();
  const open = useOpenPosition(tx);
  const rangeLabel = full ? "Full range" : `${fmt(lo)} – ${fmt(hi)} ${pool.quote.symbol}`;
  const amountsLabel = m ? `${fmt(m.base)} ${pool.base.symbol} + ${fmt(m.quote)} ${pool.quote.symbol}` : "";
  const swapped = (a: bigint, b: bigint) => {
    const [t0, t1] = [formatUnits(a, pool.token0.decimals), formatUnits(b, pool.token1.decimals)];
    setTexts(base0 ? { base: t0, quote: t1 } : { base: t1, quote: t0 });
  };
  const submit = async () => {
    const ok = await tx.run(() => open({ pool, range: [tl, tu], have0: raw0, have1: raw1, rules: rulesOn && hasRules ? rules : undefined, adv: advanced, onSwapped: swapped }), "Position opened");
    if (ok) router.push("/pool");
  };

  const buttonText = !isConnected
    ? "Connect wallet"
    : !entered
      ? "Enter an amount"
      : short
        ? "Not enough balance"
        : rulesOn && !hasRules
          ? "Set a strategy, or turn it off"
          : tooSmall
            ? `A strategy needs $${MIN_POSITION_USD} or more`
            : !m
              ? "Finding the best way in…"
              : rulesOn
                ? "Open with this strategy"
                : "Open position";
  const broke = isConnected && balBase !== undefined && balQuote !== undefined && balBase === 0n && balQuote === 0n;
  const drip = () => tx.run(() => tx.send("Get test tokens", { address: CORE.faucet, abi: faucetAbi as Abi, functionName: "drip", args: [] }), "Test tokens sent to your wallet");

  return (
    <div className="mx-auto flex max-w-[520px] flex-col gap-3 px-4 py-8">
      <div className="mb-2 flex items-end justify-between">
        <div>
          <h1 className="page-h sm">New position</h1>
        </div>
        <button className="text-[13px] text-[var(--muted)] hover:text-[var(--ink)]" onClick={() => router.push("/pool")}>
          Cancel
        </button>
      </div>

      <div className="card flex flex-col gap-5 p-5">
        {/* pool */}
        <div>
          <div className="label mb-2">Pair</div>
          <button className="flex w-full items-center gap-3 rounded-[12px] border border-[var(--line)] px-3 py-2.5 hover:border-[var(--ink)]" onClick={() => setPoolMenu(true)}>
            <PoolIcons pool={pool} />
            <span className="font-semibold">
              {pool.base.symbol} / {pool.quote.symbol}
            </span>
            <span className="rounded bg-[var(--line2)] px-1.5 py-0.5 text-[12px] font-semibold">{pool.key.fee / 10_000}%</span>
            <ChevronDown className="ml-auto h-4 w-4 text-[var(--muted)]" />
          </button>
          <div className="mt-1.5 text-[12px] text-[var(--muted)]">
            Current price: <b className="text-[var(--ink)]">{price > 0 ? `${fmt(price)} ${pool.quote.symbol}` : "loading…"}</b> per {pool.base.symbol}
          </div>
        </div>

        {/* range */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <div className="label">Price range</div>
            <div className="flex gap-1">
              {(
                [
                  ["2", "±2%"],
                  ["5", "±5%"],
                  ["15", "±15%"],
                  ["full", "Full"],
                ] as [Preset, string][]
              ).map(([id, label]) => (
                <button key={id} className="chip" data-on={preset === id} onClick={() => setPreset(id)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <PriceBox label="Low price" value={full ? "0" : price > 0 ? lo : "—"} quote={pool.quote.symbol} base={pool.base.symbol} onCommit={(t) => setPrice("lo", t)} />
            <PriceBox label="High price" value={full ? "∞" : price > 0 ? hi : "—"} quote={pool.quote.symbol} base={pool.base.symbol} onCommit={(t) => setPrice("hi", t)} />
          </div>
        </div>

        {/* the strategy: the point of Alucard, so it comes before the deposit */}
        <div className={`strat ${rulesOn && hasRules ? "on" : ""}`}>
          <div className="flex items-start gap-3">
            <span className="strat-ic">
              <Sparkles className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[15px] font-semibold">Strategy</div>
              {!(rulesOn && hasRules) && (
                <div className="text-[13px] text-[var(--muted)]">Say what should happen while you are away, or build it step by step. You can also add one later.</div>
              )}
              {rulesOn && hasRules && (
                <div className="mt-1.5 flex flex-col gap-1">
                  {(["down", "up"] as LaneId[]).map((lane) => {
                    const text = describeLane(pool, lane, rules[lane], rules.plan);
                    const back = rules.plan && has(rules[lane], "move") ? rules.plan.back[backLaneOf(lane)] : null;
                    return text ? (
                      <div key={lane} className="text-[13px] text-[var(--ink2)]">
                        <span className={`font-semibold ${lane === "up" ? "text-[var(--sage)]" : "text-[var(--rose)]"}`}>{laneTitle(pool, lane, rules[lane])}: </span>
                        {text}
                        {back?.trigger && ` It comes back when ${whenClause(pool, backLaneOf(lane), back)}.`}
                      </div>
                    ) : null;
                  })}
                  {ruleProblem ? (
                    <div className="text-[12px] text-[var(--amber)]">⚠ {ruleProblem}</div>
                  ) : (
                    <div className="mt-1 flex items-start gap-1.5 text-[12.5px] leading-relaxed text-[var(--muted)]">
                      <Fuel className="mt-[3px] h-3.5 w-3.5 shrink-0" />
                      <span>
                        You keep the position in your wallet. A run costs its gas, {cost.data === undefined ? "…" : `about ${usd(cost.data)} today`} and never over {usd(maxCost)}, plus our fee: 0.15% of an exit, 0.05% of a move or re-range, 2% of fees put back ($100 at most).
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              className={`btn ${rulesOn && hasRules ? "btn-light" : "btn-dark"} !py-2`}
              onClick={() => {
                setRulesOn(true);
                setEditor(true);
              }}
            >
              <Pencil className="h-3.5 w-3.5" /> {rulesOn && hasRules ? "Edit strategy" : "Build a strategy"}
            </button>
            {rulesOn && (
              <button className="btn btn-light !py-2" onClick={() => setRulesOn(false)}>
                Remove it
              </button>
            )}
          </div>
        </div>

        {/* amounts */}
        <div className="flex flex-col gap-1.5">
          <div className="mb-0.5 flex items-center justify-between">
            <div className="label">Deposit</div>
            {(broke || short) && (
              <button className="flex items-center gap-1 text-[12px] font-medium text-[var(--ink)] underline-offset-2 hover:underline" onClick={drip} disabled={tx.state.busy}>
                <Droplets className="h-3.5 w-3.5" /> Get test tokens
              </button>
            )}
          </div>
          <TokenBox label={pool.base.symbol} token={pool.base} value={texts.base} onChange={(t) => setTexts((x) => ({ ...x, base: t }))} balance={num(balBase, pool.base.decimals)} />
          <TokenBox label={pool.quote.symbol} token={pool.quote} value={texts.quote} onChange={(t) => setTexts((x) => ({ ...x, quote: t }))} balance={num(balQuote, pool.quote.decimals)} />
          <div className="flex items-center justify-between gap-3 px-1 text-[12px] text-[var(--muted)]">
            <span>Put in either token, or both in any mix.</span>
            {entered && (amtBase > 0) !== (amtQuote > 0) && !full && (
              <button className="shrink-0 underline decoration-[var(--line)] underline-offset-4 hover:text-[var(--ink)]" onClick={() => match(amtBase > 0 ? "base" : "quote")}>
                Match without swapping
              </button>
            )}
          </div>
          {m && !short && (
            <div className="mt-1 flex flex-col gap-1.5 rounded-[14px] bg-[var(--line2)] p-3 text-[12.5px] text-[var(--ink2)]" data-testid="plan">
              {m.mix.swap && (
                <div className="flex items-start gap-2">
                  <ArrowRightLeft className="mt-[3px] h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                  <span>
                    First swaps {fmt(Number(m.mix.swap.amountIn) / 10 ** m.mix.swap.tokenIn.decimals)} {m.mix.swap.tokenIn.symbol} for {fmt(Number(m.mix.swap.out) / 10 ** m.mix.swap.tokenOut.decimals)} {m.mix.swap.tokenOut.symbol}
                    <span className="text-[var(--muted)]">
                      {" "}
                      · best of our routes: {routeLabel(m.mix.swap)} · costs {usd(Math.max(0, m.swapCost))}
                    </span>
                  </span>
                </div>
              )}
              <div className="flex items-start gap-2">
                <Droplets className="mt-[3px] h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                <span>
                  {m.mix.swap ? "Then puts" : "Puts"} {amountsLabel} into the range, {usd(m.usdUsed)}.
                  {m.usdIn - Math.max(0, m.swapCost) - m.usdUsed > 0.01 && <span className="text-[var(--muted)]"> About {usd(m.usdIn - Math.max(0, m.swapCost) - m.usdUsed)} stays in your wallet.</span>}
                </span>
              </div>
            </div>
          )}
          {thin && (
            <p className="px-1 text-[12px] text-[var(--amber)]">
              For a position this small, gas is a large part of what a run moves. Keepers may wait for a cheaper moment; {usd(smallestSensible(cost.data!))} or more runs reliably.
            </p>
          )}
        </div>

        <button
          className="btn btn-dark w-full !rounded-[14px] !py-3.5 !text-[15px]"
          disabled={isConnected && (!m || short || tx.state.busy || tooSmall || (rulesOn && (!hasRules || !!ruleProblem)))}
          onClick={isConnected ? submit : connectWallet}
        >
          {tx.state.busy ? tx.state.message : buttonText}
        </button>
        {!tx.state.busy && <TxLine state={tx.state} />}
      </div>

      {poolMenu && (
        <Menu
          items={POOLS}
          onClose={() => setPoolMenu(false)}
          onPick={(p) => {
            setPoolIndex(p.index);
            setPreset("5");
            setTexts({ base: "", quote: "" });
            setPoolMenu(false);
          }}
          render={(p) => (
            <>
              <PoolIcons pool={p} />
              <span className="font-semibold">
                {p.base.symbol} / {p.quote.symbol}
              </span>
              <span className="rounded bg-[var(--line2)] px-1.5 py-0.5 text-[12px] font-semibold">{p.key.fee / 10_000}%</span>
            </>
          )}
        />
      )}

      {editor && (
        <StrategyEditor
          pool={pool}
          price={price}
          rangeLabel={rangeLabel}
          amountsLabel={amountsLabel}
          initialRules={rules}
          initialAdvanced={advanced}
          ticks={[tl, tu]}
          tick={tick}
          saveLabel="Use this strategy"
          range={full ? { full: true } : { loPct: (lo / price - 1) * 100, hiPct: (hi / price - 1) * 100 }}
          onClose={() => {
            setEditor(false);
            if (!hasRules) setRulesOn(false);
          }}
          onSave={(r, a) => {
            setRules(r);
            setAdvanced(a);
            setRulesOn(true);
            setEditor(false);
          }}
        />
      )}
    </div>
  );
}

function PriceBox({ label, value, quote, base, onCommit }: { label: string; value: number | string; quote: string; base: string; onCommit: (t: string) => void }) {
  const shown = typeof value === "number" ? (value >= 1000 ? value.toFixed(2) : String(Number(value.toPrecision(6)))) : value;
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  return (
    <div className="rounded-[12px] bg-[var(--paper)] p-3 text-center shadow-[inset_0_0_0_1px_var(--line2)]">
      <div className="text-[12px] text-[var(--muted)]">{label}</div>
      <input
        className="w-full bg-transparent text-center text-[20px] font-semibold outline-none"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => onCommit(text)}
        onKeyDown={(e) => e.key === "Enter" && onCommit(text)}
      />
      <div className="text-[12px] text-[var(--muted)]">
        {quote} per {base}
      </div>
    </div>
  );
}

/** Dollars, with enough digits to say something about a small cost. */
const usd = (n: number) => (n === 0 ? "$0" : n < 0.005 ? `$${n.toPrecision(1)}` : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

const num = (raw: bigint | undefined, decimals: number) => (raw === undefined ? undefined : Number(raw) / 10 ** decimals);
function trim(n: number) {
  if (!isFinite(n)) return "";
  if (n === 0) return "0";
  return n >= 1 ? String(Number(n.toPrecision(8))) : String(Number(n.toPrecision(6)));
}
