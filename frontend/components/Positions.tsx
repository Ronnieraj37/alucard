"use client";

import { ChevronRight, Fuel, Plus, Wallet } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { type Abi } from "viem";
import { useAccount } from "wagmi";
import { Empty, PoolIcons, TxLine } from "@/components/ui";
import { conditionalOrdersAbi, ruleHookAbi, sharedPositionsAbi } from "@/lib/generated/abis";
import { type PlainPosition, type RulePosition, useMyPositions, usePlainPositions } from "@/lib/positions";
import { CORE, fmt, maxUsable, minUsable, priceRange } from "@/lib/pools";
import { type SharedPosition, useRefunds, useSharedPositions } from "@/lib/shared";
import { useTx } from "@/lib/tx";

export default function Positions() {
  const { address: connected } = useAccount();
  // Read-only view of any wallet: /pool?as=0x... (handy for demos)
  const [viewAs, setViewAs] = useState<string | null>(null);
  useEffect(() => setViewAs(new URLSearchParams(window.location.search).get("as")), []);
  const owner = (viewAs as `0x${string}` | null) ?? connected;
  const q = useMyPositions(owner);
  const pq = usePlainPositions(owner);
  const sq = useSharedPositions(owner);
  const rq = useRefunds(owner);
  const tx = useTx();

  const collectRefunds = () =>
    tx.run(async () => {
      for (const r of rq.data ?? [])
        for (const from of r.from)
          await tx.send(`Collect ${r.token.symbol} gas refund`, {
            address: CORE[from],
            abi: (from === "ruleHook" ? ruleHookAbi : sharedPositionsAbi) as Abi,
            functionName: "claimRefund",
            args: [r.token.address, connected],
          });
      rq.refetch();
    }, "Gas refunds collected");

  const shared = (label: string, functionName: "leave" | "claim" | "run", id: bigint) =>
    tx.run(async () => {
      await tx.send(label, { address: CORE.sharedPositions, abi: sharedPositionsAbi as Abi, functionName, args: functionName === "run" ? [id] : [id, connected] });
      sq.refetch();
    });

  const withdrawHeld = (currency: `0x${string}`) =>
    tx.run(async () => {
      await tx.send("Withdraw held payout", { address: CORE.conditionalOrders, abi: conditionalOrdersAbi as Abi, functionName: "withdraw", args: [currency, connected] });
      q.refetch();
    });

  const all = [...(q.data?.rules ?? []), ...(pq.data ?? [])];

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-4 px-4 py-8">
      <div className="mb-2 flex items-end justify-between gap-3">
        <div>
          <div className="eyebrow mb-3">Liquidity</div>
          <h1 className="page-h">Your <em>positions.</em></h1>
          {viewAs && <div className="mt-2 text-[12px] text-[var(--muted)]">Viewing {viewAs.slice(0, 6)}…{viewAs.slice(-4)} (read-only)</div>}
        </div>
        <Link href="/pool/new" className="btn btn-dark !rounded-full">
          <Plus className="h-4 w-4" /> New position
        </Link>
      </div>
      <TxLine state={tx.state} />

      {q.data?.held.map((h) => (
        <div key={h.currency} className="card flex items-center gap-3 p-3 text-[13px]">
          <Wallet className="h-4 w-4 text-[var(--amber)]" />
          {fmt(h.amount)} {h.symbol} could not be sent to your wallet and is waiting for you.
          <button className="btn btn-dark ml-auto" onClick={() => withdrawHeld(h.currency)}>
            Withdraw
          </button>
        </div>
      ))}

      {!!rq.data?.length && (
        <div className="card flex flex-wrap items-center gap-3 p-3 text-[13px]">
          <Fuel className="h-4 w-4 text-[var(--amber)]" />
          <span className="min-w-0 flex-1">
            Gas back for exits and limit orders your swaps ran: {rq.data.map((r) => `${r.amount < 1e-4 ? r.amount.toLocaleString("en-US", { maximumSignificantDigits: 3, maximumFractionDigits: 18 }) : fmt(r.amount)} ${r.token.symbol}`).join(" + ")}
          </span>
          <button className="btn btn-dark" disabled={tx.state.busy || !connected || !!viewAs} onClick={collectRefunds}>
            Collect refunds
          </button>
        </div>
      )}

      {!owner && (
        <Empty text="Connect your wallet to see your positions.">
          <a href={`/pool?as=${EXAMPLE_OWNER}`} className="btn btn-light !rounded-full">
            See live example positions
          </a>
        </Empty>
      )}
      {owner && q.isLoading && <Empty text="Loading your positions…" />}
      {owner && q.isError && !q.data && (
        <Empty text="Your positions could not be loaded: the network did not answer. This is usually brief.">
          <button className="btn btn-light !rounded-full" onClick={() => q.refetch()}>
            Try again
          </button>
        </Empty>
      )}
      {q.data && !pq.isLoading && !sq.isLoading && all.length === 0 && !sq.data?.length && (
        <Empty text="You have no positions yet.">
          <Link href="/pool/new" className="btn btn-dark !rounded-full">
            <Plus className="h-4 w-4" /> New position
          </Link>
        </Empty>
      )}

      {!!sq.data?.length && (
        <section>
          <div className="mb-2 text-[12.5px] font-medium text-[var(--muted)]">Shared exits</div>
          <div className="list">
            {sq.data.map((p) => (
              <SharedRow key={String(p.id)} p={p} busy={tx.state.busy || !connected || !!viewAs} act={shared} />
            ))}
          </div>
        </section>
      )}

      {[
        ["With a strategy", q.data?.rules ?? []],
        ["Without a strategy", pq.data ?? []],
      ].map(([title, list]) =>
        (list as (RulePosition | PlainPosition)[]).length ? (
          <section key={title as string}>
            <div className="mb-2 text-[12.5px] font-medium text-[var(--muted)]">{title as string}</div>
            <div className="list">
              {(list as (RulePosition | PlainPosition)[]).map((p) => (
                <PositionRow key={`${p.kind}-${p.id}`} p={p} />
              ))}
            </div>
          </section>
        ) : null,
      )}
      {owner && q.data && pq.isLoading && <p className="text-[12.5px] text-[var(--muted)]">Looking for positions without a strategy…</p>}
      {owner && pq.isError && <p className="text-[12.5px] text-[var(--muted)]">Positions without a strategy could not be listed right now (the network is busy).</p>}
    </div>
  );
}

