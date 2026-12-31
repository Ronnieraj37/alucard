"use client";

// Asking about a hidden level from the app, without waiting for a keeper: the question goes to the chain, Zama's key holders
// sign the yes or no, and it is brought back. The bot does the same (scripts/bot/private.ts).
//
// An owner who named a keeper gets the answer alone. A no stays with them; a yes is made public first, because only a public
// answer can be proven to a contract.
import { type Abi, type Hex, type PublicClient, type WalletClient, encodeFunctionData } from "viem";
import { errorName } from "./errors";
import { hiddenOrdersAbi, sealedHealthAbi, sealedPlansAbi } from "./generated/abis";
import { poolState } from "./mix";
import { PARTS, PRIVATE, type Order, roomFor } from "./private";
import { type useTx } from "./tx";
import { type Answer, answer, peek } from "./zama";

export type Target = { kind: "desk"; desk: Hex; upper: boolean; round: number } | { kind: "plan"; id: bigint; upper: boolean; plan: bigint } | { kind: "order"; order: Order; rise: boolean };

const PATIENCE = 120_000;
/** How far behind the market a plan is asked, in ticks (0.1%): what the price may come back while the answer is on its way. */
export const PLAN_ROOM = 10;
export const NO_ANSWER = "Zama has not answered yet. The question stays open: try again in a few minutes, or leave it to a keeper.";

// a question that was asked and not answered yet, so that trying again does not ask (and pay) twice
type Open = { at: string; handle: Hex; when: number; shown?: boolean };
const KEY = "alucard.asked";
// with the version of what is hidden: an answer about older numbers says nothing about new ones
const keyOf = (t: Target) => `${PRIVATE!.lens}:${t.kind}:${t.kind === "desk" ? `${t.desk}:${t.round}` : t.kind === "plan" ? `${t.plan}:${t.upper}` : `${t.order.id}:${t.order.raw.fills}:${t.rise}`}`;
const read = (): Record<string, Open> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
};
function note(t: Target, q: Open | null) {
  const all = Object.fromEntries(Object.entries(read()).filter(([, x]) => Date.now() - x.when < 30 * 60_000));
  if (q) all[keyOf(t)] = q;
  else delete all[keyOf(t)];
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // no storage: it only asks again
  }
}

async function wait<T>(get: () => Promise<T>): Promise<T> {
  for (const until = Date.now() + PATIENCE; ; ) {
    try {
      return await get();
    } catch (e) {
      if (/user rejected|user denied/i.test(String((e as Error)?.message))) throw e; // the wallet said no, not Zama
      if (Date.now() > until) throw new Error(NO_ANSWER);
      await new Promise((ok) => setTimeout(ok, 5_000));
    }
  }
}

/** Whether an answer means that something is to be done now. */
const positive = (value: bigint) => value > 0n;

/** Ask, wait, and bring the answer back. What is due is run in the same transaction. `quiet`: the owner named a keeper. */
export async function checkNow(tx: ReturnType<typeof useTx>, client: PublicClient, wallet: WalletClient, t: Target, quiet = false, rate = true): Promise<boolean> {
  const me = wallet.account!.address;
  let to: Hex, abi: Abi, id: readonly unknown[], args: readonly unknown[];
  if (t.kind === "desk") [to, abi, id, args] = [PRIVATE!.health, sealedHealthAbi as Abi, [t.desk], [t.desk]];
  else if (t.kind === "plan") [to, abi, id, args] = [PRIVATE!.plans, sealedPlansAbi as Abi, [t.id, t.upper], [t.id, t.upper, PLAN_ROOM, rate]];
  else {
    // the room all that is left would need: it then trades whatever turns out to be due
    const { raw, pool } = t.order;
    const room = Math.min(roomFor({ ...raw, rise: t.rise, sell: (raw.amount * BigInt(PARTS - raw.filled)) / BigInt(PARTS) }, pool, await poolState(client, pool)), raw.slippage * 10);
    [to, abi, id, args] = [PRIVATE!.orders, hiddenOrdersAbi as Abi, [t.order.id, t.rise], [t.order.id, t.rise, room]];
  }
  const call = (functionName: string, a: readonly unknown[]) => ({ to, data: encodeFunctionData({ abi, functionName, args: a }), value: 0n });
  let open: Open | undefined = read()[keyOf(t)];
  if (open && Date.now() - open.when > 30 * 60_000) open = undefined;
  if (!open) {
    const receipt = await tx.sendStep({ label: "Ask if it is reached", why: quiet ? "Only you can read the answer." : "Only the yes or no becomes public.", call: call("ask", args) });
    const log = receipt.logs.filter((l) => l.address.toLowerCase() === to.toLowerCase()).at(-1)!;
    const words = log.data.slice(2).match(/.{64}/g)!; // (at, bytes32 handle)
    open = { at: BigInt(`0x${words[words.length - 2]}`).toString(), handle: `0x${words[words.length - 1]}`, when: Date.now() };
    note(t, open);
  }
  const at = BigInt(open.at);
  if (quiet && !open.shown) {
    tx.say("Reading the answer: only you can. Your wallet may ask you to sign…");
    if (!positive(await wait(() => peek(client, wallet, to, open.handle)))) {
      note(t, null);
      return false; // nobody else has to know
    }
    await tx.sendStep({ label: "Make the yes public", why: "Only a public answer can be proven.", call: call("show", [...id, at]) });
    note(t, { ...open, shown: true });
  }
  tx.say("Waiting for Zama's key holders to sign the answer…");
  const a: Answer = await wait(() => answer(client, wallet, open.handle));
  const yes = positive(a.value);
  const said = t.kind === "order" ? Number(a.value) : a.value === 1n;
  const bring = () => tx.sendStep({ label: "Bring the answer back", why: "Signed by Zama's key holders.", call: call("prove", [...id, at, said, a.proof]) });
  let moved = false;
  try {
    if (yes && t.kind === "order") await tx.sendStep({ label: "Fill the order", why: "", call: call("proveAndFill", [...id, at, said, a.proof, me]) });
    else if (yes && t.kind === "desk") await tx.sendStep({ label: "Protect the loan", why: "", call: call("proveAndProtect", [...id, at, a.proof, t.upper, me]) });
    else if (yes && t.kind === "plan") {
      try {
        await tx.sendStep({ label: "Run the plan", why: "", call: call("proveAndRun", [...id, at, a.proof, me]) });
      } catch (e) {
        if (errorName(e) !== "ConditionNotMet") throw e;
        // the market moved while the answer was on its way. Every trade moves the fees' yearly rate: ask once more without it
        note(t, null);
        if (rate) return await checkNow(tx, client, wallet, t, quiet, false);
        await bring();
        moved = true;
      }
    } else await bring();
  } catch (e) {
    if (errorName(e)) note(t, null); // an answer to an older version of the level, or to an order that is gone, will never fit
    throw e;
  }
  note(t, null);
  if (moved) throw new Error("Its conditions were met, but the market moved before it could run. It runs once they are met again.");
  return yes;
}
