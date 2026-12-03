// Who runs a strategy. A plain "withdraw everything when the price gets here" is done by the hook, inside the swap that
// crosses the price (src/SharedPositions.sol). Everything else goes to the ConditionalOrders vault, where keepers run it.
// The user builds both the same way; this picks where the deposit goes.
import { type Pool, maxUsable, minUsable, priceAtTick, priceRange } from "./pools";
import { type Lane, type LaneId, type Rules, emptyLane, get } from "./rules";
import { NO_LOWER, NO_UPPER, levelsFor } from "./shared";

export type Route =
  | { by: "hook"; lowerLevel: number; upperLevel: number; low: number | null; high: number | null }
  | { by: "keepers"; why: string };

const MIN_USD = 100; // swaps only withdraw groups worth this much (SharedPositions)
const keepers = (why: string): Route => ({ by: "keepers", why });

/** The exit price of one side in the app's terms, or why the hook cannot run that side. */
function exitPrice(p: Pool, lane: Lane, id: LaneId, range: [number, number]): number | string {
  const t = lane.trigger!;
  if (lane.trigger2) return "two conditions on one side";
  if (lane.holdMinutes) return "it waits before it runs";
  if (lane.repeat) return "it runs more than once";
  if (lane.actions.some((a) => a.kind === "convert")) return "converting needs a separate swap";
  if (lane.actions.some((a) => a.kind !== "withdraw" && a.kind !== "collect") || (get(lane, "withdraw")?.pct ?? 0) < 100) return "only full withdrawals run inside swaps";
  if (t.kind === "leave") {
    if (range[0] <= minUsable(p.key.tickSpacing) && range[1] >= maxUsable(p.key.tickSpacing)) return "a full range is never left";
    const [lo, hi] = priceRange(p, range[0], range[1]);
    const b = (t.bufferPct ?? 0) / 100;
    return id === "down" ? lo * (1 - b) : hi * (1 + b);
  }
  if (t.kind === "price" && (!t.poolIndex || t.poolIndex === p.index) && !t.backIn && (t.price ?? 0) > 0) return t.price!;
  return t.kind === "price" || t.kind === "otherPool" ? "it watches another pool" : "only prices of this pool can be checked inside its swaps";
}

/** Where a strategy runs. `usd` is the deposit's value when it is known. */
export function routeOf(p: Pool, r: Rules, range: [number, number], tick: number | undefined, usd?: number): Route {
  if (!p.hooked) return keepers("this pool does not use the Alucard hook");
  if (r.plan) return keepers("moving money needs a separate transaction");
  const out: { down: number | null; up: number | null } = { down: null, up: null };
  for (const id of ["down", "up"] as const) {
    if (!r[id].trigger) continue;
    const x = exitPrice(p, r[id], id, range);
    if (typeof x === "string") return keepers(x);
    out[id] = x;
  }
  if (out.down === null && out.up === null) return keepers("nothing is set yet");
  const [lowerLevel, upperLevel] = levelsFor(p, out.down, out.up);
  if (lowerLevel >= upperLevel || (tick !== undefined && (tick < lowerLevel || tick >= upperLevel))) return keepers("the price is already past an exit");
  if (usd !== undefined && usd < MIN_USD) return keepers(`the hook runs positions of $${MIN_USD} or more`);
  // the prices it really exits at: moved outward to the pool's tick spacing
  const at = (l: number) => (l === NO_LOWER || l === NO_UPPER ? null : priceAtTick(p, l));
  const [low, high] = p.baseIs0 ? [at(lowerLevel), at(upperLevel)] : [at(upperLevel), at(lowerLevel)];
  return { by: "hook", lowerLevel, upperLevel, low, high };
}

/** A hook-run position as the rules the user built. */
export function rulesOfExit(p: Pool, low: number | null, high: number | null, range: [number, number]): Rules {
  const edges = priceRange(p, range[0], range[1]);
  const lane = (level: number | null, edge: number): Lane =>
    level === null
      ? emptyLane()
      : { trigger: Math.abs(level / edge - 1) < 1e-6 ? { kind: "leave", bufferPct: 0 } : { kind: "price", price: level }, actions: [{ kind: "withdraw", pct: 100 }], repeat: false };
  return { down: lane(low, edges[0]), up: lane(high, edges[1]) };
}
