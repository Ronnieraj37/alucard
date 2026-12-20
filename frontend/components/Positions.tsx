"use client";

import { useAppKit } from "@reown/appkit/react";
import { ChevronRight, CircleCheck, Plus, Search, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { type Abi, encodeFunctionData, isAddress } from "viem";
import { useAccount } from "wagmi";
import { Empty, PoolIcons, TxLine } from "@/components/ui";
import { autopilotAbi } from "@/lib/generated/abis";
import { useFinished } from "@/lib/history";
import { type Position, usePortfolio } from "@/lib/positions";
import { CORE, fmt, isFull, priceRange } from "@/lib/pools";
import { LANES, atPrices, describeLane } from "@/lib/rules";
import { useTx } from "@/lib/tx";

export default function Positions() {
  const { address: connected } = useAccount();
  const { open: connect } = useAppKit();
  // Read-only view of any wallet: /pool?as=0x...
  const [viewAs, setViewAs] = useState<string | null>(null);
  useEffect(() => setViewAs(new URLSearchParams(window.location.search).get("as")), []);
  const badView = viewAs !== null && !isAddress(viewAs);
  const owner = badView ? undefined : ((viewAs as `0x${string}` | null) ?? connected);
  const q = usePortfolio(owner);
  const tx = useTx();
  const data = q.data;

  const collect = (h: NonNullable<typeof data>["held"][number]) =>
    tx.run(async () => {
      const args = h.from === "poolManager" ? [[BigInt(h.token.address)], connected] : [h.token.address, connected];
      const call = { to: CORE.autopilot, data: encodeFunctionData({ abi: autopilotAbi as Abi, functionName: h.from === "poolManager" ? "cashOut" : "withdraw", args }), value: 0n };
      await tx.sendStep({ label: `Take ${h.token.symbol} to your wallet`, call });
    }, "Sent to your wallet");

  const withRule = data?.positions.filter((p) => p.rule) ?? [];
  // closed by a plan and not open any more: otherwise a position whose stop ran would simply be missing here
  const finished = useFinished(owner).data?.filter((f) => data && ![...data.positions, ...data.others].some((p) => p.id === f.id)) ?? [];
  // the second position of a plan that was taken off holds about nothing: it is named at the end, not shown as a position
  const isEmpty = (p: Position) => !p.rule && p.usd !== null && p.usd < 0.01;
  const without = data?.positions.filter((p) => !p.rule && !isEmpty(p)) ?? [];
  const others = [...(data?.others ?? []), ...(data?.positions.filter(isEmpty).map((p) => ({ id: p.id, why: "holds less than a cent, left from a plan. You can ignore it." })) ?? [])];

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-4 px-4 py-8">
      <div className="mb-2 flex items-end justify-between gap-3">
        <div>
          <h1 className="page-h">
            Your <em>positions.</em>
          </h1>
          {viewAs !== null && (
            <div className="mt-2 text-[12px] text-[var(--muted)]">
              {badView ? "That is not a wallet address." : `Viewing ${viewAs.slice(0, 6)}…${viewAs.slice(-4)} (read-only).`}{" "}
              <Link href="/pool" className="underline hover:text-[var(--ink)]" onClick={() => setViewAs(null)}>
                {connected ? "Back to my wallet" : "Leave"}
              </Link>
            </div>
          )}
        </div>
        <Link href="/pool/new" className="btn btn-dark !rounded-full">
          <Plus className="h-4 w-4" /> New position
        </Link>
      </div>
      <TxLine state={tx.state} />

      {data?.held.map((h) => (
        <div key={`${h.token.address}${h.from}`} className="card flex items-center gap-3 p-3 text-[13px]">
          <Wallet className="h-4 w-4 shrink-0 text-[var(--amber)]" />
          <span className="min-w-0 flex-1">
            {fmt(h.amount)} {h.token.symbol} {h.from === "poolManager" ? "is waiting in Uniswap, in your name." : "could not be sent to your wallet and is kept for you."}
          </span>
          <button className="btn btn-dark" disabled={tx.state.busy || !connected || !!viewAs} onClick={() => collect(h)}>
            Take it out
          </button>
        </div>
      ))}

      {!owner && !badView && (
        <Empty text="Connect your wallet to see your Uniswap positions, including the ones you opened elsewhere.">
          <button className="btn btn-dark !rounded-full" onClick={() => connect()}>
            Connect wallet
          </button>
        </Empty>
      )}
      {owner && q.isLoading && <Empty text="Looking for your Uniswap positions…" />}
      {owner && q.isError && !data && (
        <Empty text="Your positions could not be loaded: the network did not answer. This is usually brief.">
          <button className="btn btn-light !rounded-full" onClick={() => q.refetch()}>
            Try again
          </button>
        </Empty>
      )}
      {data && !withRule.length && !without.length && !data.others.length && (
        <Empty text="No open Uniswap v4 positions in this wallet.">
          <Link href="/pool/new" className="btn btn-dark !rounded-full">
            <Plus className="h-4 w-4" /> New position
          </Link>
        </Empty>
      )}

      {!!withRule.length && (
        <section>
          <div className="mb-2 text-[12.5px] font-medium text-[var(--muted)]">With a plan</div>
          <div className="list">
            {withRule.map((p) => (
              <Row key={String(p.id)} p={p} as={viewAs} />
            ))}
          </div>
        </section>
      )}
      {!!without.length && (
        <section>
          <div className="mb-2 text-[12.5px] font-medium text-[var(--muted)]">Without a plan. Select one to add it</div>
          <div className="list">
            {without.map((p) => (
              <Row key={String(p.id)} p={p} as={viewAs} />
            ))}
          </div>
        </section>
      )}
      {!!finished.length && (
        <section>
          <div className="mb-2 text-[12.5px] font-medium text-[var(--muted)]">Closed by a plan</div>
          <div className="list">
            {finished.slice(0, 5).map((f) => (
              <Link key={String(f.id)} href={`/pool/${f.id}`}>
                <div className="row">
                  <CircleCheck className="h-5 w-5 shrink-0 text-[var(--sage)]" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-medium text-[var(--ink)]">Position #{String(f.id)}</div>
                    <div className="text-[12.5px] text-[var(--muted)]">{new Date(f.at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long" })}</div>
                  </div>
                  <span className="text-[13.5px] tabular-nums text-[var(--ink2)]">about {short(f.received)}</span>
                  <ChevronRight className="h-4 w-4 text-[var(--muted2)]" />
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
      {!!others.length && (
        <details className="text-[12.5px] text-[var(--muted)]">
          <summary className="cursor-pointer">
            {others.length} more position{others.length > 1 ? "s" : ""}, empty or not supported by plans yet
          </summary>
          <ul className="mt-2 flex flex-col gap-1">
            {others.map((o) => (
              <li key={String(o.id)}>
                #{String(o.id)}: {o.why}
              </li>
            ))}
          </ul>
        </details>
      )}
      {owner && <ById />}
    </div>
  );
}

/** Any position by its number, for one that the list did not find. */
function ById() {
  const router = useRouter();
  const [id, setId] = useState("");
  const ok = /^\d{1,30}$/.test(id.trim());
  return (
    <form
      className="mt-2 flex items-center gap-2 text-[12.5px] text-[var(--muted)]"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) router.push(`/pool/${id.trim()}`);
      }}
    >
      <label htmlFor="by-id">Missing one? Open it by its ID:</label>
      <input id="by-id" className="input !w-28 !py-1.5" inputMode="numeric" placeholder="e.g. 43143" value={id} onChange={(e) => setId(e.target.value)} />
      <button className="btn btn-light !p-2" disabled={!ok} aria-label="Open this position">
        <Search className="h-3.5 w-3.5" />
      </button>
    </form>
  );
}

const short = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: n < 100 ? 2 : 0 })}`;

function Row({ p, as }: { p: Position; as: string | null }) {
  const r = p.rule;
  const full = isFull(p.pool, p.tickLower, p.tickUpper);
  const [lo, hi] = priceRange(p.pool, p.tickLower, p.tickUpper);
  const inRange = p.tick >= p.tickLower && p.tick < p.tickUpper;
  // one status, the one that matters most
  const status = r?.broken
    ? { t: "Needs you", c: "amber" }
    : r && (r.ready.down || r.ready.up)
      ? { t: "Ready to run", c: "accent" }
      : r?.status === "waiting"
        ? { t: "Waiting in tokens", c: "blue" }
        : r?.status === "parked"
          ? { t: `In ${r.livePool.base.symbol}/${r.livePool.quote.symbol}`, c: "blue" }
          : inRange
            ? { t: "In range", c: "sage" }
            : { t: "Out of range", c: "amber" };
  const text = r && LANES.map((l) => describeLane(p.pool, l, r.rules[l], r.rules.plan)).find(Boolean);
  return (
    <Link href={`/pool/${p.id}${as ? `?as=${as}` : ""}`}>
      <div className="row">
        <PoolIcons pool={p.pool} />
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium text-[var(--ink)]">
            {p.pool.base.symbol} / {p.pool.quote.symbol} <span className="font-normal text-[var(--muted)]">{p.pool.key.fee / 10_000}%</span>
          </div>
          <div className="truncate text-[12.5px] text-[var(--muted)]">{text ? atPrices(p.pool, text, [lo, hi]) : full ? "Full range" : `${fmt(lo)} – ${fmt(hi)} ${p.pool.quote.symbol}`}</div>
        </div>
        {p.usd !== null && <span className="text-[13.5px] tabular-nums text-[var(--ink2)]">{short(p.usd)}</span>}
        <span className={`pill ${status.c}`}>{status.t}</span>
        <ChevronRight className="h-4 w-4 text-[var(--muted2)]" />
      </div>
    </Link>
  );
}
