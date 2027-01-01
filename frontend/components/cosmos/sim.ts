// The home page's simulated position: one price, one range, and one plan. Prices are made up, and time runs fast (half an
// hour is a second). What happens is what Autopilot does with this plan: lib/rules.ts's template "plan", at these prices.

export type PartId = "stop" | "back" | "take";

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

export const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
/** The plan, as its owner would read it. */
export const PARTS: { id: PartId; name: string; text: string }[] = [
  { id: "stop", name: "Stop loss", text: `Under ${usd(LEAVE)} for 30 minutes, move to USDC / USDT.` },
  { id: "back", name: "Buy back", text: `Over ${usd(BACK)}, return to the ETH range.` },
  { id: "take", name: "Take profit", text: `At ${usd(TAKE)}, sell 25%. Again every 5% higher.` },
];
/** The prices the plan waits for now. */
export function linesOf(s: Sim): { price: number; label: string }[] {
  if (s.away) return [{ price: BACK, label: `Buy back ${usd(BACK)}` }];
  return [{ price: LEAVE, label: `Stop loss ${usd(LEAVE)}` }, ...(s.takes < TAKES && nextTake(s) <= P_MAX ? [{ price: nextTake(s), label: `Take profit ${usd(nextTake(s))}` }] : [])];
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
    ran(s, "stop");
  } else if (s.away && price >= BACK) {
    s.away = false;
    s.trips += 1;
    ran(s, "back");
  } else if (!s.away && s.takes < TAKES && price >= nextTake(s)) {
    s.takes += 1;
    ran(s, "take");
  }
}

function ran(s: Sim, part: PartId) {
  s.runs += 1;
  s.fees = 0;
  s.last = { part, ago: 0 };
}

/** The part of the plan that is at work now, if any. */
export function partOf(s: Sim): PartId | null {
  if (s.away || s.below > 0) return "stop";
  return s.last && s.last.ago < 4 ? s.last.part : null;
}

/** What is going on, in one line. */
export function say(s: Sim): string {
  if (s.away) return "Out of ETH, earning in dollars.";
  if (s.below > 0) return "Waiting 30 minutes, in case it is a short dip.";
  const now = partOf(s);
  if (now === "back") return "Back in range. It sold low and bought higher: the cost of protection.";
  if (now === "take") return "25% sold, and sent to the wallet.";
  if (s.price < s.lo) return "Below the range, earning nothing.";
  if (s.price > s.hi) return "Above the range, earning nothing.";
  return "In range, earning fees.";
}

/** What the price does when nobody touches it: [second, price]. */
const PATH: [number, number][] = [
  [0, 2400], [1.6, 2470], [3.4, 2300], [4.8, 2160], [6.2, 2135], [8.6, 2110], [10.4, 2190], [12, 2300], [13.8, 2400], [15.6, 2540], [17, 2640], [18.6, 2600], [20.6, 2765], [22.6, 2700], [25, 2500],
];
export const PATH_LENGTH = PATH[PATH.length - 1][0];
/** Where each part begins in it. */
export const PART_AT: Record<PartId, number> = { stop: 3.2, back: 10.2, take: 15.4 };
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
