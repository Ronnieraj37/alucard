// The whole product on a LOCAL fork (script/rehearse-fork.sh): the app's own code opens positions and attaches rules,
// the market moves (mock Chainlink feeds), and the bots bring the pools along and run what is due.
// Every template of the editor is attached to a real position too, so the contract and the editor cannot disagree.
// It refuses any RPC that is not on this machine.
import { createPublicClient, createWalletClient, erc20Abi, http, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { UNIVERSAL_ROUTER, poolManagerAbi, positionManagerAbi } from "../../lib/abis-extra";
import { type Step, attachCalls, beforeOpen, closeCall, endCall, openCalls, remix, runCostNow, suggestMaxCost, swapOpenCall, swapOpenNeeds } from "../../lib/autopilot";
import { CHAIN, CHAIN_ID } from "../../lib/chain";
import { autopilotAbi, mockAggregatorAbi, pricesAbi, testTokenAbi } from "../../lib/generated/abis";
import { planMix, poolState } from "../../lib/mix";
import { loadPosition } from "../../lib/positions";
import { maxUsable, minUsable, CORE, POOLS, PREVIOUS, type Pool, type Token, ZERO, priceAtTick, rangeAround, toRaw } from "../../lib/pools";
import { quotes, routeLabel, swapCall } from "../../lib/quote";
import { type Advanced, DEFAULT_ADVANCED, type Rules, TEMPLATES, allErrors, emptyLane, validate } from "../../lib/rules";
import { arbitrage } from "./arb";
import { type Env, env, reason } from "./env";
import { keep } from "./keeper";

const RPC = process.env.RPC_URL ?? "";
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC)) throw new Error("local fork only: set RPC_URL=http://127.0.0.1:8547");
const client = createPublicClient({ chain: CHAIN, transport: http(RPC), pollingInterval: 200 });
const rpc = (method: string, params: unknown[]) => client.request({ method: method as never, params: params as never });
const pilot = { address: CORE.autopilot, abi: autopilotAbi } as const;
const posm = { address: CORE.positionManager, abi: positionManagerAbi } as const;
const quiet = () => {};

let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
  if (!ok) failures++;
};

async function person() {
  const account = privateKeyToAccount(generatePrivateKey());
  await rpc("anvil_setBalance", [account.address, `0x${parseEther("100").toString(16)}`]);
  return { account, wallet: createWalletClient({ account, chain: CHAIN, transport: http(RPC) }) };
}
type Person = Awaited<ReturnType<typeof person>>;

async function send(p: Person, s: Step) {
  const req = { account: p.account, to: s.call.to, data: s.call.data, value: s.call.value };
  const gas = await client.estimateGas(req);
  const hash = await p.wallet.sendTransaction({ ...req, gas: (gas * 13n) / 10n });
  const r = await client.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`reverted: ${s.label}`);
  return r;
}
const balance = (who: `0x${string}`, t: Token) => (t.native ? client.getBalance({ address: who }) : client.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [who] }));
const human = (raw: bigint, t: Token) => Number(raw) / 10 ** t.decimals;
const give = (p: Person, t: Token, n: number) =>
  t.native ? Promise.resolve() : p.wallet.writeContract({ address: t.address, abi: testTokenAbi, functionName: "mint", args: [p.account.address, toRaw(n, t.decimals)] }).then((hash) => client.waitForTransactionReceipt({ hash }));
const deadline = async () => (await client.getBlock()).timestamp + 1200n;
const pool = (name: string) => POOLS.find((p) => p.name === name)!;

