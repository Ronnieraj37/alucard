"use client";

// A position whose strategy the hook runs inside swaps: the same page as PositionDetail, read from SharedPositions.
import { ArrowLeft, Play, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { type Abi } from "viem";
import { useAccount } from "wagmi";
import { Wrap } from "@/components/PositionDetail";
import RunsBy from "@/components/RunsBy";
import { Empty, PoolIcons, TxLine } from "@/components/ui";
import { sharedPositionsAbi } from "@/lib/generated/abis";
import { CORE, fmt, maxUsable, minUsable, priceAtTick, priceRange } from "@/lib/pools";
import { rulesOfExit } from "@/lib/route";
import { type LaneId, describeLane, laneTitle } from "@/lib/rules";
import { useSharedPositions } from "@/lib/shared";
import { useTx } from "@/lib/tx";

export default function SharedDetail({ id }: { id: bigint }) {
  const router = useRouter();
  const { address } = useAccount();
  const [viewAs, setViewAs] = useState<`0x${string}` | null>(null);
  useEffect(() => setViewAs(new URLSearchParams(window.location.search).get("as") as `0x${string}` | null), []);
  const owner = viewAs ?? address;
  const q = useSharedPositions(owner);
  const tx = useTx();
  const p = q.data?.find((x) => x.id === id);

  if (!owner) return <Wrap><Empty text="Connect your wallet to see this position." /></Wrap>;
  if (q.isLoading) return <Wrap><Empty text="Loading…" /></Wrap>;
  if (q.isError && !p) return <Wrap><Empty text="Couldn't load this position. Check your connection and try again." /></Wrap>;
  if (!p) return <Wrap><Empty text="This position is closed or does not exist." /></Wrap>;

  const { pool } = p;
  const full = p.tickLower === minUsable(pool.key.tickSpacing) && p.tickUpper === maxUsable(pool.key.tickSpacing);
  const [lo, hi] = priceRange(pool, p.tickLower, p.tickUpper);
  const price = priceAtTick(pool, p.tick);
  const inRange = p.tick >= p.tickLower && p.tick < p.tickUpper;
  const rules = rulesOfExit(pool, p.low, p.high, [p.tickLower, p.tickUpper]);
  const mine = !!address && (!viewAs || viewAs.toLowerCase() === address.toLowerCase());
  const badge = p.ran ? { t: "Exited", c: "var(--glow)" } : inRange ? { t: "In range", c: "var(--sage)" } : { t: "Out of range", c: "var(--amber)" };
  const amounts = `${fmt(p.amount0)} ${pool.token0.symbol} + ${fmt(p.amount1)} ${pool.token1.symbol}`;
  const line = p.ran
    ? "Your strategy ran. Collect your tokens below."
    : p.crossed
      ? "An exit price was passed: the next swap, or anyone, can run it now."
      : `${inRange ? "In range, earning fees." : "Out of range: not earning fees."}${p.listed ? " Every swap in this pool checks your exit." : ""}`;

  const send = (label: string, functionName: "leave" | "claim" | "run", done: string) =>
    tx.run(async () => {
      await tx.send(label, { address: CORE.sharedPositions, abi: sharedPositionsAbi as Abi, functionName, args: functionName === "run" ? [id] : [id, address] });
      if (functionName === "run") q.refetch();
      else router.push("/pool");
    }, done);

  return (
    <Wrap>
      <Link href={viewAs ? `/pool?as=${viewAs}` : "/pool"} className="flex items-center gap-1 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]">
        <ArrowLeft className="h-4 w-4" /> Positions
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <PoolIcons pool={pool} />
        <h1 className="page-h sm">
          {pool.base.symbol} / {pool.quote.symbol}
        </h1>
        <span className="rounded bg-[var(--line2)] px-1.5 py-0.5 text-[11px] font-semibold">{pool.key.fee / 10_000}%</span>
        <span className="text-[12px] font-semibold" style={{ color: badge.c }}>● {badge.t}</span>
        <span className="text-[12px] text-[var(--muted)]">#s{String(p.id)}</span>
      </div>

      <p className="-mt-1 text-[14px] text-[var(--ink2)]">{line}</p>

      <div className="card grid gap-3 p-4 sm:grid-cols-3">
        <div>
          <div className="label mb-0.5">{p.ran ? "To collect" : "Liquidity"}</div>
          <div className="text-[14px]">{amounts}</div>
        </div>
        <div>
          <div className="label mb-0.5">Range</div>
          <div className="text-[14px]">{full ? "Full range" : `${fmt(lo)} – ${fmt(hi)} ${pool.quote.symbol}`}</div>
        </div>
        <div>
          <div className="label mb-0.5">Now</div>
          <div className="text-[14px]">
            1 {pool.base.symbol} = {fmt(price)} {pool.quote.symbol}
          </div>
        </div>
      </div>

      <div className="card p-4">
        <div className="mb-3 flex items-center gap-2">
          <Sparkles className="h-4 w-4" />
          <div className="font-semibold">Strategy</div>
          {!p.ran && <span className="text-[12px] text-[var(--muted)]">· to change it, withdraw and add it again</span>}
        </div>
        <div className="flex flex-col divide-y divide-[var(--line2)]">
          {(["down", "up"] as LaneId[]).map((lane) => (
            <div key={lane} className="py-2.5 text-[13px] first:pt-0">
              <span className={`mb-1 inline-block rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${lane === "up" ? "bg-[var(--sage-lt)] text-[var(--sage)]" : "bg-[var(--rose-lt)] text-[var(--rose)]"}`}>{laneTitle(pool, lane, rules[lane])}</span>
              <div>{describeLane(pool, lane, rules[lane]) ?? <span className="text-[var(--muted)]">Nothing happens.</span>}</div>
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-col gap-2 border-t border-[var(--line2)] pt-3">
          <RunsBy route={{ by: "hook", lowerLevel: 0, upperLevel: 0, low: p.low, high: p.high }} quote={pool.quote.symbol} />
          {!p.ran && !p.listed && <div className="text-[12px] text-[var(--amber)]">Its group is under $100, so swaps skip it: the keeper, or anyone, runs it.</div>}
        </div>
      </div>

      {mine ? (
        <div className="flex flex-wrap items-center gap-3">
          {p.ran ? (
            <button className="btn btn-dark" disabled={tx.state.busy} onClick={() => send("Collect", "claim", "Sent to your wallet")}>
              Collect
            </button>
          ) : (
            <>
              {p.runnable && (
                <button className="btn btn-dark" disabled={tx.state.busy} onClick={() => send("Run this step", "run", "Done")}>
                  <Play className="h-3.5 w-3.5" /> Run now
                </button>
              )}
              <button className="btn btn-danger" disabled={tx.state.busy} onClick={() => send("Withdraw everything", "leave", "Withdrawn to your wallet")}>
                Withdraw everything
              </button>
            </>
          )}
          <TxLine state={tx.state} />
        </div>
      ) : (
        <p className="text-[12px] text-[var(--muted)]">Read-only: only the owner can withdraw.</p>
      )}
    </Wrap>
  );
}
