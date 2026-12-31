"use client";

import { useQuery } from "@tanstack/react-query";
import { Eye, EyeOff, Loader2, Pencil, Play } from "lucide-react";
import { useState } from "react";
import { type Abi, encodeFunctionData } from "viem";
import { useAccount } from "wagmi";
import { KeeperChoice, SeenByOthers, Share, useZama } from "@/components/private/common";
import { TxLine } from "@/components/ui";
import { checkNow } from "@/lib/ask";
import { errorName } from "@/lib/errors";
import { sealedPlansAbi } from "@/lib/generated/abis";
import { askedPrice, unhide } from "@/lib/hidden";
import { type Position } from "@/lib/positions";
import { fmt } from "@/lib/pools";
import { PRIVATE, planHandles, readPlan, useKeeper, useMayRead } from "@/lib/private";
import { type Rules, LANES, describeLane, markBackIn } from "@/lib/rules";
import { explain, useTx } from "@/lib/tx";
import { reveal } from "@/lib/zama";

/** A position's hidden plan: what its owner can do with it, and what everybody else knows. */
export function HiddenPlan({ p, mine, onEdit }: { p: Position; mine: boolean; onEdit: (r: Rules) => void }) {
  const { address } = useAccount();
  const { client, wallet } = useZama();
  const tx = useTx();
  const keeper = useKeeper(p.owner).data;
  const mayRead = mine || !!useMayRead(p.owner, address, PRIVATE!.plans).data;
  const state = useQuery({ queryKey: ["hiddenplan", String(p.id)], enabled: !!client, queryFn: () => readPlan(client, p.id), refetchInterval: 20_000 }).data;
  const handles = () => planHandles(client, p.owner, p.id);
  const stored = useQuery({ queryKey: ["hiddenlevels", String(p.id), p.owner], enabled: !!client && mayRead, queryFn: handles }).data;
  const [shown, setShown] = useState<Rules | null>(null);
  const [reading, setReading] = useState<{ busy?: boolean; error?: string }>({});

  /** Decrypt the levels with one signature, here only. */
  const open = async (): Promise<Rules | null> => {
    if (shown) return shown;
    setReading({ busy: true });
    try {
      const r = markBackIn(p.pool, unhide(p.pool, p.rule!.rules, await reveal(client, wallet!, PRIVATE!.plans, await handles(), p.owner)), [p.tickLower, p.tickUpper]);
      setShown({ ...r, hidden: true });
      setReading({});
      return { ...r, hidden: true };
    } catch (e) {
      const m = explain(e);
      setReading({ error: /cancelled/.test(m) ? m : "Zama did not answer. It is stored safely: try again in a few minutes." });
      return null;
    }
  };
  const check = () =>
    tx.run(async () => {
      // a side whose answer already follows from an earlier one is skipped
      let answered = false;
      for (const upper of [false, true]) {
        try {
          const yes = await checkNow(tx, client, wallet!, { kind: "plan", id: p.id, upper, plan: state!.plan }, !!keeper);
          answered = true;
          if (yes) return;
        } catch (e) {
          if (errorName(e) !== "AnswerKnown") throw e;
        }
      }
      if (!answered) throw new Error("Nothing new to ask right now.");
    }, "Answered. The page shows what it says.");
  const due = state?.lower.due ? false : state?.upper.due ? true : null;
  const run = () =>
    tx.run(
      () => tx.sendStep({ label: "Run the plan", call: { to: PRIVATE!.plans, data: encodeFunctionData({ abi: sealedPlansAbi as Abi, functionName: "run", args: [p.id, due!, address!] }), value: 0n } }),
      "Done",
    );

  const learned = !state?.priced
    ? []
    : ([["lower", state.lower], ["upper", state.upper]] as const).flatMap(([side, s]) => (s.no ? [`Asked at ${fmt(askedPrice(p.pool, s.no, side === "upper"))} ${p.pool.quote.symbol} (${side} side): not yet`] : []));
  const lines = shown && LANES.map((l) => describeLane(p.pool, l, shown[l], shown.plan)).filter(Boolean);
  const back = shown?.plan && LANES.map((l) => describeLane(p.pool, l, shown.plan!.back[l], shown.plan)).filter(Boolean);

  return (
    <div className="mt-3 flex flex-col gap-3 border-t border-[var(--line2)] pt-3 text-[13px]">
      {mine && stored && !stored.length && <p className="rounded-[12px] bg-[var(--amber-lt)] px-3 py-2 text-[var(--amber)]">No conditions are stored yet, so this plan never acts. Take it off and add it again.</p>}
      {lines && (
        <div className="flex items-start gap-3 rounded-[12px] bg-[var(--line2)] p-3">
          <div className="flex flex-1 flex-col gap-1.5">
            {[...lines, ...(back ?? [])].map((t) => (
              <p key={t}>{t}</p>
            ))}
            <p className="text-[12px] text-[var(--muted)]">{mine ? "Only you see this, on this device." : "Its owner lets you read this."}</p>
          </div>
          <button className="text-[var(--muted)] hover:text-[var(--ink)]" onClick={() => setShown(null)} aria-label="Hide it again">
            <EyeOff className="h-4 w-4" />
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {due !== null && (
          <button className="btn btn-dark !py-1.5" disabled={!address || tx.state.busy} onClick={run} title="Its hidden condition is met. Anyone can run it.">
            <Play className="h-3.5 w-3.5" /> Run now
          </button>
        )}
        {mayRead && !!stored?.length && !shown && (
              <button className="btn btn-light !py-1.5" onClick={() => void open()} disabled={!wallet || reading.busy} title="One signature. Nothing is sent to the chain.">
                {reading.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Eye className="h-3.5 w-3.5" />} {reading.busy ? "Reading…" : "Show me"}
              </button>
        )}
        {mine && !!stored?.length && (
          <>
            {p.rule!.status === "home" && (
              <button className="btn btn-light !py-1.5" disabled={!wallet || reading.busy} onClick={async () => { const r = await open(); if (r) onEdit(r); }}>
                <Pencil className="h-3.5 w-3.5" /> Change
              </button>
            )}
            <Share contract={PRIVATE!.plans} what="every hidden plan of yours" path={`/pool/${p.id}`} />
            <button className="btn btn-light !py-1.5" disabled={!wallet || !state || tx.state.busy} onClick={check} title={keeper ? "Only you can read the answer." : "Anyone can ask. Only the yes or no becomes public."}>
              Check it now
            </button>
          </>
        )}
      </div>
      {reading.error && <p className="text-[12px] text-[var(--rose)]">{reading.error}</p>}
      <TxLine state={tx.state} />
      <KeeperChoice owner={p.owner} mine={mine} />
      <SeenByOthers
        hidden={["Which conditions it uses, and their numbers", "Whether they are joined by “and” or “or”", "Whether one side is used or both"]}
        seen={[
          "The position and its range",
          "What it does when it acts" + (p.rule?.rules.down.repeat || p.rule?.rules.up.repeat ? ", and that it repeats at most once an hour" : ""),
          keeper ? "That questions are asked, but not the answers" : "Every answer: due, or not yet",
          ...(keeper ? [] : learned),
        ]}
        stored={{ contract: PRIVATE!.plans, handles, key: `plan${p.id}` }}
      />
    </div>
  );
}
