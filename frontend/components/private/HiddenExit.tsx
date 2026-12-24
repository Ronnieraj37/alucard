"use client";

import { Loader2, Lock } from "lucide-react";
import { useState } from "react";
import { useAccount } from "wagmi";
import { Reveal, SeenByOthers, Share, useZama } from "@/components/private/common";
import { AskList, Suffix, TxLine } from "@/components/ui";
import { attachCalls } from "@/lib/autopilot";
import { checkNow } from "@/lib/ask";
import { CHAIN_ID } from "@/lib/chain";
import { errorName } from "@/lib/errors";
import { sealPlan, shareStep } from "@/lib/desk";
import { deadline, useSign, withMaxCost } from "@/lib/open";
import { type Position } from "@/lib/positions";
import { fmt, priceAtTick } from "@/lib/pools";
import { PRIVATE, planLevels, priceOfLevel, readPlan } from "@/lib/private";
import { DEFAULT_ADVANCED, type Lane, type Rules, conditionOf, contractSide, emptyLane } from "@/lib/rules";
import { useTx } from "@/lib/tx";
import { seal } from "@/lib/zama";

export const isHiddenPlan = (r?: Rules | null) => !!PRIVATE && !!r && conditionOf(r)?.toLowerCase() === PRIVATE.plans.toLowerCase();

const exit = (): Lane => ({ trigger: { kind: "card", contract: PRIVATE!.plans }, actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }], repeat: false });

/** Leave a position at one or two prices nobody can read. */
export function NewHiddenExit({ p, onDone, onCancel }: { p: Position; onDone: () => void; onCancel?: () => void }) {
  const { address } = useAccount();
  const { client, wallet } = useZama();
  const sign = useSign();
  const tx = useTx();
  const now = priceAtTick(p.pool, p.tick);
  const has = isHiddenPlan(p.rule?.rules);
  const [low, setLow] = useState<number | undefined>(Number((now * 0.92).toPrecision(5)));
  const [high, setHigh] = useState<number | undefined>(undefined);
  const wrong = (!low && !high && "Enter a price.") || (((low ?? 1) <= 0 || (high ?? 1) <= 0) && "A price must be above 0.") || (!!low && low >= now * 0.999 && "The lower price must be under today's.") || (!!high && high <= now * 1.001 && "The higher price must be above today's.") || null;
  const save = () =>
    tx
      .run(async () => {
        // both sides ask the contract, also one that is not used: which of them is, stays hidden too
        const rules: Rules = { down: exit(), up: exit() };
        const steps = has ? [] : await attachCalls(client, { id: p.id, pool: p.pool, range: [p.tickLower, p.tickUpper], rules, adv: await withMaxCost(client, { ...DEFAULT_ADVANCED }, rules), owner: address!, chainId: CHAIN_ID, subscriber: p.subscriber }, await deadline(client), sign);
        tx.say("Encrypting your prices on this device…");
        const s = await seal(client, wallet!, PRIVATE!.plans, planLevels(p.pool, low || null, high || null));
        const all = [sealPlan(p.id, s), ...steps];
        tx.plan(all);
        for (const x of all) await tx.sendStep(x);
      }, "Your hidden exit is on")
      .then((ok) => ok && onDone());
  return (
    <div className="flex flex-col gap-3 rounded-[12px] bg-[var(--line2)] p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-[12.5px] text-[var(--muted)]">
          Leave if {p.pool.base.symbol} falls to
          <Suffix value={low} suffix={p.pool.quote.symbol} onChange={(v) => setLow(Number(v) || undefined)} />
        </label>
        <label className="text-[12.5px] text-[var(--muted)]">
          Leave if it rises to (optional)
          <Suffix value={high} suffix={p.pool.quote.symbol} onChange={(v) => setHigh(Number(v) || undefined)} />
        </label>
      </div>
      <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">Then everything is withdrawn and swapped to {p.pool.quote.symbol}, at the price of that moment. Today: {fmt(now)}.{has && " Saving replaces both of your prices: one left empty is switched off."}</p>
      {wrong && <p className="text-[12px] text-[var(--amber)]">{wrong}</p>}
      <div className="flex gap-2">
        <button className="btn btn-dark" disabled={!!wrong || !wallet || tx.state.busy} onClick={save}>
          {tx.state.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Lock className="h-4 w-4" />} Hide it and switch it on
        </button>
        {onCancel && (
          <button className="btn btn-light" disabled={tx.state.busy} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      {tx.state.busy ? <AskList list={tx.state.list} /> : <TxLine state={tx.state} />}
    </div>
  );
}

/** A position's hidden exit: what its owner can do with it. */
export function HiddenPlan({ p, mine }: { p: Position; mine: boolean }) {
  const { client, wallet } = useZama();
  const tx = useTx();
  const [changing, setChanging] = useState(false);
  const check = () =>
    tx.run(async () => {
      // a side whose answer already follows from an earlier one is skipped
      let answered = false;
      for (const upper of [false, true]) {
        try {
          const yes = await checkNow(tx, client, wallet!, { kind: "plan", id: p.id, upper });
          answered = true;
          if (yes) return;
        } catch (e) {
          if (errorName(e) !== "AnswerKnown") throw e;
        }
      }
      if (!answered) throw new Error("Nothing new to ask at this price.");
    }, "Answered. The page shows what it says.");
  return (
    <div className="mt-3 flex flex-col gap-3 border-t border-[var(--line2)] pt-3 text-[13px]">
      {mine && (
        <div className="flex flex-wrap items-center gap-2">
          <Reveal
            contract={PRIVATE!.plans}
            handles={async () => (await readPlan(client, p.id)).handles}
            show={(v) => {
              const at = (side: "down" | "up") => priceOfLevel(p.pool, v[contractSide(p.pool, side) === "lower" ? 0 : 1]);
              return [at("down") && `down to ${fmt(at("down")!)}`, at("up") && `up to ${fmt(at("up")!)}`].filter(Boolean).join(" or ") + ` ${p.pool.quote.symbol}`;
            }}
          />
          <Share what="your prices" step={(to) => shareStep.plan(p.id, to)} />
          <button className="btn btn-light !py-1.5" onClick={() => setChanging((x) => !x)}>
            Change
          </button>
          <button className="btn btn-light !py-1.5" disabled={!wallet || tx.state.busy} onClick={check} title="Anyone can ask. Only the yes or no becomes public.">
            Check it now
          </button>
        </div>
      )}
      {changing && <NewHiddenExit p={p} onDone={() => setChanging(false)} onCancel={() => setChanging(false)} />}
      <TxLine state={tx.state} />
      <SeenByOthers hidden={["The prices at which it leaves", "Whether it leaves on a fall, a rise or both"]} seen={["The position and its range", "That it leaves at some hidden price, and what it does then", "After each question: whether a price was reached"]} stored={{ contract: PRIVATE!.plans, handles: async () => (await readPlan(client, p.id)).handles, key: `plan${p.id}` }} />
    </div>
  );
}
