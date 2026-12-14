// Copies of real mainnet positions on a testnet, each with a rule: the same price range at 1/50 of the size (the test pools
// are shallow), opened with the app's own code. They show rules acting on a live market, not what anyone would earn:
// nobody trades on a testnet, so there are almost no fees.
//   CHAIN=sepolia PRIVATE_KEY=0x... npx tsx scripts/study/twins.ts newest.json      -> writes lib/twins.json
import { readFileSync, writeFileSync } from "node:fs";
import { erc20Abi } from "viem";
import { positionManagerAbi } from "../../lib/abis-extra";
import { type Step, beforeOpen, openCalls, remix, runCostNow, suggestMaxCost } from "../../lib/autopilot";
import { CHAIN, CHAIN_ID } from "../../lib/chain";
import { testTokenAbi } from "../../lib/generated/abis";
import { poolState } from "../../lib/mix";
import { CORE, POOLS, priceAtTick } from "../../lib/pools";
import { DEFAULT_ADVANCED, TEMPLATES } from "../../lib/rules";
import { env } from "../bot/env";

const SCALE = 50;
const RULES = ["trailingStop", "stopLoss", "follow", "exitRange", "compoundFees"]; // in this order, whatever the position
type Real = { id: number; opened: number; usd: number; tl: number; tu: number; L: string };

async function main() {
  if (!CHAIN.testnet) throw new Error("testnets only");
  const real = JSON.parse(readFileSync(process.argv[2], "utf8")) as Real[];
  const { client, wallet, account } = env(process.env.PRIVATE_KEY);
  if (!wallet || !account) throw new Error("set PRIVATE_KEY");
  const pool = POOLS.find((p) => p.name === "WETH_USDC_500")!; // WETH is token0 here and token1 on mainnet: ticks change sign
  const owner = account.address;
  const deadline = async () => (await client.getBlock()).timestamp + 1200n;
  const send = async (s: Step) => {
    const req = { account, to: s.call.to, data: s.call.data, value: s.call.value };
    const gas = await client.estimateGas(req);
    const r = await client.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ ...req, chain: CHAIN, gas: (gas * 13n) / 10n }) });
    if (r.status !== "success") throw new Error(`reverted: ${s.label}`);
  };
  // RESUME=1: a run that stopped half way goes on with the ones that lib/twins.json does not have yet
  const twins: { real: number; usd: number; twin: number; rule: string }[] = process.env.RESUME ? JSON.parse(readFileSync("lib/twins.json", "utf8")).list : [];
  for (const [i, r] of real.entries()) {
    if (twins.some((t) => t.real === r.id)) continue;
    const range: [number, number] = [-r.tu, -r.tl];
    const { sp, tick } = await poolState(client, pool);
    if (!(range[0] < tick && tick < range[1])) {
      console.log(`#${r.id}: the test pool is outside its range now, skipped`);
      continue;
    }
    const L = Number(r.L) / SCALE;
    const s = sp; // already a plain square root of the price
    const at = (t: number) => 1.0001 ** (t / 2);
    const have0 = BigInt(Math.ceil(L * (1 / s - 1 / at(range[1])) * 1.002));
    const have1 = BigInt(Math.ceil(L * (s - at(range[0])) * 1.002));
    for (const [t, need] of [[pool.token0, have0], [pool.token1, have1]] as const) {
      const has = await client.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
      if (has < need) await client.waitForTransactionReceipt({ hash: await wallet.writeContract({ account, chain: CHAIN, address: t.address, abi: testTokenAbi, functionName: "mint", args: [owner, need * 2n] }) });
    }
    const template = RULES[i % RULES.length];
    const rules = TEMPLATES.find((t) => t.id === template)!.build(pool, priceAtTick(pool, tick), range)!;
    const mix = await remix(client, pool, range, have0, have1);
    const input = { pool, range, mix, rules, adv: { ...DEFAULT_ADVANCED, maxCostUsd: suggestMaxCost(await runCostNow(client, rules)) }, owner, chainId: CHAIN_ID };
    for (const step of await beforeOpen(client, input, await deadline())) await send(step);
    const id = await client.readContract({ address: CORE.positionManager, abi: positionManagerAbi, functionName: "nextTokenId" });
    for (const step of await openCalls(client, input, await deadline(), (t) => account.signTypedData!(t as never))) await send(step);
    twins.push({ real: r.id, usd: r.usd, twin: Number(id), rule: template });
    console.log(`mainnet #${r.id} ($${r.usd}) -> ${CHAIN.name} #${id}, ${template}`);
    writeFileSync("lib/twins.json", JSON.stringify({ chainId: CHAIN_ID, at: Math.floor(Date.now() / 1000), scale: SCALE, list: twins }));
  }
}
main().then(() => process.exit(0), (e) => (console.error(String(e.shortMessage ?? e.message).replace(/https?:\/\/\S+/g, "<rpc>")), process.exit(1)));
