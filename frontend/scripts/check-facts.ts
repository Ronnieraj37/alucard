// npm run check: the numbers the app tells users are the contracts' own.
//  1. lib/facts.ts against the constants in src/*.sol and script/Deploy*.s.sol (skipped where the contracts are not
//     next to the app, e.g. a deploy that only has frontend/).
//  2. The app's code may not type those numbers itself: it uses lib/facts.ts, so one change reaches every page.
//  3. The markdown (README, DEPLOY, audits) cannot import them: there, every such number must equal lib/facts.ts.
//  4. deployments/README.md names the contracts the app uses (deployments/*-v2.json).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { BAND, FEE, GAS_LIMIT, KEEPER_MARGIN_PCT, MIN_POSITION_USD } from "../lib/facts";

const app = join(import.meta.dirname, "..");
const repo = join(app, "..");
const problems: string[] = [];

// ---- 1. the contracts
// a constant must be declared once, outside comments, as a plain number up to its semicolon (10e8, 1_000): anything
// else is a problem, not a guess
const solidity = (path: string) =>
  readFileSync(path, "utf8").replace(/"(?:[^"\\\n]|\\.)*"/g, '""').replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const constant = (file: string, name: string): number => {
  const path = join(repo, file);
  if (!existsSync(path)) return (problems.push(`${file} is missing: ${name} cannot be compared`), NaN);
  const all = [...solidity(path).matchAll(new RegExp(`\\bconstant\\s+${name}\\s*=\\s*([^;]*);`, "g"))];
  if (all.length !== 1) return (problems.push(`${file}: ${name} is declared ${all.length} times`), NaN);
  if (!/^[0-9_.e]+$/.test(all[0][1].trim())) return (problems.push(`${file}: ${name} is not a plain number`), NaN);
  return Number(all[0][1].trim().replaceAll("_", ""));
};
const pct = (bps: number) => bps / 100;
// a band is compared in ticks, and its % must be what those ticks are, to one decimal ("about 2%": 200 ticks is 2.02%)
const ticksPct = (ticks: number) => Math.round((1.0001 ** ticks - 1) * 1000) / 10;
// the two deploy scripts must say it; any other Deploy*.s.sol that says it is checked too
const deploys = [
  ...new Set([
    "Deploy.s.sol",
    "DeployBase.s.sol",
    ...(existsSync(join(repo, "script")) ? readdirSync(join(repo, "script")).filter((f) => /^Deploy.*\.s\.sol$/.test(f) && /\bMIN_POSITION\s*=/.test(solidity(join(repo, "script", f)))) : []),
  ]),
];
const same: [string, number, number][] = [
  ["Autopilot.EXIT_FEE_BPS", pct(constant("src/Autopilot.sol", "EXIT_FEE_BPS")), FEE.exitPct],
  ["Autopilot.FEE_BPS", pct(constant("src/Autopilot.sol", "FEE_BPS")), FEE.movePct],
  ["Autopilot.FEES_FEE_BPS", pct(constant("src/Autopilot.sol", "FEES_FEE_BPS")), FEE.feesPct],
  ["Autopilot.FEE_CAP", constant("src/Autopilot.sol", "FEE_CAP") / 1e8, FEE.capUsd],
  ["Autopilot.MAX_COST_BPS", pct(constant("src/Autopilot.sol", "MAX_COST_BPS")), GAS_LIMIT.ofMovedPct],
  ["Autopilot.FEES_COST_BPS", pct(constant("src/Autopilot.sol", "FEES_COST_BPS")), GAS_LIMIT.ofFeesPct],
  ["Prices.GAS_MARGIN_BPS", pct(constant("src/Prices.sol", "GAS_MARGIN_BPS")), KEEPER_MARGIN_PCT],
  ["Prices.BAND", constant("src/Prices.sol", "BAND"), BAND.ticks],
  ["Prices.STABLE_BAND", constant("src/Prices.sol", "STABLE_BAND"), BAND.stableTicks],
  ["BAND.pct for BAND.ticks", ticksPct(BAND.ticks), BAND.pct],
  ["BAND.stablePct for BAND.stableTicks", ticksPct(BAND.stableTicks), BAND.stablePct],
  ...deploys.map((f): [string, number, number] => [`${f} MIN_POSITION`, constant(`script/${f}`, "MIN_POSITION") / 1e8, MIN_POSITION_USD]),
];
const contractsHere = existsSync(join(repo, "src/Autopilot.sol"));
if (!contractsHere) problems.length = 0; // only frontend/ here (a deploy): the words are still checked below
// exactly equal (to rounding noise): 0.09% is not 0.05%
if (contractsHere) for (const [what, chain, ours] of same) if (!(Math.abs(chain - ours) < 1e-9)) problems.push(`lib/facts.ts says ${ours} where ${what} is ${chain}`);

