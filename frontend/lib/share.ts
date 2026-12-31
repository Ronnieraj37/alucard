// A plan inside a link: which pair, range and steps, and the price it was made at. What a link says is checked like the
// assistant's answers are (coerceRules): unknown things are dropped, numbers are clamped.
import { coerceRules } from "./assistant";
import { POOLS, type Pool } from "./pools";
import type { ReplayRange } from "./replay";
import { DEFAULT_ADVANCED, type Advanced, type Rules } from "./rules";

export type Shared = { pool: Pool; price: number; range: ReplayRange; rules: Rules; advanced?: Advanced; days?: number; month?: number; windows?: boolean; deposit?: number };

const toUrl = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const num = (x: unknown, lo: number, hi: number) => (typeof x === "number" && x >= lo && x <= hi ? x : undefined);

export const pack = (s: Shared) => toUrl(JSON.stringify({ ...s, pool: s.pool.name, price: Number(s.price.toPrecision(8)) }));

export function unpack(text: string | null): Shared | null {
  if (!text || text.length > 6000) return null;
  try {
    const o = JSON.parse(atob(text.replace(/-/g, "+").replace(/_/g, "/")));
    const pool = POOLS.find((p) => p.name === o.pool);
    const price = num(o.price, 1e-12, 1e12);
    if (!pool || !price) return null;
    const [lo, hi] = [num(o.range?.loPct, -99.9, 1e5), num(o.range?.hiPct, -99.9, 1e5)];
    const range: ReplayRange = o.range?.full === true ? { full: true } : lo !== undefined && hi !== undefined && lo < hi ? { loPct: lo, hiPct: hi } : { loPct: -10, hiPct: 10 };
    const advanced: Advanced | undefined = o.advanced
      ? {
          slippagePct: num(o.advanced.slippagePct, 0.1, 10) ?? DEFAULT_ADVANCED.slippagePct,
          maxCostUsd: num(o.advanced.maxCostUsd, 0, 1e6) ?? DEFAULT_ADVANCED.maxCostUsd,
          expiryDays: num(o.advanced.expiryDays, 0, 36500) ?? DEFAULT_ADVANCED.expiryDays,
        }
      : undefined;
    return {
      pool,
      price,
      range,
      rules: { ...coerceRules(o.rules, pool), ...(o.rules?.hidden === true ? { hidden: true } : {}) },
      advanced,
      days: [30, 90, 180].includes(o.days) ? o.days : undefined,
      month: Number.isInteger(o.month) ? num(o.month, 0, 5) : undefined,
      windows: o.windows === true,
      deposit: num(o.deposit, 1, 1e9),
    };
  } catch {
    return null;
  }
}
