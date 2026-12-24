// A plan whose conditions nobody can read (src/sealed/SealedPlans.sol). It has two parts: a shell that everyone sees, which
// says what is done, and levels, which say when and are encrypted. This file makes both from a plan of the editor, and puts
// the plan together again for whoever may read the levels.
//
// Every side of every hidden plan has the same shape: two groups of seven levels, one per meter. A side is due when all seven
// meters reach the levels of one group. So "and" puts two conditions into one group, "or" into two; a condition that is not
// used has level 0, and a group that is not used the level NEVER.
import { type Pool, pctForTicks, priceAtTick, tickAtPrice, ticksForPct } from "./pools";
import { PRIVATE, TICK_BASE } from "./private";
import { type Lane, type LaneId, type Rules, type Trigger, LANES, emptyLane, has, legPools, materialize, slotsOf } from "./rules";

export const METERS = 7;
export const [PRICE, PAST, TRAIL, FEES, TIME, AWAY, SLOW] = [0, 1, 2, 3, 4, 5, 6];
export const NEVER = 2 ** 32 - 1;
const SLOW_TOP = 1_000_000_000;
/** The least time between two runs of a repeating hidden plan. The Autopilot wants one, and it is public. */
export const LEAST_HOURS = 1;

const LN = Math.log(1.0001);
const round = (x: number, by = 100) => Math.round(x * by) / by;
const live = (l: Lane) => !!l.trigger && l.actions.length > 0;
type Lanes = { down: Lane; up: Lane };

/** Whether a decoded rule asks SealedPlans: what the public sees of a hidden plan. */
export const isShell = (r?: Rules | null) => !!PRIVATE && !!r && [r.down, r.up].some((l) => l.trigger?.kind === "card" && l.trigger.contract?.toLowerCase() === PRIVATE!.plans.toLowerCase());

// ------------------------------------------------------------------ what cannot be hidden

/** Why a plan cannot be hidden as it is, in plain words. */
export function hideProblems(p: Pool, r: Rules): string[] {
  const out = new Set<string>();
  const lane = (l: Lane, away: boolean) => {
    if (!live(l)) return;
    const ts = [l.trigger!, ...(l.trigger2 ? [l.trigger2] : [])];
    for (const t of ts) {
      if (t.kind === "card") out.add("Your own condition contract is public. Remove it to hide this plan.");
      if (t.kind === "otherPool" || (t.poolIndex && t.poolIndex !== p.index)) out.add("Only this pair's price can be hidden, not a price in another pool.");
      if (away && t.kind === "leave") out.add("While the money is elsewhere, “leaves its range” cannot be hidden.");
      if (l.repeat && !has(l, "move") && t.kind === "timer" && (t.hours ?? 0) < LEAST_HOURS) out.add("A hidden plan repeats at most once an hour: use a longer timer.");
    }
    const steps = l.repeat && !has(l, "move") && !has(l, "follow") && ts.some((t) => t.kind === "price" || t.kind === "chainlink");
    if (steps) out.add("A price level that moves after each run cannot be hidden. Turn repeat off, or use another condition.");
    if (l.holdMinutes && (l.trigger2 || l.trigger!.kind !== "leave")) out.add("“Only if it lasts” can be hidden for “leaves my range” alone.");
  };
  LANES.forEach((x) => lane(r[x], false));
  if (r.plan) LANES.forEach((x) => lane(r.plan!.back[x], true));
  return [...out];
}

// ------------------------------------------------------------------ hiding

/** The same steps, under a condition that says nothing. */
function shellLane(l: Lane, plans: string): Lane {
  const goes = l.repeat && !has(l, "move");
  return {
    trigger: { kind: "card", contract: plans },
    actions: l.actions,
    repeat: l.repeat,
    ...(goes ? { trigger2: { kind: "timer" as const, hours: LEAST_HOURS }, combine: "and" as const } : {}),
    ...(l.maxRuns ? { maxRuns: l.maxRuns } : {}),
  };
}
/** Both sides get one, also when only one is used: its double does the same, at levels that are never reached. */
const shellLanes = (l: Lanes, plans: string): Lanes => ({ down: shellLane(live(l.down) ? l.down : l.up, plans), up: shellLane(live(l.up) ? l.up : l.down, plans) });

/** What everyone sees of a plan once it is hidden. */
export const shellOf = (r: Rules, plans: string = PRIVATE!.plans): Rules => ({ ...shellLanes(r, plans), ...(r.plan ? { plan: { ...r.plan, back: shellLanes(r.plan.back, plans) } } : {}) });

/** The levels one condition stands for, on its meters. `upper`: the contract side, where ticks rise. */
function levelsFor(p: Pool, t: Trigger, upper: boolean, holdMinutes?: number): [number, number][] {
  switch (t.kind) {
    case "price":
    case "chainlink": {
      const tick = Math.round(tickAtPrice(p, t.price ?? 0));
      return [[PRICE, upper ? TICK_BASE + tick : TICK_BASE - tick + 1]];
    }
    case "leave":
      return [[PAST, ticksForPct(t.bufferPct ?? 0) + 1], ...(holdMinutes ? [[AWAY, holdMinutes] as [number, number]] : [])];
    case "trail": {
      const rise = upper === p.baseIs0; // the base token's price, which the owner thinks in
      const pct = t.trailPct ?? 5;
      const ticks = Math.max(1, Math.round((rise ? Math.log(1 + pct / 100) : -Math.log(1 - Math.min(pct, 99.99) / 100)) / LN));
      return [[TRAIL, upper ? ticks : ticks + 1]];
    }
    case "fees":
      return [[FEES, Math.max(1, Math.round((t.feesPct ?? 1) * 10_000))]]; // never 0: that is a condition not used
    case "apr":
      return [[SLOW, SLOW_TOP - Math.round((t.aprPct ?? 5) * 100) + 1]];
    case "timer":
      return [[TIME, Math.max(1, Math.round((t.hours ?? 24) * 60))]];
    default:
      throw new Error("This condition cannot be hidden.");
  }
}

