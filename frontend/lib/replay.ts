// Backtests: the request the engine (api/_engine.py) gets, and what it answers. The editor's backtest, the public
// /backtest page and the home page's examples (scripts/examples.ts) all go through here.
import type { PublicClient } from "viem";
import { CHAIN_ID } from "./chain";
import { ruleBookAbi } from "./generated/abis";
import { CORE, type Pool, maxUsable, minUsable, poolByIndex, tickAtPrice } from "./pools";
import { type Advanced, type Rules, type Trigger, encodeRules, sharedToken } from "./rules";

/** The position's range, in % of the price at the start. */
export type ReplayRange = { loPct: number; hiPct: number } | { full: true };
export type PricePath = "above" | "inside" | "returned" | "below";

export type Single = {
  poolLabel: string;
  base: string;
  quote: string;
  address: string | null;
  source: "recorded" | "chainlink";
  start: number;
  end: number;
  dataFrom: number;
  dataTo: number;
  swaps: number;
  entryPrice: number;
  endPrice: number;
  deposit: number;
  range: { lo: number; hi: number; full: boolean };
  rules: {
    final: number;
    fees: number;
    keeperPaid: number;
    runs: number;
    moves: number;
    refused: number;
    unpaid: number;
    waitedSec: number;
    timeInRange: number;
    closed: boolean;
    away: boolean;
  };
  path: PricePath;
  /** What the replay stands in for something it does not have. Empty: every step ran as the contract runs it. */
  approximated: string[];
  slowPokes: { everySec: number; final: number } | null;
  poolShare: number;
  noRules: { final: number; fees: number; timeInRange: number };
  hold: { final: number };
  usdc?: { final: number };
  series: { t: number[]; price: number[]; rules: number[]; noRules: number[]; hold: number[]; lo: (number | null)[]; hi: (number | null)[] };
  events: { t: number; price: number; side: string; note: string[] }[];
  caveats: string[];
};
export type Windows = {
  windows: { start: number; rules: number; noRules: number; hold: number; runs: number; path: PricePath }[];
  paths: { path: PricePath; count: number; rules: number; noRules: number; hold: number }[];
  approximated: string[];
  deposit: number;
  count: number;
  beatNoRules: number;
  beatHold: number;
  medianVsNoRules: number;
  worstVsNoRules: number;
  bestVsNoRules: number;
  fired: number;
  firedBeatNoRules: number;
  firedBeatHold: number;
  firedMeanVsNoRules: number;
  windowDays: number;
  independent: number;
  caveats: string[];
};

// Real swaps of Ethereum mainnet Uniswap v3 pools (api/_data), by pair. A testnet pool has no real traders, so a
// backtest replays the mainnet pool with the same two tokens. `last`: the price at the end of the record.
export const HISTORIES: { key: string; pair: [string, string]; fee: number; last: number }[] = [
  { key: "eth_usdc_005", pair: ["WETH", "USDC"], fee: 500, last: 2687.29 },
  { key: "eth_usdc_030", pair: ["WETH", "USDC"], fee: 3000, last: 2682.19 },
  { key: "wbtc_usdc_030", pair: ["WBTC", "USDC"], fee: 3000, last: 84769.73 },
  { key: "wbtc_eth_005", pair: ["WBTC", "WETH"], fee: 500, last: 31.5295 },
  { key: "usdc_usdt_001", pair: ["USDC", "USDT"], fee: 100, last: 0.99987 },
  { key: "dai_usdc_001", pair: ["DAI", "USDC"], fee: 100, last: 1.00005 },
  { key: "link_eth_030", pair: ["LINK", "WETH"], fee: 3000, last: 0.00525 },
];
/** The record: every swap from 5 April to 3 October 2026. */
export const DATA_START = 1775347200;
export const DATA_END = 1791071000;

const sym = (s: string) => (s === "ETH" ? "WETH" : s);
/** The recorded histories of a pool's pair, the nearest fee tier first. */
export const historiesFor = (p: Pool) =>
  HISTORIES.filter((h) => h.pair.every((t) => [sym(p.base.symbol), sym(p.quote.symbol)].includes(t))).sort((a, b) => Math.abs(a.fee - p.key.fee) - Math.abs(b.fee - p.key.fee));

/** The range in ticks, at `price`. */
export function rangeTicks(pool: Pool, price: number, range: ReplayRange): [number, number] {
  const s = pool.key.tickSpacing;
  if ("full" in range) return [minUsable(s), maxUsable(s)];
  const [a, b] = [range.loPct, range.hiPct].map((pct) => tickAtPrice(pool, price * (1 + pct / 100))).sort((x, y) => x - y);
  return [Math.floor(a / s) * s, Math.floor(b / s) * s + s];
}

