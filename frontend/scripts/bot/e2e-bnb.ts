// Loans, hidden plans and hidden orders on a LOCAL fork of BNB Chain's testnet (script/rehearse-bnb.sh): the app's own
// code and the bot, against our contracts, Uniswap's, Permit2 and Zama's. Encryption is real: Zama's service makes every
// input. Decryption cannot be (its key holders do not know our fork), so the answers are worked out here from the levels we
// chose, and the one contract that checks their signatures is replaced on the fork. Who may read an answer is asked of Zama's
// own access list on the fork, so an answer that should be private is one here too.
// It refuses any RPC that is not on this machine. PARTS=loans,orders,plans runs only some of it.
import { type Hex, createPublicClient, createWalletClient, erc20Abi, http, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { positionManagerAbi } from "../../lib/abis-extra";
import { type Step, attachCalls, beforeOpen, openCalls, remix, suggestMaxCost, runCostNow } from "../../lib/autopilot";
import { CHAIN, CHAIN_ID } from "../../lib/chain";
import { type Plan, USUAL, allow, cancelOrder, chooseKeeper, letRead, stopReading, closeDesk, closeExtra, closeMins, deskMaxCost, healthLevel, makeDesk, nextDesk, openDesk, outcomes, placeOrder, sealDesk, sealPlan, sendStable, split } from "../../lib/desk";
import { autopilotAbi, faucetAbi, hiddenOrdersAbi, loanDeskAbi, mockAggregatorAbi, pricesAbi, privateLensAbi } from "../../lib/generated/abis";
import { planMix, poolState } from "../../lib/mix";
import { CORE, type Pool, type Token, ZERO, priceAtTick, rangeAround, toRaw } from "../../lib/pools";
import { METERS, hide, isShell, unhide } from "../../lib/hidden";
import { loadPosition } from "../../lib/positions";
import { ACL, LOAN_POOL, type OrderStep, PRIVATE, deskOf, orderHandles, orderLevels, orderOf, planHandles, readPlan, type RawOrder } from "../../lib/private";
import { DEFAULT_ADVANCED, type Rules, describeLane } from "../../lib/rules";
import { type Answer, seal } from "../../lib/zama";
import { checks, titleOf } from "../../lib/proof";
import { arbitrage } from "./arb";
import { type Env, env, reason } from "./env";
import { keep } from "./keeper";
import { liveProof } from "./live-proof";
import { PrivateKeeper } from "./private";

const RPC = process.env.RPC_URL ?? "";
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC)) throw new Error("local fork only: set RPC_URL=http://127.0.0.1:8549");
if (CHAIN_ID !== 97 || !PRIVATE || !LOAN_POOL) throw new Error("CHAIN=bnb, and deploy first (script/rehearse-bnb.sh)");
const client = createPublicClient({ chain: CHAIN, transport: http(RPC), pollingInterval: 200 });
const rpc = (method: string, params: unknown[]) => client.request({ method: method as never, params: params as never });
const pool: Pool = LOAN_POOL;
const [bnb, usdt] = [pool.token0, pool.token1];

