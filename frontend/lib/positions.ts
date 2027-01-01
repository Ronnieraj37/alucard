"use client";

// The user's Uniswap v4 positions: the NFTs in their wallet, whether they were opened here or not, and the rule on each.
import { useQuery } from "@tanstack/react-query";
import { type PublicClient, encodeAbiParameters, encodePacked, keccak256, toFunctionSelector } from "viem";
import { usePublicClient } from "wagmi";
import { poolManagerAbi, positionManagerAbi } from "./abis-extra";
import { CHAIN_ID, rpcUrl } from "./chain";
import { errorName } from "./errors";
import { autopilotAbi, pricesAbi, ruleBookAbi } from "./generated/abis";
import { getLogsSince } from "./logs";
import { CORE, PREVIOUS, type Pool, TOKENS, type Token, ZERO, amountsFor, makePool, poolByIndex, priceAtTick, rememberPool, sqrtFromX96, tokenByAddress } from "./pools";
import { type Advanced, type ChainPlan, type Lane, type LaneId, type Rules, daysLeft, decodeStrategy, legPools, markBackIn, slotsOf, withCondition } from "./rules";
import { CHECK, LEG, decodeSide, encodeSide } from "./side";
import { HUMAN_ERRORS } from "./human";

/** Where a rule's money is now: in its position, waiting as plain tokens, or in the rule's second position. */
export type Status = "home" | "waiting" | "parked";

/** What a trailing side remembers, and whether a poke would move it now. */
export type SideMemo = { bestPrice: number; pokeable: boolean };

export type RuleInfo = {
  rules: Rules;
  advanced: Advanced;
  expiry: number; // unix seconds, 0 = none
  status: Status;
  livePool: Pool;
  liveRange: [number, number] | null; // null while waiting
  liveTick: number;
  parkId: bigint; // 0 = none
  /** Per live lane (the position's, or the ways back while the money is away). */
  ready: Record<LaneId, boolean>;
  blocked: Record<LaneId, string | null>; // its condition is true, but the contract has another reason to wait
  lastRun: Record<LaneId, number>;
  memo: Record<LaneId, SideMemo | null>;
  /** The NFT approval was taken away, or the NFT changed hands: nothing runs until the owner sets the rule again. */
  broken: string | null;
};

export type Position = {
  id: bigint;
  owner: `0x${string}`;
  pool: Pool;
  tickLower: number;
  tickUpper: number;
  tick: number;
  amount0: number; // where the money is now, in that pool's tokens
  amount1: number;
  usd: number | null;
  feesUsd: number | null;
  subscriber: `0x${string}`;
  /** The Autopilot its plan is on: the current one, or an earlier one of ours it can be moved from. */
  pilot: `0x${string}`;
  rule: RuleInfo | null;
};
/** A position whose pool we cannot put a rule on (a token without a Chainlink price on our list, or a hook). */
export type Other = { id: bigint; why: string };

const pilotAt = (address: `0x${string}`) => ({ address, abi: autopilotAbi }) as const;
type Pilot = ReturnType<typeof pilotAt>;
const pilot = pilotAt(CORE.autopilot);
const book = { address: CORE.ruleBook, abi: ruleBookAbi } as const;
const posm = { address: CORE.positionManager, abi: positionManagerAbi } as const;

const s24 = (x: bigint) => Number(BigInt.asIntN(24, x));

// the Autopilot's reasons (`whyNot`) that are not simply "its condition is not true"
const SELECTOR = Object.fromEntries(autopilotAbi.filter((x) => x.type === "error").map((x) => [toFunctionSelector(`${x.name}(${(x.inputs as readonly { type: string }[]).map((i) => i.type).join(",")})`), x.name]));

// ------------------------------------------------------------------ which NFTs

