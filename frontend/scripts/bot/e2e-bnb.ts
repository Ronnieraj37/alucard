// Loans, hidden exits and hidden orders on a LOCAL fork of BNB Chain's testnet (script/rehearse-bnb.sh): the app's own
// code and the bot, against our contracts, Uniswap's, Permit2 and Zama's. Encryption is real: Zama's service makes every
// input. Decryption cannot be (its key holders do not know our fork), so the answers are worked out here from the levels we
// chose, and the one contract that checks their signatures is replaced on the fork.
// It refuses any RPC that is not on this machine.
import { type Hex, createPublicClient, createWalletClient, erc20Abi, http, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { positionManagerAbi } from "../../lib/abis-extra";
import { type Step, attachCalls, beforeOpen, openCalls, remix, suggestMaxCost, runCostNow } from "../../lib/autopilot";
import { CHAIN, CHAIN_ID } from "../../lib/chain";
import { type Plan, USUAL, allow, cancelOrder, closeDesk, closeExtra, closeMins, deskMaxCost, healthLevel, makeDesk, nextDesk, openDesk, outcomes, placeOrder, sealDesk, sealPlan, sendStable, split } from "../../lib/desk";
import { autopilotAbi, faucetAbi, loanDeskAbi, mockAggregatorAbi, pricesAbi, privateLensAbi } from "../../lib/generated/abis";
import { planMix, poolState } from "../../lib/mix";
import { CORE, type Pool, type Token, ZERO, priceAtTick, rangeAround, toRaw } from "../../lib/pools";
import { LOAN_POOL, PRIVATE, deskOf, levelAt, orderOf, planLevels, type RawOrder } from "../../lib/private";
import { DEFAULT_ADVANCED, type Rules, slotsOf } from "../../lib/rules";
import { type Answer, seal } from "../../lib/zama";
import { arbitrage } from "./arb";
import { type Env, env, reason } from "./env";
import { keep } from "./keeper";
import { PrivateKeeper } from "./private";

const RPC = process.env.RPC_URL ?? "";
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC)) throw new Error("local fork only: set RPC_URL=http://127.0.0.1:8549");
if (CHAIN_ID !== 97 || !PRIVATE || !LOAN_POOL) throw new Error("CHAIN=bnb, and deploy first (script/rehearse-bnb.sh)");
const client = createPublicClient({ chain: CHAIN, transport: http(RPC), pollingInterval: 200 });
const rpc = (method: string, params: unknown[]) => client.request({ method: method as never, params: params as never });
const pool: Pool = LOAN_POOL;
const [bnb, usdt] = [pool.token0, pool.token1];

let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
  if (!ok) failures++;
};
const near = (a: number, b: number, pct: number) => Math.abs(a / b - 1) * 100 <= pct;

async function person() {
  const account = privateKeyToAccount(generatePrivateKey());
  await rpc("anvil_setBalance", [account.address, `0x${parseEther("100").toString(16)}`]);
  return { account, wallet: createWalletClient({ account, chain: CHAIN, transport: http(RPC) }) };
}
type Person = Awaited<ReturnType<typeof person>>;
async function send(p: Person, s: Step) {
  const req = { account: p.account, ...s.call };
  const gas = await client.estimateGas(req);
  const r = await client.waitForTransactionReceipt({ hash: await p.wallet.sendTransaction({ ...req, gas: (gas * 13n) / 10n }) });
  if (r.status !== "success") throw new Error(`reverted: ${s.label}`);
  return r;
}
const drip = (p: Person) => p.wallet.writeContract({ address: CORE.faucet, abi: faucetAbi, functionName: "drip" }).then((hash) => client.waitForTransactionReceipt({ hash }));
const held = async (who: Hex, t: Token) => Number(t.native ? await client.getBalance({ address: who }) : await client.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [who] })) / 1e18;
const deadline = async () => (await client.getBlock()).timestamp + 1200n;
const tickNow = async () => (await poolState(client, pool)).tick;
const priceNow = async () => priceAtTick(pool, await tickNow());

