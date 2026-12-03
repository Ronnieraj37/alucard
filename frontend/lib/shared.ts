"use client";

// Shared positions (src/SharedPositions.sol): LPs with the same pool, range and exit prices share one position, and the
// hook withdraws all of it inside the swap that crosses an exit price.
import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { ruleHookAbi, rulesAbi, sharedPositionsAbi } from "./generated/abis";
import { CORE, type Pool, POOLS, type Token, amountsFor, maxUsable, minUsable, priceAtTick, sqrtFromX96, tickAtPrice } from "./pools";

export const NO_LOWER = -8388608; // int24 min: that side is off
export const NO_UPPER = 8388607;

export type SharedPosition = {
  kind: "shared";
  id: bigint;
  pool: Pool;
  tickLower: number;
  tickUpper: number;
  tick: number;
  /** Exit prices as the app shows prices (null = off). */
  low: number | null;
  high: number | null;
  ran: boolean;
  listed: boolean; // swaps withdraw it (worth $100 or more); otherwise anyone can call run
  crossed: boolean;
  runnable: boolean;
  share: number; // the owner's part of the bucket, 0..1
  amount0: number; // human units: principal now, or what can be claimed
  amount1: number;
};

/** Exit prices (in the app's terms) as the contract's levels. A price is moved outward to the pool's tick spacing. */
export function levelsFor(pool: Pool, low: number | null, high: number | null): [number, number] {
  const s = pool.key.tickSpacing;
  // the app's low price is the pool's lower tick only if the base token is token0
  const [a, b] = pool.baseIs0 ? [low, high] : [high, low];
  const clamp = (t: number) => Math.min(maxUsable(s) - s, Math.max(minUsable(s) + s, t));
  return [
    a === null ? NO_LOWER : clamp(Math.floor(tickAtPrice(pool, a) / s + 1e-6) * s),
    b === null ? NO_UPPER : clamp(Math.ceil(tickAtPrice(pool, b) / s - 1e-6) * s),
  ];
}

const price = (pool: Pool, level: number) => (level === NO_LOWER || level === NO_UPPER ? null : priceAtTick(pool, level));

export function useSharedPositions(owner?: `0x${string}`) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["shared", owner],
    enabled: !!owner && !!client && !!CORE.sharedPositions,
    refetchInterval: 15_000,
    queryFn: async (): Promise<SharedPosition[]> => {
      const c = { address: CORE.sharedPositions, abi: sharedPositionsAbi } as const;
      const ids = await client!.readContract({ ...c, functionName: "bucketsOf", args: [owner!] });
      const list = await Promise.all(
        ids.map(async (id): Promise<SharedPosition | null> => {
          const [b, share, claim, runnable] = await Promise.all([
            client!.readContract({ ...c, functionName: "bucketInfo", args: [id] }),
            client!.readContract({ ...c, functionName: "shares", args: [id, owner!] }),
            client!.readContract({ ...c, functionName: "claimable", args: [id, owner!] }),
            client!.readContract({ ...c, functionName: "canRun", args: [id] }),
          ]);
          const mine = share[0];
          if (mine === 0n) return null; // left, or collected
          const key = await client!.readContract({ address: CORE.ruleHook, abi: ruleHookAbi, functionName: "poolKeyAt", args: [b.pool] });
          const pool = POOLS.find(
            (p) =>
              p.hooked &&
              p.key.currency0.toLowerCase() === key.currency0.toLowerCase() &&
              p.key.currency1.toLowerCase() === key.currency1.toLowerCase() &&
              p.key.fee === key.fee &&
              p.key.tickSpacing === key.tickSpacing,
          );
          if (!pool) return null;
          const state = await client!.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "poolState", args: [pool.index] });
          const tick = Number(state[1]);
          const [a0, a1] = b.ran ? [Number(claim[0]), Number(claim[1])] : amountsFor(sqrtFromX96(state[0]), b.tickLower, b.tickUpper, Number(mine));
          const levels = [price(pool, b.lowerLevel), price(pool, b.upperLevel)];
          const [low, high] = pool.baseIs0 ? levels : [levels[1], levels[0]];
          return {
            kind: "shared",
            id,
            pool,
            tickLower: b.tickLower,
            tickUpper: b.tickUpper,
            tick,
            low,
            high,
            ran: b.ran,
            listed: b.listed,
            crossed: tick < b.lowerLevel || tick >= b.upperLevel,
            runnable,
            share: Number(mine) / Number(b.liquidity),
            amount0: a0 / 10 ** pool.token0.decimals,
            amount1: a1 / 10 ** pool.token1.decimals,
          };
        }),
      );
      return list.filter((x): x is SharedPosition => !!x).reverse();
    },
  });
}

export type Refund = { token: Token; amount: number; from: ("sharedPositions" | "ruleHook")[] };

/** Gas refunds waiting for a wallet: it paid for swaps (or runs) that withdrew shared positions or filled limit orders. */
export function useRefunds(owner?: `0x${string}`) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["refunds", owner],
    enabled: !!owner && !!client && !!CORE.sharedPositions,
    refetchInterval: 30_000,
    queryFn: async (): Promise<Refund[]> => {
      const tokens = [...new Map(POOLS.filter((p) => p.hooked).flatMap((p) => [p.token0, p.token1]).map((t) => [t.address.toLowerCase(), t])).values()];
      const all = await Promise.all(
        tokens.map(async (token): Promise<Refund> => {
          const [a, b] = await Promise.all([
            client!.readContract({ address: CORE.sharedPositions, abi: sharedPositionsAbi, functionName: "refunds", args: [owner!, token.address] }),
            client!.readContract({ address: CORE.ruleHook, abi: ruleHookAbi, functionName: "refunds", args: [owner!, token.address] }),
          ]);
          return { token, amount: Number(a + b) / 10 ** token.decimals, from: [...(a ? (["sharedPositions"] as const) : []), ...(b ? (["ruleHook"] as const) : [])] };
        }),
      );
      return all.filter((r) => r.amount > 0);
    },
  });
}
