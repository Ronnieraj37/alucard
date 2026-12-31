"use client";

import { Check as Tick, ExternalLink, Loader2, ShieldCheck, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { OnBnb, Page, useZama } from "@/components/private/common";
import { explorerAddress, explorerTx } from "@/lib/chain";
import { type Check, PROOF, checks, titleOf } from "@/lib/proof";
import { POOLS } from "@/lib/pools";
import { emptyLane } from "@/lib/rules";
import { pack } from "@/lib/share";
import { explain } from "@/lib/tx";

const DOLLARS = POOLS.find((p) => /USD/.test(p.base.symbol) && /USD/.test(p.quote.symbol));
/** A new position with everything filled in: a hidden timer of a minute, then everything comes back. */
const READY = `/pool/new?p=${DOLLARS ? pack({ pool: DOLLARS, price: 1, range: { loPct: -2, hiPct: 2 }, rules: { hidden: true, down: { trigger: { kind: "timer", hours: 1 / 60 }, actions: [{ kind: "withdraw", pct: 100 }], repeat: false }, up: emptyLane() } }) : ""}`;

/** What anyone can check of the hidden parts, without a wallet. */
export default function Proof() {
  return (
    <OnBnb what="Hidden plans and orders run">
      <Page>
        <div className="mb-2">
          <h1 className="page-h">
            Check it <em>yourself.</em>
          </h1>
          <p className="page-sub max-w-[62ch]">No wallet, nothing to sign. Your browser asks BNB Chain and Zama&apos;s access list directly, not us.</p>
        </div>
        <Checks />
        <Recorded />
        <TryIt />
      </Page>
    </OnBnb>
  );
}

function Checks() {
  const { client } = useZama();
  const [list, setList] = useState<Check[]>([]);
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setList([]);
    setError(null);
    setState("busy");
    try {
      for await (const c of checks(client)) setList((l) => [...l, c]);
      setState("done");
    } catch (e) {
      setError(explain(e));
      setState("idle");
    }
  };
  const good = list.filter((c) => c.ok).length;
  return (
    <section className="card flex flex-col gap-3 p-4 text-[13px]" aria-live="polite">
      <div className="flex flex-wrap items-center gap-3">
        <ShieldCheck className="h-4 w-4 text-[var(--glow)]" />
        <span className="flex-1 font-medium text-[var(--ink)]">{state === "done" ? `${good} of ${list.length} checks hold` : "Can anyone read what is hidden?"}</span>
        <button className="btn btn-dark" onClick={run} disabled={state === "busy"}>
          {state === "busy" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {state === "busy" ? "Checking…" : list.length ? "Check again" : "Check now"}
        </button>
      </div>
      {!list.length && state !== "busy" && <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">It looks at the contracts, tries to read the newest hidden plan and order as a stranger, and looks up every recorded transaction.</p>}
      {!!list.length && (
        <ul className="flex flex-col gap-1.5 border-t border-[var(--line2)] pt-3">
          {list.map((c, i) => (
            <li key={i} className="flex items-start gap-2">
              {c.ok ? <Tick className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sage)]" aria-label="holds" /> : <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--rose)]" aria-label="does not hold" />}
              <span className="flex-1 text-[var(--ink2)]">{c.what}</span>
              {c.href && <Out href={c.href.tx ? explorerTx(c.href.tx) : explorerAddress(c.href.address!)} />}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-[12.5px] text-[var(--rose)]">{error}</p>}
    </section>
  );
}

const Out = ({ href }: { href: string }) => (
  <a href={href} target="_blank" rel="noreferrer" className="mt-0.5 shrink-0 text-[var(--muted)] hover:text-[var(--ink)]" aria-label="See it on the explorer">
    <ExternalLink className="h-3.5 w-3.5" />
  </a>
);

function Recorded() {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="!font-sans text-[12.5px] font-medium text-[var(--muted)]">{PROOF ? `Recorded on ${new Date(PROOF.recordedAt).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}` : "A recorded run"}</h2>
      {!PROOF && <p className="card p-4 text-[13px] text-[var(--ink2)]">Not recorded for these contracts yet.</p>}
      {PROOF?.runs.map((r) => (
        <div key={titleOf(r)} className="card flex flex-col gap-3 p-4 text-[13px]">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="font-medium text-[var(--ink)]">{titleOf(r)}</span>
            <span className="text-[var(--muted)]">{r.seconds} s from the question to the action</span>
          </div>
          <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">Our own test, so we can say what was hidden: {r.secret}. It was set to be due right away, so it shows the path, not a move of the market.</p>
          <ol className="flex flex-col gap-1.5 border-t border-[var(--line2)] pt-3">
            {r.steps.map((s, i) => (
              <li key={s.what} className="flex items-start gap-2">
                <span className="w-4 shrink-0 text-right tabular-nums text-[var(--muted)]">{i + 1}</span>
                <span className="flex-1 text-[var(--ink2)]">{s.what}</span>
                <Out href={explorerTx(s.tx)} />
              </li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}

function TryIt() {
  return (
    <section className="card flex flex-col gap-3 p-4 text-[13px]">
      <h2 className="!font-sans font-medium text-[var(--ink)]">See one act in a few minutes</h2>
      <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">This one needs a wallet with a little test BNB for fees. The tokens are free: press Faucet at the top, on a wide screen.</p>
      <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[var(--ink2)]">
        <li>
          Open <Link className="underline underline-offset-4" href={READY}>this ready-made position</Link>: two test dollars, and a hidden plan that withdraws after a minute. Put in 20 of each.
        </li>
        <li>Press “Open with this plan”. Everyone sees what the plan does, nobody when.</li>
        <li>After two minutes press “Check it now”. Zama&apos;s key holders sign one answer, and the plan runs.</li>
      </ol>
    </section>
  );
}
