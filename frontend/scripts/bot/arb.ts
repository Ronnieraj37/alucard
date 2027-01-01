// Testnets only: trades each pool back to its Chainlink price, as arbitrageurs do on mainnet. Rules act only while a pool
// is near Chainlink, so without this nothing would ever run on a testnet.
//
// It trades test tokens only, and never sells ETH (sellEth is for rehearsals on a fork): anyone can mint test tokens, sell
// them into a pool for its ETH, and let us put ETH back. That took 7.4 testnet ETH from us on 26 and 27 December 2026.
import { encodeFunctionData, erc20Abi, maxUint256 } from "viem";
import { pricesAbi, ruleBookAbi, testTokenAbi } from "../../lib/generated/abis";
import { CORE as core, POOLS, type Pool, sqrtFromX96 } from "../../lib/pools";
import { swapCall } from "../../lib/quote";
import { type Env, reason, sleep } from "./env";

const approved = new Set<string>();

const skipped = new Set<string>(); // said once, not every round
const left = new Set<string>();

export async function arbitrage(e: Env, within = 5, log: (l: string) => void = console.log, sellEth = false): Promise<number> {
  if (!e.testnet) throw new Error("the arbitrage bot is for testnets: on mainnet others do this");
  const { client, wallet, account } = e;
  if (!wallet || !account) return 0;
  let trades = 0;

  const send = async (to: `0x${string}`, data: `0x${string}`, value = 0n) => {
    const gas = await client.estimateGas({ account, to, data, value });
    const hash = await wallet.sendTransaction({ account, chain: wallet.chain, to, data, value, gas: (gas * 13n) / 10n });
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`reverted: ${hash}`);
  };
  /** Pool and Chainlink ticks; null when the pool is empty or Chainlink has no fresh price. */
  const ticks = async (p: Pool) => {
    const [[x96, tick, liq], [ok, link]] = await Promise.all([
      client.readContract({ address: core.ruleBook, abi: ruleBookAbi, functionName: "poolState", args: [p.index] }),
      client.readContract({ address: core.prices, abi: pricesAbi, functionName: "pairTick", args: [p.key.currency0, p.key.currency1] }),
    ]);
    return ok && liq > 0n ? { sp: sqrtFromX96(x96), tick: Number(tick), link: Number(link), L: Number(liq) } : null;
  };

  for (const p of POOLS) {
    try {
      let t = await ticks(p);
      if (!t) {
        if (!skipped.has(p.name)) log(`${p.name}: no Chainlink price or no liquidity, skipped until there is`);
        skipped.add(p.name);
        continue;
      }
      skipped.delete(p.name);
      const from = t.tick;
      for (let i = 0; i < 6 && Math.abs(t.link - t.tick) > within; i++) {
        const target = Math.pow(1.0001, t.link / 2);
        const down = target < t.sp; // the pool is above Chainlink: sell token0
        const raw = down ? t.L * (1 / target - 1 / t.sp) : t.L * (target - t.sp);
        let amountIn = BigInt(Math.max(1, Math.ceil(raw / (1 - p.key.fee / 1e6)))); // gross of the pool's fee
        const [tokenIn, tokenOut] = down ? [p.token0, p.token1] : [p.token1, p.token0];
        if (tokenIn.native) {
          if (!sellEth) {
            if (!left.has(p.name)) log(`${p.name}: its price is off, but setting it right takes ETH: left as it is`);
            left.add(p.name);
            break;
          }
          const has = (await client.getBalance({ address: account.address })) / 2n; // the rest pays for gas
          if (amountIn > has) amountIn = has;
        } else {
          const a = tokenIn.address;
          const has = await client.readContract({ address: a, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
          if (has < amountIn) await send(a, encodeFunctionData({ abi: testTokenAbi, functionName: "mint", args: [account.address, amountIn * 10n] })); // anyone can mint these
          if (!approved.has(a)) {
            await send(a, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [core.swapRouter, maxUint256] }));
            approved.add(a);
          }
        }
        const { timestamp } = await client.getBlock();
        const c = swapCall({ path: [p], tokenIn, tokenOut, amountIn, out: 0n }, 0n, account.address, timestamp + 600n);
        await send(c.to, c.data, c.value);
        trades++;
        // an RPC behind a load balancer may still answer with the state before our swap: trading on it would overshoot
        let after = await ticks(p);
        for (let n = 0; n < 10 && after?.sp === t.sp; n++) {
          await sleep(1000);
          after = await ticks(p);
        }
        if (!after || after.sp === t.sp) break;
        t = after;
      }
      if (from !== t.tick) log(`${p.name}: tick ${from} -> ${t.tick} (Chainlink ${t.link})`);
    } catch (err) {
      log(`${p.name}: ${reason(err)}`);
    }
  }
  return trades;
}
