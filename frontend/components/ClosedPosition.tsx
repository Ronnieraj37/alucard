"use client";

import { ArrowLeft, ArrowUpRight, Plus } from "lucide-react";
import Link from "next/link";
import { useAccount } from "wagmi";
import { Empty, PoolIcons, TokenIcon } from "@/components/ui";
import { explorerTx } from "@/lib/chain";
import { type Past, usePast } from "@/lib/history";
import { fmt } from "@/lib/pools";

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (t: number) => new Date(t * 1000).toLocaleString(undefined, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

/** A position that is gone: what closed it, and what its owner received. */
export default function ClosedPosition({ id }: { id: bigint }) {
  const { address } = useAccount();
  const q = usePast(id, true);
  const p = q.data;
  if (q.isLoading) return <Empty text="Looking up what happened to this position…" />;
  if (q.isError) return <Empty text="This position is closed. Its history could not be loaded right now: try again in a moment." />;
  if (!p) return <Empty text={`There is no position #${id} yet. Check the number.`} />;

  const mine = !!address && address.toLowerCase() === p.owner?.toLowerCase();
  const who = mine ? "your" : "its owner's";
  const [title, line] = words(p, who);
  return (
    <>
      <Link href="/pool" className="flex items-center gap-1 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]">
        <ArrowLeft className="h-4 w-4" /> Positions
      </Link>
      <div className="card flex flex-col gap-5 p-5 sm:p-6">
        <div className="flex items-center gap-3 text-[13px] text-[var(--muted)]">
          {p.pool && <PoolIcons pool={p.pool} />}
          <span>
            {p.pool && `${p.pool.base.symbol} / ${p.pool.quote.symbol} · `}Uniswap #{String(id)}
          </span>
        </div>
        <div>
          <h1 className="text-[24px] font-semibold leading-tight tracking-tight">{title}</h1>
          <p className="mt-2 text-[14.5px] leading-relaxed text-[var(--ink2)]">{line}</p>
        </div>

        {(p.got.length > 0 || p.usd) && (
          <div>
            <div className="label mb-2">{mine ? "You received" : "Its owner received"}</div>
            {/* what arrived. The event's dollars are from before the last swap, so they only stand in where nothing else is known */}
            <ul className="flex flex-col gap-2">
              {p.got.map(([t, n]) => (
                <li key={t.address} className="flex items-center gap-2.5 text-[24px] font-semibold tabular-nums leading-tight">
                  <TokenIcon symbol={t.symbol} size={26} /> {fmt(n)} {t.symbol}
                </li>
              ))}
              {!p.got.length && p.usd && <li className="text-[24px] font-semibold tabular-nums leading-tight">about {usd(p.usd.received)}</li>}
              {p.gotEth && (
                <li className="flex items-center gap-2 text-[14px] text-[var(--ink2)]">
                  <TokenIcon symbol="ETH" /> any ETH from it went straight to the wallet
                </li>
              )}
            </ul>
          </div>
        )}

        {(p.rule || p.usd || p.at) && (
          <dl className="flex flex-col gap-2 border-t border-[var(--line2)] pt-4 text-[13.5px]">
            {p.at && <Line k="When" v={when(p.at)} />}
            {p.rule && <Line k="What was set" v={p.rule} />}
            {p.usd && <Line k="Taken for it" v={`${p.usd.gas < 0.005 ? "under $0.01" : usd(p.usd.gas)} for gas and ${usd(p.usd.fee)} our fee, from what it moved`} />}
          </dl>
        )}

        <div className="flex flex-wrap gap-2">
          {p.newId ? (
            <Link href={`/pool/${p.newId}`} className="btn btn-dark">
              Go to position #{String(p.newId)}
            </Link>
          ) : (
            <Link href="/pool/new" className="btn btn-dark">
              <Plus className="h-4 w-4" /> New position
            </Link>
          )}
          {p.tx && (
            <a className="btn btn-light" href={explorerTx(p.tx)} target="_blank" rel="noreferrer">
              View transaction <ArrowUpRight className="h-4 w-4" />
            </a>
          )}
        </div>
      </div>
    </>
  );
}

function words(p: Past, who: string): [string, string] {
  if (p.how === "moved") return ["This position was re-ranged", "Its strategy followed the price: it closed this range and opened a new one around the price, with the same money."];
  if (p.how === "strategy") return [ran(p.title), `It did what was set and sent everything to ${who} wallet. Nothing is left in this position.`];
  if (p.how === "owner") return ["This position was withdrawn", `Everything in it went to ${who} wallet.`];
  return ["This position is closed", "It was closed or emptied outside Alucard, so there is no record of it here."];
}

/** "If WETH falls" as something that happened. */
function ran(title?: string): string {
  const m = title?.match(/^If (\S+) (falls|rises)$/);
  return m ? `${m[1]} ${m[2] === "falls" ? "fell" : "rose"}, so the strategy ran` : "The strategy ran";
}

const Line = ({ k, v }: { k: string; v: string }) => (
  <div className="flex gap-4">
    <dt className="w-24 shrink-0 text-[var(--muted)]">{k}</dt>
    <dd className="min-w-0 flex-1 text-[var(--ink2)]">{v}</dd>
  </div>
);
