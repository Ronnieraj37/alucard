// Smoke test of the deployed shared exits on a REAL testnet, with test tokens: two wallets' worth of checks in one
// account. Joins, swaps across the exit at the wallet's own gas estimate (no headroom unless HEADROOM=1), claims.
//   CHAIN=sepolia PRIVATE_KEY=0x... npx tsx scripts/smoke.ts
import { createPublicClient, createWalletClient, http, maxUint256, parseEventLogs, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CHAIN, rpcUrl } from "../lib/chain";
import { withHeadroom } from "../lib/gas";
import { routerAbi, rulesAbi, sharedPositionsAbi, testTokenAbi } from "../lib/generated/abis";
import { CORE, POOLS, amountsFor, liquidityFor, priceAtTick, rangeAround, sqrtFromX96 } from "../lib/pools";
import { levelsFor } from "../lib/shared";

const RPC = process.env.RPC_URL ?? rpcUrl();
const KEY = process.env.PRIVATE_KEY!;
const account = privateKeyToAccount((KEY.startsWith("0x") ? KEY : `0x${KEY}`) as Hex);
const client = createPublicClient({ chain: CHAIN, transport: http(RPC) });
const wallet = createWalletClient({ account, chain: CHAIN, transport: http(RPC) });
const pool = POOLS.find((p) => p.name === "WBTC_USDC_3000")!;
const sc = { address: CORE.sharedPositions, abi: sharedPositionsAbi } as const;

async function send(label: string, req: object, gasLimit?: bigint) {
  const est = await client.estimateContractGas({ ...req, account } as never);
  const gas = gasLimit ?? (process.env.HEADROOM || label !== "swap" ? withHeadroom(est) : est);
  let hash: Hex | undefined;
  for (let i = 0; !hash; i++) // a delegated (EIP-7702) account may only have one transaction in flight
    try {
      hash = await wallet.writeContract({ ...req, gas } as never);
    } catch (e) {
      if (i > 20 || !/in-flight/.test((e as { details?: string }).details ?? "")) throw e;
      await new Promise((r) => setTimeout(r, 5000));
    }
  const rc = await client.waitForTransactionReceipt({ hash });
  const refund = parseEventLogs({ abi: sharedPositionsAbi, logs: rc.logs, eventName: "GasRefunded" }).map((e) => `${e.args.amount} of ${e.args.currency} to ${e.args.payer}`);
  if (refund.length) console.log(`  refunds at base fee ${(await client.getBlock({ blockNumber: rc.blockNumber }).catch(() => null))?.baseFeePerGas ?? "?"}: ${refund.join(", ")}`);
  console.log(`${label}: ${rc.status}, estimate ${est}, limit ${gas}, used ${rc.gasUsed} ${hash}`);
  return rc;
}
const tickNow = async () => Number((await client.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "poolState", args: [pool.index] }))[1]);
const price = async () => priceAtTick(pool, await tickNow());

async function main() {
  for (const t of [pool.token0, pool.token1])
    for (const spender of [CORE.sharedPositions, CORE.swapRouter])
      if ((await client.readContract({ address: t.address, abi: testTokenAbi, functionName: "allowance", args: [account.address, spender] })) < maxUint256 / 4n)
        await send("approve", { address: t.address, abi: testTokenAbi, functionName: "approve", args: [spender, maxUint256] });
  const N = Number(process.env.N ?? 1); // SWEEP=1 N=0: sweep over the groups that are already there
  const [sqrtX96, t] = await client.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "poolState", args: [pool.index] });
  const px = priceAtTick(pool, Number(t));
  const ids: bigint[] = (process.env.IDS ?? "").split(",").filter(Boolean).map(BigInt); // groups joined earlier
  for (let i = 0; i < N; i++) {
    // ranges of different widths: separate groups; the exit is the next level(s) below
    const [tl, tu] = rangeAround(pool, Number(t), 4 + i);
    const [lowerLevel, upperLevel] = levelsFor(pool, px * 0.996, null);
    const sp = sqrtFromX96(sqrtX96);
    const L = liquidityFor(sp, tl, tu, 0.05 * 10 ** pool.base.decimals, pool.baseIs0);
    const [a0, a1] = amountsFor(sp, tl, tu, L);
    const rc = await send("join", { ...sc, functionName: "join", args: [{ key: pool.key, tickLower: tl, tickUpper: tu, lowerLevel, upperLevel, liquidity: BigInt(Math.floor(L * 0.999)), amount0Max: BigInt(Math.ceil(a0 * 1.05)) + 1n, amount1Max: BigInt(Math.ceil(a1 * 1.05)) + 1n }] });
    ids.push(parseEventLogs({ abi: sharedPositionsAbi, logs: rc.logs, eventName: "Joined" })[0].args.bucketId);
  }
  console.log("groups", ids.join(), "price", await price());
  const sell = pool.baseIs0;
  const dl = () => BigInt(Math.floor(Date.now() / 1000) + 3600);
  const swap = (amount: bigint, zeroForOne: boolean) => ({ address: CORE.swapRouter, abi: routerAbi, functionName: "swapExactTokensForTokens", args: [amount, 0n, zeroForOne, pool.key, "0x", account.address, dl()] });
  const amount = BigInt(process.env.AMOUNT ?? 2 * 10 ** pool.base.decimals);
  if (process.env.SWEEP) {
    // what happens at every gas limit, simulated on the chain's own gas rules: the swap must fail or run them all
    let last = "";
    for (let gas = 150_000n; gas <= 2_500_000n; gas += 10_000n) {
      const { results } = await client.simulateCalls({ account, calls: [{ to: CORE.swapRouter, abi: routerAbi, functionName: "swapExactTokensForTokens", args: swap(amount, sell).args, gas }], ...(process.env.HOOK_CODE ? { stateOverrides: [{ address: CORE.ruleHook, code: process.env.HOOK_CODE }] } : {}) } as never);
      const r = results[0] as { status: string; gasUsed: bigint; logs?: { address: string }[] };
      const runs = (r.logs ?? []).filter((l) => l.address.toLowerCase() === CORE.sharedPositions.toLowerCase()).length;
      const line = `${r.status}, shared events ${runs}`;
      if (line !== last) console.log(`  gas limit ${gas}: ${line}, used ${r.gasUsed}`);
      last = line;
    }
    return;
  }
  let n = 0n;
  for (; n < 8n && !(await client.readContract({ ...sc, functionName: "bucketInfo", args: [ids[0]] })).ran; n++) {
    await send("swap", swap(amount, sell));
    console.log("  price", await price(), "ran", (await Promise.all(ids.map((id) => client.readContract({ ...sc, functionName: "bucketInfo", args: [id] })))).map((b) => b.ran).join());
  }
  for (const id of ids) {
    const b = await client.readContract({ ...sc, functionName: "bucketInfo", args: [id] });
    await send(b.ran ? "claim" : "leave", { ...sc, functionName: b.ran ? "claim" : "leave", args: [id, account.address] });
  }
}
main().catch((e) => { console.error(e.details ?? "", e.shortMessage ? e.shortMessage.split("URL:")[0] : e); process.exit(1); });
