"use client";

// The private side of Alucard, on BNB Chain: loan desks (src/loans), hidden exits and hidden orders (src/sealed). Reads go
// through one lens contract, so a page is one call whatever the number of desks or orders.
import { useQuery } from "@tanstack/react-query";
import { type PublicClient, parseAbi, toFunctionSelector } from "viem";
import { usePublicClient } from "wagmi";
import { CHAIN_ID } from "./chain";
import { autopilotAbi, hiddenOrdersAbi, keepersAbi, loanDesksAbi, privateLensAbi, sealedPlansAbi } from "./generated/abis";
import { CORE, POOLS, type Pool, type Token, poolByIndex, priceAtTick, tickAtPrice, tokenByAddress } from "./pools";

export const PRIVATE = CORE.privateLens
  ? {
      lens: CORE.privateLens,
      desks: CORE.loanDesks!,
      health: CORE.sealedHealth!,
      plans: CORE.sealedPlans!,
      orders: CORE.hiddenOrders!,
      keepers: CORE.keepers!,
      bot: CORE.keeperBot, // our keeper's account, when the deployment names one
    }
  : null;
/** Loans on this chain use our labelled stand-in, not Venus itself. */
export const TEST_LENDER = !!CORE.testVenus;

/** Added to a tick, so a level is never 0 or negative (HiddenOrders.TICK_BASE). */
export const TICK_BASE = 887_273;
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
  keeper: `0x${string}` | null; // the only one who may ask, besides the owner
  round: number; // counts new hidden levels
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
    keeper: /^0x0{40}$/.test(d.keeper) ? null : d.keeper,
    round: Number(d.round),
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

/** All of an order's deposit, and how many hidden steps it has (HiddenOrders.PARTS, STEPS). */
export const PARTS = 1_000_000;
export const STEPS = 4;

export type Order = {
  id: bigint;
  owner: `0x${string}`;
  pool: Pool;
  sell: Token;
  buy: Token;
  amount: number;
  tip: number;
  slippagePct: number;
  expiry: number;
  filled: number; // the share of the deposit that has traded, 0 to 1
  due: number; // and what can trade now
  dueRise: boolean; // by the steps that wait for a rise of the pool's tick
  status: "open" | "filled" | "cancelled" | "expired";
  got: number; // what its owner received
  raw: RawOrder;
};

/** What is known of the steps of an order that wait for a rise, or of those that wait for a fall. */
export type Known = { filled: number; dueAt: number; due: number; noneAt: number };
export type RawOrder = { id: bigint; owner: `0x${string}`; pool: number; zeroForOne: boolean; slippage: number; amount: bigint; tip: bigint; expiry: number; filled: number; fills: number; dueRise: number; dueFall: number; rise: Known; fall: Known; market: number; status: number; got: bigint; keeper?: `0x${string}` };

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
    amount: units(o.amount, sell),
    tip: units(o.tip, sell),
    slippagePct: o.slippage / 10,
    expiry: o.expiry,
    filled: o.filled / PARTS,
    due: (o.dueRise || o.dueFall) / PARTS,
    dueRise: o.dueRise > 0,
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
export function roomFor(o: Pick<RawOrder, "zeroForOne" | "market"> & { rise: boolean; sell: bigint }, pool: Pool, at: { sp: number; L: number }): number {
  if (o.rise !== o.zeroForOne) return 0;
  if (!(at.L > 0) || !(at.sp > 0)) return Infinity; // nothing there to trade with
  const sold = Number(o.sell) * (1 - pool.key.fee / 1e6);
  const end = o.zeroForOne ? (at.L * at.sp) / (at.L + sold * at.sp) : at.sp + sold / at.L;
  const tick = (2 * Math.log(end)) / Math.log(1.0001) + TICK_BASE;
  const market = Number(o.market);
  const room = Math.max(2, Math.ceil((o.zeroForOne ? market - tick : tick - market) + 3));
  return Number.isFinite(room) ? room : Infinity;
}

// ------------------------------------------------------------------ prices as levels

/** One hidden step: this share (0 to 1) of the deposit, once the pool's base token rises (`up`) or falls to this price. */
export type OrderStep = { price: number; share: number; up: boolean };
const FALL = 2 ** 31; // HiddenOrders.FALL

/** An order's steps as HiddenOrders takes them: four prices, four shares, and the most that may trade in all. That is what
 * the larger side adds up to: with a stop for everything and a take-profit for everything, whichever comes first is all.
 * Prices are rounded to the side that is no worse for the owner. */