/** Every position NFT this wallet was ever sent (`loadPosition` checks who holds it now). */
export async function receivedIds(client: PublicClient, owner: `0x${string}`): Promise<bigint[]> {
  const rpc = rpcUrl();
  const event = positionManagerAbi.find((x) => x.type === "event" && x.name === "Transfer")!;
  if (/^http:\/\/(localhost|127\.0\.0\.1)/.test(rpc)) {
    const logs = await client.getLogs({ address: CORE.positionManager, event, args: { to: owner }, fromBlock: BigInt(CORE.deployBlock) } as never);
    return unique((logs as unknown as { args: { id: bigint } }[]).map((l) => l.args.id));
  }
  // an index answers for the whole history at once, where the node has one
  if (rpc.includes("alchemy.com")) {
    try {
      const ids: bigint[] = [];
      let pageKey: string | undefined;
      do {
        const params = { fromBlock: "0x0", toAddress: owner, contractAddresses: [CORE.positionManager], category: ["erc721"], withMetadata: false, ...(pageKey ? { pageKey } : {}) };
        const r = (await client.request({ method: "alchemy_getAssetTransfers" as never, params: [params] as never })) as unknown as { transfers: { erc721TokenId?: string; tokenId?: string }[]; pageKey?: string };
        ids.push(...r.transfers.map((t) => BigInt(t.erc721TokenId ?? t.tokenId ?? 0)));
        pageKey = r.pageKey;
      } while (pageKey && ids.length < 5_000);
      return unique(ids.filter((x) => x > 0n));
    } catch {
      // fall through to the logs
    }
  }
  // Uniswap v4's first Sepolia block; on a one-second chain a full scan takes too long, so only since our own deploy
  const from = CHAIN_ID === 11155111 ? 7_258_000 : CORE.deployBlock;
  const logs = await getLogsSince(BigInt(from), { address: CORE.positionManager, event, args: { to: owner } });
  return unique((logs as { args: { id: bigint } }[]).map((l) => l.args.id));
}
const unique = (ids: bigint[]) => [...new Set(ids)].sort((a, b) => (b > a ? 1 : -1));

// ------------------------------------------------------------------ one position

type RawKey = { currency0: `0x${string}`; currency1: `0x${string}`; fee: number; tickSpacing: number; hooks: `0x${string}` };
const poolId = (k: RawKey) =>
  keccak256(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]));
let strangers = 0;
/** The app's pool for a key: one of ours, one a rule already uses, or one met for the first time. */
async function poolOf(client: PublicClient, key: RawKey): Promise<Pool | string> {
  const id = poolId(key);
  const index = Number(await client.readContract({ ...book, functionName: "poolIndexOf", args: [id] }));
  const known = index ? poolByIndex(index) : met.get(id);
  if (known) return known;
  if (!tokenByAddress(key.currency0) || !tokenByAddress(key.currency1)) return "One of its tokens has no Chainlink price on our list yet.";
  if (key.hooks !== ZERO && !index && !(await client.readContract({ ...book, functionName: "hookAllowed", args: [key.hooks] }))) return "Its pool uses a hook that rules do not support yet.";
  // a pool nobody used here yet joins the list when its first rule is set; until then it has a number of our own
  const pool = makePool("", { ...key, poolIndex: index || 1_000_000 + ++strangers })!;
  met.set(id, pool);
  rememberPool(pool);
  return pool;
}
const met = new Map<string, Pool>();

/** A pool's price, from Uniswap's storage (it need not be in our list yet). */
async function stateOf(client: PublicClient, pool: Pool): Promise<{ sp: number; tick: number }> {
  const slot = keccak256(encodePacked(["bytes32", "uint256"], [poolId(pool.key), 6n])); // PoolManager._pools is slot 6
  const word = BigInt(await client.readContract({ address: CORE.poolManager, abi: poolManagerAbi, functionName: "extsload", args: [slot] }));
  return { sp: sqrtFromX96(word & ((1n << 160n) - 1n)), tick: s24(word >> 160n) };
}

async function usd(client: PublicClient, parts: [Token, number][]): Promise<number | null> {
  const vs = await Promise.all(
    parts.map(([t, raw]) => client.readContract({ address: CORE.prices, abi: pricesAbi, functionName: "usd", args: [t.address, BigInt(Math.floor(raw))] })),
  );
  return vs.every(([ok]) => ok) ? vs.reduce((s, [, v]) => s + Number(v) / 1e8, 0) : null;
}

const isPosition = (x: Position | Other | null): x is Position => !!x && "pool" in x;

