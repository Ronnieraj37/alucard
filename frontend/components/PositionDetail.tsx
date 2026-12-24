"use client";

import { CircleCheck, ArrowLeft, Clock, Fuel, Pencil, Play, RefreshCw, ShieldAlert, Sparkles, Waypoints } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { type Abi, type PublicClient, encodeFunctionData } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import ClosedPosition from "@/components/ClosedPosition";
import StrategyEditor from "@/components/StrategyEditor";
import { HiddenPlan } from "@/components/private/HiddenPlan";
import { useZama } from "@/components/private/common";
import { sealPlan } from "@/lib/desk";
import { hide, isShell } from "@/lib/hidden";
import { PRIVATE } from "@/lib/private";
import { seal } from "@/lib/zama";
import { BandNote, Empty, Failed, Loading, PoolIcons, TxLine } from "@/components/ui";
import { type Step, attachCalls, burnMins, closeCall, endCall } from "@/lib/autopilot";
import { CHAIN_ID } from "@/lib/chain";
import { autopilotAbi } from "@/lib/generated/abis";
import { deadline, useSign, withMaxCost } from "@/lib/open";
import { type Position, type RuleInfo, type SideMemo, liveLanes, liveSide, usePosition } from "@/lib/positions";
import { CORE, MIN_POSITION_USD, type Pool, dollars, fmt, isFull, priceAtTick, priceRange } from "@/lib/pools";
import { type Advanced, DEFAULT_ADVANCED, LANES, type Lane, type LaneId, type Rules, atPrices, describeBack, describeLane, describePlan, whenClause, describeWhen, emptyRules, laneTitle, legPools, planFingerprint } from "@/lib/rules";
import { useTx } from "@/lib/tx";
import { FEE_TEXT, KEEPER_LOOKS } from "@/lib/facts";
import { useReturning } from "@/lib/returning";

const pilotCall = (functionName: string, args: readonly unknown[]) => ({ to: CORE.autopilot, data: encodeFunctionData({ abi: autopilotAbi as Abi, functionName, args }), value: 0n });