export function orderLevels(pool: Pool, steps: OrderStep[]): bigint[] {
  const all = Array.from({ length: STEPS }, (_, i) => steps[i]);
  const level = (x: OrderStep) => {
    const rise = x.up === pool.baseIs0; // of the tick, which goes the other way when the base token is token1
    return (rise ? Math.ceil : Math.floor)(tickAtPrice(pool, x.price)) + TICK_BASE + (rise ? 0 : FALL);
  };
  return [...all.map((x) => BigInt(x ? level(x) : 0)), ...all.map((x) => BigInt(x ? Math.round(x.share * PARTS) : 0)), BigInt(Math.round(meant(steps) * PARTS))];
}
/** How much of a deposit its steps mean to trade, 0 to 1. */
export const meant = (steps: OrderStep[]) => Math.max(...[true, false].map((up) => steps.reduce((t, x) => t + (x.up === up ? x.share : 0), 0)));
/** The same, back. */
export const orderSteps = (pool: Pool, v: bigint[]): OrderStep[] =>
  v.slice(0, STEPS).flatMap((l, i) => {
    const [level, share] = [Number(l), Number(v[STEPS + i]) / PARTS];
    const rise = level < FALL;
    return share ? [{ price: priceOfTick(pool, rise ? level : level - FALL), share, up: rise === pool.baseIs0 }] : [];
  });
/** A price as the contracts keep it (a tick plus TICK_BASE), back to one of the base token. */
export const priceOfTick = (pool: Pool, level: number) => priceAtTick(pool, level - TICK_BASE);

// ------------------------------------------------------------------ hidden plans

export type SideState = { at: bigint; yes: bigint; no: bigint; due: boolean; follows: boolean };
export type PlanState = { owner: `0x${string}`; keeper: `0x${string}`; plan: bigint; priced: boolean; lower: SideState; upper: SideState };

/** What everyone can read of a position's hidden plan. */
export const readPlan = (client: PublicClient, id: bigint): Promise<PlanState> =>
  client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "plan", args: [PRIVATE!.plans, id] });

/** The handles of its levels: only its owner can decrypt them, and whom they shared them with. */
export const planHandles = async (client: PublicClient, owner: `0x${string}`, id: bigint) =>
  [...(await client.readContract({ address: PRIVATE!.plans, abi: sealedPlansAbi, functionName: "levelsOf", args: [owner, id] }))] as `0x${string}`[];

/** Zama's access list on BNB Chain's testnet (ZamaConfig.sol): who may decrypt what. */
export const ACL = "0x9Adac873Ae2f737AF011f0778305Cff0B220ac36" as const;
export const aclAbi = parseAbi([
  "function delegateForUserDecryption(address delegate, address contractAddress, uint64 expirationDate)",
  "function revokeDelegationForUserDecryption(address delegate, address contractAddress)",
  "function getUserDecryptionDelegationExpirationDate(address delegator, address delegate, address contractAddress) view returns (uint64)",
]);
/** Until when `who` may read everything `owner` hides in a contract (seconds; 0 = they may not). */
export function useMayRead(owner?: `0x${string}`, who?: `0x${string}`, contract?: `0x${string}`) {
  const client = usePublicClient({ chainId: CHAIN_ID });
  return useQuery({
    queryKey: ["mayread", owner, who, contract],
    enabled: !!owner && !!who && !!contract && !!client && !!PRIVATE,
    queryFn: async () => {
      const until = Number(await client!.readContract({ address: ACL, abi: aclAbi, functionName: "getUserDecryptionDelegationExpirationDate", args: [owner!, who!, contract!] }));
      return until > Date.now() / 1000 ? until : 0;
    },
  });
}

/** Who may ask about an owner's hidden levels (null = anyone, and every answer is public). */
export function useKeeper(owner?: `0x${string}`) {
  const client = usePublicClient({ chainId: CHAIN_ID });
  return useQuery({
    queryKey: ["keeper", owner],
    enabled: !!owner && !!client && !!PRIVATE,
    queryFn: async () => {
      const k = await client!.readContract({ address: PRIVATE!.keepers, abi: keepersAbi, functionName: "keeperOf", args: [owner!] });
      return /^0x0{40}$/.test(k) ? null : k;
    },
  });
}

export const orderHandles = async (client: PublicClient, id: bigint) =>
  [...(await client.readContract({ address: PRIVATE!.orders, abi: hiddenOrdersAbi, functionName: "stepsOf", args: [id] }))] as `0x${string}`[];
export { tokenByAddress };