// ---- the market: every real feed is replaced by a mock at the same address
const setAnswer = parseAbi(["function setAnswer(int256)"]);
let deployer: Person;
async function mockFeed(token: Token) {
  const [aggregator, , decimals] = (await client.readContract({ address: CORE.prices, abi: pricesAbi, functionName: "feeds", args: [token.address] })) as unknown as [`0x${string}`, number, number];
  const round = await client.readContract({ address: aggregator, abi: mockAggregatorAbi, functionName: "latestRoundData" });
  const { bytecode } = await import("node:fs").then((fs) => ({ bytecode: JSON.parse(fs.readFileSync("../out/MockAggregator.sol/MockAggregator.json", "utf8")).bytecode.object as `0x${string}` }));
  const hash = await deployer.wallet.deployContract({ abi: mockAggregatorAbi, bytecode, args: [Number(decimals), round[1]] });
  const { contractAddress } = await client.waitForTransactionReceipt({ hash });
  await rpc("anvil_setCode", [aggregator, await client.getCode({ address: contractAddress! })]);
  for (const slot of [1, 2]) await rpc("anvil_setStorageAt", [aggregator, `0x${slot.toString(16).padStart(64, "0")}`, `0x${"0".repeat(64)}`]);
  const set = async (v: bigint) => {
    const h = await deployer.wallet.writeContract({ address: aggregator, abi: setAnswer, functionName: "setAnswer", args: [v] });
    await client.waitForTransactionReceipt({ hash: h });
  };
  await set(round[1]);
  return { start: round[1], set };
}

async function open(p: Person, pl: Pool, range: [number, number], have0: bigint, have1: bigint, rules?: Rules, adv: Advanced = DEFAULT_ADVANCED) {
  const mix = await planMix(client, pl, range, have0, have1);
  if (rules && !adv.maxCostUsd) adv = { ...adv, maxCostUsd: suggestMaxCost(await runCostNow(client, rules)) };
  const input = { pool: pl, range, mix, rules, adv, owner: p.account.address, chainId: CHAIN_ID };
  const b0 = await balance(p.account.address, pl.token0);
  const b1 = await balance(p.account.address, pl.token1);
  let n = 0;
  for (const s of await beforeOpen(client, input, await deadline())) (await send(p, s), n++);
  if (mix.swap) {
    // what is there now, not what was quoted
    const spent = async (t: Token, before: bigint, had: bigint) => had + (await balance(p.account.address, t)) - before;
    input.mix = await remix(client, pl, range, pl.token0.native ? mix.max0 : await spent(pl.token0, b0, have0), await spent(pl.token1, b1, have1));
  }
  const id = await client.readContract({ ...posm, functionName: "nextTokenId" });
  let gas = 0n;
  for (const s of await openCalls(client, input, await deadline(), (t) => p.account.signTypedData(t as never))) ((gas += (await send(p, s)).gasUsed), n++);
  return { id, mix, steps: n, gas };
}
const rule = (id: bigint) => client.readContract({ ...pilot, functionName: "ruleOf", args: [id] });
const liquidity = (id: bigint) => client.readContract({ ...posm, functionName: "getPositionLiquidity", args: [id] });
const wait = async (s: number) => {
  await rpc("evm_increaseTime", [s]);
  await rpc("evm_mine", []);
};

