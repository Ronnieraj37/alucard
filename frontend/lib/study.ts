import type { PricePath } from "./replay";
import study from "./study.json";

// The data and how it was made: scripts/study/README.md
export type Stat = { id: string; p: number[]; worst: number; better: number; worse: number };
export type Row = { id: number; usd: number; opened: number; days: number; open: boolean; lo: number; hi: number; alone: number; hold: number; with: number[]; runs: number[] };
type Raw = [number, number, number, number, number, number, number, number, number, number[], number[]];

/** The positions by where the price went, seen from their range: the average result with no rule, holding, and each rule. */
export const PATHS = study.paths as { path: PricePath; count: number; mean: Record<string, number> }[];
export const STATS = study.stats as Stat[];
export const ROWS: Row[] = (study.rows as unknown as Raw[]).map(([id, usd, opened, days, open, lo, hi, alone, hold, w, runs]) => ({ id, usd, opened, days, open: !!open, lo, hi, alone, hold, with: w, runs }));
export const RULE_IDS = study.rules;
export const stat = (id: string) => STATS.find((s) => s.id === id)!;
export const pct = (n: number, digits = 1) => {
  const text = Math.abs(n).toFixed(digits);
  return `${Number(text) === 0 ? "" : n > 0 ? "+" : "−"}${text}%`;
};
export { study };