export async function loadPosition(client: PublicClient, id: bigint, mustBe?: `0x${string}`): Promise<Position | Other | null> {
  // only the contract's own "NOT_MINTED" means that it is gone: a node that did not answer says nothing about it
  const owner = await client.readContract({ ...posm, functionName: "ownerOf", args: [id] }).catch((e: Error) => {
    if (/NOT_MINTED/.test(e.message)) return null;
    throw e;
  });
  if (!owner || (mustBe && owner.toLowerCase() !== mustBe.toLowerCase())) return null;
  const [[key, info], liq, subscriber] = await Promise.all([
    client.readContract({ ...posm, functionName: "getPoolAndPositionInfo", args: [id] }),
    client.readContract({ ...posm, functionName: "getPositionLiquidity", args: [id] }),
    client.readContract({ ...posm, functionName: "subscriber", args: [id] }),
  ]);
  const older = PREVIOUS.includes(subscriber.toLowerCase());
  const at = older ? pilotAt(subscriber) : pilot;
  const [r, plan] = await (older ? olderRule(client, at, id) : ruleAt(client, at, id));
  const hasRule = r.owner !== ZERO;
  if (liq === 0n && !hasRule) return null; // emptied
  const pool = await poolOf(client, key);
  if (typeof pool === "string") return { id, why: pool };
  const [tickLower, tickUpper] = [s24(info >> 8n), s24(info >> 32n)];
  const home = await stateOf(client, pool);
  const base = { id, owner, pool, tickLower, tickUpper, tick: home.tick, subscriber, pilot: at.address };

  let [live, amounts, liveRange, liveId] = [pool, amountsFor(home.sp, tickLower, tickUpper, Number(liq)), [tickLower, tickUpper] as [number, number] | null, id];
  let rule: RuleInfo | null = null;
  if (hasRule) {
    const status: Status = !plan.away ? "home" : r.legs === 1 ? "waiting" : "parked";
    let liveTick = home.tick;
    if (status === "waiting") [amounts, liveRange] = [[Number(plan.held0), Number(plan.held1)], null];
    if (r.legs === 2) await poolOfIndex(client, Number(plan.away ? r.pool : plan.otherPool));
    if (status === "parked") {
      live = (await poolOfIndex(client, r.pool)) ?? pool;
      liveId = plan.parkId;
      const [[, pinfo], pliq, st] = await Promise.all([
        client.readContract({ ...posm, functionName: "getPoolAndPositionInfo", args: [plan.parkId] }),
        client.readContract({ ...posm, functionName: "getPositionLiquidity", args: [plan.parkId] }),
        stateOf(client, live),
      ]);
      liveRange = [s24(pinfo >> 8n), s24(pinfo >> 32n)];
      liveTick = st.tick;
      amounts = amountsFor(st.sp, liveRange[0], liveRange[1], Number(pliq));
    }
    rule = await ruleInfo(client, at, id, pool, live, [tickLower, tickUpper], r, plan, status, liveRange, liveTick);
  }
  const value = await usd(client, [[live.token0, amounts[0]], [live.token1, amounts[1]]]);
  const bps =
    liveRange && live.index < 1_000_000
      ? await client
          .readContract({ ...book, functionName: "feeBps", args: [CORE.positionManager, liveId, live.index, liveRange[0], liveRange[1]] })
          .then(Number)
          .catch(() => null)
      : null;
  return {
    ...base,
    amount0: amounts[0] / 10 ** live.token0.decimals,
    amount1: amounts[1] / 10 ** live.token1.decimals,
    usd: value,
    feesUsd: value !== null && bps !== null ? (value * bps) / 10_000 : null,
    rule,
  };
}

const ruleAt = (client: PublicClient, pilot: Pilot, id: bigint): Promise<[ChainRule, ChainLegs]> =>
  Promise.all([client.readContract({ ...pilot, functionName: "ruleOf", args: [id] }), client.readContract({ ...pilot, functionName: "planOf", args: [id] })]);

/** A rule on an earlier Autopilot, with its pools by their numbers here: each version numbers them in its own table. */
async function olderRule(client: PublicClient, pilot: Pilot, id: bigint): Promise<[ChainRule, ChainLegs]> {
  const [[r, plan], table] = await Promise.all([ruleAt(client, pilot, id), client.readContract({ ...pilot, functionName: "book" })]);
  const here = async (index: number): Promise<number> => {
    if (!index) return 0;
    const p = await poolOf(client, await client.readContract({ address: table, abi: ruleBookAbi, functionName: "poolKeyAt", args: [index] }));
    if (typeof p === "string") throw new Error(p);
    return p.index;
  };
  const word = async (w: bigint) => {
    const s = decodeSide(w);
    return encodeSide({ ...s, checkPool: await here(s.checkPool), checkPool2: await here(s.checkPool2) });
  };
  const [pool, lower, upper, otherPool, otherLower, otherUpper] = await Promise.all([here(r.pool), word(r.lower), word(r.upper), here(plan.otherPool), word(plan.otherLower), word(plan.otherUpper)]);
  return [{ ...r, pool, lower, upper }, { ...plan, otherPool, otherLower, otherUpper }];
}

