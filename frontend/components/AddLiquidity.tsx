"use client";

import { useAppKit } from "@reown/appkit/react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, ChevronDown, ChevronRight, CircleCheck, Droplets, Fuel, Loader2, Plus, ShieldCheck, Workflow } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { type PublicClient } from "viem";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import StrategyEditor from "@/components/StrategyEditor";
import { AskList, AskPreview, BandNote, Menu, PoolIcons, TokenBox, TxLine } from "@/components/ui";
import { openAsks, remix, runCostNow, smallestSensible, suggestMaxCost, usdOf } from "@/lib/autopilot";
import { CHAIN_ID } from "@/lib/chain";
import { ruleBookAbi } from "@/lib/generated/abis";
import { planMix } from "@/lib/mix";
import { hideProblems, shellOf } from "@/lib/hidden";
import { useOpenPosition } from "@/lib/open";
import { SEAL_PLAN } from "@/lib/desk";
import { PRIVATE } from "@/lib/private";
import { HideSwitch } from "@/components/private/common";
import {
  CORE,
  MIN_POSITION_USD,
  POOLS,
  type Pool,
  dollars,
  floorTo,
  fmt,
  isFull,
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
import { rangeTicks } from "@/lib/replay";
import { type Shared, unpack } from "@/lib/share";
import { type Advanced, type Rules, DEFAULT_ADVANCED, LANES, TEMPLATES, allErrors, atPrices, backLaneOf, describeLane, emptyRules, has, inPool, isValid, laneTitle, planFingerprint, rescale, validate, whenClause } from "@/lib/rules";
import Backtest from "@/components/Backtest";
import { useTokenBalance, useTx } from "@/lib/tx";
import { FEE_TEXT } from "@/lib/facts";
import { useReturning } from "@/lib/returning";

type Preset = "2" | "5" | "15" | "full";
/** The plans offered in one tap (templates from lib/rules). The rest, and building your own, are in the editor. */
const QUICK = ["plan", "otherPool", "stopLoss", "takeProfit", "trailingStop"];

/** No pair is chosen for the user: the form starts empty, with only the pair to pick. A new pair starts a fresh form. */
export default function AddLiquidity() {
  const [poolIndex, setPoolIndex] = useState<number | null>(null);
  // a plan brought from a wallet check (or from somebody's link): its pair, range and steps
  const [shared, setShared] = useState<Shared | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const s = unpack(q.get("p"));
    if (!s) return;
    setShared(s);
    setPoolIndex(s.pool.index);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  const pool = poolIndex === null ? null : poolByIndex(poolIndex)!;
  return pool ? <Form key={pool.index} pool={pool} shared={shared?.pool.index === pool.index ? shared : null} onPool={setPoolIndex} /> : <Empty onPick={setPoolIndex} />;
}

/** The page: one card, centred; when a condition is attached it makes room for the panel beside it. */
function Stage({ open, children }: { open: boolean; children: React.ReactNode }) {
  const router = useRouter();
  return (
    <div className="np-wrap" data-open={open}>
      <div className="mb-3 flex items-end justify-between">
        <h1 className="page-h sm">New position</h1>
        <button className="text-[13px] text-[var(--muted)] hover:text-[var(--ink)]" onClick={() => router.push("/pool")}>
          Cancel
        </button>
      </div>
      <div className="np-stage">{children}</div>
    </div>
  );
}

/** Before a pair is picked: the same form, empty, with only the pair to choose. */
function Empty({ onPick }: { onPick: (index: number) => void }) {
  const [menu, setMenu] = useState(false);
  const blank = (label: string) => (
    <div className="rounded-[12px] bg-[var(--paper)] p-3 text-center shadow-[inset_0_0_0_1px_var(--line2)]">
      <div className="text-[12px] text-[var(--muted)]">{label}</div>
      <div className="text-[20px] font-semibold text-[var(--muted2)]">—</div>
      <div className="text-[12px] invisible">.</div>
    </div>
  );
  return (
    <Stage open={false}>
      <div className="card np-card flex flex-col gap-4 p-5">
        <section>
          <div className="label mb-2">Pair</div>
          <div className="relative">
            <button
              className="flex w-full items-center gap-3 rounded-[12px] border border-[var(--line)] px-3 py-2.5 hover:border-[var(--ink)]"
              aria-haspopup="listbox"
              aria-expanded={menu}
              onClick={() => setMenu((x) => !x)}
            >
              <span className="font-medium">Select a pair</span>
              <ChevronDown className={`ml-auto h-4 w-4 text-[var(--muted)] transition-transform ${menu ? "rotate-180" : ""}`} />
            </button>
            {menu && <Menu anchored items={POOLS} onClose={() => setMenu(false)} onPick={(p) => onPick(p.index)} render={poolRow} />}
          </div>
          <div className="mt-1.5 text-[12px] text-[var(--muted)]">Pick a pair to see its price.</div>
        </section>
        <section aria-disabled className="opacity-60">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="label">Price range</div>
            <div className="flex flex-wrap gap-1">
              {["±2%", "±5%", "±15%", "Full"].map((x) => (
                <button key={x} className="chip" disabled>
                  {x}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {blank("Low price")}
            {blank("High price")}
          </div>
        </section>
        <section aria-disabled className="flex flex-col gap-1.5 opacity-60">
          <div className="label mb-0.5">Deposit</div>
          {[0, 1].map((i) => (
            <div key={i} className="rounded-[12px] bg-[var(--paper)] p-4 text-[30px] font-medium text-[var(--muted2)] shadow-[inset_0_0_0_1px_var(--line2)]">
              0
            </div>
          ))}
        </section>
        <button className="btn btn-dark w-full !rounded-[14px] !py-3.5 !text-[15px]" disabled>
          Choose a pair first
        </button>
      </div>
    </Stage>
  );
}

function Form({ pool, shared, onPool }: { pool: Pool; shared: Shared | null; onPool: (index: number) => void }) {
  const router = useRouter();
  const { open: connect } = useAppKit();
  const { address, isConnected } = useAccount();
  const returning = useReturning();
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  const poolIndex = pool.index;
  const [poolMenu, setPoolMenu] = useState(false);

  const { data: state, isError: noPrice } = useReadContract({ chainId: CHAIN_ID, address: CORE.ruleBook, abi: ruleBookAbi, functionName: "poolState", args: [poolIndex], query: { refetchInterval: 15_000 } });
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
  const full = !!ticks && isFull(pool, tl, tu);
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

  // ---------------- amounts: type one and the other fills itself in, as on Uniswap. Change that one too and the two no
  // longer fit the range: then (and only then) part of one is swapped for the other first.
  type Side = "base" | "quote";
  const [typed, setTyped] = useState({ base: "", quote: "" });
  const [lead, setLead] = useState<Side>("base"); // the box the user typed in; the other follows it
  const [own, setOwn] = useState(false); // both boxes are the user's own amounts
  const one = (t: typeof pool.token0) => (sp === undefined || !ticks ? NaN : liquidityFor(sp, tl, tu, 10 ** t.decimals, t.address === pool.token0.address));
  // a range beside today's price holds only one of the two tokens: only that box is shown
  const only: Side | null = !ticks || sp === undefined ? null : !isFinite(one(pool.base)) ? "quote" : !isFinite(one(pool.quote)) ? "base" : null;
  const follow = (side: Side) => {
    const amount = parseFloat(typed[side]);
    const [tok, other] = side === "base" ? [pool.base, pool.quote] : [pool.quote, pool.base];
    return amount > 0 ? trim(+((amount * one(tok)) / one(other)).toFixed(other.decimals)) : "";
  };
  const texts = only
    ? { base: "", quote: "", [only]: typed[only] }
    : own
      ? typed
      : lead === "base"
        ? { base: typed.base, quote: follow("base") }
        : { base: follow("quote"), quote: typed.quote };
  const swaps = own && !only; // only amounts the user chose themselves can need a swap
  const type = (side: Side, text: string) => {
    const next = { ...texts, [side]: text };
    const mine = !only && (own || (side !== lead && parseFloat(typed[lead]) > 0)) && !!(next.base || next.quote);
    setOwn(mine);
    setTyped(mine ? next : { base: "", quote: "", [side]: text });
    if (!mine) setLead(side);
  };
  /** Back to amounts that fit each other, from the one that was typed first. */
  const refit = () => {
    if (!(parseFloat(typed[lead]) > 0)) setLead(lead === "base" ? "quote" : "base");
    setOwn(false);
  };
  const [amtBase, amtQuote] = [parseFloat(texts.base) || 0, parseFloat(texts.quote) || 0];
  const base0 = pool.base.address === pool.token0.address;
  const [raw0, raw1] = base0
    ? [toRaw(texts.base, pool.base.decimals), toRaw(texts.quote, pool.quote.decimals)]
    : [toRaw(texts.quote, pool.quote.decimals), toRaw(texts.base, pool.base.decimals)];
  const balBase = useTokenBalance(pool.base);
  const balQuote = useTokenBalance(pool.quote);
  const entered = amtBase > 0 || amtQuote > 0;
  const shortBase = balBase !== undefined && toRaw(texts.base, pool.base.decimals) > balBase;
  const shortQuote = balQuote !== undefined && toRaw(texts.quote, pool.quote.decimals) > balQuote;
  const short = shortBase || shortQuote;
  // the token that was filled in is not there: say how to go on with the other one alone
  const lacks = own || only || shortBase === shortQuote ? null : lead === "base" && shortQuote ? [pool.quote, pool.base] : lead === "quote" && shortBase ? [pool.base, pool.quote] : null;

  const plan = useQuery({
    queryKey: ["mix", poolIndex, tl, tu, String(raw0), String(raw1), swaps],
    enabled: entered && !!ticks && tl < tu && !!client,
    staleTime: 10_000,
    refetchInterval: 20_000,
    queryFn: async () => {
      const mix = swaps ? await planMix(client, pool, [tl, tu], raw0, raw1) : await remix(client, pool, [tl, tu], raw0, raw1);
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
  // ---------------- plan (optional)
  const [rules, setRules] = useState<Rules>(emptyRules());
  const [advanced, setAdvanced] = useState<Advanced>(DEFAULT_ADVANCED);
  const [editor, setEditor] = useState(false);
  const [replayOpen, setReplayOpen] = useState(false);
  const [tested, setTested] = useState<{ hash: string; approx: boolean } | null>(null);
  const [fromBacktest, setFromBacktest] = useState(false);
  const hasRules = !!rules.down.trigger || !!rules.up.trigger;
  // the range can change after the plan was set (a move coming back "into this range", say): check again
  const ruleCheck = hasRules ? validate(pool, rules, [tl, tu]) : null;
  if (ruleCheck && rules.hidden) ruleCheck.advice.push(...hideProblems(pool, rules));
  const ruleProblem = ruleCheck && !isValid(ruleCheck) ? allErrors(ruleCheck)[0] : null;
  const [quick, setQuick] = useState<string | null>(null);
  const [cond, setCond] = useState(false);

  // ---------------- what its runs cost, and the limit the user signs (resolved before testing & signing)
  const cost = useQuery({ queryKey: ["run-cost", JSON.stringify(rules)], enabled: hasRules && !!client, staleTime: 30_000, refetchInterval: 60_000, queryFn: () => runCostNow(client, rules) });
  // unknown until today's cost is read: never a limit made from nothing (opening then reads it first, see withMaxCost)
  const maxCost = advanced.maxCostUsd || (cost.data === undefined ? 0 : suggestMaxCost(cost.data));
  const effectiveAdv = hasRules && maxCost > 0 ? { ...advanced, maxCostUsd: maxCost } : advanced;
  const currentHash = hasRules && ticks && !ruleProblem ? planFingerprint(pool, rules, effectiveAdv, [tl, tu]) : "";
  const matched = !!currentHash && tested?.hash === currentHash;

  // a shared plan, once today's price is known: its levels keep their distance from the price
  const [brought, setBrought] = useState(shared);
  useEffect(() => {
    if (!brought || !(price > 0)) return;
    const t = rangeTicks(pool, price, brought.range);
    setPreset(null);
    setTicks(t);
    setRules((now) => ({ ...rescale(pool, brought.rules, price / brought.price), hidden: !!brought.rules.hidden || now.hidden }));
    setAdvanced(brought.advanced ?? DEFAULT_ADVANCED);
    setCond(true);
    setFromBacktest(!brought.rules.hidden);
    setBrought(null);
  }, [brought, price, pool]);
  /** A one-tap plan for this pair and range; null where it makes no sense (leaving a full range, say). */
  const quickRules = (id: string) => {
    const t = ticks && TEMPLATES.find((x) => x.id === id)?.build(pool, price, ticks);
    return t && isValid(validate(pool, t, ticks)) ? t : null;
  };
  const pickQuick = (id: string | null) => {
    setQuick(id);
    setRules((now) => ({ ...((id && quickRules(id)) || emptyRules()), hidden: now.hidden }));
  };
  const detach = () => {
    setCond(false);
    pickQuick(null);
  };

  const tooSmall = hasRules && !!m && m.usdUsed < MIN_POSITION_USD;
  const thin = hasRules && !!m && !tooSmall && cost.data !== undefined && m.usdUsed < smallestSensible(cost.data);

  // ---------------- submit
  const tx = useTx();
  const { open, attach } = useOpenPosition(tx);
  const withRules = hasRules ? rules : undefined;
  // a position that is open while its plan still waits for its confirmation, with what was chosen for it
  const [opened, setOpened] = useState<{ id: bigint; order: Parameters<typeof attach>[1] } | null>(null);
  const [finishing, setFinishing] = useState(false);
  const asks = useQuery({
    queryKey: ["asks", address, poolIndex, tl, tu, JSON.stringify(withRules ?? null), effectiveAdv.maxCostUsd, effectiveAdv.slippagePct, effectiveAdv.expiryDays, String(m?.mix.max0), String(m?.mix.max1)],
    enabled: !!address && !!m && !short && !tx.state.busy && opened === null,
    staleTime: 20_000,
    refetchInterval: false, // asked again when anything in its key changes, or a transaction ends
    placeholderData: (x) => x,
    queryFn: async () => [...(await openAsks(client, { pool, range: [tl, tu], mix: m!.mix, rules: withRules?.hidden ? shellOf(withRules) : withRules, adv: effectiveAdv, owner: address!, chainId: CHAIN_ID, have0: raw0, have1: raw1 }, await tx.canBatch())), ...(withRules?.hidden ? [SEAL_PLAN] : [])],
  });
  const rangeLabel = full ? "Full range" : `${fmt(lo)} – ${fmt(hi)} ${pool.quote.symbol}`;
  const amountsLabel = m ? `${fmt(m.base)} ${pool.base.symbol} + ${fmt(m.quote)} ${pool.quote.symbol}` : "";
  const submit = async () => {
    const order = { pool, range: [tl, tu] as [number, number], rules: withRules, adv: effectiveAdv };
    let id: bigint | undefined;
    const ok = await tx.run(async () => (id = await open({ ...order, have0: raw0, have1: raw1, swap: swaps, onOpened: (x) => setOpened({ id: x, order }) })), "Position opened");
    if (ok) router.push(`/pool/${id}`);
  };
  const finish = async () => {
    setFinishing(true);
    if (await tx.run(() => attach(opened!.id, opened!.order), "Plan is on")) router.push(`/pool/${opened!.id}`);
  };

  // the amounts could not be worked out (a node did not answer, say): say so, and let the button ask again
  const unknown = isConnected && entered && !short && !tooSmall && !ruleProblem && !m;
  const stuck = unknown && plan.isError;
  const waiting = returning || (unknown && (!stuck || plan.isFetching));
  const buttonText = returning
    ? "Finding your wallet…"
    : !isConnected
      ? "Connect wallet"
      : !entered
        ? "Enter an amount"
        : short
          ? `Not enough ${shortBase && shortQuote ? "balance" : shortBase ? pool.base.symbol : pool.quote.symbol}`
          : tooSmall
            ? `A plan needs $${MIN_POSITION_USD} or more`
            : stuck
              ? "Try again"
              : !m
                ? swaps
                  ? "Finding the best swap…"
                  : "One moment…"
                : hasRules
                  ? "Open with this plan"
                  : cond
                    ? "Open without a plan"
                    : "Open position";
  const broke = isConnected && balBase !== undefined && balQuote !== undefined && balBase === 0n && balQuote === 0n;

  if (opened && (finishing || !tx.state.busy))
    return (
      <div className="mx-auto flex max-w-[520px] flex-col gap-3 px-4 py-8">
        <div className="card flex flex-col gap-4 p-5" role="status">
          <CircleCheck className="h-7 w-7 text-[var(--sage)]" />
          <div>
            <h1 className="text-[22px] font-semibold leading-tight">Your position is open. Its plan is not on yet.</h1>
            <p className="mt-2 text-[14px] leading-relaxed text-[var(--ink2)]">One more confirmation in your wallet switches it on.</p>
          </div>
          <button className="btn btn-dark w-full !rounded-[14px] !py-3.5 !text-[15px]" disabled={tx.state.busy} onClick={finish}>
            {tx.state.busy ? tx.state.message : "Switch on the plan"}
          </button>
          <button className="btn btn-light w-full !rounded-[14px] !py-3" disabled={tx.state.busy} onClick={() => router.push(`/pool/${opened.id}`)}>
            Not now, show my position
          </button>
          {!tx.state.busy && <TxLine state={tx.state} />}
        </div>
      </div>
    );

  return (
    <Stage open={cond}>
      {/* the position, as on Uniswap: pair, range, deposit; then, if wanted, a condition for while you are away */}
      <div className="card np-card flex flex-col gap-4 p-5">
        <section>
          <div className="label mb-2">Pair</div>
          <div className="relative">
            <button
              className="flex w-full items-center gap-3 rounded-[12px] border border-[var(--line)] px-3 py-2.5 hover:border-[var(--ink)]"
              aria-haspopup="listbox"
              aria-expanded={poolMenu}
              onClick={() => setPoolMenu((x) => !x)}
            >
              {poolRow(pool)}
              <ChevronDown className={`ml-auto h-4 w-4 text-[var(--muted)] transition-transform ${poolMenu ? "rotate-180" : ""}`} />
            </button>
            {poolMenu && (
              <Menu
                anchored
                items={POOLS}
                current={pool}
                onClose={() => setPoolMenu(false)}
                onPick={(p) => {
                  setPoolMenu(false);
                  if (p.index !== pool.index) onPool(p.index);
                }}
                render={poolRow}
              />
            )}
          </div>
          <div className="mt-1.5 text-[12px] text-[var(--muted)]">
            Current price: <b className="text-[var(--ink)]">{price > 0 ? `${fmt(price)} ${pool.quote.symbol}` : noPrice ? "no answer from the network, trying again…" : "loading…"}</b> per {pool.base.symbol}
          </div>
          <div className="mt-2 empty:hidden">
            <BandNote pool={pool} />
          </div>
        </section>

        {/* range */}
        <section>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="label">Price range</div>
            <div className="flex flex-wrap gap-1">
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
        </section>

        {/* amounts */}
        <section className="flex flex-col gap-1.5">
          <div className="mb-0.5 flex items-center justify-between">
            <div className="label">Deposit</div>
            {(broke || short) && (
              <button className="flex items-center gap-1 text-[12px] font-medium text-[var(--ink)] underline-offset-2 hover:underline" onClick={tx.faucet} disabled={tx.state.busy}>
                <Droplets className="h-3.5 w-3.5" /> Get test tokens
              </button>
            )}
          </div>
          {only !== "quote" && <TokenBox label={pool.base.symbol} token={pool.base} value={texts.base} onChange={(t) => type("base", t)} balance={balBase} />}
          {only !== "base" && <TokenBox label={pool.quote.symbol} token={pool.quote} value={texts.quote} onChange={(t) => type("quote", t)} balance={balQuote} />}
          {only && <p className="px-1 text-[12px] text-[var(--muted)]">At today&apos;s price, this range holds only {only === "base" ? pool.base.symbol : pool.quote.symbol}.</p>}
          {!entered && !only && <p className="px-1 text-[12px] text-[var(--muted)]">Only have one? Put 0 in the other, and part of it is swapped.</p>}
          {lacks && (
            <p className="px-1 text-[12px] text-[var(--muted)]">
              Lower the {lacks[0].symbol} to what you have: part of your {lacks[1].symbol} is then swapped for the rest.
            </p>
          )}
          {m && !short && !swaps && <p className="px-1 text-right text-[12px] text-[var(--muted)]">Worth {usd(m.usdUsed)}</p>}
          {m && !short && swaps && (
            <div className="mt-1 flex flex-col gap-1.5 rounded-[14px] bg-[var(--line2)] p-3 text-[12.5px] text-[var(--ink2)]" data-testid="plan">
              {m.mix.swap && (
                <div className="flex items-start gap-2">
                  <ArrowRightLeft className="mt-[3px] h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                  <span>
                    To fit the range, {fmt(Number(m.mix.swap.amountIn) / 10 ** m.mix.swap.tokenIn.decimals)} {m.mix.swap.tokenIn.symbol} is swapped for {fmt(Number(m.mix.swap.out) / 10 ** m.mix.swap.tokenOut.decimals)} {m.mix.swap.tokenOut.symbol} first.
                    <span className="text-[var(--muted)]">
                      {" "}
                      {routeLabel(m.mix.swap)} · costs {usd(Math.max(0, m.swapCost))}
                    </span>
                  </span>
                </div>
              )}
              <div className="flex items-start gap-2">
                <Droplets className="mt-[3px] h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                <span>
                  {amountsLabel} goes in, {usd(m.usdUsed)}.
                  {m.usdIn - Math.max(0, m.swapCost) - m.usdUsed > 0.01 && <span className="text-[var(--muted)]"> About {usd(m.usdIn - Math.max(0, m.swapCost) - m.usdUsed)} stays in your wallet.</span>}
                </span>
              </div>
            </div>
          )}
          {swaps && (
            <button className="self-end px-1 text-[12px] text-[var(--muted)] underline decoration-[var(--line)] underline-offset-4 hover:text-[var(--ink)]" onClick={refit}>
              No swap: match the amounts for me
            </button>
          )}
          {thin && (
            <p className="px-1 text-[12px] text-[var(--amber)]">
              Small for a plan: gas is a large part of a run, so it may wait. {usd(smallestSensible(cost.data!))} or more runs reliably.
            </p>
          )}
        </section>

        {/* a condition for while you are away: optional, and only once a pair is set */}
        <button className="attach" data-on={cond} aria-expanded={cond} aria-controls="np-panel" disabled={!ticks} onClick={() => (cond ? detach() : setCond(true))}>
          <span className="build-icon">
            <ShieldCheck className="h-4 w-4" />
          </span>
          <span className="min-w-0">
            <span className="block text-[13.5px] font-medium text-[var(--ink)]">{cond ? "Plan" : "Attach a plan"}</span>
            <span className="block text-[12px] leading-snug text-[var(--muted)]">
              {!cond ? "What happens when the price leaves" : hasRules ? (quick ? inPool(pool, TEMPLATES.find((x) => x.id === quick)!.name) : fromBacktest ? "From a wallet check" : "Your own plan") : "Pick one"}
            </span>
          </span>
          <Plus className="attach-x ml-auto h-4 w-4 shrink-0 text-[var(--muted)]" aria-label={cond ? "Remove the condition" : undefined} />
        </button>

        {/* while you are away: beside the card on a wide screen, under the button above on a phone */}
        <div className="np-panel" id="np-panel" data-open={cond} inert={!cond}>
          <div className="np-panel-in">
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <div className="label">While you are away</div>
            </div>
            <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="What happens while you are away">
              {QUICK.map((id, i) => {
                const tpl = TEMPLATES.find((x) => x.id === id)!;
                const fits = !!quickRules(id);
                return <Choice key={id} wide={i === 0} i={i} on={quick === id} name={inPool(pool, tpl.name)} text={fits ? inPool(pool, tpl.short) : "Not for this range"} disabled={!fits} onPick={() => pickQuick(id)} />;
              })}
            </div>
            {/* building your own is a different thing from a one-tap choice: it opens the builder */}
            <div className="np-or" aria-hidden>
              or
            </div>
            <button className="build stag" style={{ "--i": 4 } as React.CSSProperties} data-on={hasRules && quick === null} disabled={!ticks} onClick={() => setEditor(true)}>
              <span className="build-icon">
                <Workflow className="h-4 w-4" />
              </span>
              <span className="min-w-0">
                <span className="block text-[13.5px] font-medium text-[var(--ink)]">{hasRules && quick === null ? (fromBacktest ? "The plan from your wallet check" : "Your own plan") : "Build your own plan"}</span>
                <span className="block text-[12px] leading-snug text-[var(--muted)]">
                  {hasRules && quick === null ? "Open the builder to change it" : "Conditions, templates, or ask Alucard"}
                </span>
              </span>
              <ChevronRight className="ml-auto h-4 w-4 shrink-0 text-[var(--muted)]" />
            </button>
            <div className="mt-3">
              {hasRules && (
                <div className="flex flex-col gap-1 rounded-[12px] bg-[var(--line2)] p-3" aria-live="polite">
                  {LANES.map((lane) => {
                    const text = describeLane(pool, lane, rules[lane], rules.plan);
                    const back = rules.plan && has(rules[lane], "move") ? rules.plan.back[backLaneOf(lane)] : null;
                    return text ? (
                      <div key={lane} className="text-[13px] text-[var(--ink2)]">
                        <span className={`font-semibold ${lane === "up" ? "text-[var(--sage)]" : "text-[var(--rose)]"}`}>{laneTitle(pool, lane, rules[lane])}: </span>
                        {atPrices(pool, text, [lo, hi])}
                        {back?.trigger && ` It comes back when ${whenClause(pool, backLaneOf(lane), back)}.`}
                      </div>
                    ) : null;
                  })}
                  {quick && (
                    <button className="self-start text-[12.5px] font-medium text-[var(--ink)] underline decoration-[var(--line)] underline-offset-4 hover:decoration-[var(--glow)]" onClick={() => setEditor(true)}>
                      Adjust it
                    </button>
                  )}
                  {ruleProblem ? (
                    <div className="text-[12px] text-[var(--amber)]">⚠ {ruleProblem}</div>
                  ) : (
                    <details className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--muted)]">
                      <summary className="cursor-pointer">
                        <Fuel className="mr-1 inline h-3.5 w-3.5" />
                        It costs nothing until it runs
                      </summary>
                      Then it costs its gas, {cost.data === undefined ? "…" : `about ${usd(cost.data)} today`} and never over {maxCost ? usd(maxCost) : "…"}, plus our fee: {FEE_TEXT}. Both are taken from what it moves.
                    </details>
                  )}
                </div>
              )}
              {hasRules && PRIVATE && <HideSwitch on={!!rules.hidden} set={(hidden) => setRules((r) => ({ ...r, hidden }))} />}
            </div>
          </div>
        </div>

        {hasRules && ticks && !ruleProblem && (
          <div className="flex items-center justify-between gap-2 rounded-[12px] bg-[var(--line2)] px-3 py-2 text-[12px]">
            {matched ? (
              <span className="flex items-center gap-1.5 text-[var(--sage)]">
                <CircleCheck className="h-3.5 w-3.5 shrink-0" />
                <span>
                  You tested exactly this plan{tested?.approx ? " (approximated)" : ""}
                </span>
              </span>
            ) : (
              <span className="text-[var(--muted)]">
                {fromBacktest && !tested ? "Moved to today's price. Test it once more here." : "Not tested yet"}
              </span>
            )}
            <button type="button" className="shrink-0 font-medium text-[var(--ink)] underline underline-offset-4 hover:text-[var(--glow)]" onClick={() => setReplayOpen(true)}>
              {matched ? "Test again" : "Test it"}
            </button>
          </div>
        )}
        <button
          className="btn btn-dark w-full !rounded-[14px] !py-3.5 !text-[15px]"
          disabled={returning || (isConnected && (waiting || (!m && !stuck) || short || tx.state.busy || tooSmall || !!ruleProblem))}
          onClick={!isConnected ? () => connect() : stuck ? () => plan.refetch() : submit}
        >
          {(waiting || tx.state.busy) && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          {tx.state.busy ? (tx.state.list && tx.state.list.asks.length > 1 ? `Step ${tx.state.list.at + 1} of ${tx.state.list.asks.length}` : tx.state.message) : buttonText}
        </button>
        {stuck && <p role="alert" className="text-center text-[12.5px] text-[var(--amber)]">The amounts could not be worked out just now.</p>}
        {tx.state.busy ? <AskList list={tx.state.list} /> : <TxLine state={tx.state} />}
        {!tx.state.busy && opened === null && asks.data && m && !short && !tooSmall && !ruleProblem && <AskPreview asks={asks.data} />}
      </div>

      {replayOpen && ticks && (
        <Backtest
          pool={pool}
          price={price}
          range={full ? { full: true } : { loPct: (lo / price - 1) * 100, hiPct: (hi / price - 1) * 100 }}
          rules={rules}
          advanced={effectiveAdv}
          fingerprint={currentHash}
          useLabel="Keep this plan"
          onSeen={(approx) => setTested({ hash: currentHash, approx })}
          onUse={() => setReplayOpen(false)}
          onClose={() => setReplayOpen(false)}
        />
      )}

      {editor && (
        <StrategyEditor
          pool={pool}
          price={price}
          rangeLabel={rangeLabel}
          amountsLabel={amountsLabel}
          initialRules={rules}
          initialAdvanced={effectiveAdv}
          initialTested={tested}
          ticks={[tl, tu]}
          tick={tick}
          saveLabel="Use this plan"
          range={full ? { full: true } : { loPct: (lo / price - 1) * 100, hiPct: (hi / price - 1) * 100 }}
          onClose={() => setEditor(false)}
          onSave={(r, a, t) => {
            setRules(r);
            setQuick(null);
            setAdvanced(a);
            if (t !== undefined) setTested(t);
            setEditor(false);
          }}
        />
      )}
    </Stage>
  );
}

const poolRow = (p: Pool) => (
  <>
    <PoolIcons pool={p} />
    <span className="font-semibold">
      {p.base.symbol} / {p.quote.symbol}
    </span>
    <span className="rounded bg-[var(--line2)] px-1.5 py-0.5 text-[12px] font-semibold">{p.key.fee / 10_000}%</span>
  </>
);

function PriceBox({ label, value, quote, base, onCommit }: { label: string; value: number | string; quote: string; base: string; onCommit: (t: string) => void }) {
  const shown = typeof value === "number" ? (value >= 1000 ? value.toFixed(2) : String(Number(value.toPrecision(6)))) : value;
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  return (
    <div className="rounded-[12px] bg-[var(--paper)] p-3 text-center shadow-[inset_0_0_0_1px_var(--line2)]">
      <div className="text-[12px] text-[var(--muted)]">{label}</div>
      <input
        aria-label={`${label}, ${quote} per ${base}`}
        inputMode="decimal"
        className="w-full bg-transparent text-center text-[20px] font-semibold outline-none"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => onCommit(text)}
        onKeyDown={(e) => e.key === "Enter" && onCommit(text)}
      />
    </div>
  );
}

/** Dollars, with enough digits to say something about a small cost. */
const usd = (n: number) => (n === 0 ? "$0" : n < 0.005 ? `$${n.toPrecision(1)}` : dollars(n));

function trim(n: number) {
  if (!isFinite(n)) return "";
  if (n === 0) return "0";
  return n >= 1 ? String(Number(n.toPrecision(8))) : String(Number(n.toPrecision(6)));
}

/** One choice of what happens while the owner is away: its name, and what it does in a few words. */
function Choice({ on, name, text, disabled, i, wide, onPick }: { on: boolean; name: string; text: string; disabled?: boolean; i: number; wide?: boolean; onPick: () => void }) {
  return (
    <button role="radio" aria-checked={on} className={`choice stag ${wide ? "col-span-2" : ""}`} style={{ "--i": i } as React.CSSProperties} data-on={on} disabled={disabled} onClick={onPick}>
      <span className="text-[13px] font-medium text-[var(--ink)]">{name}</span>
      <span className="text-[12px] leading-snug text-[var(--muted)]">{text}</span>
    </button>
  );
}
