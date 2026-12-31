"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Bot, Play, RefreshCw } from "lucide-react";
import { type Abi, type PublicClient, encodeFunctionData } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import { CHAIN_ID } from "@/lib/chain";
import { Empty, Failed, Loading, TxLine } from "@/components/ui";
import { autopilotAbi, scannerAbi } from "@/lib/generated/abis";
import { CORE } from "@/lib/pools";
import { liveLanes, liveSide, loadPosition } from "@/lib/positions";
import { LANES, describeLane, describeWhen } from "@/lib/rules";
import { useTx } from "@/lib/tx";
import { KEEPER_LOOKS, KEEPER_MARGIN_PCT } from "@/lib/facts";
import { useReturning } from "@/lib/returning";
import { fillOrder, protectDesk } from "@/lib/desk";
import { type RawOrder, PRIVATE, orderOf } from "@/lib/private";
import { hiddenOrdersAbi, loanDesksAbi, privateLensAbi, sealedPlansAbi } from "@/lib/generated/abis";
import { type Step } from "@/lib/autopilot";

type Item = { id: bigint; upper: boolean; text: string; label: string };
const call = (functionName: string, args: readonly unknown[]) => ({ to: CORE.autopilot, data: encodeFunctionData({ abi: autopilotAbi as Abi, functionName, args }), value: 0n });

type PrivateItem = { key: string; title: string; text: string; step: (me: `0x${string}`) => Step };
/** Loans whose protection is due, hidden orders that can trade, and hidden plans that only run through their own contract. */
async function privateDue(client: PublicClient): Promise<{ items: PrivateItem[]; desks: Set<string>; watched: number }> {
  if (!PRIVATE) return { items: [], desks: new Set(), watched: 0 };
  const [nDesks, nOrders, nRules] = await Promise.all([
    client.readContract({ address: PRIVATE.desks, abi: loanDesksAbi, functionName: "count" }),
    client.readContract({ address: PRIVATE.orders, abi: hiddenOrdersAbi, functionName: "count" }),
    client.readContract({ address: CORE.autopilot, abi: autopilotAbi, functionName: "count" }),
  ]);
  const items: PrivateItem[] = [];
  const desks = new Set<string>();
  let watched = 0;
  for (let i = 0n; i < nDesks; i += 50n)
    for (const d of await client.readContract({ address: PRIVATE.lens, abi: privateLensAbi, functionName: "desks", args: [PRIVATE.desks, PRIVATE.health, i, 50n] })) {
      desks.add(d.desk.toLowerCase());
      if (d.id === 0n || d.liquidity === 0n) continue;
      const upper = d.whyUpper === "0x00000000";
      if (upper || d.whyLower === "0x00000000") items.push({ key: d.desk, title: `Loan ${d.desk.slice(0, 6)}…${d.desk.slice(-4)}`, text: "Close its position and use the money for the loan", step: (me) => protectDesk(d.desk, upper, me) });
    }
  for (let i = 1n; i <= nOrders; i += 50n)
    for (const o of await client.readContract({ address: PRIVATE.lens, abi: privateLensAbi, functionName: "orders", args: [PRIVATE.orders, i, 50n] })) {
      const x = orderOf(o as RawOrder);
      if (x?.status !== "open") continue;
      watched++;
      if (x.due) items.push({ key: `o${o.id}`, title: `Hidden order #${o.id}`, text: `${x.sell.symbol} to ${x.buy.symbol}: ${Math.round(x.due * 100)}% of its deposit is due`, step: (me) => fillOrder(o.id, x.dueRise, me) });
    }
  for (let i = 0n; i < nRules; i += 50n)
    for (const p of await client.readContract({ address: PRIVATE.lens, abi: privateLensAbi, functionName: "plans", args: [PRIVATE.plans, i, 50n] })) {
      // the others are ordinary rules once their condition is known to be true: the list above has them
      const upper = p.upper.due && p.upper.follows;
      if (!upper && !(p.lower.due && p.lower.follows)) continue;
      const call = (me: `0x${string}`) => ({ to: PRIVATE!.plans, data: encodeFunctionData({ abi: sealedPlansAbi, functionName: "run", args: [p.id, upper, me] }), value: 0n });
      items.push({ key: `p${p.id}`, title: `Position #${p.id}`, text: "Its hidden conditions are met: open the next range", step: (me) => ({ label: "Run the plan", call: call(me) }) });
    }
  return { items, desks, watched };
}

