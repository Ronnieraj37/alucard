// The words the app would sign for five of its templates on mainnet's ETH/USDC pool. Step 2 of 3 (README.md).
//   npx tsx scripts/study/rules.ts > rules.json
import type { Pool } from "../../lib/pools";
import { TEMPLATES, allErrors, encodeRules, validate } from "../../lib/rules";

const usdc = { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const, decimals: 6 };
const weth = { symbol: "WETH", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as const, decimals: 18 };
const key = { currency0: usdc.address, currency1: weth.address, fee: 500, tickSpacing: 10, hooks: "0x0000000000000000000000000000000000000000" as const };
const pool: Pool = { name: "ETH_USDC", index: 0, key, token0: usdc, token1: weth, base: weth, quote: usdc, baseIs0: false, hooked: false, label: "WETH/USDC" };

const wordsFor = (id: string, range: [number, number]) => {
  const rules = TEMPLATES.find((t) => t.id === id)!.build(pool, 2000, range)!;
  const errors = allErrors(validate(pool, rules, range));
  if (errors.length) throw new Error(`${id}: ${errors.join(", ")}`);
  const { lower, upper } = encodeRules(pool, rules, range);
  return { lower: String(lower), upper: String(upper) };
};

const out: Record<string, { lower: string; upper: string }> = {};
for (const id of ["stopLoss", "trailingStop", "exitRange", "follow", "compoundFees"]) {
  out[id] = wordsFor(id, [200_000, 201_000]);
  // none of the five carries a price: the same words fit every position
  if (JSON.stringify(out[id]) !== JSON.stringify(wordsFor(id, [198_000, 206_000]))) throw new Error(`${id} depends on the range`);
}
console.log(JSON.stringify(out));