// ---- the market: Chainlink's feed for BNB is replaced by a mock at the same address
let deployer: Person;
async function mockFeed(token: Token) {
  const [aggregator, , decimals] = (await client.readContract({ address: CORE.prices, abi: pricesAbi, functionName: "feeds", args: [token.address] })) as unknown as [Hex, number, number];
  const round = await client.readContract({ address: aggregator, abi: mockAggregatorAbi, functionName: "latestRoundData" });
  const { bytecode } = await import("node:fs").then((fs) => ({ bytecode: JSON.parse(fs.readFileSync("../out/MockAggregator.sol/MockAggregator.json", "utf8")).bytecode.object as Hex }));
  const { contractAddress } = await client.waitForTransactionReceipt({ hash: await deployer.wallet.deployContract({ abi: mockAggregatorAbi, bytecode, args: [Number(decimals), round[1]] }) });
  await rpc("anvil_setCode", [aggregator, await client.getCode({ address: contractAddress! })]);
  for (const slot of [1, 2]) await rpc("anvil_setStorageAt", [aggregator, `0x${slot.toString(16).padStart(64, "0")}`, `0x${"0".repeat(64)}`]);
  const set = async (v: bigint) => void (await client.waitForTransactionReceipt({ hash: await deployer.wallet.writeContract({ address: aggregator, abi: parseAbi(["function setAnswer(int256)"]), functionName: "setAnswer", args: [v] }) }));
  await set(round[1]);
  return { start: round[1], set };
}

// ---- Zama's key holders, on the fork
const secrets: { level: bigint; rising: boolean; who: string }[] = [];
const answers = new Map<Hex, boolean>();
/** Every question the contracts asked, answered from the levels above. */
async function answerer(handle: Hex): Promise<Answer> {
  const yes = answers.get(handle);
  if (yes === undefined) throw new Error("not ready");
  return { yes, proof: "0x00" };
}
async function fakeKeyHolders() {
  const { bytecode } = await import("node:fs").then((fs) => ({ bytecode: JSON.parse(fs.readFileSync("../out/AnyAnswer.sol/AnyAnswer.json", "utf8")).bytecode.object as Hex }));
  const { contractAddress } = await client.waitForTransactionReceipt({ hash: await deployer.wallet.deployContract({ abi: [], bytecode }) });
  await rpc("anvil_setCode", ["0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB", await client.getCode({ address: contractAddress! })]); // KMSVerifier, test/mocks/AnyAnswer.sol
}

