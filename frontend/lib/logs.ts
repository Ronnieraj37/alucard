import { createPublicClient, http } from "viem";
import { CHAIN, CHAIN_ID, logsRpc } from "./chain";
import { CORE } from "./pools";

// Event logs need a node that answers wide block ranges. Free Alchemy keys allow 10 blocks per eth_getLogs, so logs go
// to their own RPC (a public node), in the chunk size that node accepts (Sepolia: 50,000 blocks; Unichain Sepolia: 1,000,
// and it makes a block every second). What has been scanned is cached in the browser per chain and query, so a later
// visit only reads the blocks since then.
const { url: LOGS_RPC, chunk: CHUNK } = logsRpc();
// the public Unichain node rate-limits hard: fewer requests at once there
const PARALLEL = CHAIN_ID === 1301 ? 2 : 6;

// on Unichain, back off and retry when the public node rate-limits, rather than give up
export const logsClient = createPublicClient({
  chain: CHAIN,
  transport: http(LOGS_RPC, CHAIN_ID === 1301 ? { retryCount: 6, retryDelay: 600 } : { retryCount: 2 }),
});

type GetLogsArgs = Parameters<typeof logsClient.getLogs>[0];

// bigints survive JSON as {"$b": "123"}
const enc = (_: string, v: unknown) => (typeof v === "bigint" ? { $b: v.toString() } : v);
const dec = (_: string, v: unknown) => (v && typeof v === "object" && "$b" in (v as object) ? BigInt((v as { $b: string }).$b) : v);

function cacheKey(params: object) {
  return `alucard.logs.${CHAIN_ID}.${CORE.autopilot}.${JSON.stringify(params, enc)}`;
}
function readCache(key: string): { to: bigint; logs: unknown[] } | null {
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem(key) : null;
    return raw ? (JSON.parse(raw, dec) as { to: bigint; logs: unknown[] }) : null;
  } catch {
    return null;
  }
}
function writeCache(key: string, to: bigint, logs: unknown[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify({ to, logs }, enc));
  } catch {
    // full or blocked: the next visit scans again
  }
}

export type PastLog<T> = { args: T; tx: `0x${string}`; block: bigint };

/** Every matching log from `first` to the latest block, in chunks the node accepts, a few at a time. */
export async function getLogsSince<T extends Omit<NonNullable<GetLogsArgs>, "fromBlock" | "toBlock" | "blockHash">>(first: bigint, params: T) {
  const head = await logsClient.getBlockNumber();
  const p = params as { address?: unknown; event?: { name?: string }; args?: unknown };
  const key = cacheKey({ a: p.address, e: p.event?.name, args: p.args });
  const cached = readCache(key);
  const start = cached ? cached.to + 1n : first;
  const ranges: [bigint, bigint][] = [];
  for (let from = start; from <= head; from += CHUNK) ranges.push([from, from + CHUNK - 1n < head ? from + CHUNK - 1n : head]);
  const found: unknown[] = [];
  for (let i = 0; i < ranges.length; i += PARALLEL) {
    const part = await Promise.all(
      ranges.slice(i, i + PARALLEL).map(([fromBlock, toBlock]) => logsClient.getLogs({ ...(params as object), fromBlock, toBlock } as GetLogsArgs)),
    );
    found.push(...part.flat());
  }
  // keep only what the app reads back, so the cache stays small
  const slim = (found as { args: unknown; transactionHash: `0x${string}`; blockNumber: bigint }[]).map((l): PastLog<unknown> => ({ args: l.args, tx: l.transactionHash, block: l.blockNumber }));
  const logs = [...(cached?.logs ?? []), ...slim];
  writeCache(key, head, logs);
  return logs;
}
