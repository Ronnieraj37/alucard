// A real Uniswap position on Ethereum mainnet, looked up by its number (read-only, from a public node): its pair, its
// range and its size, so that a plan can be replayed on it.
import { createPublicClient, encodeAbiParameters, http, keccak256, parseAbi } from "viem";
import { mainnet } from "viem/chains";
import { POOLS, type Pool } from "./pools";
import type { ReplayRange } from "./replay";

const V3 = { nft: "0xC36442b4a4522E871399CD717aBDD847Ab11FE88", factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984" } as const;
const V4 = { nft: "0xbD216513d74C8cf14cf4747E6AaA6420FF64ee9e", view: "0x7fFE42C4a5DEeA5b0feC41C94C136Cf115597227" } as const;
const TOKENS: Record<string, [symbol: string, decimals: number]> = {
  "0x0000000000000000000000000000000000000000": ["WETH", 18], // v4 pools hold plain ETH
  "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": ["WETH", 18],
  "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": ["USDC", 6],
  "0xdac17f958d2ee523a2206206994597c13d831ec7": ["USDT", 6],
  "0x6b175474e89094c44da98b954eedeac495271d0f": ["DAI", 18],
  "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599": ["WBTC", 8],
  "0x514910771af9ca656af840dff83e8d264ecf986c": ["LINK", 18],
};
const abi = parseAbi([
  "function positions(uint256) view returns (uint96, address, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256, uint256, uint128, uint128)",
  "function getPool(address, address, uint24) view returns (address)",
  "function slot0() view returns (uint160, int24, uint16, uint16, uint16, uint8, bool)",
  "function getPoolAndPositionInfo(uint256) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks), uint256)",
  "function getPositionLiquidity(uint256) view returns (uint128)",
  "function getSlot0(bytes32) view returns (uint160, int24, uint24, uint24)",
]);

export type RealPosition = { pool: Pool; range: ReplayRange; usd?: number; closed: boolean };

const i24 = (x: bigint) => Number(BigInt.asIntN(24, x));

export async function lookUp(version: 3 | 4, id: bigint): Promise<RealPosition> {
  const client = createPublicClient({ chain: mainnet, transport: http("https://ethereum-rpc.publicnode.com") });
  const read = <T>(address: `0x${string}`, functionName: string, args: unknown[] = []) => client.readContract({ address, abi, functionName, args } as never) as Promise<T>;
  const missing = (e?: Error) => {
    if (e && !/revert/i.test(e.message)) throw e; // the node did not answer: not the position's fault
    throw new Error(`There is no Uniswap v${version} position #${id} on Ethereum.`);
  };
  let [t0, t1, tl, tu, L, tick, fee] = ["", "", 0, 0, 0n, 0, 0];
  if (version === 3) {
    const p = await read<readonly [bigint, string, string, string, number, number, number, bigint]>(V3.nft, "positions", [id]).catch(missing);
    [t0, t1, fee, tl, tu, L] = [p[2], p[3], p[4], p[5], p[6], p[7]];
    const at = await read<`0x${string}`>(V3.factory, "getPool", [t0, t1, fee]);
    tick = (await read<readonly [bigint, number]>(at, "slot0"))[1];
  } else {
    const [[key, info], liquidity] = await Promise.all([
      read<readonly [{ currency0: `0x${string}`; currency1: `0x${string}`; fee: number; tickSpacing: number; hooks: `0x${string}` }, bigint]>(V4.nft, "getPoolAndPositionInfo", [id]).catch(missing),
      read<bigint>(V4.nft, "getPositionLiquidity", [id]),
    ]);
    if (!key.tickSpacing) missing();
    // PositionInfo: 200 bits of pool id, the upper tick, the lower tick, 8 bits of flags
    [t0, t1, fee, tl, tu, L] = [key.currency0, key.currency1, key.fee, i24(info >> 8n), i24(info >> 32n), liquidity];
    const poolId = keccak256(
      encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }], [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]),
    );
    tick = (await read<readonly [bigint, number]>(V4.view, "getSlot0", [poolId]))[1];
  }
  const [a, b] = [TOKENS[t0.toLowerCase()], TOKENS[t1.toLowerCase()]];
  const pool =
    a && b && POOLS.filter((p) => [a[0], b[0]].every((s) => [p.base.symbol, p.quote.symbol].includes(s))).sort((x, y) => Math.abs(x.key.fee - fee) - Math.abs(y.key.fee - fee))[0];
  if (!pool) throw new Error(`That position is in a pair we cannot replay yet. We have ${[...new Set(POOLS.map((p) => `${p.base.symbol}/${p.quote.symbol}`.replace("WETH", "ETH")))].join(", ")}.`);

  // how far its edges are from today's price, the way people read the price (1 base = x quote)
  const up = pool.base.symbol === a[0]; // the base is token0: its price rises with the tick
  const pct = (edge: number) => (1.0001 ** (up ? edge - tick : tick - edge) - 1) * 100;
  const full = tl < -880_000 && tu > 880_000;
  const range: ReplayRange = full ? { full: true } : { loPct: +Math.min(pct(tl), pct(tu)).toFixed(3), hiPct: +Math.max(pct(tl), pct(tu)).toFixed(3) };

  // its worth, when one side is a dollar token
  const sqrt = (t: number) => 1.0001 ** (t / 2);
  const s = Math.min(Math.max(sqrt(tick), sqrt(tl)), sqrt(tu));
  const [h0, h1] = [(Number(L) * (1 / s - 1 / sqrt(tu))) / 10 ** a[1], (Number(L) * (s - sqrt(tl))) / 10 ** b[1]];
  const price1per0 = 1.0001 ** tick * 10 ** (a[1] - b[1]);
  const dollar = (x: string) => ["USDC", "USDT", "DAI"].includes(x);
  const usd = dollar(b[0]) ? h0 * price1per0 + h1 : dollar(a[0]) ? h0 + h1 / price1per0 : undefined;
  return { pool, range, usd: usd && Math.round(usd), closed: L === 0n };
}