async function poolOfIndex(client: PublicClient, index: number): Promise<Pool | null> {
  const known = poolByIndex(index);
  if (known) return known;
  const p = await poolOf(client, await client.readContract({ ...book, functionName: "poolKeyAt", args: [index] }));
  return typeof p === "string" ? null : p;
}

type ChainRule = { owner: string; pool: number; slippage: number; expiry: number; lower: bigint; upper: bigint; condition: string; maxCostCents: number; legs: number };
type ChainLegs = { held0: bigint; held1: bigint; parkId: bigint; otherLower: bigint; otherUpper: bigint; otherPool: number; away: boolean };

async function ruleInfo(client: PublicClient, pilot: Pilot, id: bigint, pool: Pool, live: Pool, range: [number, number], r: ChainRule, plan: ChainLegs, status: Status, liveRange: [number, number] | null, liveTick: number): Promise<RuleInfo> {
  // the editor's decoder reads a plan as two legs: the position itself, and waiting or a range in another pool
  const homeLeg = { poolIndex: pool.index, kind: LEG.RANGE, a: range[0], b: range[1] };
  let chainPlan: ChainPlan | undefined;
  if (r.legs) {
    let half = 0;
    if (r.legs === 2) {
      const [, info] = await client.readContract({ ...posm, functionName: "getPoolAndPositionInfo", args: [plan.parkId] });
      half = Math.round((s24(info >> 32n) - s24(info >> 8n)) / 2);
    }
    const other = r.legs === 1 ? { poolIndex: pool.index, kind: LEG.IDLE, a: 0, b: 0 } : { poolIndex: plan.away ? r.pool : plan.otherPool, kind: LEG.CENTERED, a: half, b: half };
    const [here, there] = plan.away ? [other, homeLeg] : [homeLeg, other];
    chainPlan = { here, there, thereLower: plan.otherLower, thereUpper: plan.otherUpper, held0: 0n, held1: 0n };
  }
  const { rules: decoded } = decodeStrategy(pool, r.pool, r.lower, r.upper, chainPlan, !plan.away);
  const rules = withCondition(markBackIn(pool, decoded, range), r.condition);
  const info = { rules, status, pool };
  const [lower, upper] = [decodeSide(r.lower), decodeSide(r.upper)];
  const lanes = liveLanes(info);
  const why = async (lane: LaneId) => (lanes[lane].trigger ? (SELECTOR[await client.readContract({ ...pilot, functionName: "whyNot", args: [id, liveSide(info, lane)] })] ?? null) : "SideOff");
  const whys = { down: await why("down"), up: await why("up") };

  /** Its condition is true; would the run go through? */
  const block = async (lane: LaneId): Promise<string | null> => {
    if (whys[lane] !== null) return null;
    return client
      .simulateContract({ ...pilot, functionName: "run", args: [id, liveSide(info, lane), pilot.address], account: r.owner as `0x${string}` })
      .then(() => null)
      // a step is "ready" only when its run would go through: any other answer says why not, or that it could not be checked
      .catch((e) => {
        const name = errorName(e);
        return name ? (HUMAN_ERRORS[name] ?? `The contract would refuse it now (${name}).`) : "It could not be checked just now; it will be again in a moment.";
      });
  };
  const memo = async (lane: LaneId): Promise<SideMemo | null> => {
    const up = liveSide(info, lane);
    const s = up ? upper : lower;
    if (!lanes[lane].trigger || !(s.checker === CHECK.TRAIL || (s.combine && s.checker2 === CHECK.TRAIL))) return null;
    const pokeable = await client.simulateContract({ ...pilot, functionName: "poke", args: [id, up] }).then(() => true, () => false);
    const watched = s.checker === CHECK.TRAIL ? s.checkPool : s.checkPool2;
    return { bestPrice: priceAtTick(watched ? (poolByIndex(watched) ?? live) : live, s.best), pokeable };
  };
  const [bd, bu, md, mu] = await Promise.all([block("down"), block("up"), memo("down"), memo("up")]);
  const ranAt = (lane: LaneId) => (liveSide(info, lane) ? upper : lower).lastRun;
  const gone = [whys.down, whys.up].find((w) => w === "OwnerChanged" || w === "NotApproved" || w === "Expired");
  return {
    rules,
    advanced: { maxCostUsd: r.maxCostCents / 100, slippagePct: r.slippage / 10, expiryDays: r.expiry ? daysLeft(r.expiry) : 0, expiresAt: r.expiry || undefined },
    expiry: r.expiry,
    status,
    livePool: live,
    liveRange,
    liveTick,
    parkId: plan.parkId,
    ready: { down: whys.down === null && !bd, up: whys.up === null && !bu },
    blocked: { down: bd, up: bu },
    lastRun: { down: ranAt("down"), up: ranAt("up") },
    memo: { down: md, up: mu },
    broken: gone ? HUMAN_ERRORS[gone] : null,
  };
}

