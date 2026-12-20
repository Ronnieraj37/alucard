"use client";

// The plan editor: a flow on a canvas. The position branches into "If WETH falls" and "If WETH rises", each a short chain of
// cards read top to bottom (When → Then → …). A card opens in place to show its settings; the "Add" menu opens in
// place under the column it belongs to; the plain-words summary stays on the right (below, on a phone). Nothing
// slides in from the sides.

import {
  BadgeCheck,
  Puzzle,
  AlertTriangle,
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  Check,
  Settings2,
  X,
  LayoutTemplate,
  Sparkles,
  Clock,
  Coins,
  Crosshair,
  GitMerge,
  Layers,
  LineChart as LineChartIcon,
  LogOut,
  MoveHorizontal,
  Percent,
  Plus,
  Repeat,
  RotateCcw,
  Shuffle,
  Target,
  Timer,
  Trash2,
  TrendingDown,
  TrendingUp,
  Undo2,
  Wallet,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isAddress } from "viem";
import { useBytecode, useReadContract, useStorageAt } from "wagmi";
import { CHAIN_ID, CHAINS, explorerAddress } from "@/lib/chain";
import Assistant from "@/components/Assistant";
import Backtest from "@/components/Backtest";
import type { ReplayRange } from "@/lib/replay";
import { Field, PoolIcons, Suffix, useMenu } from "@/components/ui";
import { ruleBookAbi } from "@/lib/generated/abis";
import { CORE, type Pool, fmt, poolByIndex, priceAtTick } from "@/lib/pools";
import {
  type Action,
  type Advanced,
  type LaneId,
  type Lane,
  type PlanB,
  type Rules,
  type Trigger,
  type TriggerKind,
  type Validation,
  TEMPLATES,
  addMove,
  removeMove,
  TEMPLATE_GROUPS,
  type Template,
  inPool,
  allErrors,
  backLaneOf,
  contractSide,
  defaultTrigger,
  defaultWidthPct,
  describeAction,
  describeLane,
  describeTrigger,
  whenClause,
  materialize,
  emptyLane,
  get,
  has,
  isValid,
  LANES,
  laneTitle,
  outside,
  parkable,
  planFingerprint,
  sharedToken,
  trueNow,
  validate,
  watchable,
  watchedBy,
  withAction,
} from "@/lib/rules";

// ---------------------------------------------------------------- what a card is

type CardId =
  | { lane: LaneId; part: "trigger" | "trigger2" | "hold" | "repeat" | "move" | "back" | "into" }
  | { lane: LaneId; part: "step"; kind: Action["kind"] };
const cardKey = (c: CardId) => `${c.lane}:${c.part}${"kind" in c ? `:${c.kind}` : ""}`;

/** One entry of the Add menu. Its label already names the tokens and direction of this column. */
type Option = { id: string; label: string; hint: string; icon: LucideIcon; apply: (r: Rules) => Rules; open?: CardId; second?: boolean; why?: string };


const ICONS: Record<string, LucideIcon> = {
  leave: LogOut,
  price: Target,
  trail: TrendingDown,
  timer: Clock,
  fees: Percent,
  apr: Coins,
  otherPool: Crosshair,
  chainlink: BadgeCheck,
  card: Puzzle,
  withdraw: ArrowDownRight,
  convert: Shuffle,
  follow: MoveHorizontal,
  readd: Layers,
  collect: Wallet,
};
const TITLES: Record<string, string> = {
  leave: "Leaves my range",
  price: "Reaches a price",
  trail: "Turns from its best price",
  timer: "On a timer",
  fees: "Fees earned",
  apr: "Fee rate falls",
  otherPool: "Price in another pool",
  chainlink: "Chainlink price",
  card: "My own condition",
  withdraw: "Withdraw",
  convert: "Swap",
  follow: "Follow the price",
  readd: "Compound",
  collect: "Send fees out",
};

// ---------------------------------------------------------------- the Add menu's options

function triggerOptions(pool: Pool, lane: LaneId, price: number, range: [number, number] | undefined, second: boolean): Option[] {
  const b = pool.base.symbol;
  const down = lane === "down";
  const set =
    (t: Trigger) =>
    (r: Rules): Rules => {
      const l = r[lane];
      if (second) return { ...r, [lane]: { ...l, trigger2: t, combine: l.combine ?? "and" } };
      return { ...r, [lane]: { ...l, trigger: t } };
    };
  const t = (k: TriggerKind) => defaultTrigger(k, pool, lane, price, watchable(pool), range);
  const part = second ? "trigger2" : "trigger";
  const list: Option[] = [
    { id: "leave", label: `${b} leaves my range ${down ? "below" : "above"}`, hint: "As soon as the price is out of your range", icon: LogOut, apply: set(t("leave")) },
    { id: "price", label: `${b} ${down ? "drops below" : "rises above"} a price`, hint: `A ${pool.quote.symbol} price you choose`, icon: Target, apply: set(t("price")) },
    {
      id: "trail",
      label: down ? `${b} falls a % from its highest price` : `${b} rises a % from its lowest price`,
      hint: down ? "A trailing stop: the high is remembered as it climbs" : "Waits for a turn up: the low is remembered as it falls",
      icon: down ? TrendingDown : TrendingUp,
      apply: set(t("trail")),
    },
    { id: "timer", label: "Every few hours or days", hint: "On a timer", icon: Clock, apply: set(t("timer")) },
    { id: "fees", label: "Fees reach a share of the position", hint: "When enough fees have built up", icon: Percent, apply: set(t("fees")) },
    { id: "otherPool", label: `${b} in another pool ${down ? "drops below" : "rises above"} a price`, hint: "Watch a bigger pool's price", icon: Crosshair, apply: set(t("otherPool")) },
    {
      id: "chainlink",
      label: `Chainlink's ${b} price ${down ? "drops below" : "rises above"} a price`,
      hint: "The market price, not this pool's: a push of the pool cannot fire it. Add it with “and” to confirm a level.",
      icon: BadgeCheck,
      apply: set(t("chainlink")),
    },
    {
      id: "card",
      label: "My own condition (a contract)",
      hint: "Paste any contract that answers true or false: a depeg, volatility, another protocol's state.",
      icon: Puzzle,
      apply: set(t("card")),
    },
  ];
  // "fee rate falls" uses the contract's lower slot: offer it in the lane that maps there
  if (contractSide(pool, lane) === "lower") list.push({ id: "apr", label: "Fees earn less than a yearly rate", hint: "Leave a pool that stopped paying", icon: Coins, apply: set(t("apr")) });
  return list.map((o) => ({ ...o, open: { lane, part } }));
}

