"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Bot, Play, RefreshCw } from "lucide-react";
import { type Abi, type PublicClient, encodeFunctionData } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import { CHAIN_ID } from "@/lib/chain";
import { Empty, TxLine } from "@/components/ui";
import { autopilotAbi, scannerAbi } from "@/lib/generated/abis";
import { CORE } from "@/lib/pools";
import { liveLanes, liveSide, loadPosition } from "@/lib/positions";
import { LANES, describeLane, describeWhen } from "@/lib/rules";
import { useTx } from "@/lib/tx";
import { KEEPER_MARGIN_PCT } from "@/lib/facts";

type Item = { id: bigint; upper: boolean; text: string; label: string };
const call = (functionName: string, args: readonly unknown[]) => ({ to: CORE.autopilot, data: encodeFunctionData({ abi: autopilotAbi as Abi, functionName, args }), value: 0n });

/** Anyone can run a rule once its condition is true, and is paid the gas and a margin by its owner. */
export default function Keeper() {
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  const { address } = useAccount();
  const tx = useTx();
  const q = useQuery({
    queryKey: ["keeper"],
    enabled: !!client,
    refetchInterval: 15_000,
    queryFn: async () => {
      const open = Number(await client.readContract({ address: CORE.autopilot, abi: autopilotAbi, functionName: "count" }));
      const ready: Item[] = [];
      const pokes: Item[] = [];
      for (let from = 0; from < open; from += 100) {
        const due = await client.readContract({ address: CORE.scanner, abi: scannerAbi, functionName: "scan", args: [CORE.autopilot, BigInt(from), 100n] });
        for (const d of due) {
          if (!(d.runLower || d.runUpper || d.pokeLower || d.pokeUpper)) continue;
          const p = await loadPosition(client, d.id);
          if (!p || !("pool" in p) || !p.rule) continue;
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
      return { open, ready, pokes };
    },
  });

  // one transaction each: each pays its gas and a margin to you
  const runAll = () =>
    tx.run(async () => {
      for (const r of q.data?.ready ?? []) await tx.sendStep({ label: `Run #${r.id}`, call: call("run", [r.id, r.upper, address]) });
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
          <div className="page-sub mt-3">Anyone can run a step that is ready. Its owner pays you the gas and {KEEPER_MARGIN_PCT}% on top. Our bot does it too, but on testnet it runs on one computer and can be off for a while. You can run them yourself, or <Link href="/docs#keepers" className="underline">run your own with one command</Link>.</div>
        </div>
        <button className="btn btn-light ml-auto !p-2" onClick={() => q.refetch()} title="Refresh">
          <RefreshCw className={`h-4 w-4 ${q.isFetching ? "animate-spin" : ""}`} />
        </button>
      </div>
      <div className="text-[12.5px] font-medium text-[var(--muted)]">{q.data ? `${q.data.ready.length} ready to run · ${q.data.open} watched` : q.isError ? (
          <>
            The network did not answer.{" "}
            <button className="underline hover:text-[var(--ink)]" onClick={() => q.refetch()}>
              Try again
            </button>
          </>
        ) : (
          "Checking…"
        )}</div>
      {q.data && q.data.ready.length === 0 && <Empty text="Nothing to run right now. Steps show up here the moment their condition is true." />}
      {!!q.data?.ready.length && (
        <div className="list">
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
      {!!q.data?.ready.length && (
        <button className="btn btn-dark !rounded-[14px] !py-3" disabled={!address || tx.state.busy} onClick={runAll}>
          <Play className="h-4 w-4" /> {address ? "Run all ready steps" : "Connect a wallet to run them"}
        </button>
      )}
      {!!q.data?.pokes.length && (
        <div className="card flex flex-col gap-2 p-4 text-[13px]">
          <div className="font-medium text-[var(--ink)]">To update ({q.data.pokes.length})</div>
          <div className="text-[12.5px] text-[var(--muted)]">Trailing stops and holds need someone to record the price as it moves. No tokens move.</div>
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
