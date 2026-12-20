// The home page's simulated position: one price, one range, and one plan. Prices are made up, and time runs fast (half an
// hour is a second). What happens is what Autopilot does with this plan: lib/rules.ts's template "plan", at these prices.

export const PARTS = [
  { id: "leave", name: "If ETH falls", what: "Below $2,180 for 30 minutes" },
  { id: "earn", name: "Move all of it", what: "Into USDC / USDT, and earn there" },
  { id: "back", name: "Come back", what: "Same range, once 1% inside" },
  { id: "rise", name: "If it rises", what: "Sell 25% at $2,620, then 25% of the rest each 5% up" },
] as const;
export type PartId = (typeof PARTS)[number]["id"];

export const P_MIN = 2080;
export const P_MAX = 2800;
const [START, LO, HI] = [2400, 2250, 2550];
const LEAVE = 2180;
const BACK = LO * 1.01;
const [TAKE, STEP, TAKES] = [2620, 1.05, 4];
const HOLD = 1; // seconds that stand for the 30 minutes

export const FEES = 5; // full, shown as sparks in the ring
export type Sim = {
  price: number;
  lo: number;
  hi: number;
  away: boolean; // the money is in the other pool
  below: number; // seconds under the level, in a row
  takes: number; // steps sold on the way up
  trips: number; // times it came back
  runs: number;
  fees: number; // 0..FEES
  last: { part: PartId; ago: number } | null; // the part that ran last, and how long ago
};

export const fresh = (): Sim => ({ price: START, lo: LO, hi: HI, away: false, below: 0, takes: 0, trips: 0, runs: 0, fees: 0, last: null });

/** The price of the next step on the way up. */
const nextTake = (s: Sim) => TAKE * STEP ** s.takes;
/** How much of the position is in the wallet, 0..1. */
export const sold = (s: Sim) => 1 - 0.75 ** s.takes;
/** How much is not in the range: everything while it is away. */
export const out = (s: Sim) => (s.away ? 1 : sold(s));

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
/** The prices the plan waits for now. */
export function linesOf(s: Sim): { price: number; label: string }[] {
  if (s.away) return [{ price: BACK, label: `Back at ${usd(BACK)}` }];
  return [{ price: LEAVE, label: `Leave at ${usd(LEAVE)}` }, ...(s.takes < TAKES && nextTake(s) <= P_MAX ? [{ price: nextTake(s), label: `Take 25% at ${usd(nextTake(s))}` }] : [])];
}

/** Move the price and let the plan answer. Changes `s`. */
export function step(s: Sim, price: number, dt: number) {
  const moved = Math.abs(price - s.price);
  s.price = price;
  if (s.last) s.last.ago += dt;
  if (s.away || (price >= s.lo && price <= s.hi)) s.fees = Math.min(FEES, s.fees + moved / 260);
  s.below = !s.away && price < LEAVE ? s.below + dt : 0;
  if (s.below >= HOLD) {
    s.away = true;
    ran(s, "earn");
  } else if (s.away && price >= BACK) {
    s.away = false;
    s.trips += 1;
    ran(s, "back");
  } else if (!s.away && s.takes < TAKES && price >= nextTake(s)) {
    s.takes += 1;
    ran(s, "rise");
  }
}

function ran(s: Sim, part: PartId) {
  s.runs += 1;
  s.fees = 0;
  s.last = { part, ago: 0 };
}

/** The part of the plan that is at work now, if any. */
export function partOf(s: Sim): PartId | null {
  if (s.away) return "earn";
  if (s.below > 0) return "leave";
  return s.last && s.last.ago < 3 ? s.last.part : null;
}

/** What is going on, in one line. */
export function say(s: Sim): string {
  if (s.away) return "It left. All of it is dollars now, earning in USDC / USDT until ETH is back.";
  if (s.below > 0) return "Below $2,180. It waits 30 minutes first, so a short dip does not move it.";
  const now = partOf(s);
  if (now === "back") return "Back in the same range. It sold low and bought higher: that is what this protection costs.";
  if (now === "rise") return s.takes === 1 ? "25% went to the wallet, in USDC. The rest stays." : "5% higher, and 25% of what was left went to the wallet.";
  if (s.price < s.lo) return "Below the range. All of it is ETH now, and it earns nothing.";
  if (s.price > s.hi) return "Above the range. What is left is USDC now, and it earns nothing.";
  return "In range, earning fees. The plan waits, and waiting costs nothing.";
}

/** What the price does when nobody touches it: [second, price]. */
const PATH: [number, number][] = [
  [0, 2400], [1.6, 2470], [3.4, 2300], [4.8, 2160], [6.2, 2135], [8.6, 2110], [10.4, 2190], [12, 2300], [13.8, 2400], [15.6, 2540], [17, 2640], [18.6, 2600], [20.6, 2765], [22.6, 2700], [25, 2500],
];
export const PATH_LENGTH = PATH[PATH.length - 1][0];
/** Where each part begins in it. */
export const PART_AT: Record<PartId, number> = { leave: 3.2, earn: 5.2, back: 10.2, rise: 15.4 };
export function pathAt(t: number): number {
  let i = 0;
  while (i < PATH.length - 2 && t > PATH[i + 1][0]) i++;
  const k = Math.max(0, Math.min(1, (t - PATH[i][0]) / (PATH[i + 1][0] - PATH[i][0])));
  return PATH[i][1] + (PATH[i + 1][1] - PATH[i][1]) * (0.5 - Math.cos(k * Math.PI) / 2) + 6 * Math.sin(t * 5.1) * Math.sin(t * 1.7);
}
/** The simulation as it is after `t` seconds of it. */
export function simAt(t: number): Sim {
  const s = fresh();
  for (let x = 0; x < t; x += 0.03) step(s, pathAt(x), 0.03);
  return s;
}