function stepOptions(pool: Pool, rules: Rules, lane: LaneId): Option[] {
  const L = rules[lane];
  const b = pool.base.symbol;
  const q = pool.quote.symbol;
  const down = lane === "down";
  const add =
    (a: Action) =>
    (r: Rules): Rules => ({ ...r, [lane]: withAction(r[lane], a) });
  const withdrawn = has(L, "withdraw");
  const pools = parkable(pool);
  const out: Option[] = [
    {
      id: "move",
      label: pools.length ? "Move the money to another pool" : `Move the money and hold ${down ? q : b}`,
      hint: pools.length ? `Any pool sharing ${pool.token0.symbol} or ${pool.token1.symbol}, or hold one token; it comes back by itself` : "It comes back by itself",
      icon: Waypoints,
      apply: (r) => addMove(pool, r, lane),
      open: { lane, part: "move" },
    },
  ];
  if (!withdrawn) {
    out.push({ id: "withdraw", label: "Withdraw everything", hint: "To your wallet", icon: ArrowDownRight, apply: add({ kind: "withdraw", pct: 100 }), open: { lane, part: "step", kind: "withdraw" } });
    out.push({ id: "withdrawPart", label: "Withdraw part of it", hint: "25% to start; it can repeat, like a ladder", icon: ArrowDownRight, apply: add({ kind: "withdraw", pct: 25 }), open: { lane, part: "step", kind: "withdraw" } });
  }
  for (const to of down ? (["quote", "base"] as const) : (["base", "quote"] as const)) {
    const sym = to === "quote" ? q : b;
    out.push({
      id: `convert-${to}`,
      label: withdrawn ? `Swap it to ${sym}` : `Withdraw and swap to ${sym}`,
      hint: "Swapped at once, never worse than your slippage limit",
      icon: Shuffle,
      apply: add({ kind: "convert", to }),
      open: { lane, part: "step", kind: "convert" },
    });
  }
  out.push({ id: "follow", label: "Move the range to the price", hint: "A new range around it, swapped to the mix it needs", icon: MoveHorizontal, apply: add({ kind: "follow", widthPct: 5 }), open: { lane, part: "step", kind: "follow" } });
  out.push({ id: "readd", label: "Compound the fees", hint: "Put earned fees back into the range", icon: Layers, apply: add({ kind: "readd" }), open: { lane, part: "step", kind: "readd" } });
  out.push({ id: "collect", label: "Send the fees to my wallet", hint: "Instead of keeping them in", icon: Wallet, apply: add({ kind: "collect" }), open: { lane, part: "step", kind: "collect" } });
  // once all of it is withdrawn, nothing is left in the range to compound, follow or move
  const allOut = (get(L, "withdraw")?.pct ?? 0) >= 100;
  const after = new Set(["readd", "collect", "follow", "move"]);
  return out.filter((o) => !L.actions.some((a) => o.id.startsWith(a.kind) || (o.id === "withdrawPart" && a.kind === "withdraw")) && !(allOut && after.has(o.id)));
}

function moreOptions(rules: Rules, lane: LaneId): Option[] {
  const L = rules[lane];
  const out: Option[] = [];
  if (!L.trigger2) out.push({ id: "second", label: "And another condition", hint: "Both must be true, or either one", icon: GitMerge, apply: (r) => r, second: true });
  if (!L.holdMinutes)
    out.push({ id: "hold", label: "Only if it lasts", hint: "The condition must stay true for some minutes first", icon: Timer, apply: (r) => ({ ...r, [lane]: { ...r[lane], holdMinutes: 10 } }), open: { lane, part: "hold" } });
  const allOut = (get(L, "withdraw")?.pct ?? 0) >= 100;
  if (!L.repeat && !has(L, "move") && !allOut)
    out.push({ id: "repeat", label: "Repeat it", hint: "Run again the next time", icon: Repeat, apply: (r) => ({ ...r, [lane]: { ...r[lane], repeat: true, stepPct: r[lane].stepPct ?? 5 } }), open: { lane, part: "repeat" } });
  return out;
}

const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
const laneProblems = (v: Validation, lane: LaneId) => [...v[lane], ...v.general, ...v.plan, ...v.backDown, ...v.backUp, ...v.advice];
/** Not a problem with a card, just the next thing to do: the "Then what?" button is right there. */
const NEXT_STEP = new Set(["Add a step after the condition."]);
const GENERIC = new Set(["Add a condition and a step on at least one side.", "Set when the money comes back."]);

// ---------------------------------------------------------------- editor

export type StrategyEditorProps = {
  pool: Pool;
  price: number;
  rangeLabel: string;
  amountsLabel?: string;
  initialRules: Rules;
  initialAdvanced: Advanced;
  saveLabel: string;
  busy?: boolean;
  /** What saving is doing now, or why it did not go through: shown in the editor, which covers the page. */
  status?: { text: string; error: boolean } | null;
  /** The position's range relative to the current price, for backtests. */
  range?: ReplayRange;
  /** The position's range in ticks: checks the ways back and places default price levels outside it. */
  ticks?: [number, number];
  /** The pool's tick now. */
  tick?: number;
  /** Editing an open position: where a move goes is fixed, and only the sides of where the money is now change. */
  existing?: { liveIsHome: boolean };
  /** Opens with the assistant, this already typed. */
  ask?: string;
  initialTested?: { hash: string; approx: boolean } | null;
  onSave: (rules: Rules, advanced: Advanced, tested?: { hash: string; approx: boolean } | null) => void;
  onClose: () => void;
};

