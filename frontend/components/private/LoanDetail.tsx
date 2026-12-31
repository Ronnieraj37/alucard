"use client";

import { ArrowLeft, Lock, Pencil, Play, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useAccount } from "wagmi";
import { HealthBar, KeeperChoice, OnBnb, Page, Reveal, SeenByOthers, Share, useZama } from "@/components/private/common";
import { Backup } from "@/components/private/Backup";
import { isEmptyDesk, stateOf } from "@/components/private/Loans";
import { Fact } from "@/components/private/NewLoan";
import { Empty, Failed, Loading, Suffix, TxLine } from "@/components/ui";
import { checkNow } from "@/lib/ask";
import { type Step } from "@/lib/autopilot";
import { FLOOR, THRESHOLD, closeDesk, closeExtra, closeMins, deskMaxCost, healthLevel, protectDesk, repaysBelow, sealDesk, setDeskRule, settleDesk, sweepDesk, withdrawDesk } from "@/lib/desk";
import { sealedHealthAbi } from "@/lib/generated/abis";
import { dollars, fmt, priceRange, toRaw } from "@/lib/pools";
import { type Desk, LOAN_POOL, PRIVATE, useDesk, useMayRead } from "@/lib/private";
import { useTokenBalance, useTx } from "@/lib/tx";
import { seal } from "@/lib/zama";

export default function LoanDetail({ address }: { address: `0x${string}` }) {
  return (
    <OnBnb what="Loans run">
      <Detail address={address} />
    </OnBnb>
  );
}

function Detail({ address }: { address: `0x${string}` }) {
  const q = useDesk(address);
  if (q.isLoading) return <Page><Loading text="Reading this loan…" /></Page>;
  if (q.data === undefined) return <Page><Failed text="This loan could not be read." retry={() => q.refetch()} busy={q.isFetching} /></Page>;
  if (!q.data) return <Page><Empty text="There is no loan account at this address." /></Page>;
  return <Loan d={q.data} />;
}