async function main() {
  const clean = await rpc("evm_snapshot", []); // the fork is left as it was found
  deployer = await person();
  const bots: Env = env(generatePrivateKey(), RPC);
  await rpc("anvil_setBalance", [bots.account!.address, `0x${parseEther("10000").toString(16)}`]);
  await fakeKeyHolders();
  const feed = await mockFeed(bnb);
  // the other feeds may be a day old on a testnet: time moves on here
  const stable = await mockFeed(usdt);
  const market = async (pct: number) => {
    await rpc("evm_increaseTime", [120]);
    await rpc("evm_mine", []);
    await stable.set(stable.start);
    await feed.set((feed.start * BigInt(Math.round((100 + pct) * 100))) / 10_000n);
    await arbitrage(bots, 5, () => {});
  };
  const said: string[] = [];
  const keeper = new PrivateKeeper(bots, (l) => said.push(l), { answer: answerer });
  /** One round of the whole bot, with the answers there by the time the next one starts. */
  const round = async () => {
    const before = await client.getBlockNumber();
    const p = await keeper.round(false, 0);
    // answer what was just asked, from the secrets
    const logs = (await client.getBlockNumber()) > before ? await client.getLogs({ fromBlock: before + 1n }) : [];
    for (const log of logs) {
      const secret = secrets.find((s) => s.who === `${log.address.toLowerCase()}:${log.topics.slice(1).join(":")}`);
      if (!secret) continue;
      const words = log.data.slice(2).match(/.{64}/g) ?? [];
      if (words.length !== 2) continue;
      const at = BigInt(`0x${words[0]}`);
      answers.set(`0x${words[1]}`, secret.rising ? secret.level <= at : secret.level >= at);
    }
    await new Promise((r) => setTimeout(r, 50));
    const k = await keep(bots, (l) => said.push(l), false, await keeper.owners());
    for (const w of [...p.waits, ...k.waits]) said.push(`  waits: ${w}`);
    return { ...p, ran: k.ran };
  };
  const rounds = async (n: number) => {
    const all = [];
    for (let i = 0; i < n; i++) {
      all.push(await round());
      // a failed answer is asked for again after a while: here, at once
      await keeper.retryNow();
      await new Promise((r) => setTimeout(r, 100));
    }
    return all;
  };
  const topic = (x: bigint | Hex) => (typeof x === "bigint" ? `0x${x.toString(16).padStart(64, "0")}` : `0x${x.slice(2).toLowerCase().padStart(64, "0")}`);

  await market(0);
  const price = await priceNow();
  console.log(`\nBNB at $${price.toFixed(2)}, everything deployed`);

  // ------------------------------------------------------------------ loans
  console.log("\na loan with a hidden level, as the app opens it");
  const alice = await person();
  await drip(alice);
  const plan: Plan = { ...USUAL, deposit: 10_000, health: 1.3, protectAt: 1.18 };
  const at = await nextDesk(client, alice.account.address);
  await send(alice, makeDesk(at.number));
  for (const s of await allow(client, alice.account.address, usdt, at.address, toRaw(plan.deposit, 18))) await send(alice, s);
  let t = Date.now();
  const sealed = await seal(client as never, alice.wallet, PRIVATE!.health, [healthLevel(plan.protectAt)]);
  console.log(`       encrypted by Zama's service in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  await send(alice, sealDesk(at.address, sealed));
  secrets.push({ level: healthLevel(plan.protectAt), rising: false, who: `${PRIVATE!.health.toLowerCase()}:${topic(at.address)}` });
  const cost = await deskMaxCost(client as never);
  const opened = await send(alice, await openDesk(client as never, at.address, plan, cost, await deadline()));
  const read = async (a: Hex) => deskOf(await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "desk", args: [a, PRIVATE!.health] }));
  let d = await read(at.address);
  const s = split(plan, price);
  check(d.id > 0n && d.hidden && near(d.debtUsd, s.borrowedUsd, 1), `borrowed $${d.debtUsd.toFixed(0)}, health ${d.health!.toFixed(3)} (chose ${plan.health}), gas ${opened.gasUsed}`);
  check(near(d.health!, plan.health, 2.5) && near(d.venusHealth!, d.health!, 0.5), "the health is what was chosen, and the lender's own number agrees");
  check(d.idleStable < 0.01 && d.idleBorrowed < 1e-4 && near(await held(alice.account.address, usdt), 90_000, 0.001), "nothing lies around, and only the deposit left the wallet");

  await market(3);
  let [r1, r2] = await rounds(2);
  d = await read(at.address);
  const mine = said.filter((l) => l.includes(at.address.slice(0, 8)) && l.includes("is it at its hidden level?: done")).length;
  check(mine === 1 && r1.asked >= 1 && r2.answered >= 1 && d.noAt > 0 && d.liquidity > 0n, `BNB +3%: asked once, the answer is no, nothing runs (health ${d.health!.toFixed(3)}; no at ${d.noAt.toFixed(3)})`);
  await rounds(1);
  check((await round()).asked === 0, "the same price is not asked about again");

  await market(12);
  const debt0 = (await read(at.address)).debt;
  const low = (await read(at.address)).health!;
  const got = await rounds(3);
  d = await read(at.address);
  check(got.some((x) => x.protected === 1) && d.liquidity === 0n && d.health! > 2, `BNB +12%: health ${low.toFixed(3)} is past the hidden level; the position now backs the loan: ${d.health!.toFixed(2)}`);
  check(d.debt <= debt0 && d.idleStable < 0.01, "the same debt, and no money lies around");

  console.log("\nclosing it");
  const had = [await held(alice.account.address, usdt), await held(alice.account.address, bnb)];
  const extra = await closeExtra(client as never, d);
  const p2 = await priceNow();
  await send(alice, closeDesk(at.address, alice.account.address, toRaw(extra, 18), await closeMins(client as never, d)));
  d = await read(at.address);
  const back = (await held(alice.account.address, usdt)) - had[0] + ((await held(alice.account.address, bnb)) - had[1]) * p2;
  const says = outcomes(plan, price, [(p2 / price - 1) * 100])[0].withLoan;
  check(d.debt === 0 && d.collateral < 0.01, `closed: $${back.toFixed(0)} of the $10,000 came back; the app's table said $${says.toFixed(0)}`);
  check(near(back, says, 1), "within 1% of what the app showed before opening");

  console.log("\na loan with a public level, and BNB falls");
  await market(0);
  const bob = await person();
  await drip(bob);
  const open = async (who: Person, pl: Plan) => {
    const n = await nextDesk(client, who.account.address);
    await send(who, makeDesk(n.number));
    for (const x of await allow(client, who.account.address, usdt, n.address, toRaw(pl.deposit, 18))) await send(who, x);
    await send(who, await openDesk(client as never, n.address, pl, cost, await deadline()));
    return n.address;
  };
  const bobs = await open(bob, { ...USUAL, deposit: 5_000, health: 1.5, hidden: false, protectAt: 1.2 });
  await market(-13);
  await rounds(1);
  d = await read(bobs);
  check(d.debt === 0 && d.idleBorrowed > 0, `BNB -13%: the position paid the whole loan back; ${d.idleBorrowed.toFixed(3)} BNB is left for its owner`);

  console.log("\nbackup money from any wallet, and nobody but the owner takes any out");
  await market(0);
  const carol = await person();
  await drip(carol);
  const carols = await open(carol, { ...USUAL, deposit: 5_000, health: 1.5, hidden: false, protectAt: 1.2 });
  const h0 = (await read(carols)).health!;
  await send(bob, sendStable(carols, 500));
  const [settled] = await rounds(1);
  const h1 = (await read(carols)).health!;
  check(settled.settled === 1 && h1 > h0 * 1.1, `500 USDT from a stranger: health ${h0.toFixed(2)} -> ${h1.toFixed(2)}`);
  const steal = await client.simulateContract({ address: carols, abi: loanDeskAbi, functionName: "withdrawCollateral", args: [1n, bob.account.address], account: bob.account }).then(() => "went through", reason);
  check(steal === "NotOwner", `a stranger taking it out again: ${steal}`);

  // ------------------------------------------------------------------ hidden orders
  console.log("\nhidden orders");
  const dave = await person();
  await drip(dave);
  const place = async (sell: Token, limit: boolean, at_: number, amount: number, tip: number) => {
    const zeroForOne = sell.address === pool.token0.address;
    const rising = limit === zeroForOne;
    const level = levelAt(pool, at_, rising);
    for (const x of await allow(client, dave.account.address, sell, PRIVATE!.orders, toRaw(amount, 18))) await send(dave, x);
    const enc = await seal(client as never, dave.wallet, PRIVATE!.orders, [level]);
    await send(dave, placeOrder({ pool, sell, limit, amount: toRaw(amount, 18), tip: toRaw(tip, 18), slippagePct: 1, expiry: 0 }, enc));
    const all = await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "ordersOf", args: [PRIVATE!.orders, dave.account.address] });
    const id = all[all.length - 1].id;
    secrets.push({ level, rising, who: `${PRIVATE!.orders.toLowerCase()}:${topic(id)}` });
    return id;
  };
  const p0 = await priceNow();
  const sellAt = p0 * 1.05;
  void [await place(bnb, true, sellAt, 2, 0.001), await place(usdt, true, p0 * 0.95, 1_000, 0), await place(bnb, false, p0 * 0.93, 1, 0.001)];
  const orders = async () => (await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "ordersOf", args: [PRIVATE!.orders, dave.account.address] })).map((o) => orderOf(o as RawOrder)!);
  check((await orders()).map((o) => `${o.limit ? "limit" : "stop"} ${o.sell.symbol}`).join() === "limit BNB,limit USDT,stop BNB", "sell 2 BNB on a rise, buy with 1,000 USDT on a fall, stop 1 BNB");
  await rounds(2);
  check((await orders()).every((o) => o.status === "open"), "at today's price nothing fills");
  const u0 = await held(dave.account.address, usdt);
  await market(6);
  await rounds(3);
  const gotU = (await held(dave.account.address, usdt)) - u0;
  check((await orders())[0].status === "filled" && gotU / 1.999 >= sellAt * 0.999, `BNB +6%: sold at $${(gotU / 1.999).toFixed(2)} each (asked for $${sellAt.toFixed(2)}; the pool keeps 0.05%)`);
  const b0 = await held(dave.account.address, bnb);
  await market(-8);
  await rounds(4);
  const gotB = (await held(dave.account.address, bnb)) - b0;
  const left = await orders();
  check(left[1].status === "filled" && gotB >= (1_000 / (p0 * 0.95)) * 0.999, `BNB -8%: bought ${gotB.toFixed(3)} BNB at $${(1_000 / gotB).toFixed(2)} (asked for $${(p0 * 0.95).toFixed(2)})`);
  check(left[2].status === "filled", "and the stop sold");
  await market(0);
  const last = await place(usdt, true, p0 * 0.5, 100, 0);
  const u1 = await held(dave.account.address, usdt);
  await send(dave, cancelOrder(last, dave.account.address));
  check(near((await held(dave.account.address, usdt)) - u1, 100, 0.0001), "an order taken back returns everything");

  // ------------------------------------------------------------------ a hidden exit on an ordinary position
  console.log("\na hidden exit on an ordinary position (and the app's two-step deposit)");
  const erin = await person();
  await drip(erin);
  const range = rangeAround(pool, await tickNow(), 15);
  const mix = await planMix(client as never, pool, range, 0n, toRaw(2_000, 18));
  const input = { pool, range, mix, adv: DEFAULT_ADVANCED, owner: erin.account.address, chainId: CHAIN_ID };
  const e0 = [await client.getBalance({ address: erin.account.address }), await client.readContract({ address: usdt.address, abi: erc20Abi, functionName: "balanceOf", args: [erin.account.address] })];
  for (const x of await beforeOpen(client as never, input, await deadline())) await send(erin, x);
  const uNow = await client.readContract({ address: usdt.address, abi: erc20Abi, functionName: "balanceOf", args: [erin.account.address] });
  input.mix = await remix(client as never, pool, range, mix.max0, toRaw(2_000, 18) + uNow - e0[1]);
  const id = await client.readContract({ address: CORE.positionManager, abi: positionManagerAbi, functionName: "nextTokenId" });
  for (const x of await openCalls(client as never, input, await deadline(), (y) => erin.account.signTypedData(y as never))) await send(erin, x);
  const exit = (): Rules["down"] => ({ trigger: { kind: "card", contract: PRIVATE!.plans }, actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }], repeat: false });
  const rules: Rules = { down: exit(), up: { trigger: null, actions: [], repeat: false } };
  const now = await priceNow();
  const [lower, upper] = planLevels(pool, now * 0.94, null);
  const enc = await seal(client as never, erin.wallet, PRIVATE!.plans, [lower, upper]);
  await send(erin, sealPlan(id, enc));
  const adv = { ...DEFAULT_ADVANCED, maxCostUsd: suggestMaxCost(await runCostNow(client as never, rules)) };
  for (const x of await attachCalls(client as never, { id, pool, range, rules, adv, owner: erin.account.address, chainId: CHAIN_ID, subscriber: ZERO }, await deadline(), (y) => erin.account.signTypedData(y as never))) await send(erin, x);
  secrets.push({ level: lower, rising: false, who: `${PRIVATE!.plans.toLowerCase()}:${topic(id)}:${topic(0n)}` });
  check(slotsOf(pool, rules).down === "lower" && (await client.readContract({ address: CORE.autopilot, abi: autopilotAbi, functionName: "ruleOf", args: [id] })).condition.toLowerCase() === PRIVATE!.plans.toLowerCase(), `position #${id}: leave at a hidden price`);
  await market(-4);
  await rounds(3);
  const liq = () => client.readContract({ address: CORE.positionManager, abi: positionManagerAbi, functionName: "getPositionLiquidity", args: [id] });
  check((await liq()) > 0n, "BNB -4%: it stays");
  const e1 = await held(erin.account.address, usdt);
  await market(-7);
  const rs = await rounds(4);
  check((await liq()) === 0n && rs.some((x) => x.ran === 1), `BNB -7%: out into ${((await held(erin.account.address, usdt)) - e1).toFixed(0)} USDT`);

  if (failures) {
    console.log("\nwhat the bot said:\n" + said.slice(-25).join("\n"));
    console.log(`\n${failures} failed`);
  } else console.log("\nall of it works");
  await rpc("evm_revert", [clean]);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error("\nstopped:", reason(e), "\n", (e as Error).stack?.split("\n").slice(0, 6).join("\n"));
  process.exit(1);
});
