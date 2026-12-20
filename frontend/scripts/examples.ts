// The replay on the home page (lib/examples.json): its plan on every 30-day period of the recorded ETH/USDC swaps, with the
// period it helped most and the one it cost most, next to the same position without a plan and to just holding.
//   npx tsx scripts/examples.ts        (run again after a change to the engine, the templates or the data)
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { POOLS } from "../lib/pools";
import { DATA_START, type Single, type Windows, historiesFor, rangeTicks, replayRequest } from "../lib/replay";
import { DEFAULT_ADVANCED, TEMPLATES } from "../lib/rules";

const pool = POOLS.find((p) => p.base.symbol === "ETH" && p.quote.symbol === "USDC")!;
const history = historiesFor(pool)[0];
const range = { loPct: -10, hiPct: 10 };
const price = history.last;

const ask = <T>(reqs: object[]): T[] =>
  JSON.parse(
    execFileSync(".venv/bin/python", ["-c", "import json,sys; sys.path.insert(0,'api'); import _engine as E; print(json.dumps([E.run_windows(q) if q.get('mode') else E.run(q) for q in json.load(sys.stdin)]))"], {
      input: JSON.stringify(reqs),
      maxBuffer: 1 << 28,
    }).toString(),
  );

const rules = TEMPLATES.find((t) => t.id === "plan")!.build(pool, price, rangeTicks(pool, price, range))!;
const req = (x: { start: number; windows?: boolean }) => replayRequest({ pool, price, range, rules, advanced: DEFAULT_ADVANCED, history: history.key, days: 30, deposit: 10_000, ...x });
const [all] = ask<Windows>([req({ start: DATA_START, windows: true })]);
const by = [...all.windows].sort((a, b) => b.rules - b.noRules - (a.rules - a.noRules));
const [best, worst] = ask<Single>([by[0], by[by.length - 1]].map((w) => req({ start: w.start })));
const pct = (v: number) => +(100 * (v / all.deposit - 1)).toFixed(1);
const thin = (v: number[]) => v.filter((_, i) => i % Math.ceil(v.length / 60) === 0 || i === v.length - 1).map((x) => Math.round(x));
const shot = (r: Single) => ({
  start: r.start,
  end: r.end,
  from: Math.round(r.entryPrice),
  to: Math.round(r.endPrice),
  runs: r.rules.runs,
  plan: Math.round(r.rules.final),
  none: Math.round(r.noRules.final),
  hold: Math.round(r.hold.final),
  lines: [thin(r.series.rules), thin(r.series.noRules), thin(r.series.hold)],
});
const out = {
  deposit: all.deposit,
  count: all.count,
  independent: all.independent,
  ran: all.fired,
  better: all.firedBeatNoRules,
  paths: all.paths.map((p) => ({ path: p.path, count: p.count, plan: pct(p.rules), none: pct(p.noRules), hold: pct(p.hold) })),
  best: shot(best),
  worst: shot(worst),
};
writeFileSync("lib/examples.json", JSON.stringify(out));
console.log(JSON.stringify({ ...out, best: { ...out.best, lines: 0 }, worst: { ...out.worst, lines: 0 } }, null, 1));