async function main() {
deployer = await person();
const bots: Env = env(generatePrivateKey(), RPC);
await rpc("anvil_setBalance", [bots.account!.address, `0x${parseEther("10000").toString(16)}`]);
const WETH_USDC = pool("WETH_USDC_500");
const STABLE = pool("USDC_USDT_100");
const ETH_USDC = pool("ETH_USDC_500");
const weth = WETH_USDC.base;
const usdc = WETH_USDC.quote;
const eth = await mockFeed(weth);
const market = async (pct: number) => {
  await eth.set((eth.start * BigInt(Math.round((100 + pct) * 100))) / 10_000n);
  await arbitrage(bots, 5, quiet, true);
};
await market(0);
const tickOf = async (p: Pool) => (await poolState(client, p)).tick;
const around = async (p: Pool, pct: number) => rangeAround(p, await tickOf(p), pct);
const T = async (id: string, p: Pool, range: [number, number]) => TEMPLATES.find((t) => t.id === id)!.build(p, priceAtTick(p, await tickOf(p)), range)!;

// plans on our earlier Autopilots move here, by the app's own button: the same plan, one transaction
for (const old of PREVIOUS as `0x${string}`[]) {
  console.log(`\nplans on the older version ${old.slice(0, 8)}…`);
  const before = { address: old, abi: autopilotAbi } as const;
  for (const id of await client.readContract({ ...before, functionName: "ids", args: [0n, 20n] })) {
    const p = await loadPosition(client, id);
    if (!p || !("pool" in p) || !p.rule) {
      check(false, `#${id} could not be read`);
      continue;
    }
    if (p.rule.status !== "home" || p.rule.broken) {
      console.log(`       #${id}: ${p.rule.broken ?? "its money is away"}`);
      continue;
    }
    await rpc("anvil_impersonateAccount", [p.owner]);
    await rpc("anvil_setBalance", [p.owner, `0x${parseEther("10").toString(16)}`]);
    const wallet = createWalletClient({ account: p.owner, chain: CHAIN, transport: http(RPC) });
    const input = { id, pool: p.pool, range: [p.tickLower, p.tickUpper] as [number, number], rules: p.rule.rules, adv: p.rule.advanced, owner: p.owner, chainId: CHAIN_ID, subscriber: p.subscriber, parkId: p.rule.parkId || undefined };
    try {
      const steps = await attachCalls(client, input, await deadline(), () => Promise.reject(new Error("nothing to sign")));
      for (const s of steps) await client.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: s.call.to, data: s.call.data, value: s.call.value }) });
      const now = await loadPosition(client, id);
      const same = !!now && "pool" in now && JSON.stringify(now.rule?.rules) === JSON.stringify(p.rule.rules);
      const gone = (await client.readContract({ ...before, functionName: "ruleOf", args: [id] })).owner === ZERO;
      check(same && gone && (await rule(id)).owner === p.owner, `#${id} moved with the same plan (${steps.length} transaction${steps.length > 1 ? "s" : ""})`);
      // off again, so that the counts below are only of what this script opens; and nothing of ours may touch it then
      const off = endCall(id, p.rule.parkId);
      await client.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: off.to, data: off.data }) });
      const approved = await client.readContract({ ...posm, functionName: "getApproved", args: [id] });
      check((await rule(id)).owner === ZERO && approved === ZERO, `#${id}: taken off, and the approval with it`);
    } catch (e) {
      check(false, `#${id}: ${reason(e)}`);
    }
  }
}

console.log("\nswaps");
{
  const list = await quotes(client, weth, usdc, toRaw(1, 18));
  check(list.length >= 2 && list[0].out >= list[1].out, `routes for 1 WETH: ${list.map((q) => `${routeLabel(q)} = ${human(q.out, usdc).toFixed(2)}`).join(" | ")}`);
  const two = list.find((q) => q.path.length === 2)!;
  const p = await person();
  await give(p, weth, 1);
  await send(p, { label: "approve", call: { to: weth.address, data: "0x095ea7b3" + CORE.swapRouter.slice(2).padStart(64, "0") + "f".repeat(64) as `0x${string}`, value: 0n } });
  await send(p, { label: "swap", call: swapCall(two, (two.out * 999n) / 1000n, p.account.address, await deadline()) });
  check((await balance(p.account.address, usdc)) === two.out, "a two-pool route pays exactly its quote");
}

console.log("\nopening with one token, and a stop-loss");
const alice = await person();
await give(alice, usdc, 50_000);
{
  for (const [pct, name] of [[5, "±5%"], ["full", "full range"], [1, "±1%"]] as const) {
    const range = rangeAround(WETH_USDC, await tickOf(WETH_USDC), pct);
    const m = await planMix(client, WETH_USDC, range, 0n, toRaw(10_000, 6));
    const [have0, have1] = [m.max0, m.max1];
    const used = (Number(m.use0) / Number(have0) + Number(m.use1) / Number(have1)) / 2;
    check(!!m.swap && used > (pct === 1 ? 0.9 : 0.97), `${name}, all USDC: swaps ${human(m.swap!.amountIn, m.swap!.tokenIn).toFixed(0)} USDC, then ${(used * 100).toFixed(1)}% of it goes in`);
  }
}
const range5 = await around(WETH_USDC, 5);
const zeroIs = (t: Token, p: Pool, n: number): [bigint, bigint] => (p.token0.address === t.address ? [toRaw(n, t.decimals), 0n] : [0n, toRaw(n, t.decimals)]);
const stop = await open(alice, WETH_USDC, range5, ...zeroIs(usdc, WETH_USDC, 5_000), await T("stopLoss", WETH_USDC, range5));
check((await client.readContract({ ...posm, functionName: "ownerOf", args: [stop.id] })) === alice.account.address, `position #${stop.id} is Alice's NFT (${stop.steps} transactions the first time, the last one ${stop.gas} gas)`);
check((await rule(stop.id)).owner === alice.account.address, "its rule is on");

