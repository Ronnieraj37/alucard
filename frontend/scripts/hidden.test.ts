// lib/hidden: what is encrypted must mean exactly what the public rule would have, and come back as the plan it was.
//   npm run test:hidden
import assert from "node:assert/strict";
import { test } from "node:test";
import { AWAY, FEES, METERS, NEVER, PAST, PRICE, SLOW, TIME, TRAIL, hide, hideProblems, unhide } from "../lib/hidden";
import { POOLS, type Pool, priceAtTick } from "../lib/pools";
import { TICK_BASE } from "../lib/private";
import { type Action, type Lane, type LaneId, type Rules, type Trigger, LANES, allErrors, contractSide, contractValid, describeLane, emptyLane, encodeRules, slotsOf, validate } from "../lib/rules";
import { CHECK, COMBINE, type Side } from "../lib/side";

const PLANS = "0x1111111111111111111111111111111111111111";
let seed = 7;
const rnd = (n: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >>> 8) % n;
};
const pick = <T,>(xs: T[]) => xs[rnd(xs.length)];

/** The levels a public side stands for: the same table as `_set` in test/sealed/SealedPlans.t.sol, which is checked there
 * against the RuleBook itself. */
function expected(s: Side, upper: boolean): number[] {
  const v = new Array<number>(14).fill(NEVER);
  if (s.checker === CHECK.OFF) return v;
  const put = (g: number, checker: number, n: number) => {
    if (v[g] === NEVER) v.fill(0, g, g + METERS);
    const set = (m: number, x: number) => (v[g + m] = Math.max(v[g + m], x));
    if (checker === CHECK.TICK || checker === CHECK.LINK) set(PRICE, upper ? TICK_BASE + n : TICK_BASE - n + 1);
    else if (checker === CHECK.EDGE) set(PAST, n + 1);
    else if (checker === CHECK.TRAIL) set(TRAIL, upper ? n : n + 1);
    else if (checker === CHECK.TIME) set(TIME, n);
    else if (checker === CHECK.FEES) set(FEES, n * 100);
    else if (checker === CHECK.APR) set(SLOW, 1_000_000_000 - n + 1);
    else assert.fail(`checker ${checker}`);
  };
  put(0, s.checker, s.value);
  if (s.holdMinutes) v[AWAY] = s.holdMinutes;
  if (s.combine !== COMBINE.NONE) put(s.combine === COMBINE.OR ? 7 : 0, s.checker2, s.value2);
  return v;
}

function trigger(p: Pool, tick: number): Trigger {
  const at = () => priceAtTick(p, tick + rnd(4000) - 2000);
  return pick<() => Trigger>([
    () => ({ kind: "price", price: at() }),
    () => ({ kind: "chainlink", price: at() }),
    () => ({ kind: "leave", bufferPct: rnd(50) / 10 }),
    () => ({ kind: "trail", trailPct: 0.5 + rnd(300) / 10 }),
    () => ({ kind: "fees", feesPct: (1 + rnd(500)) / 100 }),
    () => ({ kind: "timer", hours: 1 + rnd(200) }),
    () => ({ kind: "apr", aprPct: 1 + rnd(40) }),
  ])();
}
const ACTIONS: { actions: Action[]; repeat: boolean }[] = [
  { actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }], repeat: false },
  { actions: [{ kind: "withdraw", pct: 100 }], repeat: false },
  { actions: [{ kind: "withdraw", pct: 25 }], repeat: true },
  { actions: [{ kind: "readd" }], repeat: true },
  { actions: [{ kind: "follow", widthPct: 5 }], repeat: true },
  { actions: [{ kind: "move", to: "quote" }], repeat: false },
];
function lane(p: Pool, tick: number, a: (typeof ACTIONS)[number]): Lane {
  const l: Lane = { trigger: trigger(p, tick), ...a };
  if (rnd(3) === 0) Object.assign(l, { trigger2: trigger(p, tick), combine: pick(["and", "or"]) });
  else if (l.trigger!.kind === "leave" && rnd(2)) l.holdMinutes = 1 + rnd(600);
  if (l.repeat && rnd(2)) l.maxRuns = 1 + rnd(20);
  return l;
}

const words = (p: Pool, r: Rules) => LANES.map((x) => (r[x].trigger ? describeLane(p, x, r[x], r.plan) : null));

