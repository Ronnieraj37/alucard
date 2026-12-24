"use client";

// Asking about a hidden level from the app, without waiting for a keeper: the question goes to the chain, Zama's key holders
// sign the yes or no, and it is brought back. The bot does the same (scripts/bot/private.ts).
import { type Abi, type Hex, type PublicClient, type WalletClient, encodeFunctionData } from "viem";
import { errorName } from "./errors";
import { hiddenOrdersAbi, sealedHealthAbi, sealedPlansAbi } from "./generated/abis";
import { poolState } from "./mix";
import { PRIVATE, type Order, roomFor } from "./private";
import { type useTx } from "./tx";
import { type Answer, answer } from "./zama";

export type Target = { kind: "desk"; desk: Hex } | { kind: "plan"; id: bigint; upper: boolean } | { kind: "order"; order: Order };

const PATIENCE = 120_000;
export const NO_ANSWER = "Zama has not answered yet. The question stays open: try again in a few minutes, or leave it to a keeper.";

// a question that was asked and not answered yet, so that trying again does not ask (and pay) twice
type Open = { at: string; handle: Hex; when: number };
const KEY = "alucard.asked";
const keyOf = (t: Target) => `${PRIVATE!.lens}:${t.kind}:${t.kind === "desk" ? t.desk : t.kind === "plan" ? `${t.id}:${t.upper}` : t.order.id}`;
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

async function wait(client: PublicClient, wallet: WalletClient, handle: Hex): Promise<Answer> {
  for (const until = Date.now() + PATIENCE; ; ) {
    try {
      return await answer(client, wallet, handle);
    } catch {
      if (Date.now() > until) throw new Error(NO_ANSWER);
      await new Promise((ok) => setTimeout(ok, 5_000));
    }
  }
}

/** Ask, wait, and bring the answer back. An order that is due is filled in the same transaction. */
export async function checkNow(tx: ReturnType<typeof useTx>, client: PublicClient, wallet: WalletClient, t: Target): Promise<boolean> {
  const me = wallet.account!.address;
  let to: Hex, abi: Abi, args: readonly unknown[];
  if (t.kind === "desk") [to, abi, args] = [PRIVATE!.health, sealedHealthAbi as Abi, [t.desk]];
  else if (t.kind === "plan") [to, abi, args] = [PRIVATE!.plans, sealedPlansAbi as Abi, [t.id, t.upper]];
  else {
    const room = Math.min(roomFor(t.order.raw, t.order.pool, await poolState(client, t.order.pool)), t.order.raw.slippage * 10);
    [to, abi, args] = [PRIVATE!.orders, hiddenOrdersAbi as Abi, [t.order.id, room]];
  }
  let open: Open | undefined = read()[keyOf(t)];
  if (open && Date.now() - open.when > 30 * 60_000) open = undefined;
  if (!open) {
    const receipt = await tx.sendStep({ label: "Ask if it is reached", why: "Only the yes or no becomes public.", call: { to, data: encodeFunctionData({ abi, functionName: "ask", args }), value: 0n } });
    const log = receipt.logs.find((l) => l.address.toLowerCase() === to.toLowerCase())!;
    const words = log.data.slice(2).match(/.{64}/g)!; // (uint64 at, bytes32 handle)
    open = { at: BigInt(`0x${words[words.length - 2]}`).toString(), handle: `0x${words[words.length - 1]}`, when: Date.now() };
    note(t, open);
  }
  const at = BigInt(open.at);
  tx.say("Waiting for Zama's key holders to sign the answer…");
  const a = await wait(client, wallet, open.handle);
  const fill = t.kind === "order" && a.yes;
  const id = t.kind === "desk" ? [t.desk] : t.kind === "plan" ? [t.id, t.upper] : [t.order.id];
  const data = fill ? encodeFunctionData({ abi, functionName: "proveAndFill", args: [...id, at, a.proof, me] }) : encodeFunctionData({ abi, functionName: "prove", args: [...id, at, a.yes, a.proof] });
  await tx.sendStep({ label: fill ? "Fill the order" : "Bring the answer back", why: fill ? "" : "Signed by Zama's key holders.", call: { to, data, value: 0n } }).catch((e) => {
    // an answer to an older version of the level, or to an order that is gone, will never fit
    if (errorName(e)) note(t, null);
    throw e;
  });
  note(t, null);
  return a.yes;
}