console.log("\nswapping and opening in one transaction, as the app does");
for (const p of POOLS) {
  for (const side of ["base", "quote"] as const) {
    const who = await person();
    const price = priceAtTick(p, await tickOf(p));
    const t = p[side];
    const usd = human(toRaw(1, 18), weth) * priceAtTick(WETH_USDC, await tickOf(WETH_USDC)); // one WETH in dollars
    const unit = p.quote.symbol === "WETH" ? usd : 1; // dollars per quote token
    const amount = 300 / (side === "base" ? price * unit : unit);
    await give(who, t, amount * 1.01);
    const range = await around(p, 15);
    const [have0, have1] = zeroIs(t, p, amount);
    const o = { pool: p, range, mix: await planMix(client, p, range, have0, have1), adv: DEFAULT_ADVANCED, owner: who.account.address, chainId: CHAIN_ID, have0, have1 };
    const kept = () => Promise.all([p.token0, p.token1].flatMap((x) => [balance(UNIVERSAL_ROUTER, x), balance(CORE.positionManager, x)])).then(String);
    const before = await kept();
    try {
      for (const s of (await swapOpenNeeds(client, o.owner, p, have0, have1)).steps) await send(who, s);
      const id = await client.readContract({ ...posm, functionName: "nextTokenId" });
      await send(who, await swapOpenCall(client, o, await deadline(), (x) => who.account.signTypedData(x as never)));
      const again = await swapOpenNeeds(client, o.owner, p, have0, have1);
      const mine = (await client.readContract({ ...posm, functionName: "ownerOf", args: [id] })) === o.owner && (await liquidity(id)) === o.mix.liquidity;
      check(mine && before === (await kept()) && !again.steps.length && !again.details.length, `${p.label}, only ${t.symbol}: opened, nothing kept by the routers, nothing to allow next time`);
    } catch (e) {
      check(false, `${p.label}, only ${t.symbol}: ${reason(e)}`);
    }
  }
}

console.log("\nevery template, on one position that exists already");
const bob = await person();
await give(bob, usdc, 200_000);
await give(bob, weth, 50);
const plain = await open(bob, WETH_USDC, range5, ...zeroIs(usdc, WETH_USDC, 2_000));
check((await rule(plain.id)).owner === ZERO, "a position without a rule");
const subscriber = (id: bigint) => client.readContract({ ...posm, functionName: "subscriber", args: [id] });
for (const t of TEMPLATES) {
  const rules = t.build(WETH_USDC, priceAtTick(WETH_USDC, await tickOf(WETH_USDC)), range5);
  if (!rules) continue;
  const errors = allErrors(validate(WETH_USDC, rules, range5));
  try {
    const adv = { ...DEFAULT_ADVANCED, maxCostUsd: 1 };
    const steps = await attachCalls(client, { id: plain.id, pool: WETH_USDC, range: range5, rules, adv, owner: bob.account.address, chainId: CHAIN_ID, subscriber: await subscriber(plain.id) }, await deadline(), (x) => bob.account.signTypedData(x as never));
    for (const s of steps) await send(bob, s);
    check(errors.length === 0 && (await rule(plain.id)).owner === bob.account.address, `${t.name} (${steps.length} transaction${steps.length > 1 ? "s" : ""})`);
  } catch (e) {
    check(false, `${t.name}: ${reason(e)}`);
  }
}
await send(bob, { label: "end", call: endCall(plain.id) });
check((await rule(plain.id)).owner === ZERO && (await liquidity(plain.id)) > 0n, "taking the rule off leaves the position as it was");

console.log("\ntoo small");
{
  const p = await person();
  await give(p, usdc, 100);
  const r = await around(WETH_USDC, 5);
  const e = await open(p, WETH_USDC, r, ...zeroIs(usdc, WETH_USDC, 8), await T("stopLoss", WETH_USDC, r)).then(() => "opened", reason);
  check(e !== "opened" && (await balance(p.account.address, WETH_USDC.token0)) >= 0n, `an $8 position with a rule is refused (${e})`);
}