function Loan({ d }: { d: Desk }) {
  const { address: me } = useAccount();
  const { client, wallet } = useZama();
  const tx = useTx();
  const pool = LOAN_POOL!;
  const mine = !!me && me.toLowerCase() === d.owner.toLowerCase();
  const mayRead = !!useMayRead(d.owner, me, PRIVATE!.health).data;
  const working = d.id !== 0n && d.liquidity > 0n;
  const s = stateOf(d);
  const [lo, hi] = priceRange(pool, d.range[0], d.range[1]);
  const [changing, setChanging] = useState(false);
  const [busyBelow, setBusyBelow] = useState(false); // a part of the page is sending something
  const busy = tx.state.busy || busyBelow;
  const bnb = useTokenBalance(pool.token0);
  const extra = useQuery({ queryKey: ["close-extra", d.address, String(d.liquidity), d.debt], enabled: mine && d.debt > 0, queryFn: () => closeExtra(client, d) }).data;
  const poor = !!extra && bnb !== undefined && toRaw(extra * 1.001, 18) > bnb;
  const act = (step: Step, done: string) => tx.run(() => tx.sendStep(step), done);
  const idle = d.idleStable >= 0.01 || (d.idleBorrowed >= 1e-5 && d.debt > 0);
  const over = d.debt === 0 && !working;

  const close = () =>
    tx.run(async () => {
      const [extra, mins] = [await closeExtra(client, d), await closeMins(client, d)];
      await tx.sendStep(closeDesk(d.address, me!, toRaw(extra, 18), mins));
    }, "Closed. Everything is in your wallet.");
  const check = () => tx.run(async () => tx.say((await checkNow(tx, client, wallet!, { kind: "desk", desk: d.address, upper: d.up !== "SideOff", round: d.round }, !!d.keeper)) ? "Reached" : "Not reached"), "Answered. The page shows what it says.");
  const known = d.yesAt ? `your level is at or above ${d.yesAt.toFixed(3)}` : d.noAt ? `your level is under ${d.noAt.toFixed(3)}` : "nothing about your level yet";

  const levelHandle = async () => [(await client.readContract({ address: PRIVATE!.health, abi: sealedHealthAbi, functionName: "guardOf", args: [d.address] }))[0] as `0x${string}`];
  const checkButton = d.up !== null && (
    <button className="btn btn-light self-start !py-1.5" disabled={!wallet || busy} onClick={check} title={d.keeper ? "Only you can read the answer." : "Anyone can ask. Only the yes or no becomes public."}>
      Check it now
    </button>
  );
  return (
    <Page>
      <Link href="/borrow" className="flex items-center gap-1 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]">
        <ArrowLeft className="h-4 w-4" /> Loans
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="page-h sm">
          {d.debt ? (
            <>
              {fmt(d.debt, 4)} BNB <em>borrowed</em>
            </>
          ) : (
            <>
              Nothing <em>owed</em>
            </>
          )}
        </h1>
        <span className={`pill ${s.tone}`}>{s.text}</span>
      </div>

      {d.debt > 0 && (
        <div className="card p-4">
          <div className="mb-3 flex items-baseline gap-2">
            <span className="text-[13px] text-[var(--muted)]">Health</span>
            <span className="text-[24px] font-medium tabular-nums">{d.health === null ? "—" : isFinite(d.health) ? d.health.toFixed(2) : "∞"}</span>
            {d.health === null && <span className="text-[12.5px] text-[var(--amber)]">No fresh price right now, so nothing runs.</span>}
          </div>
          <HealthBar health={d.health} protectAt={!d.hidden && working ? d.protectBelow : null} />
        </div>
      )}

      <div className="card grid gap-3 p-4 sm:grid-cols-3">
        <Fact label="Backs the loan" value={`${fmt(d.collateral, 6)} ${pool.token1.symbol}`} />
        <Fact label="Owed" value={`${fmt(d.debt, 4)} BNB`} sub={d.debt ? dollars(d.debtUsd) : undefined} />
        <Fact label={working ? "Position's range" : "Position"} value={working ? `${fmt(lo)} – ${fmt(hi)}` : "Closed"} sub={d.id ? `Uniswap #${d.id}` : undefined} />
      </div>

      {working && (
        <div className="card flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            {d.hidden ? <Lock className="h-4 w-4 text-[var(--glow)]" /> : <ShieldCheck className="h-4 w-4 text-[var(--sage)]" />}
            <span className="font-semibold">{d.hidden ? "Protected at a hidden level" : `Protected at ${d.protectBelow.toFixed(2)}`}</span>
            {mine && (
              <button className="btn btn-light ml-auto !py-1.5" onClick={() => setChanging((x) => !x)}>
                <Pencil className="h-3.5 w-3.5" /> Change
              </button>
            )}
          </div>
          <p className="text-[13px] leading-relaxed text-[var(--ink2)]">When it is reached, the position closes and all of it goes to the loan. Anyone can press the button then, a keeper too; none of them can take the money.</p>
          {d.hidden && (mine || mayRead) && (
            <div className="flex flex-wrap items-center gap-2">
              <Reveal
                contract={PRIVATE!.health}
                owner={d.owner}
                handles={levelHandle}
                show={([v]) => `${mine ? "Your" : "The"} level: ${(Number(v) / 1e18).toFixed(2)}`}
              />
              {checkButton}
              {mine && <Share contract={PRIVATE!.health} what="the hidden level of every loan of yours" path={`/borrow/${d.address}`} />}
            </div>
          )}
          {d.hidden && !mine && !mayRead && checkButton}
          {changing && <Change d={d} locked={busy} onDone={() => setChanging(false)} />}
          {(d.up === null || d.down === null) && (
            <button className="btn btn-dark" disabled={!me || busy} onClick={() => act(protectDesk(d.address, d.up === null, me!), "Done. The position now backs the loan.")}>
              <Play className="h-4 w-4" /> Protect it now
            </button>
          )}
        </div>
      )}

      {idle && d.debt > 0 && (
        <div className="card flex flex-wrap items-center gap-3 p-4 text-[13px]">
          <span className="flex-1">
            {[d.idleStable >= 0.01 && `${fmt(d.idleStable, 6)} ${pool.token1.symbol}`, d.idleBorrowed >= 1e-5 && `${fmt(d.idleBorrowed, 4)} BNB`].filter(Boolean).join(" + ")} arrived and can help the loan.
          </span>
          <button className="btn btn-dark" disabled={!me || busy} onClick={() => act(settleDesk(d.address), "It backs your loan now")}>
            Use it
          </button>
        </div>
      )}

      {d.debt > 0 && <Backup desk={d.address} health={d.health} debtUsd={d.debtUsd} locked={tx.state.busy} onBusy={setBusyBelow} />}
      {mine && d.debt > 0 && d.health !== null && d.health > 1.3 && <TakeOut d={d} locked={busy} />}

      {d.hidden && !isEmptyDesk(d) && <KeeperChoice owner={d.owner} mine={mine} />}
      {!isEmptyDesk(d) && <SeenByOthers
        hidden={d.hidden ? ["The health at which it is protected"] : ["Nothing: this level is public"]}
        seen={["The loan, the position and who owns them", ...(d.hidden ? [`A public level under it: ${d.floor.toFixed(2)}`, `From the answers so far: ${known}`] : [])]}
        stored={d.hidden ? { contract: PRIVATE!.health, handles: levelHandle, key: d.address } : undefined}
      />}

      {mine ? (
        <div className="flex flex-wrap items-center gap-3">
          {isEmptyDesk(d) ? (
            <Link href="/borrow/new" className="btn btn-dark">
              New loan
            </Link>
          ) : over ? (
            <button className="btn btn-dark" disabled={busy} onClick={() => (d.collateral > 0.01 ? close() : act(sweepDesk(d.address, me!), "Sent to your wallet"))}>
              Take everything out
            </button>
          ) : (
            <button className="btn btn-danger" disabled={busy || poor} onClick={close}>
              Close and pay back
            </button>
          )}
          {!!extra && <span className={`text-[12.5px] ${poor ? "text-[var(--amber)]" : "text-[var(--muted)]"}`}>{poor ? `Closing needs ${fmt(extra, 4)} BNB from your wallet, more than it has. Add backup money instead, or protect it.` : `Takes about ${fmt(extra, 4)} BNB from your wallet; what is not used comes back.`}</span>}
          <TxLine state={tx.state} />
        </div>
      ) : (
        <>
          <TxLine state={tx.state} />
          <p className="text-[12px] text-[var(--muted)]">Read-only: only its owner can change it. Anyone can add to it, or protect it when it is time.</p>
        </>
      )}
    </Page>
  );
}