// ---- 2 and 3. the words
const n = String.raw`(?<![\d.])(\d+(?:\.\d+)?)`; // a whole number: "12%" is never read as "2%"
const SAYS: [RegExp, number, string][] = [
  [new RegExp(`${n}% of (?:an exit|what an exit)`, "gi"), FEE.exitPct, "FEE.exitPct"],
  [new RegExp(`${n}% of (?:a move|what moves\\s+(?:when|to))`, "gi"), FEE.movePct, "FEE.movePct"],
  [new RegExp(`(?<!at most )${n}% of (?:the )?fees (?:put back|when only)|our ${n}% fee`, "gi"), FEE.feesPct, "FEE.feesPct"],
  [new RegExp(`(?:never more than|max|at most) \\$${n}(?![.\\d])|\\$${n} at most`, "gi"), FEE.capUsd, "FEE.capUsd"],
  [new RegExp(`${n}% of what (?:a run |it )?moves(?!\\s+(?:when|to))|under ${n}% of what`, "gi"), GAS_LIMIT.ofMovedPct, "GAS_LIMIT.ofMovedPct"],
  [new RegExp(`gas is ${n}% of them|and ${n}% when only fees|at most ${n}% of the fees`, "gi"), GAS_LIMIT.ofFeesPct, "GAS_LIMIT.ofFeesPct"],
  [new RegExp(`${n}% on top|plus ${n}%|the ${n}% margin`, "gi"), KEEPER_MARGIN_PCT, "KEEPER_MARGIN_PCT"],
  [new RegExp(`(?:within|more than) (?:about )?${n}% (?:of|from) Chainlink`, "gi"), BAND.pct, "BAND.pct"],
  [new RegExp(`${n}% for two stablecoins`, "gi"), BAND.stablePct, "BAND.stablePct"],
  [new RegExp(`\\$${n} or more|under \\$${n} after`, "gi"), MIN_POSITION_USD, "MIN_POSITION_USD"],
];
const files = (dir: string, skip?: RegExp): string[] =>
  existsSync(dir)
    ? readdirSync(dir).flatMap((f) => {
        const path = join(dir, f);
        if (skip?.test(relative(repo, path))) return [];
        return statSync(path).isDirectory() ? files(path, skip) : [path];
      })
    : [];
const code = ["app", "components", "lib"].flatMap((d) => files(join(app, d))).filter((f) => /\.tsx?$/.test(f) && !f.endsWith("lib/facts.ts") && !f.includes("/generated/"));
// every markdown file of the repo, except other people's code and build output
const SKIP = /(^|\/)(node_modules|lib|out|cache|broadcast|\.next[^/]*|\.git|\.venv)(\/|$)/;
const docs = files(repo, SKIP).filter((f) => f.endsWith(".md"));
for (const file of [...code, ...docs]) {
  const text = readFileSync(file, "utf8");
  const md = file.endsWith(".md");
  for (const [re, value, name] of SAYS)
    for (const m of text.matchAll(re)) {
      const said = Number(m.slice(1).find((x) => x !== undefined));
      const line = text.slice(0, m.index).split("\n").length;
      const where = `${relative(repo, file)}:${line}`;
      if (!md) problems.push(`${where}: "${m[0]}" is typed in; use ${name} from lib/facts.ts`);
      else if (said !== value) problems.push(`${where}: "${m[0]}" but ${name} is ${value}`);
    }
}

// ---- 4. the addresses
const listed = join(repo, "deployments");
for (const f of existsSync(listed) ? readdirSync(listed).filter((x) => x.endsWith("-v2.json")) : []) {
  const live = JSON.parse(readFileSync(join(listed, f), "utf8")) as Record<string, unknown>;
  const readme = readFileSync(join(listed, "README.md"), "utf8");
  for (const [key, name] of [["autopilot", "Autopilot"], ["ruleBook", "RuleBook"], ["prices", "Prices"], ["scanner", "Scanner"]])
    if (!readme.includes(`| ${name} | [\`${live[key]}\`]`)) problems.push(`deployments/README.md: ${name} is not the ${live[key]} of ${f}`);
}

if (problems.length) {
  console.error(`check-facts: ${problems.length} problem(s)\n  ` + problems.join("\n  "));
  process.exit(1);
}
console.log(`check-facts: ok (${contractsHere ? "contracts compared, " : "no contracts here, "}${code.length} code files and ${docs.length} documents read)`);