/** Anyone can run a rule once its condition is true, and is paid the gas and a margin by its owner. */
export default function Keeper() {
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  const { address } = useAccount();
  const returning = useReturning();
  const tx = useTx();
  const q = useQuery({
    queryKey: ["keeper"],
    enabled: !!client,
    refetchInterval: 15_000,
    queryFn: async () => {
      const priv = await privateDue(client);
      const open = Number(await client.readContract({ address: CORE.autopilot, abi: autopilotAbi, functionName: "count" }));
      const ready: Item[] = [];
      const pokes: Item[] = [];
      for (let from = 0; from < open; from += 100) {
        const due = await client.readContract({ address: CORE.scanner, abi: scannerAbi, functionName: "scan", args: [CORE.autopilot, BigInt(from), 100n] });
        for (const d of due) {
          if (!(d.runLower || d.runUpper || d.pokeLower || d.pokeUpper)) continue;
          const p = await loadPosition(client, d.id);
          if (!p || !("pool" in p) || !p.rule || priv.desks.has(p.owner.toLowerCase())) continue; // a loan's position runs through its loan
          const lanes = liveLanes(p.rule);
          for (const lane of LANES) {
            if (!lanes[lane].trigger) continue;
            const upper = liveSide({ ...p.rule, pool: p.pool }, lane);
            const text = p.rule.status === "home" ? (describeLane(p.pool, lane, lanes[lane], p.rule.rules.plan) ?? "") : `${describeWhen(p.pool, lane, lanes[lane])}: come back`;
            const item = { id: d.id, upper, text, label: p.pool.label };
            if (p.rule.ready[lane]) ready.push(item);
            else if (upper ? d.pokeUpper : d.pokeLower) pokes.push(item);
          }
        }
      }
      return { open: open + priv.watched, ready, pokes, priv: priv.items };
    },
  });

  const count = (q.data?.ready.length ?? 0) + (q.data?.priv.length ?? 0);
  // one transaction each: each pays its gas and a margin to you
  const runAll = () =>
    tx.run(async () => {
      for (const r of q.data?.ready ?? []) await tx.sendStep({ label: `Run #${r.id}`, call: call("run", [r.id, r.upper, address]) });
      for (const x of q.data?.priv ?? []) await tx.sendStep(x.step(address!));
    }, "All ready steps ran. Their payments are in your wallet.");

  // pokes move a trailing stop's best price and start holds; they are not paid
  const pokeAll = () =>
    tx.run(async () => {
      for (const r of q.data?.pokes ?? []) await tx.sendStep({ label: `Update #${r.id}`, call: call("poke", [r.id, r.upper]) });
    }, "Updated.");

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-4 px-4 py-8">
      <div className="flex items-start gap-3">
        <div>
          <h1 className="page-h">The <em>keeper.</em></h1>
          <div className="page-sub mt-3">Run a step that is ready and get its gas back, plus {KEEPER_MARGIN_PCT}%. Our own testnet bot only looks {KEEPER_LOOKS}: <Link href="/docs#keepers" className="underline">run yours</Link>.</div>
        </div>
        <button className="btn btn-light ml-auto !p-2" onClick={() => q.refetch()} title="Refresh" aria-label="Refresh">
          <RefreshCw className={`h-4 w-4 ${q.isFetching ? "animate-spin" : ""}`} />
        </button>
      </div>
      {q.data ? (
        <div className="text-[12.5px] font-medium text-[var(--muted)]">{`${count} ready to run · ${q.data.open} watched`}</div>
      ) : q.isError ? (
        <Failed text="The network did not answer." retry={() => q.refetch()} busy={q.isFetching} />
      ) : (
        <Loading text="Checking every plan…" />
      )}
      {q.data && !count && <Empty text="Nothing to run right now." />}
      {!!count && q.data && (
        <div className="list">
          {q.data.priv.map((x) => (
            <div key={x.key} className="row">
              <Bot className="h-4 w-4 shrink-0 text-[var(--glow)]" />
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-medium text-[var(--ink)]">{x.title}</div>
                <div className="truncate text-[12.5px] text-[var(--muted)]">{x.text}</div>
              </div>
              <span className="pill accent">Ready</span>
            </div>
          ))}
          {q.data.ready.map((r) => (
            <div key={`${r.id}-${r.upper}`} className="row">
              <Bot className="h-4 w-4 shrink-0 text-[var(--glow)]" />
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-medium text-[var(--ink)]">
                  #{String(r.id)} · {r.label}
                </div>
                <div className="truncate text-[12.5px] text-[var(--muted)]">{r.text}</div>
              </div>
              <span className="pill accent">Ready</span>
            </div>
          ))}
        </div>
      )}
      {!!count && (
        <button className="btn btn-dark !rounded-[14px] !py-3" disabled={!address || tx.state.busy} onClick={runAll}>
          <Play className="h-4 w-4" /> {address ? "Run all ready steps" : returning ? "Finding your wallet…" : "Connect a wallet to run them"}
        </button>
      )}
      {!!q.data?.pokes.length && (
        <div className="card flex flex-col gap-2 p-4 text-[13px]">
          <div className="font-medium text-[var(--ink)]">To update ({q.data.pokes.length})</div>
          <div className="text-[12.5px] text-[var(--muted)]">Records the price for trailing stops and holds. No tokens move.</div>
          {q.data.pokes.map((r) => (
            <div key={`p-${r.id}-${r.upper}`} className="text-[var(--muted)]">
              #{String(r.id)} · {r.label}: {r.text}
            </div>
          ))}
          <button className="btn btn-light" disabled={!address || tx.state.busy} onClick={pokeAll}>
            <RefreshCw className="h-4 w-4" /> Update them
          </button>
        </div>
      )}
      <TxLine state={tx.state} />
    </div>
  );
}
