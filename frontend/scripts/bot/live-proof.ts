// One whole round trip of the hidden parts on BNB Chain's testnet, with everything real: encrypt, store, ask, let Zama's key
// holders decrypt the answer, bring it back and act. Every transaction is written to lib/generated/proof.json, which the
// Proof page shows and `npm run verify:bnb` checks.
//
//   CHAIN=bnb KEEPER_PRIVATE_KEY=0x... npm run prove:live          a test account with a little test BNB for gas
//
// It uses our faucet's test tokens and our own test positions, set so that they are due at once: it shows that the path works,
// not a move of the market.
import { writeFileSync } from "node:fs";
import { type Hex, type TransactionReceipt, erc20Abi, parseEventLogs } from "viem";
import { positionManagerAbi } from "../../lib/abis-extra";
import { type Step, beforeOpen, openCalls, runCostNow, suggestMaxCost } from "../../lib/autopilot";
import { CHAIN_ID } from "../../lib/chain";
import { allow, cancelOrder, placeOrder, sealPlan } from "../../lib/desk";
import { faucetAbi, hiddenOrdersAbi, sealedPlansAbi } from "../../lib/generated/abis";
import { hide } from "../../lib/hidden";
import { planMix, poolState } from "../../lib/mix";
import { CORE, POOLS, ZERO, priceAtTick, rangeAround, toRaw } from "../../lib/pools";
import { PRIVATE, orderLevels } from "../../lib/private";
import { type ProofFile, type ProofRun, titleOf } from "../../lib/proof";
import { DEFAULT_ADVANCED, type Rules } from "../../lib/rules";
import { type Answer, answer, seal } from "../../lib/zama";
import { type Env, env, reason, sleep } from "./env";

const PATIENCE = 20 * 60_000; // Zama's testnet is usually done in seconds, and sometimes not for hours

/** `expected` is what the answer should be: a rehearsal on a local copy, which Zama cannot decrypt for, answers with it. */
export type Ask = (handle: Hex, expected: bigint) => Promise<Answer>;

