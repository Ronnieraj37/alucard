// The keeper: finds every rule that is due and runs it. Anyone can run one; it is paid each run's gas plus a margin by
// the rule's owner, in the position's own tokens, up to the limit that owner signed (src/Autopilot.sol).
//
// Each round: ask the Scanner contract what is due (no index, no event history), run it, then remember prices and start
// waits ("poke", unpaid, tiny): runs first, as an exit late by a block can cost its owner. Exits of one pool in the same
// direction go together: one swap, one price, and about half the gas each. A group that cannot sell inside its members'
// slippage, or costs more gas than they pay, is split until it can. A rule with both sides due runs one of them (running
// one changes what the other may do); if that one waits, the other is tried in the same round. A page of the scan that
// fails is read again, then in halves, so one bad rule or a busy RPC does not stop the round.
import { parseEventLogs } from "viem";
import { estimateContractL1Fee } from "viem/op-stack";
import { autopilotAbi, pricesAbi, ruleBookAbi, scannerAbi } from "../../lib/generated/abis";
import { positionManagerAbi } from "../../lib/abis-extra";
import { CORE as core, ZERO } from "../../lib/pools";
import { ACT, decodeSide } from "../../lib/side";
import { type Env, reason } from "./env";

const PAGE = 100n;
const MAX_GROUP = 25;
const TRIES = 3; // reads, before a page is split

type Due = { id: bigint; runLower: boolean; runUpper: boolean; pokeLower: boolean; pokeUpper: boolean };

type Job = { id: bigint; upper: boolean; group: string | null; maxCostUsd: number; owner: string };
export type Round = { rules: number; due: number; ran: number; pokes: number; earnedUsd: number; spentUsd: number; waits: string[] };

/** Autopilot pays the gas price of the transaction, but never over three times the base fee: the tip stays under the base
 * fee, so a run always pays more than it costs. */
export async function bid(e: Env) {
  const base = (await e.client.getBlock()).baseFeePerGas ?? 0n;
  const wanted = await e.client.estimateMaxPriorityFeePerGas().catch(() => base);
  const tip = wanted < base ? wanted : base > 0n ? base : 1n;
  return { tip, price: base + tip, max: base * 2n + tip };
}

/** Wait, then try again: twice as long each time. */
async function retry<T>(read: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await read();
    } catch (err) {
      if (i >= TRIES) throw err;
      await new Promise((r) => setTimeout(r, 500 * 2 ** (i - 1)));
    }
  }
}

