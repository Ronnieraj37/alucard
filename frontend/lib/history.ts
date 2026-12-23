"use client";

// What happened to a position that is gone: the run that closed it, or its owner closing it, and what they received.
// Read from the contracts' events and the transaction itself.
import { useQuery } from "@tanstack/react-query";
import { type PublicClient, decodeAbiParameters, erc20Abi, parseAbiItem, parseEventLogs } from "viem";
import { usePublicClient } from "wagmi";
import { CHAIN_ID } from "./chain";
import { CONFIG } from "./autopilot";
import { positionManagerAbi } from "./abis-extra";
import { type PastLog, getLogsSince } from "./logs";
import { CORE, type Pool, TOKENS, type Token, ZERO, poolByIndex } from "./pools";
import { LANES, contractSide, decodeStrategy, describeLane, laneTitle } from "./rules";
import { ACT, decodeSide } from "./side";

const RAN = parseAbiItem("event Ran(uint256 indexed id, address indexed owner, bool upper, uint8 actions, address payTo, uint256 value, uint256 fee, uint256 cost, uint256 live)");
const RULE_SET = parseAbiItem("event RuleSet(uint256 indexed id, address indexed owner, uint24 indexed pool, bytes config)");
const FOLLOWED = parseAbiItem("event Followed(uint256 indexed id, uint256 indexed newId, address indexed owner)");
const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 indexed id)");

type Ran = { id: bigint; owner: `0x${string}`; upper: boolean; actions: number; payTo: `0x${string}`; value: bigint; fee: bigint; cost: bigint };
const closes = (r: Ran) => (r.actions & ACT.REMOVE) !== 0 && (r.actions & (ACT.ADD | ACT.MOVE)) === 0;
const usd = (x: bigint) => Number(x) / 1e8;
const since = BigInt(CORE.deployBlock);
const past = <T,>(params: object) => getLogsSince(since, params as never) as Promise<PastLog<T>[]>;

export type Past = {
  how: "strategy" | "owner" | "moved" | "unknown";
  owner?: `0x${string}`;
  tx?: `0x${string}`;
  at?: number; // seconds
  got: [Token, number][];
  gotEth: boolean; // some of it was ETH, which a transaction does not list
  usd?: { received: number; fee: number; gas: number };
  pool?: Pool;
  title?: string; // "If WETH falls"
  rule?: string; // what the owner had set
  newId?: bigint; // the position it continues as
};

/** Null: there never was a position with this number. */
export async function loadPast(client: PublicClient, id: bigint): Promise<Past | null> {
  const next = await client.readContract({ address: CORE.positionManager, abi: positionManagerAbi, functionName: "nextTokenId" });
  if (id <= 0n || id >= next) return null;
  const [ran, sets, followed, burned] = await Promise.all([
    past<Ran>({ address: CORE.autopilot, event: RAN, args: { id } }),
    past<{ pool: number; config: `0x${string}` }>({ address: CORE.autopilot, event: RULE_SET, args: { id } }),
    past<{ newId: bigint }>({ address: CORE.autopilot, event: FOLLOWED, args: { id } }),
    past<{ from: `0x${string}` }>({ address: CORE.positionManager, event: TRANSFER, args: { to: ZERO, id } }),
  ]);
  const none = { got: [], gotEth: false };
  const pool = sets.length ? poolByIndex(Number(sets.at(-1)!.args.pool)) : undefined;
  if (followed.length) return { how: "moved", newId: followed.at(-1)!.args.newId, tx: followed.at(-1)!.tx, pool, ...none };

  const run = ran.filter((r) => closes(r.args)).at(-1);
  const burn = burned.at(-1);
  // the owner may also have closed what an earlier, partial run left
  const byRun = !!run && (!burn || burn.tx === run.tx);
  const log = byRun ? run : burn;
  if (!log) return { how: "unknown", ...none };
  const owner = byRun ? run!.args.owner : burn!.args.from;
  const [receipt, block] = await Promise.all([client.getTransactionReceipt({ hash: log.tx }), client.getBlock({ blockNumber: log.block })]);
  const got = new Map<Token, number>();
  // two positions closed together give one sum: then no amounts, rather than wrong ones
  const alone =
    parseEventLogs({ abi: [RAN], logs: receipt.logs }).filter((r) => r.args.owner.toLowerCase() === owner.toLowerCase()).length < 2 &&
    parseEventLogs({ abi: [TRANSFER], logs: receipt.logs }).filter((t) => t.args.to === ZERO && t.args.from.toLowerCase() === owner.toLowerCase()).length < 2;
  if (alone)
    for (const t of parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs, strict: true })) {
      const token = TOKENS.find((x) => !x.native && x.address.toLowerCase() === t.address.toLowerCase());
      if (token && t.args.to.toLowerCase() === owner.toLowerCase()) got.set(token, (got.get(token) ?? 0) + Number(t.args.value) / 10 ** token.decimals);
    }
  const base = { owner, tx: log.tx, at: Number(block.timestamp), got: [...got], gotEth: !!pool?.token0.native, pool };
  if (!byRun) return { how: "owner", ...base };

  const { value, fee, cost, upper } = run!.args;
  const money = { received: usd(value - fee - cost), fee: usd(fee), gas: usd(cost) };
  const config = sets.at(-1)?.args.config;
  // ETH is token0: a run that sold everything into token1 sent none of it
  return { how: "strategy", ...base, gotEth: base.gotEth && !soldAllTo1(config, upper), usd: money, ...wordsOf(pool, config, upper) };
}

