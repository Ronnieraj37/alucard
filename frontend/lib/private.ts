"use client";

// The private side of Alucard, on BNB Chain: loan desks (src/loans), hidden exits and hidden orders (src/sealed). Reads go
// through one lens contract, so a page is one call whatever the number of desks or orders.
import { useQuery } from "@tanstack/react-query";
import { type PublicClient, toFunctionSelector } from "viem";
import { usePublicClient } from "wagmi";
import { CHAIN_ID } from "./chain";
import { autopilotAbi, hiddenOrdersAbi, loanDesksAbi, privateLensAbi, sealedPlansAbi } from "./generated/abis";
import { CORE, POOLS, type Pool, type Token, poolByIndex, priceAtTick, tickAtPrice, tokenByAddress } from "./pools";

export const PRIVATE = CORE.privateLens
  ? {
      lens: CORE.privateLens,
      desks: CORE.loanDesks!,
      health: CORE.sealedHealth!,
      plans: CORE.sealedPlans!,
      orders: CORE.hiddenOrders!,
    }
  : null;
/** Loans on this chain use our labelled stand-in, not Venus itself. */
export const TEST_LENDER = !!CORE.testVenus;

/** Added to a tick, so a level is never 0 or negative (HiddenOrders.TICK_BASE). */
export const TICK_BASE = 887_273;
const NO_LEVEL = [1n, (1n << 64n) - 1n] as const; // a side that is not used: a level that is never reached
export const HEALTH_ONE = 10n ** 18n;
/** Above this a health says nothing more: the loan is tiny, or gone. */
const HEALTH_MAX = 1e6;

/** The pool loans are made in: BNB against the stablecoin the desk supplies. */
export const LOAN_POOL: Pool | undefined = POOLS.find((p) => p.token0.native && p.token1.symbol === "USDT");

// ------------------------------------------------------------------ desks

export type Why = string | null; // null: it can run now
export type Desk = {
  address: `0x${string}`;
  owner: `0x${string}`;
  id: bigint; // its position, 0 = none
  liquidity: bigint;
  range: [number, number];
  collateral: number; // of the stablecoin
  debt: number; // of the borrowed coin
  idleStable: number;
  idleBorrowed: number;
  health: number | null; // null: no price now; Infinity: no debt
  venusHealth: number | null;
  debtUsd: number;
  protectBelow: number; // the public level (0 = none)
  hidden: boolean; // its rule asks for the hidden level
  floor: number; // the public level under the hidden one
  yesAt: number; // what the answers so far have told
  noAt: number;
  down: Why;
  up: Why;
};

const REASONS = Object.fromEntries(autopilotAbi.filter((x) => x.type === "error").map((x) => [toFunctionSelector(`${x.name}(${(x.inputs as readonly { type: string }[]).map((i) => i.type).join(",")})`), x.name]));
const why = (sel: string): Why => (sel === "0x00000000" ? null : (REASONS[sel] ?? "SideOff"));
const health = (x: bigint) => (Number(x) / 1e18 > HEALTH_MAX ? Infinity : Number(x) / 1e18);
const units = (x: bigint, t: Token) => Number(x) / 10 ** t.decimals;

type RawDesk = Awaited<ReturnType<typeof rawDesks>>[number];
const rawDesks = (client: PublicClient, owner: `0x${string}`) =>
  client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "desksOf", args: [PRIVATE!.desks, PRIVATE!.health, owner] });

export function deskOf(d: RawDesk): Desk {
  const pool = LOAN_POOL!;
  return {
    address: d.desk,
    owner: d.owner,
    id: d.id,
    liquidity: d.liquidity,
    range: [d.tickLower, d.tickUpper],
    collateral: units(d.collateral, pool.token1),
    debt: units(d.debt, pool.token0),
    idleStable: units(d.idleStable, pool.token1),
    idleBorrowed: units(d.idleBorrowed, pool.token0),
    health: d.priced ? health(d.health) : null,
    venusHealth: d.venusHealth === 0n ? null : health(d.venusHealth),
    debtUsd: Number(d.debtUsd) / 1e8,
    protectBelow: Number(d.protectBelow) / 1e18,
    hidden: d.sealedLevel,
    floor: Number(d.floor) / 1e18,
    yesAt: Number(d.yesAt) / 1e18,
    noAt: Number(d.noAt) / 1e18,
    down: why(d.whyLower),
    up: why(d.whyUpper),
  };
}

export function useDesks(owner?: `0x${string}`) {
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  return useQuery({
    queryKey: ["desks", owner],
    enabled: !!owner && !!client && !!PRIVATE,
    queryFn: async () => (await rawDesks(client, owner!)).map(deskOf),
  });
}

export function useDesk(address?: `0x${string}`) {
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  return useQuery({
    queryKey: ["desk", address],
    enabled: !!address && !!client && !!PRIVATE,
    queryFn: async () => {
      if (!(await client.readContract({ address: PRIVATE!.desks, abi: loanDesksAbi, functionName: "isDesk", args: [address!] }))) return null;
      return deskOf(await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "desk", args: [address!, PRIVATE!.health] }));
    },
  });
}

