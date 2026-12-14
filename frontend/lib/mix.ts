// Entering a range with whatever you have: how much to swap first, so that (almost) everything goes in.
import { type PublicClient } from "viem";
import { ruleBookAbi } from "./generated/abis";
import { CORE, type Pool, amountsFor, liquidityFor, sqrtFromX96 } from "./pools";
import { type Quote, minOut, quoteRoute, quotes } from "./quote";

export type Mix = {
  swap: (Quote & { min: bigint }) | null;
  liquidity: bigint;
  max0: bigint; // the most the mint may take; also everything that is there to use
  max1: bigint;
  use0: bigint; // what it takes at today's price
  use1: bigint;
};
export type MixOptions = {
  slippageBps: number; // of the swap, below its quote
  driftBps: number; // how far the price may move before the mint gives up; a little is left over for it
};

/** The default drift: 0.1%, and less in a narrow range, where the same move would leave far more behind. */
export const driftFor = (range: [number, number]) => Math.min(10, Math.max(1, (range[1] - range[0]) * 0.015));

type State = { sp: number; L: number };
export async function poolState(client: PublicClient, pool: Pool): Promise<State & { tick: number }> {
  const [x96, tick, L] = await client.readContract({ address: CORE.ruleBook, abi: ruleBookAbi, functionName: "poolState", args: [pool.index] });
  return { sp: sqrtFromX96(x96), tick: Number(tick), L: Number(L) };
}

/** The position `have0` and `have1` make without a swap. It can be minted at any price within `driftBps` of today's. */
export function mintable(sp: number, range: [number, number], have0: bigint, have1: bigint, driftBps: number): Omit<Mix, "swap"> {
  const d = driftBps / 20_000; // half, in sqrt terms
  const L = Math.min(
    ...[sp * (1 - d), sp, sp * (1 + d)].map((s) =>
      Math.min(liquidityFor(s, range[0], range[1], Number(have0), true), liquidityFor(s, range[0], range[1], Number(have1), false)),
    ),
  );
  const [a0, a1] = amountsFor(sp, range[0], range[1], L);
  const big = (x: number) => BigInt(Math.ceil(x));
  return { liquidity: BigInt(Math.max(0, Math.floor(L * (1 - 1e-9)))), max0: have0, max1: have1, use0: big(a0), use1: big(a1) };
}

/** The pool's price after a swap of `amountIn` (before its fee) through its current liquidity. */
function after(s: State, pool: Pool, in0: boolean, amountIn: number): number {
  const x = amountIn * (1 - pool.key.fee / 1e6);
  return in0 ? 1 / (1 / s.sp + x / s.L) : s.sp + x / s.L;
}

/** The same, measured: what Uniswap pays for the next 1% of the swap is the price it ends at. A thin pool holds less away
 * from today's price, so the simple formula above is far off there. Amounts too small to measure keep the formula. */
async function priceAfter(client: PublicClient, s: State, pool: Pool, q: Quote): Promise<number> {
  const at = q.path.indexOf(pool);
  if (at < 0) return s.sp; // the swap does not touch this pool
  const before = at ? await quoteRoute(client, q.path.slice(0, at), q.tokenIn, q.amountIn) : null;
  const [tokenIn, amountIn] = at ? [before?.tokenOut, before?.out] : [q.tokenIn, q.amountIn];
  if (!tokenIn || !amountIn) return s.sp;
  const in0 = tokenIn.address === pool.token0.address;
  const more = amountIn / 100n;
  const [a, b] = await Promise.all([quoteRoute(client, [pool], tokenIn, amountIn), quoteRoute(client, [pool], tokenIn, amountIn + more)]);
  if (!a || !b || b.out - a.out < 100_000n || more < 100_000n) return after(s, pool, in0, Number(amountIn));
  const rate = Number(b.out - a.out) / (Number(more) * (1 - pool.key.fee / 1e6));
  return Math.sqrt(in0 ? rate : 1 / rate);
}

/** How to put `have0` and `have1` into `range`: the swap first (null when none is worth it), then the mint. */
export async function planMix(client: PublicClient, pool: Pool, range: [number, number], have0: bigint, have1: bigint, opts: Partial<MixOptions> = {}): Promise<Mix> {
  const o = { slippageBps: 30, driftBps: driftFor(range), ...opts };
  const s = await poolState(client, pool);
  const plain = { swap: null, ...mintable(s.sp, range, have0, have1, o.driftBps) };

  // liquidity one unit of each token gives at a price (Infinity: the range takes none of it there)
  const per = (sp: number) => [liquidityFor(sp, range[0], range[1], 1, true), liquidityFor(sp, range[0], range[1], 1, false)];
  const [h0, h1] = [Number(have0), Number(have1)];
  const [p0, p1] = per(s.sp);
  const in0 = h0 * p0 > h1 * p1; // too much of token0: sell some
  const [tokenIn, tokenOut] = in0 ? [pool.token0, pool.token1] : [pool.token1, pool.token0];
  const [hIn, hOut] = in0 ? [h0, h1] : [h1, h0];

  // the amount that leaves both tokens giving the same liquidity, if the swap pays `rate` out per in
  const solve = (sp: number, rate: number) => {
    const [a, b] = per(sp);
    const [lIn, lOut] = in0 ? [a, b] : [b, a];
    if (!isFinite(lIn)) return hIn; // the range takes none of it: sell everything
    if (!isFinite(lOut)) return 0;
    return Math.max(0, Math.min(hIn, (hIn * lIn - hOut * lOut) / (lIn + rate * lOut)));
  };
  const spot = in0 ? s.sp * s.sp : 1 / (s.sp * s.sp);
  let x = solve(s.sp, spot);
  if (!(x >= 1) || x / hIn < 0.002) return plain; // already the right mix

  const [best] = await quotes(client, tokenIn, tokenOut, BigInt(Math.floor(x)));
  if (!best) return plain;
  let q: Quote = best;
  // a swap through the position's own pool moves its price, and with it the mix: settle on the amount
  let sp = await priceAfter(client, s, pool, q);
  for (let i = 0; i < 5; i++) {
    const next = solve(sp, Number(q.out) / Number(q.amountIn));
    if (Math.abs(next / x - 1) < 1e-4 || next < 1) break;
    x = next;
    const better = await quoteRoute(client, q.path, tokenIn, BigInt(Math.floor(x)));
    if (!better) break;
    q = better;
    sp = await priceAfter(client, s, pool, q);
  }
  const [n0, n1] = in0 ? [have0 - q.amountIn, have1 + q.out] : [have0 + q.out, have1 - q.amountIn];
  // what the swap gives can be a little less than quoted: plan the mint with the least it may give
  const min = minOut(q.out, o.slippageBps);
  const least = q.out - (q.out * BigInt(Math.min(5, o.slippageBps))) / 10_000n;
  const [m0, m1] = in0 ? [n0, n1 - (q.out - least)] : [n0 - (q.out - least), n1];
  const mint = mintable(sp, range, m0, m1, o.driftBps);
  return mint.liquidity > plain.liquidity ? { swap: { ...q, min }, ...mint } : plain;
}