console.log("\na native ETH pool, approval by signature");
{
  // on Sepolia this pool holds about 2 ETH, all the testnet ETH we could spare: a sale of any size would rightly wait there
  const whale = await person();
  await rpc("anvil_setBalance", [whale.account.address, `0x${parseEther("1000").toString(16)}`]);
  await give(whale, usdc, 2_000_000);
  const full: [number, number] = [minUsable(ETH_USDC.key.tickSpacing), maxUsable(ETH_USDC.key.tickSpacing)];
  const price = priceAtTick(ETH_USDC, await tickOf(ETH_USDC));
  await open(whale, ETH_USDC, full, parseEther("600"), toRaw(Math.round(600 * price), 6));
}
const carol = await person();
await give(carol, usdc, 100_000);
const rE = await around(ETH_USDC, 5);
const inEth = await open(carol, ETH_USDC, rE, parseEther("2"), toRaw(1_000, 6), await T("stopLoss", ETH_USDC, rE));
check((await rule(inEth.id)).owner === carol.account.address, `ETH / USDC with a stop-loss, in ${inEth.steps} transactions (swap first: ${inEth.mix.swap ? routeLabel(inEth.mix.swap) : "none"})`);

console.log("\nthe price moves 2%: nothing is due");
await market(-2);
await wait(90);
{
  const r = await keep(bots, quiet);
  check(r.ran === 0 && r.due === 0, `${r.rules} rules watched, none run`);
}

console.log("\na rule that moves the money to a stablecoin pool, and back");
const dave = await person();
await give(dave, usdc, 100_000);
await market(0);
const rD = await around(WETH_USDC, 5);
const moves = await open(dave, WETH_USDC, rD, ...zeroIs(usdc, WETH_USDC, 4_000), await T("otherPool", WETH_USDC, rD));
const parkId = (await client.readContract({ ...pilot, functionName: "planOf", args: [moves.id] })).parkId;
check((await client.readContract({ ...posm, functionName: "ownerOf", args: [parkId] })) === dave.account.address, `both positions (#${moves.id}, #${parkId}) are Dave's NFTs`);

console.log("\nwaiting in plain tokens, and back");
const erin = await person();
await give(erin, usdc, 100_000);
const waits = await open(erin, WETH_USDC, rD, ...zeroIs(usdc, WETH_USDC, 3_000), {
  down: { trigger: { kind: "leave", bufferPct: 0 }, actions: [{ kind: "move", to: "quote" }], repeat: true },
  up: emptyLane(),
  plan: { where: "wait", back: { down: emptyLane(), up: { trigger: { kind: "price", backIn: true, bufferPct: 1 }, actions: [{ kind: "move" }], repeat: true } } },
});