// ------------------------------------------------------------------ hidden orders

export type Order = {
  id: bigint;
  owner: `0x${string}`;
  pool: Pool;
  sell: Token;
  buy: Token;
  /** Waits for the price of `sell` in `buy` to rise (a limit order) or to fall (a stop). */
  limit: boolean;
  amount: number;
  tip: number;
  slippagePct: number;
  expiry: number;
  due: boolean;
  status: "open" | "filled" | "cancelled" | "expired";
  got: number; // what its owner received
  raw: RawOrder;
};

export type RawOrder = { id: bigint; owner: `0x${string}`; pool: number; zeroForOne: boolean; rising: boolean; slippage: number; amount: bigint; tip: bigint; expiry: number; due: boolean; yesAt: bigint; noAt: bigint; market: bigint; status: number; got: bigint };

export function orderOf(o: RawOrder): Order | null {
  const pool = poolByIndex(o.pool);
  if (!pool) return null;
  const [sell, buy] = o.zeroForOne ? [pool.token0, pool.token1] : [pool.token1, pool.token0];
  return {
    id: o.id,
    owner: o.owner,
    pool,
    sell,
    buy,
    limit: o.rising === o.zeroForOne,
    amount: units(o.amount, sell),
    tip: units(o.tip, sell),
    slippagePct: o.slippage / 10,
    expiry: o.expiry,
    due: o.due,
    status: o.status === 1 ? "filled" : o.status === 2 ? "cancelled" : o.expiry && o.expiry * 1000 < Date.now() ? "expired" : "open",
    got: units(o.got, buy),
    raw: o,
  };
}

export function useOrders(owner?: `0x${string}`) {
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  return useQuery({
    queryKey: ["orders", owner],
    enabled: !!owner && !!client && !!PRIVATE,
    queryFn: async () => {
      const raw = await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "ordersOf", args: [PRIVATE!.orders, owner!] });
      return raw.map((o) => orderOf(o as RawOrder)).filter((o): o is Order => !!o).reverse();
    },
  });
}

/** How far past its level the market must be for a limit order to fill no worse than the level, in ticks: what is left
 * between the pool and Chainlink, what the order itself moves the pool, and a little more. A stop needs none. */
export function roomFor(o: Pick<RawOrder, "zeroForOne" | "rising" | "amount" | "tip" | "market">, pool: Pool, at: { sp: number; L: number }): number {
  if (o.rising !== o.zeroForOne) return 0;
  if (!(at.L > 0) || !(at.sp > 0)) return Infinity; // nothing there to trade with
  const sold = Number(o.amount - o.tip) * (1 - pool.key.fee / 1e6);
  const end = o.zeroForOne ? (at.L * at.sp) / (at.L + sold * at.sp) : at.sp + sold / at.L;
  const tick = (2 * Math.log(end)) / Math.log(1.0001) + TICK_BASE;
  const market = Number(o.market);
  const room = Math.max(2, Math.ceil((o.zeroForOne ? market - tick : tick - market) + 3));
  return Number.isFinite(room) ? room : Infinity;
}

// ------------------------------------------------------------------ prices as levels

/** The level for a price of the pool's base token: rounded to the side that is no worse for the owner. */
export function levelAt(pool: Pool, price: number, rising: boolean): bigint {
  const t = tickAtPrice(pool, price);
  return BigInt((rising ? Math.ceil(t) : Math.floor(t)) + TICK_BASE);
}
/** The same, back to a price. Null for a side that is not used. */
export function priceOfLevel(pool: Pool, level: bigint): number | null {
  if (level === NO_LEVEL[0] || level === NO_LEVEL[1]) return null;
  return priceAtTick(pool, Number(level) - TICK_BASE);
}

/** The two levels of a hidden exit, contract side by contract side. `below`/`above`: prices of the base token. */
export function planLevels(pool: Pool, below: number | null, above: number | null): [bigint, bigint] {
  const [low, high] = pool.baseIs0 ? [below, above] : [above, below]; // a base that is token1 rises as ticks fall
  return [low === null ? NO_LEVEL[0] : levelAt(pool, low, false), high === null ? NO_LEVEL[1] : levelAt(pool, high, true)];
}

/** What a position's hidden levels look like from outside, and their handles for the owner. */
export async function readPlan(client: PublicClient, id: bigint) {
  const side = (upper: boolean) => client.readContract({ address: PRIVATE!.plans, abi: sealedPlansAbi, functionName: "stateOf", args: [id, upper] });
  const [lower, upper] = await Promise.all([side(false), side(true)]);
  return { handles: [lower[0], upper[0]] as [`0x${string}`, `0x${string}`], due: lower[4] || upper[4], sealed: BigInt(lower[0]) !== 0n };
}

export const orderHandle = (client: PublicClient, id: bigint) => client.readContract({ address: PRIVATE!.orders, abi: hiddenOrdersAbi, functionName: "levelOf", args: [id] });
export { tokenByAddress };
