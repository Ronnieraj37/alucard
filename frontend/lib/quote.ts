// The best price for a swap: every route of one or two of our pools is asked at the exact size (Uniswap's V4Quoter),
// and the one that gives the most wins.
import { type Abi, type PublicClient, encodeFunctionData } from "viem";
import { QUOTER, quoterAbi } from "./abis-extra";
import { routerAbi } from "./generated/abis";
import { CORE, POOLS, type Pool, type Token } from "./pools";

export type Quote = { path: Pool[]; tokenIn: Token; tokenOut: Token; amountIn: bigint; out: bigint };
export type Call = { to: `0x${string}`; data: `0x${string}`; value: bigint };

const same = (a: Token, b: Token) => a.address === b.address;
const other = (p: Pool, t: Token) => (same(p.token0, t) ? p.token1 : p.token0);
const holds = (p: Pool, t: Token) => same(p.token0, t) || same(p.token1, t);

/** Every way from one token to the other through one or two pools. */
export function routes(tokenIn: Token, tokenOut: Token, pools: Pool[] = POOLS): Pool[][] {
  const out: Pool[][] = [];
  for (const a of pools.filter((p) => holds(p, tokenIn))) {
    const mid = other(a, tokenIn);
    if (same(mid, tokenOut)) out.push([a]);
    else for (const b of pools) if (b !== a && holds(b, mid) && same(other(b, mid), tokenOut)) out.push([a, b]);
  }
  return out;
}

export async function quoteRoute(client: PublicClient, path: Pool[], tokenIn: Token, amountIn: bigint): Promise<Quote | null> {
  let tok = tokenIn;
  let amount = amountIn;
  for (const pool of path) {
    try {
      const { result } = await client.simulateContract({
        address: QUOTER,
        abi: quoterAbi,
        functionName: "quoteExactInputSingle",
        args: [{ poolKey: pool.key, zeroForOne: same(tok, pool.token0), exactAmount: amount, hookData: "0x" }],
      });
      amount = result[0];
    } catch {
      return null; // this route cannot fill the size
    }
    if (amount === 0n) return null;
    tok = other(pool, tok);
  }
  return { path, tokenIn, tokenOut: tok, amountIn, out: amount };
}

/** All routes that can fill the size, best first. */
export async function quotes(client: PublicClient, tokenIn: Token, tokenOut: Token, amountIn: bigint, pools?: Pool[]): Promise<Quote[]> {
  if (amountIn <= 0n) return [];
  const all = await Promise.all(routes(tokenIn, tokenOut, pools).map((r) => quoteRoute(client, r, tokenIn, amountIn)));
  return all.filter((q): q is Quote => !!q).sort((a, b) => (b.out > a.out ? 1 : b.out < a.out ? -1 : a.path.length - b.path.length));
}

export const minOut = (out: bigint, slippageBps: number) => (out * BigInt(10_000 - slippageBps)) / 10_000n;
export const routeLabel = (q: Quote) => {
  const names = [q.tokenIn.symbol];
  let t = q.tokenIn;
  for (const p of q.path) names.push(`${(t = other(p, t)).symbol} (${p.key.fee / 10_000}%)`);
  return names.join(" → ");
};

/** The route as Uniswap's routers take it: the token each pool gives, and the pool's settings. */
export function hopsOf(q: Quote) {
  let t = q.tokenIn;
  return q.path.map((p) => {
    t = other(p, t);
    return { intermediateCurrency: t.address, fee: p.key.fee, tickSpacing: p.key.tickSpacing, hooks: p.key.hooks, hookData: "0x" as const };
  });
}

/** The swap itself, at no worse than `min`. The router needs an allowance for `tokenIn` (unless it is ETH). */
export function swapCall(q: Quote, min: bigint, to: `0x${string}`, deadline: bigint): Call {
  const value = q.tokenIn.native ? q.amountIn : 0n;
  if (q.path.length === 1) {
    const p = q.path[0];
    const args = [q.amountIn, min, same(q.tokenIn, p.token0), p.key, "0x", to, deadline];
    return { to: CORE.swapRouter, data: encodeFunctionData({ abi: routerAbi as Abi, functionName: "swapExactTokensForTokens", args }), value };
  }
  const args = [q.amountIn, min, q.tokenIn.address, hopsOf(q), to, deadline];
  return { to: CORE.swapRouter, data: encodeFunctionData({ abi: routerAbi as Abi, functionName: "swapExactTokensForTokens", args }), value };
}