console.log("\nsix more stop-losses on the same pool, then ETH falls 9%");
const others: bigint[] = [];
for (let i = 0; i < 6; i++) others.push((await open(bob, WETH_USDC, rD, ...zeroIs(usdc, WETH_USDC, 1_000 + i * 500), await T("stopLoss", WETH_USDC, rD))).id);
await wait(130); // a side waits a minute after it is set, kept in whole minutes
const before = { alice: await balance(alice.account.address, usdc), carol: await balance(carol.account.address, usdc) };
await market(-9);
{
  await rpc("anvil_setNextBlockBaseFeePerGas", [`0x${(1_000_000_000).toString(16)}`]); // 1 gwei, as on Ethereum on a normal day
  await rpc("evm_mine", []);
  const r = await keep(bots, (l) => console.log(`       ${l.replace(/0x[0-9a-f]{60,}/, "…")}`));
  const first = r.ran;
  // selling this much moves the pool: the last ones wait for arbitrage rather than sell under their limit
  check(r.waits.every((w) => w.includes("SlippageLimit")), `${first} of ${r.due} ran at once, ${r.waits.length} wait for a fair price`);
  for (let i = 0; i < 3 && r.ran < 10; i++) {
    await arbitrage(bots, 5, quiet, true);
    const n = await keep(bots, quiet);
    r.ran += n.ran;
    r.waits = n.waits;
    r.earnedUsd += n.earnedUsd;
    r.spentUsd += n.spentUsd;
  }
  console.log(`       the keeper earned $${r.earnedUsd.toFixed(2)} for $${r.spentUsd.toFixed(2)} of gas at 1 gwei`);
  check(r.ran === 10, `once arbitrage had brought the pool back, all ten had run${r.ran === 10 ? "" : `: ${r.ran} ran; ${r.waits.join("; ")}`}`);
  check(r.earnedUsd > r.spentUsd, "the keeper came out ahead");
  const got = human((await balance(alice.account.address, usdc)) - before.alice, usdc);
  check(got > 4_450 && got < 4_520, `Alice's $5,000 in ±5% came back as ${got.toFixed(2)} USDC after a 9% fall (4,514 before fees and slippage)`);
  check((await balance(carol.account.address, usdc)) > before.carol, "the ETH pool exited into USDC too");
  check((await liquidity(moves.id)) === 0n && (await liquidity(parkId)) > 1_000_000n, "Dave's money is in the stablecoin pool");
  const held = await client.readContract({ address: CORE.poolManager, abi: poolManagerAbi, functionName: "balanceOf", args: [erin.account.address, BigInt(usdc.address)] });
  check(held > toRaw(2_500, 6), `Erin holds ${human(held, usdc).toFixed(2)} USDC in the PoolManager, in their own name`);
  const again = await keep(bots, quiet);
  check(again.ran === 0, "nothing runs twice");
}

console.log("\nETH comes back: both moves return");
await wait(120);
await market(0);
{
  const r = await keep(bots, quiet);
  check(r.ran === 2, `two moves back${r.waits.length ? `: ${r.waits.join("; ")}` : ""}`);
  check((await liquidity(moves.id)) > 0n && (await liquidity(waits.id)) > 0n, "both are in their old range again");
}

console.log("\nsomeone pushes the pool; Chainlink has not moved");
{
  const p = await person();
  const r = await around(WETH_USDC, 5);
  const s = await open(bob, WETH_USDC, r, ...zeroIs(usdc, WETH_USDC, 2_000), await T("stopLoss", WETH_USDC, r));
  await wait(90);
  await give(p, weth, 5_000);
  await send(p, { label: "approve", call: { to: weth.address, data: ("0x095ea7b3" + CORE.swapRouter.slice(2).padStart(64, "0") + "f".repeat(64)) as `0x${string}`, value: 0n } });
  await send(p, { label: "push", call: swapCall({ path: [WETH_USDC], tokenIn: weth, tokenOut: usdc, amountIn: toRaw(300, 18), out: 0n }, 0n, p.account.address, await deadline()) });
  const tick = await tickOf(WETH_USDC);
  const k = await keep(bots, quiet);
  check((tick < r[0] || tick > r[1]) && k.ran === 0 && (await liquidity(s.id)) > 0n, "the pool is outside the range, and the stop-loss does not fire");
  await arbitrage(bots, 5, quiet, true);
}

console.log("\nclosing");
{
  const b = await balance(dave.account.address, usdc);
  await send(dave, { label: "close", call: closeCall([{ id: moves.id, pool: WETH_USDC }, { id: parkId, pool: STABLE }], dave.account.address, await deadline()) });
  check((await balance(dave.account.address, usdc)) > b && (await rule(moves.id)).owner === ZERO, "both positions closed in one transaction, the rule is gone");
  const tokens = [weth, usdc, STABLE.token0, STABLE.token1];
  for (const t of new Set(tokens)) {
    const [has, earned] = await Promise.all([balance(CORE.autopilot, t), client.readContract({ ...pilot, functionName: "earned", args: [t.address] })]);
    check(has === earned, `Autopilot holds no ${t.symbol} but its fees (${human(has, t).toPrecision(3)})`);
  }
}
console.log(failures ? `\n${failures} FAILED` : "\nall good");
process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error("stopped:", reason(e), (e as Error).stack?.split("\n").find((l) => l.includes("e2e-fork"))?.trim());
  process.exit(1);
});
