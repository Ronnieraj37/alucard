"use client";

import { useAppKit } from "@reown/appkit/react";
import { ChevronRight, Lock, Plus } from "lucide-react";
import Link from "next/link";
import { useAccount } from "wagmi";
import { OnBnb, Page } from "@/components/private/common";
import { Empty, Failed, Loading, PoolIcons } from "@/components/ui";
import { fmt } from "@/lib/pools";
import { type Desk, LOAN_POOL, TEST_LENDER, useDesks } from "@/lib/private";
import { useReturning } from "@/lib/returning";

export const TEST_LENDER_NOTE = "Venus has no working test market for this, so the lender here is our stand-in with Venus's interface and Chainlink's prices. The same contracts pass their tests against the real Venus.";

export default function Loans() {
  return (
    <OnBnb what="Loans run">
      <List />
    </OnBnb>
  );
}

/** Nothing in it, nothing owed: an account from an earlier loan, used again for the next one. */
export const isEmptyDesk = (d: Desk) => d.id === 0n && d.debt === 0 && d.collateral < 0.01 && d.idleStable < 0.01 && d.idleBorrowed < 1e-5;

function List() {
  const { address } = useAccount();
  const { open: connect } = useAppKit();
  const returning = useReturning();
  const q = useDesks(address);
  const desks = q.data?.filter((d) => !isEmptyDesk(d)) ?? [];
  return (
    <Page>
      <div className="mb-2 flex items-end justify-between gap-3">
        <div>
          <h1 className="page-h">
            Your <em>loans.</em>
          </h1>
          <p className="page-sub max-w-[46ch]">Borrow BNB against dollars, earn fees with it, and let the position defend the loan at a level nobody can read.</p>
        </div>
        <Link href="/borrow/new" className="btn btn-dark shrink-0">
          <Plus className="h-4 w-4" /> New loan
        </Link>
      </div>
      {!address && returning && <Loading text="Finding your wallet…" />}
      {!address && !returning && (
        <Empty text="Connect your wallet to see your loans.">
          <button className="btn btn-dark" onClick={() => connect()}>
            Connect wallet
          </button>
        </Empty>
      )}
      {address && q.isLoading && <Loading text="Reading your loans…" />}
      {address && q.isError && !q.data && <Failed text="The network did not answer." retry={() => q.refetch()} busy={q.isFetching} />}
      {q.data && !desks.length && <Empty text="No loans yet." />}
      {!!desks.length && (
        <div className="list">
          {desks.map((d) => (
            <Row key={d.address} d={d} />
          ))}
        </div>
      )}
      {TEST_LENDER && <p className="text-[12px] leading-relaxed text-[var(--muted)]">{TEST_LENDER_NOTE}</p>}
    </Page>
  );
}

export function stateOf(d: Desk): { text: string; tone: string } {
  if (isEmptyDesk(d)) return { text: "Closed", tone: "muted" };
  if (d.health !== null && d.health < 1.02) return { text: "Can be liquidated", tone: "amber" };
  if (d.id && (d.down === null || d.up === null)) return { text: "Ready to protect", tone: "accent" };
  if (d.debt === 0) return { text: "Paid back", tone: "sage" };
  if (d.id && d.liquidity > 0n) return { text: "Working", tone: "sage" };
  return { text: "Protected", tone: "blue" };
}

function Row({ d }: { d: Desk }) {
  const s = stateOf(d);
  return (
    <Link href={`/borrow/${d.address}`}>
      <div className="row">
        <PoolIcons pool={LOAN_POOL!} />
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium text-[var(--ink)]">{d.debt ? `${fmt(d.debt, 4)} BNB borrowed` : "Nothing owed"}</div>
          <div className="flex items-center gap-1 truncate text-[12.5px] text-[var(--muted)]">
            {d.debt > 0 && d.health !== null ? `Health ${d.health.toFixed(2)}` : `${fmt(d.collateral, 6)} USDT backing it`}
            {d.hidden && d.liquidity > 0n && (
              <>
                {" "}
                · <Lock className="h-3 w-3" /> hidden level
              </>
            )}
          </div>
        </div>
        <span className={`pill ${s.tone}`}>{s.text}</span>
        <ChevronRight className="h-4 w-4 text-[var(--muted2)]" />
      </div>
    </Link>
  );
}