test("hidden levels are the public rule's, side by side", () => {
  let hidden = 0;
  const kinds = new Set<string>();
  for (let i = 0; i < 6000; i++) {
    const p = pick(POOLS);
    const s = p.key.tickSpacing;
    const tick = Math.round(rnd(20_000) / s) * s;
    const range: [number, number] = [tick - 60 * s, tick + 60 * s];
    const a = pick(ACTIONS);
    const which = rnd(3); // one side, the other, or both
    const r: Rules = { down: which !== 1 ? lane(p, tick, a) : emptyLane(), up: which !== 0 ? lane(p, tick, pick(ACTIONS.filter((x) => (x.actions[0].kind === "move") === (a.actions[0].kind === "move")))) : emptyLane() };
    if (a.actions[0].kind === "move") r.plan = { where: "wait", back: { down: which !== 1 ? emptyLane() : { trigger: { kind: "timer", hours: 5 }, actions: [{ kind: "move" }], repeat: true }, up: which !== 1 ? { trigger: { kind: "price", backIn: true, bufferPct: 1 }, actions: [{ kind: "move" }], repeat: true } : emptyLane() } };
    const v = validate(p, r, range);
    if (!contractValid(v) || slotsOf(p, r).conflict || hideProblems(p, r).length) continue;
    hidden++;
    const { shell, levels } = hide(p, r, range, PLANS);
    const n = levels.map(Number);
    assert.equal(n.length, r.plan ? 56 : 28);
    const pub = encodeRules(p, r, range);
    const slots = slotsOf(p, r);
    // a lane that can use either side (a timer) may sit on the other one than in public: compare lane by lane
    for (const x of LANES) {
      if (!r[x].trigger) continue;
      kinds.add(r[x].trigger!.kind);
      const upper = contractSide(p, x) === "upper";
      const got = n.slice(upper ? 14 : 0, upper ? 28 : 14);
      const lone = ["timer", "fees", "apr"];
      const free = lone.includes(r[x].trigger!.kind) && (!r[x].trigger2 || lone.includes(r[x].trigger2!.kind));
      // in public "fees earn less than" only fits the lower side, whichever way the price goes there; hidden, both sides have it
      if (!free && slots[x] !== (upper ? "upper" : "lower")) {
        assert.ok(r[x].trigger!.kind === "apr" || r[x].trigger2?.kind === "apr" || r[x === "up" ? "down" : "up"].trigger?.kind === "apr" || r[x === "up" ? "down" : "up"].trigger2?.kind === "apr");
        continue;
      }
      assert.deepEqual(got, expected(pub.sides[slots[x]], upper), `${p.label} ${x} ${JSON.stringify(r[x])}`);
    }
    // from outside: valid for the contract, the same on both sides, and nothing of the conditions
    assert.deepEqual(allErrors(validate(p, shell, range)), []);
    for (const x of LANES) assert.ok(shell[x].trigger?.kind === "card" && !shell[x].holdMinutes && !shell[x].stepPct);
    if (which !== 2) assert.deepEqual(shell.down, shell.up);
    // and back again
    const back = unhide(p, shell, levels);
    for (const x of LANES) assert.equal(!!back[x].trigger, !!r[x].trigger);
    assert.deepEqual(hide(p, back, range, PLANS).levels, levels);
    if (!r.down.trigger2 && !r.up.trigger2 && !r.plan) {
      const same = (t: (string | null)[]) => t.map((y) => y?.replace(/Chainlink's (\w+) price/g, "$1").replace(/[\d.,]+/g, "#"));
      assert.deepEqual(same(words(p, back)), same(words(p, r)));
    }
  }
  assert.ok(hidden > 1000, `only ${hidden} plans were hidden`);
  assert.equal(kinds.size, 7, [...kinds].join());
});

test("what cannot be hidden is said, not dropped", () => {
  const p = POOLS[0];
  const one = (l: Partial<Lane>): Rules => ({ down: { trigger: { kind: "price", price: 1 }, actions: [{ kind: "withdraw", pct: 100 }], repeat: false, ...l }, up: emptyLane() });
  assert.deepEqual(hideProblems(p, one({})), []);
  const bad: Partial<Lane>[] = [
    { trigger: { kind: "otherPool", price: 1, poolIndex: POOLS[1].index } },
    { trigger: { kind: "trail", trailPct: 5, poolIndex: POOLS[1].index } },
    { trigger: { kind: "card", contract: PLANS } },
    { actions: [{ kind: "withdraw", pct: 25 }], repeat: true, stepPct: 5 },
    { holdMinutes: 30 },
    { trigger: { kind: "timer", hours: 0.5 }, actions: [{ kind: "readd" }], repeat: true },
    { trigger: { kind: "fees", feesPct: 1 }, trigger2: { kind: "timer", hours: 0.5 }, combine: "and", actions: [{ kind: "readd" }], repeat: true },
  ];
  for (const x of bad) {
    assert.equal(hideProblems(p, one(x)).length, 1, JSON.stringify(x));
    assert.throws(() => hide(p, one(x), [-600, 600], PLANS));
  }
});

test("a condition that is used never becomes one that is not", () => {
  const p = POOLS[0];
  const tiny: Rules = { down: { trigger: { kind: "fees", feesPct: 0.00001 }, actions: [{ kind: "withdraw", pct: 100 }], repeat: false }, up: emptyLane() };
  const { shell, levels } = hide(p, tiny, [-600, 600], PLANS);
  assert.ok([0, 7, 14, 21].some((g) => Number(levels[g]) !== NEVER && levels.slice(g, g + 7).some((x) => x > 0n)));
  assert.throws(() => unhide(p, { ...shell, plan: { where: "wait", back: { down: emptyLane(), up: emptyLane() } } }, levels)); // half of a plan is not one
});