/** `leave`: owners whose rules someone else runs (loan desks: bot/private.ts, which also uses the money for the loan). */
export async function keep(e: Env, log: (l: string) => void = console.log, dry = false, leave: ReadonlySet<string> = new Set()): Promise<Round> {
  const { client } = e;
  const pilot = { address: core.autopilot, abi: autopilotAbi } as const;
  const round: Round = { rules: 0, due: 0, ran: 0, pokes: 0, earnedUsd: 0, spentUsd: 0, waits: [] };

  const count = await retry(() => client.readContract({ ...pilot, functionName: "count" }));
  round.rules = Number(count);

  /** What is due in [from, from + n): read again on failure, then in halves, down to single rules. */
  let unread = 0;
  const scan = async (from: bigint, n: bigint): Promise<readonly Due[]> => {
    try {
      return await retry(() => client.readContract({ address: core.scanner, abi: scannerAbi, functionName: "scan", args: [core.autopilot, from, n] }));
    } catch (err) {
      if (n === 1n) {
        unread++;
        round.waits.push(`rule at ${from}: could not be read (${reason(err)})`);
        return [];
      }
      const half = n / 2n;
      return [...(await scan(from, half)), ...(await scan(from + half, n - half))];
    }
  };

  /** A side's job: its group (exits of one pool and direction) and what it may charge for gas. */
  const plan = async (id: bigint, upper: boolean): Promise<Job> => {
    const rule = await retry(() => client.readContract({ ...pilot, functionName: "ruleOf", args: [id] }));
    const side = decodeSide(upper ? rule.upper : rule.lower);
    const exit = !!(side.actions & ACT.REMOVE) && !(side.actions & (ACT.ADD | ACT.MOVE));
    const dir = side.actions & ACT.SWAP ? (side.swapToToken1 ? "to1" : "to0") : "out";
    // what the run may charge for gas: the owner's limit, and never over 10% of what it moves
    let cap = Number(rule.maxCostCents) / 100;
    const look = await retry(() => client.readContract({ ...pilot, functionName: "lookOf", args: [id, upper] }));
    const away = rule.legs === 1 && (await retry(() => client.readContract({ ...pilot, functionName: "planOf", args: [id] }))).away;
    if (!away) {
      const [key, liq] = await retry(() =>
        Promise.all([
          client.readContract({ address: core.ruleBook, abi: ruleBookAbi, functionName: "poolKeyAt", args: [rule.pool] }),
          client.readContract({ address: core.positionManager, abi: positionManagerAbi, functionName: "getPositionLiquidity", args: [look.live] }),
        ]),
      );
      const range = [decodeSide(rule.lower).edge, decodeSide(rule.upper).edge] as const;
      const worth = Number(await retry(() => client.readContract({ address: core.ruleBook, abi: ruleBookAbi, functionName: "worth", args: [key, ...range, liq] }))) / 1e8;
      // (a side that only collects fees takes out 0%: the contract checks those against the fees themselves)
      if (side.actions & ACT.REMOVE && side.removeBps > 0) cap = Math.min(cap, (worth * side.removeBps) / 10_000 / 10);
    }
    return { id, upper, group: exit ? `${rule.pool}:${upper}:${dir}` : null, maxCostUsd: cap, owner: rule.owner.toLowerCase() };
  };

  const jobs: Job[] = [];
  const both = new Set<bigint>(); // rules with both sides due: the upper is tried if the lower waits
  const pokes: { id: bigint; upper: boolean }[] = [];
  for (let from = 0n; from < count; from += PAGE) {
    for (const d of await scan(from, count - from < PAGE ? count - from : PAGE)) {
      if (d.pokeLower) pokes.push({ id: d.id, upper: false });
      if (d.pokeUpper) pokes.push({ id: d.id, upper: true });
      if (!d.runLower && !d.runUpper) continue;
      if (d.runLower && d.runUpper) both.add(d.id);
      try {
        const job = await plan(d.id, !d.runLower);
        if (!leave.has(job.owner)) jobs.push(job);
      } catch (err) {
        round.waits.push(`rule #${d.id}: could not be read (${reason(err)})`);
      }
    }
  }
  // a round that could read none of the rules is a failed round (the status page turns unhealthy), not a quiet one
  if (round.rules > 0 && unread === round.rules) throw new Error(`none of the ${round.rules} rules could be read`);
  round.due = jobs.length;
  if (dry || !e.wallet || !e.account) {
    if (jobs.length || pokes.length) log(`${round.rules} rules, ${jobs.length} due, ${pokes.length} to poke (nothing sent)`);
    return round;
  }
  const { wallet, account } = e;
  const [ethOk, ethUsd] = await retry(() => client.readContract({ address: core.prices, abi: pricesAbi, functionName: "usd", args: [ZERO, 10n ** 18n] }));
  const usdPerWei = ethOk ? Number(ethUsd) / 1e8 / 1e18 : 0;

  const ran = new Set<bigint>(); // ran, or sent and not confirmed yet: never sent again in this round
  /** Simulate on the latest block (someone else may have been first), then send. Null = it waits; false = a group to split;
   * "sent" = it was sent but not confirmed, so nothing of it may be sent again until a later round has seen what it did. */
  const send = async (what: string, functionName: "poke" | "run" | "runTogether", args: readonly unknown[], capUsd: number, ids: bigint[] = []) => {
    const call = { ...pilot, account, functionName, args } as never;
    let hash: `0x${string}` | undefined;
    try {
      const fees = await bid(e);
      // with the real gas price, so a run not worth its pay fails here and not on-chain
      const gas = await client.estimateContractGas({ ...(call as object), maxFeePerGas: fees.max, maxPriorityFeePerGas: fees.tip } as never);
      // on an OP Stack layer 2 (Base, Unichain...) posting the transaction to Ethereum costs extra; elsewhere 0
      const l1 = await estimateContractL1Fee(client as never, call as never).catch(() => 0n);
      const cost = Number(gas * fees.price + l1) * usdPerWei;
      if (cost > capUsd) {
        round.waits.push(`${what}: gas is $${cost.toFixed(3)}, its owners pay up to $${capUsd.toFixed(2)}`);
        return functionName === "runTogether" ? false : null; // a group is tried again in halves
      }
      hash = await wallet.writeContract({ ...(call as object), gas: (gas * 13n) / 10n, chain: wallet.chain, maxFeePerGas: fees.max, maxPriorityFeePerGas: fees.tip } as never);
      const receipt = await client.waitForTransactionReceipt({ hash });
      const posted = (receipt as { l1Fee?: bigint | null }).l1Fee ?? 0n;
      round.spentUsd += Number(receipt.gasUsed * receipt.effectiveGasPrice + posted) * usdPerWei;
      if (receipt.status !== "success") {
        round.waits.push(`${what}: someone else was first, or the price moved (${hash})`);
        return functionName === "runTogether" ? false : null; // one member may be the cause: the halves are tried
      }
      const runs = parseEventLogs({ abi: autopilotAbi, logs: receipt.logs, eventName: "Ran" });
      round.earnedUsd += runs.reduce((s, r) => s + Number(r.args.cost) / 1e8, 0);
      log(`${what}: done ${hash}`);
      return runs;
    } catch (err) {
      const why = reason(err);
      if (hash) {
        for (const id of ids) ran.add(id);
        round.waits.push(`${what}: sent ${hash}, not confirmed yet (${why})`);
        return "sent" as const;
      }
      // a group whose members cannot all sell inside their limits is tried again in halves by the caller
      if (functionName !== "runTogether") round.waits.push(`${what}: waits (${why})`);
      return why === "SlippageLimit" || why === "BadGroup" || why === "NotWorthIt" || functionName === "runTogether" ? false : null;
    }
  };

  const counted = (runs: readonly { args: { id: bigint } }[]) => {
    for (const r of runs) ran.add(r.args.id);
    round.ran += runs.length;
  };
  const single = async (j: Job) => {
    const runs = await send(`run #${j.id}`, "run", [j.id, j.upper, account.address], j.maxCostUsd, [j.id]);
    if (Array.isArray(runs)) counted(runs);
  };
  const together = async (js: Job[]): Promise<void> => {
    if (js.length === 1) return single(js[0]);
    const cap = js.reduce((s, j) => s + j.maxCostUsd, 0);
    const runs = await send(`run ${js.length} together (${js.map((j) => `#${j.id}`).join(" ")})`, "runTogether", [js.map((j) => j.id), js[0].upper, account.address], cap, js.map((j) => j.id));
    if (Array.isArray(runs)) counted(runs);
    else if (runs === false) {
      const half = Math.ceil(js.length / 2);
      await together(js.slice(0, half));
      await together(js.slice(half));
    }
  };
  const runAll = async (list: Job[]) => {
    const groups = new Map<string, Job[]>();
    for (const j of list) {
      if (!j.group) await single(j);
      else groups.set(j.group, [...(groups.get(j.group) ?? []), j]);
    }
    for (const js of groups.values()) for (let i = 0; i < js.length; i += MAX_GROUP) await together(js.slice(i, i + MAX_GROUP));
  };

  await runAll(jobs);
  // a rule whose lower side waited may still run its upper one
  const others: Job[] = [];
  for (const id of both) {
    if (ran.has(id)) continue;
    try {
      const job = await plan(id, true);
      if (!leave.has(job.owner)) others.push(job);
    } catch (err) {
      round.waits.push(`rule #${id}: could not be read (${reason(err)})`);
    }
  }
  await runAll(others);

  // pokes are unpaid: without an ETH price their gas cannot be held under the budget, so they wait
  if (!ethOk && pokes.length) round.waits.push(`${pokes.length} pokes: no ETH price to budget their gas`);
  else for (const p of pokes) if (Array.isArray(await send(`poke #${p.id}`, "poke", [p.id, p.upper], 0.05, [p.id]))) round.pokes++;
  return round;
}