export default function StrategyEditor(p: StrategyEditorProps) {
  const { pool, price } = p;
  const [rules, setRules] = useState<Rules>(p.initialRules);
  const [advanced, setAdvanced] = useState<Advanced>(p.initialAdvanced);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ lane: LaneId; second?: boolean } | null>(null);
  const [backtest, setBacktest] = useState(false);
  const [template, setTemplate] = useState("");
  // the assistant panel: open beside the steps on a wide screen, a slide-over on a narrow one (closed at first)
  const [chat, setChat] = useState(p.ask !== undefined);
  // the plan the owner has seen a replay of: any change after it asks for a new test
  const [tested, setTested] = useState<{ hash: string; approx: boolean } | null>(p.initialTested ?? null);
  // one floating panel at a time: a step's settings, or the assistant
  useEffect(() => {
    if (open) setChat(false);
  }, [open]);
  useEffect(() => {
    if (chat) setOpen(null);
  }, [chat]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") setChat(true);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const v = useMemo(() => validate(pool, rules, p.ticks, { planLocked: !!p.existing }), [pool, rules, p.ticks, p.existing]);
  const empty = !rules.down.trigger && !rules.up.trigger;
  // An open position: where a move goes was set when it was created. While the money is moved, only the ways back change.
  const moved = !!p.existing && !p.existing.liveIsHome;
  const planLocked = !!p.existing;
  const backLocked = !!p.existing && p.existing.liveIsHome;
  const errors = allErrors(v);
  const ready = !empty && isValid(v);
  const fp = useMemo(() => (ready ? planFingerprint(pool, rules, advanced, p.ticks) : ""), [ready, pool, rules, advanced, p.ticks]);
  const seen = !!fp && tested?.hash === fp;
  const testFirst = !!p.range && !seen;
  const save = () => p.onSave(rules, advanced, tested);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (adding) setAdding(null);
      else if (open) setOpen(null);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [adding, open]);

  const setLane = useCallback((lane: LaneId, fn: (l: Lane) => Lane) => setRules((r) => ({ ...r, [lane]: fn(r[lane]) })), []);
  const setPlan = useCallback((fn: (pl: PlanB) => PlanB) => setRules((r) => (r.plan ? { ...r, plan: fn(r.plan) } : r)), []);

  const templateFor = (id: string) => {
    const t = TEMPLATES.find((x) => x.id === id)!.build(pool, price, p.ticks ?? [0, 0]);
    if (!t || (planLocked && (t.plan || rules.plan))) return null; // an open position keeps where its move goes
    return t;
  };
  const applyTemplate = (id: string) => {
    const t = id ? templateFor(id) : null;
    if (!t) return;
    if (!empty && !window.confirm("Replace the current plan with this template?")) return;
    setRules(t);
    setTemplate(id);
    setOpen(null);
    setAdding(null);
  };

  const lanesProps = (lane: LaneId) => ({
    lane,
    pool,
    price,
    rules,
    v,
    ticks: p.ticks,
    rangeLabel: p.rangeLabel,
    open,
    setOpen: (k: string | null) => {
      setOpen(k);
      setAdding(null);
    },
    adding: adding?.lane === lane ? adding : null,
    setAdding,
    setRules: (fn: (r: Rules) => Rules) => {
      setRules(fn);
      setTemplate("");
    },
    setLane: (l: LaneId, fn: (x: Lane) => Lane) => {
      setLane(l, fn);
      setTemplate("");
    },
    setPlan: (fn: (pl: PlanB) => PlanB) => {
      setPlan(fn);
      setTemplate("");
    },
    moved,
    planLocked,
    backLocked,
  });
  const usable = TEMPLATES.filter((t) => templateFor(t.id));

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[var(--paper)]">
      {/* top bar: only what you act on; the rest opens on demand */}
      <header className="ed-top">
        <button className="ed-icon" onClick={p.onClose} aria-label="Back" title="Back">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1 truncate text-[14px] font-semibold max-[400px]:invisible">
          {pool.base.symbol} / {pool.quote.symbol}
          {p.range && (
            <ol className="ed-steps" aria-label="Steps">
              {["Build", "Test", "Sign"].map((x, i) => (
                <li key={x} aria-current={i === (!ready ? 0 : testFirst ? 1 : 2) ? "step" : undefined}>
                  {x}
                </li>
              ))}
            </ol>
          )}
        </div>
        {!empty && (
          <Pop
            label={errors.length ? `${errors.length} to fix` : seen ? (tested?.approx ? "Tested (approximated)" : "Tested") : "In words"}
            icon={errors.length ? AlertTriangle : Check}
            tone={errors.length ? "warn" : "ok"}
            title={errors.length ? "What to fix" : seen ? "You tested exactly this plan" : "In plain words"}
          >
            {errors.length > 0 ? (
              <div className="flex flex-col gap-2">
                {errors.map((e) => (
                  <p key={e} className="text-[13px] leading-relaxed text-[var(--amber)]">
                    {e}
                  </p>
                ))}
              </div>
            ) : (
              <div className="flex flex-col gap-2 text-[13.5px] leading-relaxed text-[var(--ink2)]">
                {LANES.map((lane) => (
                  <Sentence key={lane} pool={pool} lane={lane} rules={rules} rangeLabel={p.rangeLabel} />
                ))}
              </div>
            )}
          </Pop>
        )}
        {!planLocked && (
          <button className={`ed-ghost ed-ask ${chat ? "on" : ""}`} onClick={() => setChat((c) => !c)} aria-label="Ask Alucard" title="Ask Alucard (⌘K)" aria-pressed={chat}>
            <Sparkles className="h-4 w-4 text-[var(--glow)]" />
            <span className="max-md:hidden">Ask Alucard</span>
          </button>
        )}
        {!moved && usable.length > 0 && <TemplatesMenu pool={pool} items={usable} current={template} onPick={applyTemplate} />}
        <Pop label="Slippage, gas, expiry" icon={Settings2} title="Slippage, gas limit and expiry" ghost>
          <AdvancedFields value={advanced} onChange={setAdvanced} />
        </Pop>
        {p.range && (
          <button className="ed-ghost" disabled={p.busy || !ready} onClick={testFirst ? save : () => setBacktest(true)} title={testFirst ? `${p.saveLabel}, without a replay` : "See the replay again"}>
            {testFirst ? (
              <>
                Skip<span className="max-sm:hidden"> the test</span>
              </>
            ) : (
              <span>Test again</span>
            )}
          </button>
        )}
        <button className="btn btn-dark !px-4 !py-2 text-[13px]" disabled={p.busy || !ready} onClick={testFirst ? () => setBacktest(true) : save}>
          {testFirst ? (
            <>
              <LineChartIcon className="h-4 w-4" /> Test it
            </>
          ) : (
            <>
              <span className="max-sm:hidden">{p.saveLabel}</span>
              <span className="sm:hidden">Save</span>
            </>
          )}
        </button>
      </header>

      {p.status && (
        <p role={p.status.error ? "alert" : "status"} className={`px-4 py-2 text-center text-[13px] ${p.status.error ? "bg-[var(--rose-lt)] text-[var(--rose)]" : "text-[var(--muted)]"}`}>
          {p.status.text}
        </p>
      )}
      {/* the canvas: the position, then what happens if the price falls or rises */}
      <main className={`fl-canvas min-h-0 flex-1 overflow-auto ${chat ? "side-chat" : open ? "side-step" : ""}`}>
        <div className="fl-flow">
          {moved && <Notice className="mb-6">The money is moved right now. You can change when it comes back.</Notice>}
          <div className="fl-root">
            <PoolIcons pool={pool} />
            <div className="min-w-0">
              <div className="text-[13.5px] font-medium text-[var(--ink)]">Your position</div>
              <div className="truncate text-[12px] text-[var(--muted)]">
                {p.rangeLabel} · now {fmt(price)} {pool.quote.symbol}
              </div>
            </div>
          </div>
          <div className="fl-split" aria-hidden="true" />
          <div className="fl-lanes">
            {LANES.map((lane) => (
              <Column key={lane} {...lanesProps(lane)} />
            ))}
          </div>
          {empty && !moved && (
            <p className="fl-hint mt-10">
              Add a condition to a side, pick a template, or{" "}
              {!planLocked && (
                <button className="underline decoration-[var(--line)] underline-offset-4 hover:text-[var(--ink)]" onClick={() => setChat(true)}>
                  ask Alucard
                </button>
              )}
              .
            </p>
          )}
        </div>
      </main>

      {/* the assistant opens in a floating panel from the top bar, so nothing sits on the steps */}
      {!planLocked && chat && (
          <aside className="fl-chat">
            <Assistant
              pool={pool}
              price={price}
              ticks={p.ticks}
              rules={rules}
              first={p.ask}
              onClose={() => setChat(false)}
              onApply={(r) => {
                setRules(r);
                setTemplate("");
                setOpen(null);
                setAdding(null);
              }}
              onBacktest={p.range ? () => setBacktest(true) : undefined}
            />
          </aside>
      )}
      {backtest && p.range && (
        <Backtest
          pool={pool}
          price={price}
          range={p.range}
          rules={rules}
          advanced={advanced}
          fingerprint={fp}
          useLabel={p.saveLabel}
          onSeen={(approx) => setTested({ hash: fp, approx })}
          onUse={save}
          onClose={() => setBacktest(false)}
        />
      )}
    </div>
  );
}