/** The deployer's wallet on Sepolia: it holds the live example positions (read-only view for visitors). */
const EXAMPLE_OWNER = "0x02847D22C33f5F060Bd27e69F1a413AD44cab213";

/** A share of a position that the hook withdraws inside a swap. */
function SharedRow({ p, busy, act }: { p: SharedPosition; busy: boolean; act: (label: string, fn: "leave" | "claim" | "run", id: bigint) => void }) {
  const [lo, hi] = priceRange(p.pool, p.tickLower, p.tickUpper);
  const full = p.tickLower === minUsable(p.pool.key.tickSpacing) && p.tickUpper === maxUsable(p.pool.key.tickSpacing);
  const exits = [p.low !== null && `below ${fmt(p.low)}`, p.high !== null && `above ${fmt(p.high)}`].filter(Boolean).join(" or ");
  const status = p.ran ? { t: "Exited", c: "accent" } : p.crossed ? { t: "Waiting to exit", c: "amber" } : { t: "Active", c: "sage" };
  return (
    <div className="row flex-wrap">
      <PoolIcons pool={p.pool} />
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-medium text-[var(--ink)]">
          {p.pool.base.symbol} / {p.pool.quote.symbol} <span className="font-normal text-[var(--muted)]">{p.pool.key.fee / 10_000}%</span>
        </div>
        <div className="text-[12.5px] text-[var(--muted)]">
          {p.ran ? "To collect: " : ""}
          {fmt(p.amount0)} {p.pool.token0.symbol} + {fmt(p.amount1)} {p.pool.token1.symbol}
        </div>
        {!p.ran && (
          <div className="text-[12.5px] text-[var(--muted)]">
            {full ? "Full range" : `${fmt(lo)} – ${fmt(hi)} ${p.pool.quote.symbol}`} · exits {exits} · {(p.share * 100).toFixed(p.share < 0.1 ? 1 : 0)}% of this group
            {!p.listed && " · under $100: run by the keeper or anyone"}
          </div>
        )}
      </div>
      <span className={`pill ${status.c}`}>{status.t}</span>
      {p.ran ? (
        <button className="btn btn-dark !py-1.5" disabled={busy} onClick={() => act("Collect", "claim", p.id)}>
          Collect
        </button>
      ) : (
        <>
          {p.runnable && (
            <button className="btn btn-dark !py-1.5" disabled={busy} onClick={() => act("Exit the group", "run", p.id)}>
              Exit now
            </button>
          )}
          <button className="btn btn-light !py-1.5" disabled={busy} onClick={() => act("Leave", "leave", p.id)}>
            Leave
          </button>
        </>
      )}
    </div>
  );
}

function PositionRow({ p }: { p: RulePosition | PlainPosition }) {
  const full = p.tickLower === minUsable(p.pool.key.tickSpacing) && p.tickUpper === maxUsable(p.pool.key.tickSpacing);
  const [lo, hi] = priceRange(p.pool, p.tickLower, p.tickUpper);
  const inRange = p.tick >= p.tickLower && p.tick < p.tickUpper;
  const ready = p.kind === "rules" && (p.ready.down || p.ready.up);
  // one status, the one that matters most
  const status =
    p.kind === "rules" && ready
      ? { t: "Ready to run", c: "accent" }
      : p.kind === "rules" && p.status === "waiting"
        ? { t: "Moved", c: "blue" }
        : p.kind === "rules" && p.status === "parked"
          ? { t: `In ${p.livePool.base.symbol}/${p.livePool.quote.symbol}`, c: "blue" }
          : inRange
            ? { t: "In range", c: "sage" }
            : { t: "Out of range", c: "amber" };
  const body = (
    <div className="row">
      <PoolIcons pool={p.pool} />
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-medium text-[var(--ink)]">
          {p.pool.base.symbol} / {p.pool.quote.symbol} <span className="font-normal text-[var(--muted)]">{p.pool.key.fee / 10_000}%</span>
        </div>
        <div className="truncate text-[12.5px] text-[var(--muted)]">{full ? "Full range" : `${fmt(lo)} – ${fmt(hi)} ${p.pool.quote.symbol}`}</div>
      </div>
      <span className={`pill ${status.c}`}>{status.t}</span>
      {p.kind === "rules" && <ChevronRight className="h-4 w-4 text-[var(--muted2)]" />}
    </div>
  );
  return p.kind === "rules" ? <Link href={`/pool/${p.id}`}>{body}</Link> : body;
}
