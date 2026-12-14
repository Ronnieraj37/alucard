// The home page's simulated position: one price, one range, one rule, and what the rule does when the price gets there.
// Prices are made up. What happens is what Autopilot does: below the price a position holds dollars, above it ETH, so all
// of it is ETH under the range and all of it is USDC over it.

export type RuleId = "stop" | "trail" | "follow" | "profit" | "compound";
export const RULES: { id: RuleId; name: string; what: string }[] = [
  { id: "stop", name: "Stop loss", what: "Sell for USDC at $2,180" },
  { id: "trail", name: "Trailing stop", what: "Sell when ETH falls 5% from its high" },
  { id: "follow", name: "Re-range", what: "Move the range to the price" },
  { id: "profit", name: "Take profit", what: "Take half out at $2,620" },
  { id: "compound", name: "Compound", what: "Put the fees back in" },
];

export const P_MIN = 2080;
export const P_MAX = 2740;
const START = 2400;
const HALF = 150; // half of the range's width
const STOP = 2180;
const PROFIT = 2620;

export const FEES = 5; // full: worth putting back in
export type Sim = {
  rule: RuleId;
  price: number;
  lo: number;
  hi: number;
  high: number; // the best price a trailing stop has seen
  ran: boolean;
  runs: number;
  fees: number; // 0..FEES, shown as sparks in the ring
  grown: number; // runs of a compound
  out: number; // how much of the position is in the wallet, 0..1
  since: number; // seconds the price has been past the range
};

export const fresh = (rule: RuleId): Sim => ({ rule, price: START, lo: START - HALF, hi: START + HALF, high: START, ran: false, runs: 0, fees: 0, grown: 0, out: 0, since: 0 });

/** Where the rule's line is, if it has one. */
export function lineOf(s: Sim): { price: number; label: string } | null {
  if (s.ran && s.rule !== "compound" && s.rule !== "follow") return null;
  if (s.rule === "stop") return { price: STOP, label: "Stop $2,180" };
  if (s.rule === "trail") return { price: s.high * 0.95, label: `Stop $${Math.round(s.high * 0.95).toLocaleString("en-US")}` };
  if (s.rule === "profit") return { price: PROFIT, label: "Take profit $2,620" };
  return null;
}

/** Move the price and let the rule answer. Changes `s`. */
export function step(s: Sim, price: number, dt: number) {
  const moved = Math.abs(price - s.price);
  s.price = price;
  s.high = Math.max(s.high, price);
  const inside = price >= s.lo && price <= s.hi;
  s.since = inside ? 0 : s.since + dt;
  if (inside && s.out < 1) s.fees = Math.min(FEES, s.fees + moved / (s.rule === "compound" ? 130 : 260));

  if (s.rule === "stop" && !s.ran && price <= STOP) sell(s, 1);
  if (s.rule === "trail" && !s.ran && price <= s.high * 0.95) sell(s, 1);
  if (s.rule === "profit" && !s.ran && price >= PROFIT) sell(s, 0.5);
  if (s.rule === "follow" && s.since > 0.35) {
    const mid = Math.max(P_MIN + HALF, Math.min(P_MAX - HALF, price)); // stays on the screen
    [s.lo, s.hi, s.since] = [mid - HALF, mid + HALF, 0];
    s.ran = true;
    s.runs += 1;
  }
  if (s.rule === "compound" && s.fees >= FEES) {
    s.fees = 0;
    s.grown = Math.min(6, s.grown + 1);
    s.ran = true;
    s.runs += 1;
  }
}

function sell(s: Sim, part: number) {
  s.out = part;
  s.fees = 0;
  s.ran = true;
  s.runs += 1;
}

/** What is going on, in one line. */
export function say(s: Sim): string {
  const inside = s.price >= s.lo && s.price <= s.hi;
  if (s.out === 1) return "The rule ran. All of it is USDC, in the owner's wallet.";
  if (s.out > 0) return inside ? "Half is in the wallet. The other half is in range, earning fees." : "The rule ran. Half went to the wallet in USDC, half stays.";
  if (s.rule === "follow" && s.runs > 0 && inside) return "The range moved to the price. Earning fees again.";
  if (s.rule === "compound" && s.runs > 0 && s.fees < 1.5) return "The fees went back in. The position is a little bigger.";
  if (inside) return s.rule === "compound" ? "In range. Every trade leaves a fee." : "In range, earning fees.";
  return s.price < s.lo ? "Below the range. All of it is ETH now, and it earns nothing." : "Above the range. All of it is USDC now, and it earns nothing.";
}

/** What the price does when nobody touches it: [second, price], played once per rule. */
const PATH: Record<RuleId, [number, number][]> = {
  stop: [[0, 2400], [1.6, 2480], [3.2, 2350], [4.8, 2245], [6.2, 2160], [7.4, 2120], [9.5, 2145], [11, 2115]],
  trail: [[0, 2400], [1.2, 2370], [3.4, 2545], [4.4, 2520], [6.4, 2395], [7.8, 2310], [10.5, 2345]],
  follow: [[0, 2400], [1.2, 2440], [3, 2600], [4.6, 2640], [6.2, 2560], [8.2, 2360], [11, 2330]],
  profit: [[0, 2400], [1.4, 2360], [3.6, 2540], [5, 2645], [7, 2610], [9, 2480], [11, 2430]],
  compound: [[0, 2400], [1.2, 2500], [2.4, 2330], [3.6, 2490], [4.8, 2310], [6, 2480], [7.2, 2340], [8.4, 2470], [10, 2380], [12, 2430]],
};
export const pathLength = (r: RuleId) => PATH[r][PATH[r].length - 1][0];
export function pathAt(r: RuleId, t: number): number {
  const p = PATH[r];
  let i = 0;
  while (i < p.length - 2 && t > p[i + 1][0]) i++;
  const k = Math.max(0, Math.min(1, (t - p[i][0]) / (p[i + 1][0] - p[i][0])));
  return p[i][1] + (p[i + 1][1] - p[i][1]) * (0.5 - Math.cos(k * Math.PI) / 2) + 6 * Math.sin(t * 5.1) * Math.sin(t * 1.7);
}