/** A top-bar button that opens a small panel under it. */
function Pop({
  label,
  icon: Icon,
  title,
  tone,
  ghost,
  children,
}: {
  label: string;
  icon: LucideIcon;
  title: string;
  tone?: "ok" | "warn";
  ghost?: boolean;
  children: React.ReactNode;
}) {
  const { open, setOpen, ref } = useMenu();
  return (
    <div ref={ref} className="relative">
      <button
        className={ghost ? "ed-ghost" : `fl-status ${tone ?? ""}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={title}
        aria-label={title}
      >
        <Icon className={ghost ? "h-4 w-4" : "h-3.5 w-3.5"} />
        <span className={ghost ? "max-lg:hidden" : "max-sm:hidden"}>{label}</span>
      </button>
      {open && (
        <div className="ed-menu !w-[340px] !p-4" role="dialog" aria-label={title}>
          <div className="mb-2 text-[12.5px] font-medium text-[var(--muted)]">{title}</div>
          {children}
        </div>
      )}
    </div>
  );
}

/** The template list in the top bar: a quiet button and a menu. */
function TemplatesMenu({ pool, items, current, onPick }: { pool: Pool; items: Template[]; current: string; onPick: (id: string) => void }) {
  const { open, setOpen, ref } = useMenu();
  return (
    <div ref={ref} className="relative shrink-0">
      <button className="ed-ghost" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label="Templates" title="Templates">
        <LayoutTemplate className="h-4 w-4" /> <span className="max-md:hidden">Templates</span> <ChevronDown className="h-3.5 w-3.5 opacity-60 max-md:hidden" />
      </button>
      {open && (
        <div className="ed-menu" role="menu">
          {TEMPLATE_GROUPS.map((g) => {
            const list = items.filter((t) => t.group === g);
            return list.length ? (
              <div key={g} role="group" aria-label={g}>
                <div className="px-2.5 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted2)]">{g}</div>
                {list.map((t) => (
                  <button
                    key={t.id}
                    role="menuitem"
                    className={`ed-menu-item ${current === t.id ? "on" : ""}`}
                    onClick={() => {
                      setOpen(false);
                      onPick(t.id);
                    }}
                  >
                    <span className="block text-[13px] font-medium text-[var(--ink)]">{inPool(pool, t.name)}</span>
                    <span className="block text-[12px] text-[var(--muted)]">{inPool(pool, t.hint)}</span>
                  </button>
                ))}
              </div>
            ) : null;
          })}
        </div>
      )}
    </div>
  );
}

function Notice({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-[var(--r-lg)] border border-[var(--amber)]/30 bg-[var(--amber-lt)] px-4 py-2.5 text-[13px] text-[var(--amber)] ${className}`}>{children}</div>;
}

// ---------------------------------------------------------------- one column ("If WETH falls")

type ColumnProps = {
  lane: LaneId;
  pool: Pool;
  price: number;
  rules: Rules;
  v: Validation;
  ticks?: [number, number];
  /** The pool's tick now. */
  tick?: number;
  rangeLabel: string;
  open: string | null;
  setOpen: (k: string | null) => void;
  adding: { lane: LaneId; second?: boolean } | null;
  setAdding: (a: { lane: LaneId; second?: boolean } | null) => void;
  setRules: (fn: (r: Rules) => Rules) => void;
  setLane: (lane: LaneId, fn: (l: Lane) => Lane) => void;
  setPlan: (fn: (pl: PlanB) => PlanB) => void;
  moved: boolean;
  planLocked: boolean;
  backLocked: boolean;
};

/** "Back in my range" is a fixed price, set from the range when the plan is saved: show it. */
function backAt(pool: Pool, rules: Rules, backId: LaneId, ticks?: [number, number]): string | undefined {
  if (!rules.plan?.back[backId].trigger?.backIn || !ticks) return undefined;
  const t = materialize(pool, rules, ticks).plan!.back[backId].trigger!;
  return `${backId === "up" ? "Above" : "Below"} ${fmt(t.price ?? 0)} ${pool.quote.symbol}, fixed when you save`;
}

function Column(c: ColumnProps) {
  const { lane, pool, rules } = c;
  const L = rules[lane];
  const up = lane === "up";
  const move = get(L, "move");
  const plan = rules.plan;
  const toggle = (id: CardId) => c.setOpen(c.open === cardKey(id) ? null : cardKey(id));
  const isOpen = (id: CardId) => c.open === cardKey(id);
  const locked = c.moved; // the position's own sides wait while the money is moved
  const Icon = up ? ArrowUpRight : ArrowDownRight;

  const cards: { id: CardId; kicker: string; title: string; headline?: string; sub?: string; note?: string; icon: LucideIcon; tone?: "when" | "move"; warn?: string; body: React.ReactNode; remove?: () => void; editable?: boolean }[] = [];
  const update = (fn: (l: Lane) => Lane) => c.setLane(lane, fn);
  const num = (s: string) => (s === "" ? NaN : Number(s));

  if (L.trigger) {
    cards.push({
      id: { lane, part: "trigger" },
      kicker: "When",
      title: TITLES[L.trigger.kind],
      headline: cap(describeTrigger(pool, lane, L.trigger)),
      sub: describeTrigger(pool, lane, L.trigger),
      icon: L.trigger.kind === "trail" && up ? TrendingUp : ICONS[L.trigger.kind],
      tone: "when",
      warn: c.v[lane].find((e) => !NEXT_STEP.has(e)) ?? (!locked && trueNow(pool, lane, L, c.price, c.ticks) ? `This is already true at ${fmt(c.price)} ${pool.quote.symbol}: it would run ${L.holdMinutes ? `${L.holdMinutes} min after you sign` : "as soon as you sign"}.` : undefined),
      remove: () => c.setRules((r) => removeMove({ ...r, [lane]: emptyLane() }, lane)),
      body: <TriggerFields pool={pool} price={c.price} lane={lane} t={L.trigger} onChange={(nt) => update((l) => ({ ...l, trigger: nt }))} />,
    });
  }
  if (L.trigger && L.trigger2) {
    cards.push({
      id: { lane, part: "trigger2" },
      kicker: L.combine === "or" ? "Or when" : "And when",
      title: TITLES[L.trigger2.kind],
      headline: cap(describeTrigger(pool, lane, L.trigger2)),
      sub: describeTrigger(pool, lane, L.trigger2),
      icon: L.trigger2.kind === "trail" && up ? TrendingUp : ICONS[L.trigger2.kind],
      tone: "when",
      remove: () => update((l) => ({ ...l, trigger2: null, combine: undefined })),
      body: (
        <>
          <Choices
            items={[
              { id: "and", title: "Both must be true" },
              { id: "or", title: "Either one is enough" },
            ]}
            value={L.combine ?? "and"}
            onChange={(x) => update((l) => ({ ...l, combine: x as "and" | "or" }))}
          />
          <TriggerFields pool={pool} price={c.price} lane={lane} t={L.trigger2} onChange={(nt) => update((l) => ({ ...l, trigger2: nt }))} />
        </>
      ),
    });
  }
  if (L.trigger && L.holdMinutes) {
    cards.push({
      id: { lane, part: "hold" },
      kicker: "Only if it lasts",
      title: `${L.holdMinutes} min in a row`,
      sub: "A short move or a wick does not count",
      icon: Timer,
      tone: "when",
      remove: () => update((l) => ({ ...l, holdMinutes: undefined })),
      body: (
        <Field label="True for" hint="Minutes in a row (up to a day), counted from when a keeper first sees it true.">
          <Suffix value={L.holdMinutes} suffix="minutes" onChange={(x) => update((l) => ({ ...l, holdMinutes: num(x) }))} />
          <Chips values={[5, 15, 60, 240]} current={L.holdMinutes} label={(m) => (m >= 60 ? `${m / 60} h` : `${m} min`)} onPick={(m) => update((l) => ({ ...l, holdMinutes: m }))} />
        </Field>
      ),
    });
  }
  for (const a of L.actions) {
    if (a.kind === "move") continue;
    const set = (patch: Partial<Action>) => update((l) => withAction(l, { ...a, ...patch }));
    cards.push({
      id: { lane, part: "step", kind: a.kind },
      kicker: "Then",
      title: TITLES[a.kind],
      headline: cap(describeAction(pool, a, plan)),
      sub: describeAction(pool, a, plan),
      icon: ICONS[a.kind],
      remove: () => update((l) => ({ ...l, actions: l.actions.filter((x) => x.kind !== a.kind && !(a.kind === "withdraw" && x.kind === "convert")) })),
      body: <StepFields pool={pool} a={a} set={set} num={num} />,
    });
  }
  if (move && plan) {
    const backId = backLaneOf(lane);
    const B = plan.back[backId];
    cards.push({
      id: { lane, part: "move" },
      kicker: "Then move it",
      title: plan.where === "park" && plan.parkPool ? `Into ${poolByIndex(plan.parkPool)?.label ?? "another pool"}` : `Hold ${move.to === "base" ? pool.base.symbol : pool.quote.symbol}`,
      sub: describeAction(pool, move, plan),
      icon: Waypoints,
      tone: "move",
      remove: c.planLocked ? undefined : () => c.setRules((r) => removeMove(r, lane)),
      editable: !c.planLocked,
      body: <MoveFields pool={pool} lane={lane} plan={plan} move={move} locked={c.planLocked} setPlan={c.setPlan} update={update} num={num} />,
    });
    cards.push({
      id: { lane, part: "back" },
      kicker: "Come back when",
      title: B.trigger ? cap(whenClause(pool, backId, B)) : "Choose when",
      note: backAt(pool, rules, backId, c.ticks),
      icon: RotateCcw,
      tone: "move",
      warn: B.trigger ? c.v[backId === "down" ? "backDown" : "backUp"][0] : "Set when the money comes back",
      editable: !c.backLocked,
      body: <BackFields pool={pool} price={c.price} lane={backId} plan={plan} locked={c.backLocked} setPlan={c.setPlan} ticks={c.ticks} />,
    });
    cards.push({
      id: { lane, part: "into" },
      kicker: "Back into",
      title: "Your position, same range",
      sub: c.rangeLabel,
      icon: Undo2,
      tone: "move",
      editable: false,
      body: null,
    });
  }
  if (L.trigger && L.repeat && !move) {
    const part = (get(L, "withdraw")?.pct ?? 100) < 100 ? get(L, "withdraw")!.pct! : 0;
    const level = [L.trigger, L.trigger2].some((t) => t?.kind === "price" || t?.kind === "otherPool" || t?.kind === "chainlink");
    cards.push({
      id: { lane, part: "repeat" },
      kicker: "Finally",
      title: "Repeat",
      headline: L.maxRuns ? `Repeat, at most ${L.maxRuns} times` : "Repeat every time",
      sub: L.maxRuns ? `At most ${L.maxRuns} times` : "Runs again the next time",
      icon: Repeat,
      remove: () => update((l) => ({ ...l, repeat: false, maxRuns: undefined })),
      body: (
        <>
          {level && !get(L, "follow") && (
            <Field label="Move the price level after each run by">
              <Suffix value={L.stepPct ?? 5} suffix="%" onChange={(x) => update((l) => ({ ...l, stepPct: num(x) }))} />
            </Field>
          )}
          {part && L.maxRuns ? (
            <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
              Each run takes {part}% of what is left, so after {L.maxRuns} runs about {Math.round((1 - part / 100) ** L.maxRuns * 100)}% is still in.
            </p>
          ) : null}
          <Field label="Stop after" hint="Empty = no limit">
            <Suffix value={L.maxRuns ?? undefined} suffix="runs" onChange={(x) => update((l) => ({ ...l, maxRuns: num(x) || undefined }))} />
          </Field>
        </>
      ),
    });
  }

  // after a move nothing else can follow, but its condition can still be refined
  const canAdd = !locked && !(move && L.trigger && (c.planLocked || !moreOptions(rules, lane).length));
  const openCard = cards.find((card) => isOpen(card.id));
  return (
    <section className="fl-lane">
      <div className={`fl-branch ${up ? "up" : "down"}`}>
        <Icon className="h-3.5 w-3.5" />
        {laneTitle(pool, lane, L)}
      </div>
      {locked && <p className="mt-2 text-[12px] text-[var(--muted)]">Waits while the money is moved</p>}

      {cards.map((card) => {
        const k = cardKey(card.id);
        return (
          <div key={k} className="fl-step">
            <span className="fl-wire" aria-hidden="true" />
            <button className={`fl-node ${isOpen(card.id) ? "on" : ""} ${card.tone === "move" ? "move" : ""}`} onClick={() => toggle(card.id)} aria-expanded={isOpen(card.id)} title={card.sub}>
              <span className={`fl-ic ${card.tone ?? ""}`}>
                <card.icon className="h-3.5 w-3.5" strokeWidth={1.9} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[12px] text-[var(--muted)]">{card.kicker}</span>
                <span className="line-clamp-2 block text-[13.5px] font-medium leading-snug text-[var(--ink)]">{card.headline ?? card.title}</span>
                {card.note && <span className="mt-0.5 block text-[12px] text-[var(--glow)]">{card.note}</span>}
              </span>
              {card.warn && (
                <span className="fl-warn" title={card.warn}>
                  <AlertTriangle className="h-3 w-3" />
                </span>
              )}
            </button>
          </div>
        );
      })}

      {canAdd && (
        <div className="fl-step">
          <span className="fl-wire dashed" aria-hidden="true" />
          <div className="relative">
            <button className={`fl-plus ${c.adding ? "on" : ""}`} onClick={() => c.setAdding(c.adding ? null : { lane })} aria-expanded={!!c.adding}>
              <Plus className="h-3.5 w-3.5" />
              {!L.trigger ? "Add a condition" : move ? "Refine the condition" : L.actions.length ? "Add a step" : "Then what?"}
            </button>
            {c.adding && <AddMenu {...c} second={!!c.adding.second} onClose={() => c.setAdding(null)} />}
          </div>
        </div>
      )}

      {openCard && (
        <Inspector
          kicker={openCard.kicker}
          title={openCard.title}
          icon={openCard.icon}
          tone={openCard.tone}
          warn={openCard.warn}
          locked={!(openCard.editable ?? !locked)}
          onClose={() => c.setOpen(null)}
          onRemove={(openCard.editable ?? !locked) ? openCard.remove : undefined}
        >
          {openCard.body}
        </Inspector>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- the selected step's settings, in a floating panel

function Inspector({
  kicker,
  title,
  icon: Icon,
  tone,
  warn,
  locked,
  onClose,
  onRemove,
  children,
}: {
  kicker: string;
  title: string;
  icon: LucideIcon;
  tone?: "when" | "move";
  warn?: string;
  locked: boolean;
  onClose: () => void;
  onRemove?: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="fl-inspector" role="dialog" aria-label={`${kicker}: ${title}`}>
      <div className="flex items-center gap-2.5 px-4 pb-3 pt-4">
        <span className={`fl-ic ${tone ?? ""}`}>
          <Icon className="h-3.5 w-3.5" strokeWidth={1.9} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] text-[var(--muted)]">{kicker}</div>
          <div className="truncate text-[14px] font-semibold text-[var(--ink)]">{title}</div>
        </div>
        <button className="ed-icon" onClick={onClose} aria-label="Close">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex flex-col gap-3 overflow-y-auto px-4 pb-4">
        {warn && <div className="rounded-[8px] bg-[var(--amber-lt)] px-3 py-2 text-[12.5px] text-[var(--amber)]">{warn}</div>}
        <fieldset disabled={locked} className="flex flex-col gap-3 disabled:opacity-60">
          {children}
        </fieldset>
        {locked && <p className="text-[12px] text-[var(--muted)]">This part is fixed for an open position.</p>}
        {onRemove && (
          <button className="mt-1 flex items-center gap-1.5 self-start text-[12.5px] text-[var(--muted)] transition-colors hover:text-[var(--rose)]" onClick={onRemove}>
            <Trash2 className="h-3.5 w-3.5" /> Remove this step
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the Add menu: only what fits after the cards above

function AddMenu(c: ColumnProps & { second: boolean; onClose: () => void }) {
  const { pool, rules, lane, ticks } = c;
  const L = rules[lane];
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) c.onClose();
    };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [c]);
  const opts = { planLocked: c.planLocked };
  const before = useMemo(() => new Set(laneProblems(validate(pool, rules, ticks, opts), lane)), [pool, rules, ticks, lane, c.planLocked]); // eslint-disable-line react-hooks/exhaustive-deps
  // an option is offered when it leaves this side no worse; one that does not fit is shown greyed with the reason
  const problem = (o: Option) => laneProblems(validate(pool, o.apply(rules), ticks, opts), lane).find((e) => !before.has(e) && !GENERIC.has(e));
  const why = (list: Option[]) => list.map((o) => ({ ...o, why: o.second ? undefined : problem(o) })).sort((a, b) => Number(!!a.why) - Number(!!b.why));

  const groups: [string, Option[]][] = [];
  if (c.second || !L.trigger) groups.push([c.second ? `${L.combine === "or" ? "Or" : "And"} when…` : "When…", triggerOptions(pool, lane, c.price, ticks, c.second)]);
  else {
    const steps = has(L, "move") ? [] : why(stepOptions(pool, rules, lane).filter((o) => o.id !== "move" || !c.planLocked || !!rules.plan));
    if (steps.length) groups.push([L.actions.length ? "Then also…" : "Then…", steps]);
    const more = why(moreOptions(rules, lane));
    if (more.length) groups.push(["Refine the condition", more]);
  }

  const pick = (o: Option) => {
    if (o.second) {
      c.setAdding({ lane, second: true });
      return;
    }
    c.setRules((r) => o.apply(r));
    c.setAdding(null);
    // a condition that needs something first (your own contract's address, the other pool's price) opens its settings at once
    if ((o.id === "card" || o.id === "otherPool") && o.open) c.setOpen(cardKey(o.open));
  };

  return (
    <div
      ref={ref}
      className="absolute left-1/2 top-[calc(100%+6px)] z-20 w-[320px] -translate-x-1/2 max-h-[60vh] origin-top animate-[menu-in_120ms_ease-out] overflow-y-auto rounded-[12px] bg-[var(--white2)] p-1.5 shadow-[inset_0_0_0_1px_var(--line),0_24px_48px_-20px_rgba(0,0,0,0.85)]"
    >
      {groups.map(([title, list]) => (
        <div key={title} className="mb-1 last:mb-0">
          <div className="px-2.5 pb-1 pt-2 text-[12px] font-medium text-[var(--muted)]">{title}</div>
          {list.map((o) => (
            <button
              key={o.id}
              disabled={!!o.why}
              onClick={() => pick(o)}
              className="flex w-full items-center gap-3 rounded-[var(--r)] px-2.5 py-2 text-left enabled:hover:bg-[var(--line2)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-[8px] ${o.id === "move" ? "text-[var(--blue)]" : "text-[var(--muted)]"}`}>
                <o.icon className="h-4 w-4" strokeWidth={1.75} />
              </span>
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold">{o.label}</span>
                <span className="block text-[12px] text-[var(--muted)]">{o.why ? `Not here: ${o.why}` : o.hint}</span>
              </span>
            </button>
          ))}
        </div>
      ))}
      {!groups.length && <div className="p-4 text-center text-[13px] text-[var(--muted)]">Nothing more fits on this side.</div>}
    </div>
  );
}

// ---------------------------------------------------------------- settings inside the cards

function Choices({
  items,
  value,
  onChange,
  disabled,
  grid,
}: {
  items: { id: string; title: string; hint?: string }[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  /** two columns, for longer lists */
  grid?: boolean;
}) {
  return (
    <div className={grid ? "grid grid-cols-1 gap-0.5 sm:grid-cols-2" : "flex flex-col gap-0.5"} role="radiogroup">
      {items.map((x) => (
        <button
          key={x.id}
          role="radio"
          aria-checked={value === x.id}
          disabled={disabled}
          onClick={() => onChange(x.id)}
          className={`flex items-start gap-2.5 rounded-[var(--r)] px-2 py-1.5 text-left transition-colors ${value === x.id ? "bg-[var(--line2)]" : "hover:bg-[var(--line2)]/60"}`}
        >
          <span className={`mt-1 h-3.5 w-3.5 shrink-0 rounded-full border ${value === x.id ? "border-[4px] border-[var(--glow)]" : "border-[var(--muted2)]"}`} />
          <span className="min-w-0">
            <span className="block text-[13px] font-medium">{x.title}</span>
            {x.hint && value === x.id && <span className="block text-[12px] text-[var(--muted)]">{x.hint}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}

function Chips<T extends number>({ values, current, label, onPick }: { values: T[]; current: T | undefined; label: (x: T) => string; onPick: (x: T) => void }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {values.map((x) => (
        <button key={x} className="chip" data-on={current === x} onClick={() => onPick(x)}>
          {label(x)}
        </button>
      ))}
    </div>
  );
}

function StepFields({ pool, a, set, num }: { pool: Pool; a: Action; set: (patch: Partial<Action>) => void; num: (s: string) => number }) {
  if (a.kind === "withdraw")
    return (
      <Field label="How much">
        <Chips values={[25, 50, 100]} current={a.pct} label={(x) => (x === 100 ? "All of it" : `${x}%`)} onPick={(x) => set({ pct: x })} />
        <div className="mt-1.5">
          <Suffix value={a.pct ?? 100} suffix="%" onChange={(x) => set({ pct: num(x) })} />
        </div>
      </Field>
    );
  if (a.kind === "convert")
    return (
      <>
        <Choices
          items={(["quote", "base"] as const).map((to) => ({ id: to, title: `Swap to ${to === "quote" ? pool.quote.symbol : pool.base.symbol}` }))}
          value={a.to ?? "quote"}
          onChange={(x) => set({ to: x as "base" | "quote" })}
        />
        <p className="text-[12px] text-[var(--muted)]">Never worse than your slippage limit.</p>
      </>
    );
  if (a.kind === "follow")
    return (
      <Field label="New range width" hint="Around the price. The run swaps to the mix of tokens it needs">
        <Suffix value={a.widthPct ?? 5} suffix="%" onChange={(x) => set({ widthPct: num(x) })} />
      </Field>
    );
  if (a.kind === "collect") return <p className="text-[13px] text-[var(--muted)]">Fees earned so far go to your wallet instead of staying in the position.</p>;
  return <p className="text-[13px] text-[var(--muted)]">Fees go back into the same range.</p>;
}

/** Where a move takes the money: any other pool sharing a token, or holding one token. */
function MoveFields({
  pool,
  lane,
  plan,
  move,
  locked,
  setPlan,
  update,
  num,
}: {
  pool: Pool;
  lane: LaneId;
  plan: PlanB;
  move: Action;
  locked: boolean;
  setPlan: (fn: (pl: PlanB) => PlanB) => void;
  update: (fn: (l: Lane) => Lane) => void;
  num: (s: string) => number;
}) {
  const pools = parkable(pool);
  const holds = (lane === "down" ? (["quote", "base"] as const) : (["base", "quote"] as const)).map((to) => ({
    id: `hold-${to}`,
    title: `Hold ${to === "quote" ? pool.quote.symbol : pool.base.symbol}`,
    hint: "no pool, kept for you",
  }));
  const value = plan.where === "park" ? `pool-${plan.parkPool}` : `hold-${move.to ?? (lane === "down" ? "quote" : "base")}`;
  const choose = (id: string) => {
    if (id.startsWith("pool-")) {
      const q = poolByIndex(Number(id.slice(5)));
      setPlan((pl) => ({ ...pl, where: "park", parkPool: q?.index, parkWidthPct: q ? defaultWidthPct(q) : pl.parkWidthPct }));
      update((l) => withAction(l, { kind: "move" }));
    } else {
      setPlan((pl) => ({ ...pl, where: "wait", parkPool: undefined }));
      update((l) => withAction(l, { kind: "move", to: id.slice(5) as "base" | "quote" }));
    }
  };
  return (
    <>
      <Field label="Move it into">
        <select className="input" value={value} onChange={(e) => choose(e.target.value)} disabled={locked}>
          {pools.length > 0 && (
            <optgroup label="Another pool">
              {pools.map((q) => {
                const sh = sharedToken(pool, q);
                const via = sh === "token0" ? pool.token0.symbol : sh === "token1" ? pool.token1.symbol : null;
                return (
                  <option key={q.index} value={`pool-${q.index}`}>
                    {q.label}
                    {via ? ` · via ${via}` : " · same pair"}
                  </option>
                );
              })}
            </optgroup>
          )}
          <optgroup label="No pool: hold a token">
            {holds.map((h) => (
              <option key={h.id} value={h.id}>
                {h.title}
              </option>
            ))}
          </optgroup>
        </select>
      </Field>
      {plan.where === "park" && (
        <Field label="Range in that pool" hint="Around that pool's price when the money arrives">
          <Suffix value={plan.parkWidthPct ?? 5} suffix="% each way" onChange={(x) => setPlan((pl) => ({ ...pl, parkWidthPct: num(x) }))} />
          <Chips values={[0.2, 1, 5, 10]} current={plan.parkWidthPct} label={(x) => `±${x}%`} onPick={(x) => setPlan((pl) => ({ ...pl, parkWidthPct: x }))} />
        </Field>
      )}

    </>
  );
}

/** When the moved money comes back. `lane` is the direction of the way back. */
function BackFields({
  pool,
  price,
  lane,
  plan,
  locked,
  setPlan,
  ticks,
}: {
  pool: Pool;
  price: number;
  lane: LaneId;
  plan: PlanB;
  locked: boolean;
  setPlan: (fn: (pl: PlanB) => PlanB) => void;
  ticks?: [number, number];
  /** The pool's tick now. */
  tick?: number;
}) {
  const B = plan.back[lane];
  // it always comes back into the same range, so a turn or a wait counts only once the price is in that range again
  const inside: Trigger = B.trigger?.backIn ? B.trigger : { kind: "price", backIn: true };
  const also = B.trigger?.backIn ? (B.trigger2 ?? null) : null;
  const set = (t: Trigger, t2: Trigger | null = null) =>
    setPlan((pl) => ({ ...pl, back: { ...pl.back, [lane]: { ...pl.back[lane], trigger: t, trigger2: t2, combine: t2 ? "and" : undefined, actions: [{ kind: "move" }], repeat: true } } }));
  const b = pool.base.symbol;
  const rising = lane === "up";
  const kinds: { id: string; title: string; hint: string; pick: () => void }[] = [
    { id: "backIn", title: `${b} is back in my range`, hint: "Optionally a margin inside it, so a price hovering at the edge does not bounce it back", pick: () => set(inside) },
    { id: "trail", title: `Back in my range, and ${rising ? "up a % from its low" : "down a % from its high"}`, hint: "Waits for the turn too", pick: () => set(inside, { kind: "trail", trailPct: 5 }) },
    { id: "timer", title: "Back in my range, and after a time", hint: "Waits at least this long", pick: () => set(inside, { kind: "timer", hours: 24 }) },
    { id: "price", title: `${b} ${rising ? "rises above" : "drops below"} a price`, hint: "A price you choose", pick: () => set({ kind: "price", price: outside(pool, price, ticks, lane, 5) }) },
  ];
  const current = B.trigger?.backIn ? (also?.kind ?? "backIn") : (B.trigger?.kind ?? "");
  return (
    <>
      <Choices items={kinds} value={current} onChange={(id) => kinds.find((k) => k.id === id)!.pick()} disabled={locked} />
      {B.trigger?.backIn && (
        <Field label="Margin inside the range">
          <Chips values={[0, 0.5, 1, 2]} current={B.trigger.bufferPct ?? 0} label={(x) => (x ? `${x}%` : "At the edge")} onPick={(x) => set({ kind: "price", backIn: true, bufferPct: x || undefined }, also)} />
        </Field>
      )}
      {also && <TriggerFields pool={pool} price={price} lane={lane} t={also} onChange={(nt) => set(inside, nt)} />}
      {B.trigger && !B.trigger.backIn && <TriggerFields pool={pool} price={price} lane={lane} t={B.trigger} onChange={(nt) => set(nt, B.trigger2 ?? null)} />}
      {locked && <p className="text-[12px] text-[var(--muted)]">This can be changed while the money is moved.</p>}
    </>
  );
}

const CONDITION_ABI = [
  {
    type: "function",
    name: "isMet",
    stateMutability: "view",
    inputs: [
      { name: "autopilot", type: "address" },
      { name: "positionId", type: "uint256" },
      { name: "upper", type: "bool" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;
/** EIP-1967: where a standard proxy keeps its implementation's address. */
const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

/** Your own condition: paste a contract's address. Every step of the check is shown as it happens. */
function CardFields({ pool, lane, t, onChange }: { pool: Pool; lane: LaneId; t: Trigger; onChange: (t: Trigger) => void }) {
  const raw = (t.contract ?? "").trim();
  const addr = isAddress(raw) ? (raw as `0x${string}`) : undefined;
  const code = useBytecode({ chainId: CHAIN_ID, address: addr, query: { enabled: !!addr } });
  const hasCode = !!code.data && code.data !== "0x";
  const answer = useReadContract({
    chainId: CHAIN_ID,
    address: addr,
    abi: CONDITION_ABI,
    functionName: "isMet",
    args: [CORE.autopilot, 0n, contractSide(pool, lane) === "upper"],
    query: { enabled: hasCode, retry: false },
  });
  const impl = useStorageAt({ address: addr, slot: IMPL_SLOT, query: { enabled: hasCode } });
  const proxy = !!impl.data && !/^0x0*$/.test(impl.data);

  const status: { tone: "muted" | "bad" | "ok"; text: string } | null = !raw
    ? { tone: "muted", text: "Paste the address of a contract with isMet(address autopilot, uint256 positionId, bool upper) returns (bool)." }
    : !addr
      ? { tone: "bad", text: "That is not an address: 0x followed by 40 hex characters." }
      : code.isLoading
        ? { tone: "muted", text: "Looking for the contract…" }
        : !hasCode
          ? { tone: "bad", text: `No contract at this address on ${CHAINS[CHAIN_ID].label}. Check the address and the network.` }
          : answer.isLoading
            ? { tone: "muted", text: "Asking it isMet…" }
            : answer.isError
              ? { tone: "bad", text: "This contract does not answer isMet(address, uint256, bool) → bool, so this side would never run." }
              : { tone: "ok", text: `It answers. Right now it says ${answer.data ? "yes: the side would run" : "no"}.` };
  const color = { muted: "text-[var(--muted)]", bad: "text-[var(--rose)]", ok: "text-[var(--sage)]" }[status!.tone];

  return (
    <>
      <Field label="Your condition contract">
        <input className="input font-mono text-[13px]" value={t.contract ?? ""} placeholder="0x…" spellCheck={false} onChange={(e) => onChange({ ...t, contract: e.target.value.trim() })} />
      </Field>
      <p className={`flex items-start gap-1.5 text-[12.5px] leading-relaxed ${color}`} role="status" aria-live="polite">
        {status!.tone === "ok" ? <Check className="mt-[2px] h-3.5 w-3.5 shrink-0" /> : status!.tone === "bad" ? <AlertTriangle className="mt-[2px] h-3.5 w-3.5 shrink-0" /> : null}
        <span>{status!.text}</span>
      </p>
      {addr && hasCode && (
        <a className="self-start text-[12px] text-[var(--muted)] underline underline-offset-4" href={explorerAddress(addr)} target="_blank" rel="noreferrer">
          Read its code on the explorer
        </a>
      )}
      {proxy && (
        <p className="rounded-[8px] bg-[var(--amber-lt)] px-3 py-2 text-[12px] text-[var(--amber)]">
          This is an upgradeable proxy: whoever controls it can change what it answers later.
        </p>
      )}
      <p className="text-[12px] leading-relaxed text-[var(--muted)]">
        It only decides when this side runs; it cannot touch your money, and every guard still applies. One contract per position (it is told which side
        asks). The backtest cannot replay it.
      </p>
    </>
  );
}

/** The settings of one condition. Reads the watched pool's price for hints and quick buttons. */
function TriggerFields({ pool, price, lane, t, onChange }: { pool: Pool; price: number; lane: LaneId; t: Trigger; onChange: (t: Trigger) => void }) {
  const num = (s: string) => (s === "" ? NaN : Number(s));
  const w = watchedBy(pool, t);
  const { data: wState } = useReadContract({ chainId: CHAIN_ID, address: CORE.ruleBook, abi: ruleBookAbi, functionName: "poolState", args: [w.index] });
  const wPrice = wState ? priceAtTick(w, Number(wState[1])) : w.index === pool.index ? price : undefined;

  const from = wPrice;
  useEffect(() => {
    if (t.kind === "otherPool" && t.price === undefined && wPrice) onChange({ ...t, price: wPrice * (lane === "down" ? 0.95 : 1.05) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wState, t.poolIndex, t.kind]);

  return (
    <>
      {t.kind === "leave" && (
        <Field label="How far past the edge" hint="0 = as soon as the price leaves your range">
          <Suffix value={t.bufferPct ?? 0} suffix="%" onChange={(x) => onChange({ ...t, bufferPct: num(x) })} />
        </Field>
      )}
      {t.kind === "otherPool" && (
        <Field label="Pool to watch">
          <select className="input" value={t.poolIndex ?? ""} onChange={(e) => onChange({ ...t, poolIndex: Number(e.target.value), price: undefined })}>
            {watchable(pool).map((o) => (
              <option key={o.index} value={o.index}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      )}
      {(t.kind === "price" || t.kind === "otherPool" || t.kind === "chainlink") && !t.backIn && (
        <Field
          label={t.kind === "chainlink" ? `Chainlink's ${w.base.symbol} price` : `${w.base.symbol} price`}
          hint={
            wPrice === undefined
              ? "Reading its price…"
              : t.kind === "chainlink"
              ? `Now about ${fmt(wPrice)} ${w.quote.symbol} (the pool follows Chainlink). Chainlink updates on about a 0.5% move or hourly.`
              : `Now ${fmt(wPrice)} ${w.quote.symbol}${t.kind === "otherPool" ? ` in ${w.label}` : ""}`
          }
        >
          <Suffix value={t.price === undefined ? undefined : round(t.price)} suffix={w.quote.symbol} onChange={(x) => onChange({ ...t, price: num(x) })} />
          {from !== undefined && <Chips values={[-10, -5, 5, 10]} current={undefined} label={(d) => `${d > 0 ? "+" : ""}${d}%`} onPick={(d) => onChange({ ...t, price: from * (1 + d / 100) })} />}
        </Field>
      )}
      {t.kind === "card" && <CardFields pool={pool} lane={lane} t={t} onChange={onChange} />}
      {t.kind === "trail" && (
        <Field label={lane === "down" ? `How far ${pool.base.symbol} falls from its high` : `How far ${pool.base.symbol} rises from its low`} hint="The best price is remembered on-chain; keepers update it.">
          <Suffix value={t.trailPct ?? 5} suffix="%" onChange={(x) => onChange({ ...t, trailPct: num(x) })} />
          <Chips values={[2, 5, 10, 20]} current={t.trailPct} label={(x) => `${x}%`} onPick={(x) => onChange({ ...t, trailPct: x })} />
        </Field>
      )}
      {t.kind === "fees" && (
        <Field label="When the fees earned reach" hint="Of the position's value, since the fees were last collected">
          <Suffix value={t.feesPct ?? 0.5} suffix="%" onChange={(x) => onChange({ ...t, feesPct: num(x) })} />
          <Chips values={[0.1, 0.5, 1, 2]} current={t.feesPct} label={(x) => `${x}%`} onPick={(x) => onChange({ ...t, feesPct: x })} />
        </Field>
      )}
      {t.kind === "apr" && (
        <Field label="When the fees earn less than" hint="A yearly rate, from the fees since they were last collected (after at least an hour)">
          <Suffix value={t.aprPct ?? 5} suffix="% a year" onChange={(x) => onChange({ ...t, aprPct: num(x) })} />
          <Chips values={[2, 5, 10, 20]} current={t.aprPct} label={(x) => `${x}%`} onPick={(x) => onChange({ ...t, aprPct: x })} />
        </Field>
      )}
      {t.kind === "timer" && (
        <Field label="Every">
          <Suffix value={t.hours ?? 24} suffix="hours" onChange={(x) => onChange({ ...t, hours: num(x) })} />
          <Chips values={[1, 6, 24, 168]} current={t.hours} label={(h) => (h === 168 ? "1 week" : `${h}h`)} onPick={(h) => onChange({ ...t, hours: h })} />
        </Field>
      )}
    </>
  );
}

// ---------------------------------------------------------------- summary

/** One side in plain words, with the way back of a move. */
function Sentence({ pool, lane, rules, rangeLabel }: { pool: Pool; lane: LaneId; rules: Rules; rangeLabel: string }) {
  const L = rules[lane];
  const text = describeLane(pool, lane, L, rules.plan);
  const back = rules.plan && has(L, "move") ? rules.plan.back[backLaneOf(lane)] : null;
  const into = `the same range (${rangeLabel})`;
  return (
    <p>
      <span className={`font-semibold ${lane === "up" ? "text-[var(--sage)]" : "text-[var(--rose)]"}`}>{laneTitle(pool, lane, L)}: </span>
      {text ?? <span className="text-[var(--muted)]">nothing happens.</span>}
      {back?.trigger && (
        <span>
          {" "}
          It comes back into {into} when {whenClause(pool, backLaneOf(lane), back)}.
        </span>
      )}
    </p>
  );
}


/** Settings, as fields (the top bar shows them in a small panel). */
function AdvancedFields({ value, onChange }: { value: Advanced; onChange: (a: Advanced) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <Field label="Most a run may cost in gas" hint="You pay a run's real gas, never more than this. 0 = set it for me">
        <Suffix value={value.maxCostUsd} suffix="$" onChange={(x) => onChange({ ...value, maxCostUsd: Math.max(0, Number(x)) })} />
      </Field>
      <Field label="Swap slippage limit" hint="How far past the price a swap may go (up to 10%). Past it, the run waits">
        <Suffix value={value.slippagePct} suffix="%" onChange={(x) => onChange({ ...value, slippagePct: Math.min(10, Math.max(0.1, Number(x))) })} />
      </Field>
      <Field label="Plan expires after" hint="Then it stops running; the position stays yours. 0 = never">
        <Suffix value={value.expiryDays} suffix="days" onChange={(x) => onChange({ ...value, expiryDays: Math.max(0, Number(x)), expiresAt: undefined })} />
      </Field>
      <p className="text-[12px] text-[var(--muted)]">
        Prices count only near Chainlink, and no step sells into a push.{" "}
        <a className="underline decoration-[var(--line)] underline-offset-4 hover:text-[var(--ink)]" href="/docs#safety" target="_blank" rel="noreferrer">
          How it&apos;s protected
        </a>
      </p>
    </div>
  );
}

const round = (n: number) => (n >= 100 ? Math.round(n * 100) / 100 : Number(n.toPrecision(6)));