function soldAllTo1(config: `0x${string}` | undefined, upper: boolean): boolean {
  if (!config) return false;
  try {
    const [c] = decodeAbiParameters(CONFIG, config);
    const s = decodeSide(upper ? c.upper : c.lower);
    return !!(s.actions & ACT.SWAP) && s.swapToToken1;
  } catch {
    return false;
  }
}

/** The side that ran, in the words the owner saw when they set it. */
function wordsOf(pool: Pool | undefined, config: `0x${string}` | undefined, upper: boolean): { title?: string; rule?: string } {
  if (!pool || !config) return {};
  try {
    const [c] = decodeAbiParameters(CONFIG, config);
    if (c.legs) return {}; // a rule that moves: which leg it ran on is not in the event
    const { rules } = decodeStrategy(pool, pool.index, c.lower, c.upper);
    const lane = LANES.find((l) => contractSide(pool, l) === (upper ? "upper" : "lower"))!;
    return { title: laneTitle(pool, lane, rules[lane]), rule: describeLane(pool, lane, rules[lane], rules.plan) ?? undefined };
  } catch {
    return {};
  }
}

export function usePast(id: bigint, enabled: boolean) {
  const client = usePublicClient({ chainId: CHAIN_ID });
  return useQuery({ queryKey: ["past", String(id)], enabled: enabled && !!client, staleTime: 60_000, refetchInterval: (q) => (q.state.data ? false : 12_000), queryFn: () => loadPast(client as PublicClient, id) });
}

export type Finished = { id: bigint; received: number; at: number };
/** Positions an owner's strategies closed, newest first. */
export function useFinished(owner?: `0x${string}`) {
  const client = usePublicClient({ chainId: CHAIN_ID });
  return useQuery({
    queryKey: ["finished", owner],
    enabled: !!owner && !!client,
    refetchInterval: 60_000,
    queryFn: async (): Promise<Finished[]> => {
      const ran = (await past<Ran>({ address: CORE.autopilot, event: RAN, args: { owner } })).filter((r) => closes(r.args));
      const last = [...new Map(ran.map((r) => [r.args.id, r])).values()].sort((a, b) => Number(b.block - a.block)).slice(0, 10);
      return Promise.all(last.map(async (r) => ({ id: r.args.id, received: usd(r.args.value - r.args.fee - r.args.cost), at: Number((await (client as PublicClient).getBlock({ blockNumber: r.block })).timestamp) })));
    },
  });
}