/** Other pools that conditions read, in order of appearance. */
export function watchedPools(pool: Pool, rules: Rules): Pool[] {
  const lanes = [rules.down, rules.up, rules.plan?.back.down, rules.plan?.back.up];
  const ids = new Set<number>();
  for (const l of lanes) {
    for (const x of [l?.trigger, l?.trigger2]) {
      if (x?.poolIndex && x.poolIndex !== pool.index) ids.add(x.poolIndex);
    }
  }
  return [...ids].map((id) => poolByIndex(id)).filter((p): p is Pool => !!p);
}

/** Another pool a condition reads, if any. */
export function watchedPool(pool: Pool, rules: Rules): Pool | undefined {
  return watchedPools(pool, rules)[0];
}

export type ReplayInput = {
  pool: Pool;
  /** The price the strategy was made at. Its levels keep their distance from the price: 5% below it is 5% below the start. */
  price: number;
  range: ReplayRange;
  rules: Rules;
  advanced: Advanced;
  /** A recorded history's key, or "own": this pool, rebuilt from Chainlink's prices. */
  history: string;
  start: number;
  days: number;
  deposit: number;
  /** Every 30-day window instead of one period. */
  windows?: boolean;
};

/** The request for a strategy: the exact words the contract would get (encodeRules). `watchedTick`: the watched pool's. */
export function replayRequest(o: ReplayInput, watchedTick?: number) {
  const { pool, rules } = o;
  const enc = encodeRules(pool, rules, rangeTicks(pool, o.price, o.range));
  const park = rules.plan?.where === "park" && rules.plan.parkPool ? poolByIndex(rules.plan.parkPool) : undefined;
  const other = watchedPool(pool, rules);
  return {
    pool: o.history === "own" ? `sepolia:${pool.index}` : o.history,
    days: o.days,
    start: o.start,
    depositUsd: o.deposit,
    range: o.range,
    order: {
      lower: enc.lower.toString(),
      upper: enc.upper.toString(),
      home: enc.home,
      away: { ...enc.away, shared: park ? sharedToken(pool, park) : null },
      awayLower: enc.awayLower.toString(),
      awayUpper: enc.awayUpper.toString(),
    },
    refTick: Math.round(tickAtPrice(pool, o.price)),
    ...(other ? { otherRefTick: watchedTick, otherPool: historiesFor(other).find((h) => h.key !== o.history)?.key ?? "none", otherBaseIs0: other.baseIs0 } : {}),
    homeIndex: pool.index,
    ...(o.history === "own" ? { chainId: CHAIN_ID } : {}),
    spacing: pool.key.tickSpacing, // widths are counted in spacings: the replay keeps their width in price
    baseIs0: pool.baseIs0,
    // gas of a run: 1 gwei with ETH at $2,000, a normal day on Ethereum. The owner's gas limit is left out: it is set for
    // a testnet's gas, far below this, and would stop every run.
    gasUsdPerM: 2,
    ...(o.advanced.expiryDays > 0 ? { expirySec: Math.round(o.advanced.expiryDays * 86_400) } : {}),
    slippagePct: o.advanced.slippagePct,
    delaySec: 12,
    ...(o.windows ? { mode: "windows", windowDays: 30, everyDays: 7 } : {}),
  };
}

const encode = (req: object) => btoa(JSON.stringify(req)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function replay(client: PublicClient | undefined, o: ReplayInput): Promise<Single | Windows> {
  const watched = watchedPools(o.pool, o.rules);
  if (watched.length > 1) throw new Error("This plan watches more than one other pool, which the replay cannot follow yet.");
  const other = watched[0];
  const tick = other && client ? Number((await client.readContract({ address: CORE.ruleBook, abi: ruleBookAbi, functionName: "poolState", args: [other.index] }))[1]) : undefined;
  const res = await fetch(`/api/backtest?q=${encode(replayRequest(o, tick))}`);
  let body: (Single & { error?: string }) | (Windows & { error?: string }) | null = null;
  try {
    body = await res.json();
  } catch {
    // not JSON: the backtest service itself is down (locally: `npm run dev:api` is not running)
  }
  if (!res.ok || !body) throw new Error(body?.error ?? "The backtest service is not available right now. Try again in a moment.");
  return body;
}