const PARTS = (process.env.PARTS ?? "loans,orders,plans,proof").split(",");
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
const secrets = new Map<string, (at: bigint, block: bigint) => bigint | Promise<bigint>>(); // "contract:topics" of a question -> its answer
const answers = new Map<Hex, bigint>();
const aclAbi = parseAbi(["function isAllowedForDecryption(bytes32) view returns (bool)", "function persistAllowed(bytes32, address) view returns (bool)", "function getUserDecryptionDelegationExpirationDate(address, address, address) view returns (uint64)"]);
let peeked = 0;
/** What the key holders would sign for everybody: only an answer that was made public. */
async function answerer(handle: Hex): Promise<Answer> {
  const value = answers.get(handle);
  if (value === undefined) throw new Error("not ready");
  if (!(await client.readContract({ address: ACL, abi: aclAbi, functionName: "isAllowedForDecryption", args: [handle] }))) throw new Error("not public");
  return { value, proof: "0x00" };
}
/** What they would tell one wallet alone. */
const peeker = (who: Hex) => async (_: Hex, handle: Hex) => {
  const value = answers.get(handle);
  if (value === undefined) throw new Error("not ready");
  if (!(await client.readContract({ address: ACL, abi: aclAbi, functionName: "persistAllowed", args: [handle, who] }))) throw new Error("not allowed");
  peeked++;
  return value;
};
const met = (levels: number[], at: bigint) => {
  const m = Array.from({ length: METERS }, (_, i) => Number((at >> BigInt(32 * i)) & 0xffffffffn));
  return [0, METERS].some((g) => m.every((x, i) => x >= levels[g + i])) ? 1n : 0n;
};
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
  const keeper = new PrivateKeeper(bots, (l) => said.push(l), { answer: answerer, peek: peeker(bots.account!.address) });
  /** One round of the whole bot, with the answers there by the time the next one starts. */
  const round = async () => {
    const before = await client.getBlockNumber();
    const p = await keeper.round(false, 0);
    // answer what was just asked, from the secrets
    const logs = (await client.getBlockNumber()) > before ? await client.getLogs({ fromBlock: before + 1n }) : [];
    for (const log of logs) {
      const secret = secrets.get(`${log.address.toLowerCase()}:${log.topics.slice(1).join(":")}`);
      if (!secret) continue;
      const words = log.data.slice(2).match(/.{64}/g) ?? [];
      if (words.length !== 2) continue;
      answers.set(`0x${words[1]}`, await secret(BigInt(`0x${words[0]}`), log.blockNumber!));
    }
    await new Promise((r) => setTimeout(r, 50));
    const k = await keep(bots, (l) => said.push(l), false, await keeper.owners());
    for (const w of [...p.waits, ...k.waits]) said.push(`  waits: ${w}`);
    return { ...p, ran: p.ran + k.ran };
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

  if (PARTS.includes("loans")) {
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
  secrets.set(`${PRIVATE!.health.toLowerCase()}:${topic(at.address)}`, (h) => (h <= healthLevel(plan.protectAt) ? 1n : 0n));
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

  }
  if (PARTS.includes("orders")) {
  // ------------------------------------------------------------------ hidden orders
  console.log("\nhidden orders");
  const dave = await person();
  await drip(dave);
  const place = async (who: Person, sell: Token, steps: OrderStep[], amount: number, tip: number) => {
    const levels = orderLevels(pool, steps);
    for (const x of await allow(client, who.account.address, sell, PRIVATE!.orders, toRaw(amount, 18))) await send(who, x);
    const enc = await seal(client as never, who.wallet, PRIVATE!.orders, levels, "euint32");
    await send(who, placeOrder({ pool, sell, amount: toRaw(amount, 18), tip: toRaw(tip, 18), slippagePct: 1, expiry: 0 }, enc));
    const all = await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "ordersOf", args: [PRIVATE!.orders, who.account.address] });
    const id = all[all.length - 1].id;
    const FALL = 1n << 31n;
    for (const rise of [true, false])
      secrets.set(`${PRIVATE!.orders.toLowerCase()}:${topic(id)}:${topic(rise ? 1n : 0n)}`, async (at, blockNumber) => {
        // the same as HiddenOrders._count, in plain numbers, with what had traded when it was asked
        const at_ = { address: PRIVATE!.orders, abi: hiddenOrdersAbi, blockNumber } as const;
        const [all, side] = await Promise.all([client.readContract({ ...at_, functionName: "orders", args: [id] }), client.readContract({ ...at_, functionName: "known", args: [id, rise] })]);
        const sum = levels.slice(0, 4).reduce((t, l, i) => t + ((rise ? l <= at : l >= at + FALL) ? levels[4 + i] : 0n), 0n);
        const [more, left] = [sum - BigInt(side[0]), levels[8] - BigInt(all[8])];
        const due = more < left ? more : left;
        return due > 0n ? due : 0n;
      });
    return id;
  };
  const all = (price: number, up: boolean): OrderStep[] => [{ price, share: 1, up }];
  const p0 = await priceNow();
  const sellAt = p0 * 1.05;
  void [await place(dave, bnb, all(sellAt, true), 2, 0.001), await place(dave, usdt, all(p0 * 0.95, false), 1_000, 0), await place(dave, bnb, all(p0 * 0.93, false), 1, 0.001)];
  const orders = async (who = dave) => (await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "ordersOf", args: [PRIVATE!.orders, who.account.address] })).map((o) => orderOf(o as RawOrder)!);
  check((await orders()).map((o) => o.sell.symbol).join() === "BNB,USDT,BNB", "sell 2 BNB on a rise, buy with 1,000 USDT on a fall, stop 1 BNB");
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
  const last = await place(dave, usdt, all(p0 * 0.5, false), 100, 0);
  const u1 = await held(dave.account.address, usdt);
  await send(dave, cancelOrder(last, dave.account.address));
  check(near((await held(dave.account.address, usdt)) - u1, 100, 0.0001), "an order taken back returns everything");

  console.log("\nseveral hidden steps, seen by one keeper only");
  const fay = await person();
  await drip(fay);
  await send(fay, chooseKeeper(bots.account!.address));
  const steps: OrderStep[] = [{ price: p0 * 1.03, share: 0.3, up: true }, { price: p0 * 1.08, share: 0.2, up: true }];
  const ladder = await place(fay, bnb, steps, 4, 0.004);
  const peeks = peeked;
  await rounds(3);
  let o = (await orders(fay))[0];
  check(peeked > peeks && [o.raw.rise, o.raw.fall].every((k) => k.noneAt === 0 && k.dueAt === 0), "nothing due: the keeper knows, the chain does not say");
  const f0 = await held(fay.account.address, usdt);
  await market(4);
  await rounds(5);
  o = (await orders(fay))[0];
  const f1 = await held(fay.account.address, usdt);
  check(Math.abs(o.filled - 0.3) < 1e-6 && (f1 - f0) / (4 * 0.3 * 0.999) >= p0 * 1.03 * 0.999, `BNB +4%: 30% sold at $${((f1 - f0) / (4 * 0.3 * 0.999)).toFixed(2)} (asked for $${(p0 * 1.03).toFixed(2)})`);
  await market(9);
  await rounds(5);
  o = (await orders(fay))[0];
  check(Math.abs(o.filled - 0.5) < 1e-6 && o.status === "open", "BNB +9%: 20% more; that the rest is never meant to trade is not public");
  const f2 = await held(fay.account.address, bnb);
  await send(fay, cancelOrder(ladder, fay.account.address));
  check(near((await held(fay.account.address, bnb)) - f2, 2, 0.01), "the other half comes back");
  check((await orderHandles(client as never, ladder)).length === 9, "nine encrypted numbers are all the contract has of it");


  console.log("\na stop-loss and a take-profit in one order");
  await market(0);
  const hal = await person();
  await drip(hal);
  const both: OrderStep[] = [{ price: p0 * 0.95, share: 1, up: false }, { price: p0 * 1.04, share: 0.5, up: true }, { price: p0 * 1.1, share: 0.5, up: true }];
  const bracket = await place(hal, bnb, both, 2, 0.002);
  await rounds(2);
  o = (await orders(hal))[0];
  check(o.filled === 0 && o.raw.rise.noneAt > 0 && o.raw.fall.noneAt > 0, "both sides are asked, always: nothing says which it has");
  const g0 = await held(hal.account.address, usdt);
  await market(5);
  await rounds(4);
  o = (await orders(hal))[0];
  const g1 = await held(hal.account.address, usdt);
  check(Math.abs(o.filled - 0.5) < 1e-6 && (g1 - g0) / 0.999 >= p0 * 1.04 * 0.999, `BNB +5%: half sold at $${((g1 - g0) / 0.999).toFixed(2)} (asked for $${(p0 * 1.04).toFixed(2)})`);
  await market(-7);
  await rounds(4);
  o = (await orders(hal))[0];
  const g2 = await held(hal.account.address, usdt);
  check(o.status === "filled" && near((g2 - g1) / 0.999, p0 * 0.93, 1.5), `BNB -7%: the stop sold the other half, not more, at $${((g2 - g1) / 0.999).toFixed(2)}`);
  await send(hal, letRead(PRIVATE!.orders, dave.account.address, 7));
  const until = () => client.readContract({ address: ACL, abi: aclAbi, functionName: "getUserDecryptionDelegationExpirationDate", args: [hal.account.address, dave.account.address, PRIVATE!.orders] });
  const day = Number((await client.getBlock()).timestamp);
  check(Number(await until()) > day + 5 * 86_400, "Zama's access list lets one wallet read them for a week");
  await send(hal, stopReading(PRIVATE!.orders, dave.account.address));
  check(Number(await until()) === 0 && (await orderHandles(client as never, bracket)).length === 9, "and not any more, once its owner stops it");
  }
  if (PARTS.includes("plans")) {
  // ------------------------------------------------------------------ hidden plans on ordinary positions
  console.log("\na hidden plan on an ordinary position");
  await market(0);
  const open2 = async (who: Person, rules: Rules, widthPct: number, usd: number) => {
    const range = rangeAround(pool, await tickNow(), widthPct);
    const mix = await planMix(client as never, pool, range, 0n, toRaw(usd, 18));
    const { shell, levels } = hide(pool, rules, range);
    const began = Date.now();
    const enc = await seal(client as never, who.wallet, PRIVATE!.plans, levels, "euint32"); // before any money moves
    console.log(`       ${levels.length} levels encrypted by Zama's service in ${((Date.now() - began) / 1000).toFixed(1)} s`);
    const adv = { ...DEFAULT_ADVANCED, maxCostUsd: suggestMaxCost(await runCostNow(client as never, shell)) };
    const input = { pool, range, mix, rules: shell, adv, owner: who.account.address, chainId: CHAIN_ID };
    const had = await client.readContract({ address: usdt.address, abi: erc20Abi, functionName: "balanceOf", args: [who.account.address] });
    for (const x of await beforeOpen(client as never, input, await deadline())) await send(who, x);
    const has = await client.readContract({ address: usdt.address, abi: erc20Abi, functionName: "balanceOf", args: [who.account.address] });
    input.mix = await remix(client as never, pool, range, mix.max0, toRaw(usd, 18) + has - had);
    const id = await client.readContract({ address: CORE.positionManager, abi: positionManagerAbi, functionName: "nextTokenId" });
    for (const x of await openCalls(client as never, input, await deadline(), (y) => who.account.signTypedData(y as never))) await send(who, x);
    const sealing = await send(who, sealPlan(id, enc));
    const knows = (n: bigint) => {
      for (const up of [0, 1]) secrets.set(`${PRIVATE!.plans.toLowerCase()}:${topic(n)}:${topic(BigInt(up))}`, (at) => met(levels.map(Number).slice(up * 14, up * 14 + 14), at));
    };
    knows(id);
    return { id, range, levels, shell, knows, gas: sealing.gasUsed };
  };
  const liq = (id: bigint) => client.readContract({ address: CORE.positionManager, abi: positionManagerAbi, functionName: "getPositionLiquidity", args: [id] });
  const erin = await person();
  await drip(erin);
  const now = await priceNow();
  const out: Rules["down"]["actions"] = [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }];
  const wants: Rules = { hidden: true, down: { trigger: { kind: "price", price: now * 0.9 }, trigger2: { kind: "trail", trailPct: 6 }, combine: "or", actions: out, repeat: false }, up: { trigger: null, actions: [], repeat: false } };
  const a1 = await open2(erin, wants, 15, 2_000);
  const pos = await loadPosition(client as never, a1.id);
  const shell = pos && "pool" in pos ? pos.rule!.rules : null;
  const handles = await planHandles(client as never, erin.account.address, a1.id);
  check(!!shell && isShell(shell) && describeLane(pool, "down", shell.down) === describeLane(pool, "up", shell.up), `position #${a1.id}: both sides look the same from outside ("${describeLane(pool, "down", shell!.down)}")`);
  const back2 = unhide(pool, shell!, a1.levels);
  check(handles.length === 28 && !back2.up.trigger && back2.down.trigger2?.kind === "trail" && back2.down.combine === "or", `only its owner can put it together again: "${describeLane(pool, "down", back2.down)}" (stored for ${a1.gas} gas)`);
  await rounds(3);
  await market(5);
  await rounds(3);
  check((await liq(a1.id)) > 0n, "BNB +5%: it stays, and the high is noted");
  const e1 = await held(erin.account.address, usdt);
  await market(-2);
  const rs = await rounds(4);
  check((await liq(a1.id)) === 0n && rs.some((x) => x.ran >= 1), `then 6.7% down from that high, only 2% under the start: out into ${((await held(erin.account.address, usdt)) - e1).toFixed(0)} USDT`);

  console.log("\na hidden plan that follows the price, and keeps its secret in each new position");
  await market(0);
  const gus = await person();
  await drip(gus);
  await send(gus, chooseKeeper(bots.account!.address));
  const goes: Rules = { hidden: true, down: { trigger: { kind: "leave", bufferPct: 1 }, actions: [{ kind: "follow", widthPct: 4 }], repeat: true }, up: { trigger: { kind: "leave", bufferPct: 1 }, actions: [{ kind: "follow", widthPct: 4 }], repeat: true } };
  const g = await open2(gus, goes, 4, 2_000);
  await rounds(2);
  await rpc("evm_increaseTime", [3700]);
  await market(-4.5);
  await rounds(3);
  check((await liq(g.id)) > 0n && (await readPlan(client as never, g.id)).lower.no === 0n, "BNB -4.5%, out of its range but not far enough: it stays, and nobody else is told");
  const next = await client.readContract({ address: CORE.positionManager, abi: positionManagerAbi, functionName: "nextTokenId" });
  await market(-6.5);
  g.knows(next);
  await rounds(5);
  const moved = await loadPosition(client as never, next);
  check((await liq(next)) > 0n && !!moved && "pool" in moved && moved.owner.toLowerCase() === gus.account.address.toLowerCase() && isShell(moved.rule?.rules), `BNB -6.5%: position #${next} is around the new price, its owner's`);
  check((await planHandles(client as never, gus.account.address, next)).join() === (await planHandles(client as never, gus.account.address, g.id)).join(), "with the same hidden conditions, without asking its owner anything");
  }

  if (PARTS.includes("proof")) {
    console.log("\nthe recorded run, and the checks anyone can repeat");
    const jo: Env = env(generatePrivateKey(), RPC);
    await rpc("anvil_setBalance", [jo.account!.address, `0x${parseEther("1").toString(16)}`]);
    const pub = async (handle: Hex, value: bigint): Promise<Answer> => {
      if (!(await client.readContract({ address: ACL, abi: aclAbi, functionName: "isAllowedForDecryption", args: [handle] }))) throw new Error("not public");
      return { value, proof: "0x00" };
    };
    const file = await liveProof(jo, () => {}, { ask: pub, pass: async (s) => (await rpc("evm_increaseTime", [s]), await rpc("evm_mine", []), await stable.set(stable.start)) });
    check(file.runs.length === 2 && file.runs.every((r) => r.steps.length >= 5), file.runs.map((r) => `${titleOf(r)} (${r.steps.length} steps)`).join(", "));
    const seen = [];
    for await (const c of checks(client as never, file)) seen.push(c);
    for (const c of seen.filter((x) => !x.ok)) console.log(`       not ok: ${c.what}`);
    check(seen.length > 15 && seen.every((c) => c.ok), `${seen.length} checks hold, read from the chain without a key`);
    // a file that lies: a transaction that never was, one that did something else, and one about another order
    const [run] = file.runs;
    const filled = run.steps.find((x) => x.event === "Filled")!;
    const lies = [{ ...filled, tx: `0x${"ab".repeat(32)}` as Hex }, { ...filled, tx: run.steps[0].tx }, { ...filled, args: { rise: !filled.args!.rise } }];
    let caught = 0;
    for (const steps of lies) for await (const c of checks(client as never, { ...file, runs: [{ ...run, steps: [steps] }] })) if (!c.ok) caught++;
    for await (const c of checks(client as never, { ...file, runs: [{ ...run, id: "999", steps: [filled] }] })) if (!c.ok) caught++;
    check(caught === 5, `and ${lies.length + 1} files that lie are caught`);
    const bal = await client.getBalance({ address: jo.account!.address });
    console.log(`       the recording cost ${(1 - Number(bal) / 1e18).toFixed(5)} test BNB at this gas price`);
  }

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