/** The live leg's lanes: the position's own, or the ways back while the money is away. */
export const liveLanes = (p: { rules: Rules; status: Status }): { down: Lane; up: Lane } => (p.status === "home" ? p.rules : p.rules.plan!.back);

/** Contract side a live lane runs on (true = upper). */
export function liveSide(p: { rules: Rules; status: Status; pool: Pool }, lane: LaneId): boolean {
  if (p.status === "home") return slotsOf(p.pool, p.rules)[lane] === "upper";
  const { away } = legPools(p.pool, p.rules.plan);
  return slotsOf(away, p.rules.plan!.back, p.pool)[lane] === "upper";
}

// ------------------------------------------------------------------ the wallet

export type Held = { token: Token; amount: number; from: "poolManager" | "autopilot" };
export type Portfolio = { positions: Position[]; others: Other[]; held: Held[] };

export async function loadPortfolio(client: PublicClient, owner: `0x${string}`): Promise<Portfolio> {
  const ids = await receivedIds(client, owner);
  const all: (Position | Other | null)[] = [];
  for (let i = 0; i < ids.length; i += 10) all.push(...(await Promise.all(ids.slice(i, i + 10).map((id) => loadPosition(client, id, owner)))));
  const mine = all.filter(isPosition);
  const second = new Set(mine.flatMap((p) => (p.rule?.parkId ? [p.rule.parkId] : []))); // shown with the rule that uses it
  const positions = mine.filter((p) => !second.has(p.id));

  // plain tokens that are the owner's but not in the wallet: left in the PoolManager by a rule that ended while it
  // waited (a live rule's are part of its position), and payouts their address refused
  const inRules = new Map<string, number>();
  for (const p of positions)
    if (p.rule?.status === "waiting") for (const [t, a] of [[p.pool.token0, p.amount0], [p.pool.token1, p.amount1]] as const) inRules.set(t.address, (inRules.get(t.address) ?? 0) + a);
  const held: Held[] = [];
  await Promise.all(
    TOKENS.map(async (token) => {
      const [bal, owed] = await Promise.all([
        client.readContract({ address: CORE.poolManager, abi: poolManagerAbi, functionName: "balanceOf", args: [owner, BigInt(token.address)] }),
        client.readContract({ ...pilot, functionName: "owed", args: [owner, token.address] }),
      ]);
      const free = Number(bal) / 10 ** token.decimals - (inRules.get(token.address) ?? 0);
      if (free > 1e-9) held.push({ token, amount: free, from: "poolManager" });
      if (owed > 0n) held.push({ token, amount: Number(owed) / 10 ** token.decimals, from: "autopilot" });
    }),
  );
  return { positions, others: all.filter((x): x is Other => !!x && "why" in x), held };
}

export function usePortfolio(owner?: `0x${string}`) {
  const client = usePublicClient({ chainId: CHAIN_ID });
  return useQuery({ queryKey: ["portfolio", owner], enabled: !!owner && !!client, queryFn: () => loadPortfolio(client as PublicClient, owner!), refetchInterval: 60_000 });
}

/** Whether new plans and runs are stopped now, and exits with them (Prices.stop: for a mistake found in the contracts). */
export function useStopped() {
  const client = usePublicClient({ chainId: CHAIN_ID });
  const ask = (exit: boolean) => client!.readContract({ address: CORE.prices, abi: pricesAbi, functionName: "stopped", args: [exit] });
  return useQuery({ queryKey: ["stopped"], enabled: !!client, queryFn: () => Promise.all([ask(false), ask(true)]), refetchInterval: 60_000 }).data;
}

export function usePosition(id: bigint) {
  const client = usePublicClient({ chainId: CHAIN_ID });
  return useQuery({ queryKey: ["position", String(id)], enabled: !!client, queryFn: () => loadPosition(client as PublicClient, id), refetchInterval: 20_000 });
}