function sideLevels(p: Pool, l: Lane, upper: boolean): number[] {
  const v = new Array<number>(2 * METERS).fill(NEVER);
  if (!live(l)) return v;
  const put = (group: number, t: Trigger) => {
    if (v[group] === NEVER) v.fill(0, group, group + METERS);
    // two of a kind joined by "and": the further one
    for (const [m, x] of levelsFor(p, t, upper, l.holdMinutes)) v[group + m] = Math.max(v[group + m], x);
  };
  put(0, l.trigger!);
  if (l.trigger2) put(l.combine === "or" ? METERS : 0, l.trigger2);
  return v;
}

/** Which lane is on the contract's lower and upper side. The sides of a shell look alike, so the pool decides. */
const lowerLane = (shell: Lanes, own: Pool, watch: Pool): LaneId => (slotsOf(own, shell, watch).down === "lower" ? "down" : "up");

/** The shell and the levels of a plan, in the order SealedPlans.seal takes them: per leg the lower side, then the upper. */
export function hide(p: Pool, r: Rules, range: [number, number], plans: string = PRIVATE!.plans): { shell: Rules; levels: bigint[] } {
  const problems = hideProblems(p, r);
  if (problems.length) throw new Error(problems[0]);
  const real = materialize(p, r, range); // "back in my range" gets its price
  const shell = shellOf(real, plans);
  const leg = (lanes: Lanes, shells: Lanes, own: Pool) => {
    const low = lowerLane(shells, own, p);
    return [...sideLevels(p, lanes[low], false), ...sideLevels(p, lanes[low === "down" ? "up" : "down"], true)];
  };
  const levels = leg(real, shell, p);
  if (real.plan) levels.push(...leg(real.plan.back, shell.plan!.back, legPools(p, real.plan).away));
  return { shell, levels: levels.map(BigInt) };
}

// ------------------------------------------------------------------ and back

function triggersOf(p: Pool, v: number[], upper: boolean): { ts: Trigger[]; hold?: number } {
  const ts: Trigger[] = [];
  const rise = upper === p.baseIs0;
  if (v[PRICE]) ts.push({ kind: "price", price: priceAtTick(p, upper ? v[PRICE] - TICK_BASE : TICK_BASE - v[PRICE] + 1) });
  if (v[PAST]) ts.push({ kind: "leave", bufferPct: round(pctForTicks(v[PAST] - 1)) });
  if (v[TRAIL]) {
    const ticks = upper ? v[TRAIL] : v[TRAIL] - 1;
    ts.push({ kind: "trail", trailPct: round((rise ? Math.exp(ticks * LN) - 1 : 1 - Math.exp(-ticks * LN)) * 100) });
  }
  if (v[FEES]) ts.push({ kind: "fees", feesPct: v[FEES] / 10_000 });
  if (v[SLOW]) ts.push({ kind: "apr", aprPct: (SLOW_TOP + 1 - v[SLOW]) / 100 });
  if (v[TIME]) ts.push({ kind: "timer", hours: round(v[TIME] / 60) });
  return { ts, hold: v[AWAY] || undefined };
}

function laneOf(p: Pool, shell: Lane, v: number[], upper: boolean): Lane {
  const groups = [v.slice(0, METERS), v.slice(METERS)].filter((g) => g[0] !== NEVER);
  if (!groups.length) return emptyLane(); // the double of a side that is not used
  const [a, b] = groups.map((g) => triggersOf(p, g, upper));
  const lane: Lane = { trigger: a.ts[0] ?? null, actions: shell.actions, repeat: shell.repeat };
  if (shell.maxRuns) lane.maxRuns = shell.maxRuns;
  if (a.hold) lane.holdMinutes = a.hold;
  if (b?.ts[0]) Object.assign(lane, { trigger2: b.ts[0], combine: "or" });
  else if (a.ts[1]) Object.assign(lane, { trigger2: a.ts[1], combine: "and" });
  return lane;
}

/** A plan as its owner made it, from the shell on the chain and the levels they decrypted. */
export function unhide(p: Pool, shell: Rules, levels: bigint[]): Rules {
  const n = levels.map(Number);
  if (n.length !== (shell.plan ? 56 : 28)) throw new Error("These are not the levels of this plan.");
  const leg = (s: Lanes, own: Pool, from: number): Lanes => {
    const low = lowerLane(s, own, p);
    const high: LaneId = low === "down" ? "up" : "down";
    const side = (i: number) => n.slice(from + i * 14, from + (i + 1) * 14);
    return { [low]: laneOf(p, s[low], side(0), false), [high]: laneOf(p, s[high], side(1), true) } as Lanes;
  };
  const out: Rules = { ...leg(shell, p, 0), hidden: true };
  if (shell.plan) out.plan = { ...shell.plan, back: leg(shell.plan.back, legPools(p, shell.plan).away, 28) };
  return out;
}

/** The price a public question was about, for the owner to see what others have learned. */
export const askedPrice = (p: Pool, at: bigint, upper: boolean) => {
  const m = Number(at & 0xffffffffn);
  return priceAtTick(p, upper ? m - TICK_BASE : TICK_BASE - m);
};