/** A new level: hidden ones replace what others have learned about the old one. */
function Change({ d, locked, onDone }: { d: Desk; locked: boolean; onDone: () => void }) {
  const { client, wallet } = useZama();
  const tx = useTx();
  const [level, setLevel] = useState(d.hidden ? 1.2 : d.protectBelow || 1.2);
  const [hidden, setHidden] = useState(true);
  const bad = !(level > FLOOR && d.health !== null && level < d.health - 0.02);
  const save = () =>
    tx
      .run(async () => {
        if (hidden) {
          tx.say("Encrypting your level on this device…");
          await tx.sendStep(sealDesk(d.address, await seal(client, wallet!, PRIVATE!.health, [healthLevel(level)])));
          if (d.hidden) return; // the rule already asks for it
        }
        await tx.sendStep(setDeskRule(d.address, { repayBelow: await repaysBelow(client, d.id), hidden, protectAt: level }, await deskMaxCost(client)));
      }, "Changed")
      .then((ok) => ok && onDone());
  return (
    <div className="flex flex-col gap-2 rounded-[12px] bg-[var(--line2)] p-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-36">
          <Suffix value={level} suffix="health" onChange={(v) => setLevel(Number(v))} />
        </div>
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> Keep it hidden
        </label>
        <button className="btn btn-dark ml-auto !py-1.5" disabled={bad || locked || tx.state.busy || (hidden && !wallet)} onClick={save}>
          Save
        </button>
      </div>
      {d.health === null ? <p className="text-[12px] text-[var(--amber)]">There is no fresh price right now to check a level against. Try again soon.</p> : bad && <p className="text-[12px] text-[var(--amber)]">Choose a level above {FLOOR} and under today&apos;s health.</p>}
      <TxLine state={tx.state} />
    </div>
  );
}

function TakeOut({ d, locked }: { d: Desk; locked: boolean }) {
  const { address } = useAccount();
  const tx = useTx();
  const [amount, setAmount] = useState(0);
  // what leaves health at 1.2, and above the level at which the position would close; the lender itself would allow less room
  const keep = Math.max(1.2, d.hidden ? 0 : d.protectBelow + 0.05);
  const most = Math.max(0, d.collateral - (keep * d.debtUsd) / THRESHOLD);
  if (most < 1) return null;
  return (
    <details className="card p-4 text-[13px]">
      <summary className="cursor-pointer font-medium">Take some dollars out</summary>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <div className="w-44">
          <Suffix value={amount || undefined} suffix={LOAN_POOL!.token1.symbol} onChange={(v) => setAmount(Number(v) || 0)} />
        </div>
        <button className="btn btn-light" disabled={!(amount > 0) || amount > most || locked || tx.state.busy} onClick={() => tx.run(() => tx.sendStep(withdrawDesk(d.address, amount, address!)), "In your wallet")}>
          Take out
        </button>
        <span className="text-[12px] text-[var(--muted)]">Up to {fmt(Math.floor(most), 6)} keeps the health at {keep.toFixed(2)}.{d.hidden && " If your hidden level is above that, taking this much out sets it off."}</span>
      </div>
      <TxLine state={tx.state} />
    </details>
  );
}