export async function liveProof(e: Env, log: (l: string) => void, rehearsal?: { ask: Ask; pass: (seconds: number) => Promise<unknown> }): Promise<ProofFile> {
  const { client, wallet, account } = e;
  if (!wallet || !account || !PRIVATE) throw new Error("set KEEPER_PRIVATE_KEY and CHAIN=bnb, after deploying");
  const me = account.address;
  const send = async (s: Step): Promise<TransactionReceipt> => {
    const req = { account, ...s.call };
    const gas = await client.estimateGas(req);
    const r = await client.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ ...req, gas: (gas * 13n) / 10n, chain: wallet.chain }) });
    if (r.status !== "success") throw new Error(`reverted: ${s.label}`);
    return r;
  };
  const write = async (address: Hex, abi: unknown, functionName: string, args: readonly unknown[]) => {
    const call = { address, abi, functionName, args, account } as never;
    const gas = await client.estimateContractGas(call);
    const r = await client.waitForTransactionReceipt({ hash: await wallet.writeContract({ ...(call as object), gas: (gas * 13n) / 10n, chain: wallet.chain } as never) });
    if (r.status !== "success") throw new Error(`reverted: ${functionName}`);
    return r;
  };
  const deadline = async () => (await client.getBlock()).timestamp + 1200n;
  /** Zama's signed answer, however long it takes. */
  const signed: Ask =
    rehearsal?.ask ??
    (async (handle) => {
      for (const until = Date.now() + PATIENCE; ; ) {
        try {
          return await answer(client, wallet, handle);
        } catch (err) {
          if (Date.now() > until) throw new Error("Zama did not answer in 20 minutes: try again later");
          log(`  waiting for Zama (${reason(err).slice(0, 60)})`);
          await sleep(5_000);
        }
      }
    });
  const asked = (r: TransactionReceipt, at: Hex) => {
    const words = r.logs.filter((l) => l.address.toLowerCase() === at.toLowerCase()).at(-1)!.data.slice(2).match(/.{64}/g)!;
    return { at: BigInt(`0x${words.at(-2)}`), handle: `0x${words.at(-1)}` as Hex };
  };
  const time = async (r: TransactionReceipt) => Number((await client.getBlock({ blockNumber: r.blockNumber })).timestamp);
  const runs: ProofRun[] = [];

  // ---------------------------------------------------------------- test tokens
  const [btc, dollars] = [POOLS.find((p) => /BTC/.test(p.base.symbol))!, POOLS.find((p) => p.token0.symbol !== "BNB" && /USD/.test(p.base.symbol) && /USD/.test(p.quote.symbol))!];
  const held = (t: Hex) => client.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [me] });
  if ((await held(btc.base.address)) < toRaw(1, 18)) (log("test tokens from the faucet"), await write(CORE.faucet, faucetAbi, "drip", []));

  // ---------------------------------------------------------------- an order with a stop and a take-profit
  {
    log("a hidden order: a stop-loss and a take-profit in one");
    const now = priceAtTick(btc, (await poolState(client, btc)).tick);
    // the stop is already reached (above the market, for a fall), the take-profit is far away
    const steps = [{ price: now * 1.01, share: 1, up: false }, { price: now * 1.2, share: 1, up: true }];
    const amount = toRaw(0.01, 18);
    for (const s of await allow(client, me, btc.base, PRIVATE.orders, amount)) await send(s);
    const sealed = await seal(client, wallet, PRIVATE.orders, orderLevels(btc, steps), "euint32");
    const placed = await send(placeOrder({ pool: btc, sell: btc.base, amount, tip: 0n, slippagePct: 2, expiry: 0 }, sealed));
    const id = parseEventLogs({ abi: hiddenOrdersAbi, eventName: "Placed", logs: placed.logs })[0].args.id; // its own, whoever else places one now
    const [profit, stop] = [btc.baseIs0, !btc.baseIs0]; // which way the pool's tick goes for each
    const proof: ProofRun["steps"] = [{ what: `Order #${id} placed: nine encrypted numbers`, tx: placed.transactionHash, event: "Placed", args: { owner: me } }];
    try {
    const q1 = await write(PRIVATE.orders, hiddenOrdersAbi, "ask", [id, profit, 0]);
    const a1 = asked(q1, PRIVATE.orders);
    const no = await signed(a1.handle, 0n);
    if (no.value !== 0n) throw new Error("the take-profit should not be due");
    const p1 = await write(PRIVATE.orders, hiddenOrdersAbi, "prove", [id, profit, Number(a1.at), 0, no.proof]);
    proof.push({ what: "Asked about one side", tx: q1.transactionHash, event: "Asked", args: { rise: profit } }, { what: "Zama's signed answer: nothing is due", tx: p1.transactionHash, event: "Answered", args: { rise: profit, parts: 0 } });
    const q2 = await write(PRIVATE.orders, hiddenOrdersAbi, "ask", [id, stop, 0]);
    const a2 = asked(q2, PRIVATE.orders);
    const yes = await signed(a2.handle, 1_000_000n);
    const p2 = await write(PRIVATE.orders, hiddenOrdersAbi, "proveAndFill", [id, stop, Number(a2.at), Number(yes.value), yes.proof, me]);
    proof.push(
      { what: "Asked about the other side", tx: q2.transactionHash, event: "Asked", args: { rise: stop } },
      { what: "Zama's signed answer: all of it is due", tx: p2.transactionHash, event: "Answered", args: { rise: stop, parts: 1_000_000 } },
      { what: "Sold in the same transaction", tx: p2.transactionHash, event: "Filled", args: { owner: me, rise: stop } },
    );
    runs.push({ kind: "order", id: String(id), owner: me, secret: `0.01 ${btc.base.symbol}, sold if it falls to ${steps[0].price.toFixed(0)} or rises to ${steps[1].price.toFixed(0)} ${btc.quote.symbol}`, seconds: (await time(p2)) - (await time(q2)), steps: proof });
    } catch (err) {
      log("  it did not go through: taking the order back");
      await send(cancelOrder(id, me)).catch(() => {});
      throw err;
    }
  }

  // ---------------------------------------------------------------- a Uniswap position with a hidden plan
  {
    log("a hidden plan on a Uniswap position: leave after a minute");
    const pool = dollars;
    const rules: Rules = { hidden: true, down: { trigger: { kind: "timer", hours: 1 / 60 }, actions: [{ kind: "withdraw", pct: 100 }], repeat: false }, up: { trigger: null, actions: [], repeat: false } };
    const range = rangeAround(pool, (await poolState(client, pool)).tick, 2);
    const mix = await planMix(client, pool, range, toRaw(50, 18), toRaw(50, 18));
    const { shell, levels } = hide(pool, rules, range);
    const sealed = await seal(client, wallet, PRIVATE.plans, levels, "euint32");
    const adv = { ...DEFAULT_ADVANCED, maxCostUsd: suggestMaxCost(await runCostNow(client, shell)) };
    const input = { pool, range, mix: { ...mix, swap: null }, rules: shell, adv, owner: me, chainId: CHAIN_ID };
    for (const s of await beforeOpen(client, input, await deadline())) await send(s);
    const opened = [];
    for (const s of await openCalls(client, input, await deadline(), (t) => account.signTypedData!(t as never))) opened.push(await send(s));
    const mine = parseEventLogs({ abi: positionManagerAbi, eventName: "Transfer", logs: opened.flatMap((r) => r.logs), strict: true }).find((l) => l.args.from === ZERO && l.args.to.toLowerCase() === me.toLowerCase());
    const id = mine!.args.id;
    log(`  position #${id}: it stays in this account's wallet whatever happens`);
    const proof: ProofRun["steps"] = [{ what: `Position #${id} opened, with a plan that says what it does but not when`, tx: opened.at(-1)!.transactionHash, event: "RuleSet", args: { owner: me } }];
    proof.push({ what: `Its conditions stored: ${levels.length} encrypted numbers`, tx: (await send(sealPlan(id, sealed))).transactionHash, event: "PlanSealed", args: { owner: me } });
    // the minute is counted by the chain, and a rule's start is rounded up to a whole one
    log("  two minutes, by the chain's clock");
    const from = Number((await client.getBlock()).timestamp);
    await rehearsal?.pass(130);
    while (Number((await client.getBlock()).timestamp) < from + 125) await sleep(3_000);
    let done = false;
    // both sides look the same: a stranger would ask both, and so does this
    for (const upper of [false, true]) {
      const used = levels.slice(upper ? 14 : 0, upper ? 28 : 14).some((x) => x === 0n);
      const q = await write(PRIVATE.plans, sealedPlansAbi, "ask", [id, upper, 10, false]);
      const a = asked(q, PRIVATE.plans);
      const got = await signed(a.handle, used ? 1n : 0n);
      proof.push({ what: `Asked about its ${upper ? "upper" : "lower"} side`, tx: q.transactionHash, event: "Asked", args: { upper } });
      if (got.value === 0n) {
        proof.push({ what: "Zama's signed answer: not yet", tx: (await write(PRIVATE.plans, sealedPlansAbi, "prove", [id, upper, a.at, false, got.proof])).transactionHash, event: "Answered", args: { upper, yes: false } });
        continue;
      }
      const r = await write(PRIVATE.plans, sealedPlansAbi, "proveAndRun", [id, upper, a.at, got.proof, me]);
      proof.push({ what: "Zama's signed answer: due", tx: r.transactionHash, event: "Answered", args: { upper, yes: true } }, { what: "The plan ran in the same transaction", tx: r.transactionHash, event: "Ran", args: { owner: me, upper } });
      runs.push({ kind: "plan", id: String(id), owner: me, secret: "a timer of one minute, then everything is withdrawn", seconds: (await time(r)) - (await time(q)), steps: proof });
      done = true;
      break;
    }
    if (!done) throw new Error("the plan did not run");
  }
  return { chainId: CHAIN_ID, recordedAt: new Date().toISOString().slice(0, 10), plans: PRIVATE.plans, runs };
}

if (process.argv[1]?.endsWith("live-proof.ts")) {
  liveProof(env(process.env.KEEPER_PRIVATE_KEY), (l) => console.log(l))
    .then((p) => {
      writeFileSync(new URL("../../lib/generated/proof.json", import.meta.url), `${JSON.stringify(p, null, 2)}\n`);
      for (const r of p.runs) console.log(`${titleOf(r)}: from question to action in ${r.seconds} s`);
      console.log("written to lib/generated/proof.json. Check it: npm run verify:bnb");
      process.exit(0);
    })
    .catch((err) => {
      console.error("stopped:", reason(err));
      process.exit(1);
    });
}