export default function PositionDetail({ id }: { id: bigint }) {
  const router = useRouter();
  const { address } = useAccount();
  const returning = useReturning();
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  const sign = useSign();
  const q = usePosition(id);
  const tx = useTx();
  const { wallet } = useZama();
  const [editor, setEditor] = useState(false);
  const [mineOnly, setMineOnly] = useState<Rules | null>(null); // a hidden plan as its owner decrypted it, to change it
  const [tried, setTried] = useState(false); // the editor shows how saving went, not an older error of this page
  const [lastTested, setLastTested] = useState<{ hash: string; approx: boolean } | null>(null);
  const p = q.data;

  if (q.isLoading) return <Wrap><Loading text="Reading this position…" /></Wrap>;
  if (p === undefined) return <Wrap><Failed text="This position could not be read." retry={() => q.refetch()} busy={q.isFetching} /></Wrap>;
  if (!p) return <Wrap><ClosedPosition id={id} /></Wrap>;
  if (!("pool" in p)) return <Wrap><Empty text={`Position #${p.id}: ${p.why}`} /></Wrap>;

  const r = p.rule;
  const away = !!r && r.status !== "home";
  const live = r?.livePool ?? p.pool;
  const full = isFull(p.pool, p.tickLower, p.tickUpper);
  const [lo, hi] = priceRange(p.pool, p.tickLower, p.tickUpper);
  const price = priceAtTick(p.pool, p.tick);
  const inRange = p.tick >= p.tickLower && p.tick < p.tickUpper;
  const rangeLabel = full ? "Full range" : `${fmt(lo)} – ${fmt(hi)} ${p.pool.quote.symbol}`;
  const mine = !!address && address.toLowerCase() === p.owner.toLowerCase();
  const hidden = isShell(r?.rules);
  const small = p.usd !== null && p.usd < MIN_POSITION_USD;

  /** All of them in one confirmation where the wallet can, one after the other otherwise. */
  const sendAll = async (label: string, steps: Step[]) => {
    if (steps.length > 1 && (await tx.canBatch())) return tx.sendBatch(label, steps);
    for (const s of steps) await tx.sendStep(s);
  };
  const act = (label: string, step: Step, done: string) =>
    tx.run(async () => {
      await tx.sendStep({ ...step, label });
    }, done);
  const run = (lane: LaneId) => act("Run this step", { label: "", call: pilotCall("run", [p.id, liveSide({ ...r!, pool: p.pool }, lane), address]) }, "Done");
  const poke = (lane: LaneId) => act("Update", { label: "", call: pilotCall("poke", [p.id, liveSide({ ...r!, pool: p.pool }, lane)]) }, "Updated");
  const end = () => act("Take the plan off", { label: "", call: endCall(p.id) }, "Plan removed. The position is as it was.");
  const save = (rules: Rules, adv: Advanced) =>
    tx.run(async () => {
      // a second position that still fits is used again
      const same = r?.rules.plan?.where === "park" && rules.plan?.where === "park" && r.rules.plan.parkPool === rules.plan.parkPool && r.rules.plan.parkWidthPct === rules.plan.parkWidthPct;
      const range: [number, number] = [p.tickLower, p.tickUpper];
      const h = rules.hidden ? hide(p.pool, rules, range) : null;
      if (h) tx.say("Encrypting your conditions on this device…");
      const sealed = h && sealPlan(p.id, await seal(client, wallet!, PRIVATE!.plans, h.levels, "euint32"));
      const attached = h?.shell ?? rules;
      const input = { id: p.id, pool: p.pool, range, rules: attached, adv: await withMaxCost(client, adv, attached), owner: address!, chainId: CHAIN_ID, subscriber: p.subscriber, parkId: same ? r!.parkId : undefined };
      const batch = await tx.canBatch();
      // the conditions first: a plan that is on without them would only wait
      // (and only them, when what everyone sees of it stays the same)
      const stays = hidden && !!h && !r?.broken && planFingerprint(p.pool, h.shell, adv, range) === planFingerprint(p.pool, r!.rules, r!.advanced, range);
      const steps = [...(sealed ? [sealed] : []), ...(stays ? [] : await attachCalls(client, input, await deadline(client), sign, batch))];
      await sendAll(r ? "Change the plan" : "Add the plan", steps);
      setEditor(false);
    }, "Plan saved");
  const close = () =>
    tx.run(async () => {
      // whichever position holds the money keeps to the plan's slippage (0.5% without one); the other holds about a cent
      const slip = Math.round((r?.advanced.slippagePct ?? 0.5) * 100);
      const parked = r?.status === "parked";
      const park = r?.parkId && r.rules.plan?.parkPool ? { id: r.parkId, pool: legPools(p.pool, r.rules.plan).away } : null;
      const parts = [
        { id: p.id, pool: p.pool, mins: parked ? undefined : await burnMins(client, p.id, p.pool, slip) },
        ...(park ? [{ ...park, mins: parked ? await burnMins(client, park.id, park.pool, slip) : undefined }] : []),
      ];
      const steps: Step[] = [{ label: "Withdraw everything", call: closeCall(parts, address!, await deadline(client)) }];
      if (r?.status === "waiting") steps.push({ label: "Take the waiting tokens out", call: pilotCall("cashOut", [[BigInt(p.pool.token0.address), BigInt(p.pool.token1.address)], address]) });
      await sendAll("Withdraw everything", steps);
      router.push("/pool");
    }, "Withdrawn to your wallet");

  return (
    <Wrap>
      <Link href="/pool" className="flex items-center gap-1 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]">
        <ArrowLeft className="h-4 w-4" /> Positions
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <PoolIcons pool={p.pool} />
        <h1 className="page-h sm">
          {p.pool.base.symbol} / {p.pool.quote.symbol}
        </h1>
        <span className="rounded bg-[var(--line2)] px-1.5 py-0.5 text-[12px] font-semibold">{p.pool.key.fee / 10_000}%</span>
        <StatusBadge r={r} inRange={inRange} />
        <span className="text-[12px] text-[var(--muted)]">Uniswap #{String(p.id)}</span>
      </div>

      <p className="-mt-1 text-[14px] text-[var(--ink2)]">{statusLine(p, inRange)}</p>
      {r && <BandNote pool={live} />}

      {/* the position at a glance: one strip */}
      <div className="card grid gap-3 p-4 sm:grid-cols-3">
        <div>
          <div className="label mb-0.5">{!away ? "Liquidity" : r.status === "waiting" ? "Waiting" : `In ${live.base.symbol}/${live.quote.symbol}`}</div>
          <div className="text-[15px] font-medium">
            {fmt(p.amount0)} {live.token0.symbol} + {fmt(p.amount1)} {live.token1.symbol}
          </div>
          {p.usd !== null && (
            <div className="mt-0.5 text-[13px] text-[var(--ink2)]">
              {dollars(p.usd)}
              {p.feesUsd !== null && p.feesUsd >= 0.01 ? ` · ${dollars(p.feesUsd)} of fees to collect` : ""}
            </div>
          )}
          {r?.status === "parked" && r.liveRange && <ParkedRange pool={live} range={r.liveRange} tick={r.liveTick} />}
        </div>
        <div>
          <div className="label mb-0.5">{away ? "Range when it comes back" : "Range"}</div>
          <div className="text-[15px] font-medium">{rangeLabel}</div>
        </div>
        <div>
          <div className="label mb-0.5">Now</div>
          <div className="text-[15px] font-medium">
            1 {p.pool.base.symbol} = {fmt(price)} {p.pool.quote.symbol}
          </div>
        </div>
      </div>

      {r?.broken && (
        <div className="flex items-start gap-2 rounded-[12px] bg-[var(--amber-lt)] px-4 py-3 text-[13px] text-[var(--amber)]" role="status">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /> {r.broken}
        </div>
      )}

      <div className="card p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Sparkles className="h-4 w-4" />
          <div className="font-semibold">{away ? "Away: coming back" : "Plan"}</div>
          {!!r?.expiry && <span className="text-[12px] text-[var(--muted)]">· expires {new Date(r.expiry * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</span>}
          {mine && r && !away && !hidden && (
            <button className="btn btn-light ml-auto !py-1.5" onClick={() => (setEditor(true), setTried(false))}>
              <Pencil className="h-3.5 w-3.5" /> Edit
            </button>
          )}
          {mine && r && (
            <button className={`btn btn-light !py-1.5 ${away ? "ml-auto" : ""}`} disabled={tx.state.busy} onClick={end} title={away ? "The money stays where it is now, in your name" : "The position stays exactly as it is"}>
              Take it off
            </button>
          )}
        </div>
        {!r && (
          <div className="flex flex-col items-start gap-3">
            <p className="text-[13px] text-[var(--ink2)]">
              No plan yet. Your position stays in your wallet either way.
            </p>
            {small ? (
              <p className="text-[12.5px] text-[var(--amber)]">Plans need a position of ${MIN_POSITION_USD} or more.</p>
            ) : (
              <button className="btn btn-dark" disabled={!mine} onClick={() => (setEditor(true), setTried(false))}>
                <Sparkles className="h-3.5 w-3.5" /> Add a plan
              </button>
            )}
          </div>
        )}
        {r && <Sides p={p} r={r} busy={tx.state.busy} can={!!address} onRun={run} onPoke={poke} />}
        {r && hidden && <HiddenPlan p={p} mine={mine} onEdit={(x) => (setMineOnly(x), setEditor(true), setTried(false))} />}
        {r && (
          <>
            {lastTested && lastTested.hash === planFingerprint(p.pool, r.rules, r.advanced, [p.tickLower, p.tickUpper]) && (
              <div className="mt-3 flex items-center gap-1.5 border-t border-[var(--line2)] pt-3 text-[12px] text-[var(--ink2)]">
                <CircleCheck className="h-3.5 w-3.5 text-[var(--sage)]" />
                You tested exactly this plan{lastTested.approx ? " (approximated)" : ""}
              </div>
            )}
            <details className="mt-3 border-t border-[var(--line2)] pt-3 text-[12.5px] leading-relaxed text-[var(--muted)]">
              <summary className="cursor-pointer">
                <Fuel className="mr-1 inline h-3.5 w-3.5" />
                What a run costs
              </summary>
              Its gas, never over {dollars(r.advanced.maxCostUsd)}, plus our fee: {FEE_TEXT}. Both are taken from what it moves.
            </details>
          </>
        )}
      </div>

      {mine ? (
        <div className="flex items-center gap-3">
          <button className="btn btn-danger" disabled={tx.state.busy} onClick={close}>
            Withdraw everything
          </button>
          <TxLine state={tx.state} />
        </div>
      ) : (
        <p className="text-[12px] text-[var(--muted)]">{returning ? "Finding your wallet…" : "Read-only: only its owner can change it."}</p>
      )}

      {editor && (
        <StrategyEditor
          pool={p.pool}
          price={price}
          rangeLabel={rangeLabel}
          amountsLabel={`${fmt(p.amount0)} ${live.token0.symbol} + ${fmt(p.amount1)} ${live.token1.symbol}`}
          initialRules={(hidden ? mineOnly : r?.rules) ?? emptyRules()}
          initialAdvanced={r?.advanced ?? DEFAULT_ADVANCED}
          initialTested={lastTested}
          ticks={[p.tickLower, p.tickUpper]}
          tick={p.tick}
          saveLabel={tx.state.busy ? "Saving…" : r ? "Save plan" : "Add this plan"}
          range={full ? { full: true } : { loPct: (lo / price - 1) * 100, hiPct: (hi / price - 1) * 100 }}
          busy={tx.state.busy}
          status={!tried ? null : tx.state.error ? { text: tx.state.error, error: true } : tx.state.busy && tx.state.message ? { text: tx.state.message, error: false } : null}
          onClose={() => setEditor(false)}
          onSave={(r, a, t) => (setTried(true), t !== undefined && setLastTested(t), save(r, a))}
        />
      )}
    </Wrap>
  );
}

/** The live sides of the rule: what they do, whether they can run now, and why not. */
function Sides({ p, r, busy, can, onRun, onPoke }: { p: Position; r: RuleInfo; busy: boolean; can: boolean; onRun: (l: LaneId) => void; onPoke: (l: LaneId) => void }) {
  const lanes = liveLanes(r);
  if (isShell(r.rules)) return <HiddenSides p={p} r={r} />;
  return (
    <div className="flex flex-col divide-y divide-[var(--line2)]">
      {LANES.map((lane) => {
        const L = lanes[lane];
        const text = r.status === "home" ? describeLane(p.pool, lane, L, r.rules.plan) : L.trigger ? `${describeWhen(p.pool, lane, L)}: come back into the same range.` : null;
        if (!text) return null;
        return (
          <div key={lane} className="flex items-center gap-3 py-2.5 text-[13px] first:pt-0">
            <div className="flex-1">
              <span className={`mb-1 inline-block rounded-full px-2 py-0.5 text-[12px] font-semibold ${lane === "up" ? "bg-[var(--sage-lt)] text-[var(--sage)]" : "bg-[var(--rose-lt)] text-[var(--rose)]"}`}>{laneTitle(p.pool, lane, L)}</span>
              <div />
              {atPrices(p.pool, text, priceRange(p.pool, p.tickLower, p.tickUpper))}
              {r.memo[lane] && <MemoLine m={r.memo[lane]!} pool={p.pool} lane={lane} />}
              {L.trigger && r.lastRun[lane] > 0 && (
                <div className="mt-1 flex items-center gap-1 text-[12px] text-[var(--muted)]">
                  <Clock className="h-3 w-3" /> {r.status === "home" ? "Last ran or set" : "Moved"} {ago(r.lastRun[lane])}
                </div>
              )}
              {r.blocked[lane] && <div className="mt-1 text-[12px] text-[var(--amber)]">Its condition is true, but it cannot run yet: {r.blocked[lane]}</div>}
            </div>
            {r.memo[lane]?.pokeable && !r.ready[lane] && (
              <button className="btn btn-light shrink-0" disabled={!can || busy} onClick={() => onPoke(lane)} title="Anyone can. It moves no tokens.">
                <RefreshCw className="h-3.5 w-3.5" /> {lane === "down" ? "Update high" : "Update low"}
              </button>
            )}
            {r.ready[lane] && (
              <button className="btn btn-dark shrink-0" disabled={!can || busy} onClick={() => onRun(lane)} title="Anyone can, once its condition is true">
                <Play className="h-3.5 w-3.5" /> Run now
              </button>
            )}
          </div>
        );
      })}
      {r.rules.plan && <PlanLines p={p} r={r} />}
    </div>
  );
}

/** What everybody sees of a hidden plan: the steps. Two sides that do the same are one line. */
function HiddenSides({ p, r }: { p: Position; r: RuleInfo }) {
  const lanes = liveLanes(r);
  const texts = [...new Set(LANES.map((l) => (r.status === "home" ? describeLane(p.pool, l, lanes[l], r.rules.plan) : lanes[l].trigger ? `${describeWhen(p.pool, l, lanes[l])}: come back into the same range.` : null)))].filter((t): t is string => !!t);
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      {texts.map((t) => (
        <div key={t}>
          <span className="mb-1 inline-block rounded-full bg-[var(--line2)] px-2 py-0.5 text-[12px] font-semibold text-[var(--ink)]">Hidden conditions</span>
          <div />
          {t}
        </div>
      ))}
    </div>
  );
}

function StatusBadge({ r, inRange }: { r: RuleInfo | null; inRange: boolean }) {
  if (r?.status === "waiting") return <span className="pill blue">Waiting in tokens</span>;
  if (r?.status === "parked") return <span className="pill blue">In {r.livePool.label}</span>;
  return <span className={`pill ${inRange ? "sage" : "amber"}`}>{inRange ? "In range" : "Out of range"}</span>;
}

function ParkedRange({ pool, range, tick }: { pool: Pool; range: [number, number]; tick: number }) {
  const [a, b] = priceRange(pool, range[0], range[1]);
  const inside = tick >= range[0] && tick < range[1];
  return (
    <div className="mt-1 text-[12px] text-[var(--muted)]">
      {fmt(a)} – {fmt(b)} {pool.quote.symbol} · {inside ? "earning fees" : "out of its range"}
    </div>
  );
}

/** The move in words, under the live sides. */
function PlanLines({ p, r }: { p: Position; r: RuleInfo }) {
  const plan = r.rules.plan!;
  const lines =
    r.status === "home"
      ? [
          plan.where === "wait" ? "While away, the money waits inside Uniswap, in your name." : `A move puts the money ${describePlan(p.pool, plan)}, your position #${r.parkId}.`,
          ...describeBack(p.pool, plan),
        ]
      : LANES.filter((l) => r.rules[l].trigger).map((l) => `Back in the position: ${describeLane(p.pool, l, r.rules[l], plan)}`);
  return (
    <div className="flex gap-2 pt-2.5 text-[12px] text-[var(--muted)]">
      <Waypoints className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="flex flex-col gap-1">
        {lines.map((t) => (
          <div key={t}>{t}</div>
        ))}
      </div>
    </div>
  );
}

function MemoLine({ m, pool, lane }: { m: SideMemo; pool: Pool; lane: LaneId }) {
  return (
    <div className="mt-1 text-[12px] text-[var(--muted)]">
      {lane === "down" ? "Highest" : "Lowest"} {pool.base.symbol} price remembered: {fmt(m.bestPrice)} {pool.quote.symbol}.
    </div>
  );
}

export function Wrap({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex max-w-[760px] flex-col gap-4 px-4 py-8">{children}</div>;
}

function ago(t: number) {
  const s = Math.max(0, Date.now() / 1000 - t);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

/** One sentence: where the money is and what it is watching for. */
function statusLine(p: Position, inRange: boolean): string {
  const r = p.rule;
  const here = inRange ? "In range, earning fees." : "Out of range: not earning fees.";
  if (!r) return here;
  const lanes: { down: Lane; up: Lane } = liveLanes(r);
  if (isShell(r.rules) && r.status === "home") return `${here} When its plan acts is hidden.`;
  const watch = LANES.filter((l) => lanes[l].trigger).map((l) => atPrices(p.pool, whenClause(p.pool, l, lanes[l]), priceRange(p.pool, p.tickLower, p.tickUpper)));
  const watching = watch.length ? ` Watching: ${[...new Set(watch)].join(", or ")}.` : "";
  if (r.ready.down || r.ready.up) return `A step is ready. Our testnet keeper looks ${KEEPER_LOOKS}; anyone can run it now.`;
  if (r.status === "waiting") return `Waiting in plain tokens until it comes back.${watching}`;
  if (r.status === "parked") return `Moved to ${r.livePool.base.symbol}/${r.livePool.quote.symbol}, earning fees there.${watching}`;
  return `${here}${watching}`;
}
