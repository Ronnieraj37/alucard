"use client";

import { useAppKit } from "@reown/appkit/react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Loader2, Lock, LockOpen } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useAccount } from "wagmi";
import { OnBnb, Page, SeenByOthers, useZama } from "@/components/private/common";
import { TEST_LENDER_NOTE, isEmptyDesk } from "@/components/private/Loans";
import { AskList, AskPreview, Failed, TokenBox, TxLine } from "@/components/ui";
import { type Step } from "@/lib/autopilot";
import { CHAIN_ID } from "@/lib/chain";
import { DESK_ASK, FLOOR, type Plan, PENALTY_PCT, USUAL, allow, deskMaxCost, healthLevel, lenderHas, makeDesk, moveToHealth, nextDesk, openDesk, outcomes, problems, sealDesk, split } from "@/lib/desk";
import { poolState } from "@/lib/mix";
import { deadline } from "@/lib/open";
import { dollars, fmt, priceAtTick, toRaw } from "@/lib/pools";
import { LOAN_POOL, PRIVATE, TEST_LENDER, useDesks } from "@/lib/private";
import { useReturning } from "@/lib/returning";
import { useTokenBalance, useTx } from "@/lib/tx";
import { seal } from "@/lib/zama";

const STARTS = [
  { h: 1.3, name: "More", text: "Borrow more, act sooner" },
  { h: 1.5, name: "Usual", text: "Room for a normal week" },
  { h: 2, name: "Less", text: "Borrow less, act rarely" },
];
const WIDTHS = [5, 10, 20];
const MOVES = [-20, -10, 0, 10, 20];
const whole = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const pct = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n)}%`;

export default function NewLoan() {
  return (
    <OnBnb what="Loans run">
      <Form />
    </OnBnb>
  );
}

function Form() {
  const router = useRouter();
  const { address, isConnected } = useAccount();
  const { open: connect } = useAppKit();
  const returning = useReturning();
  const { client, wallet } = useZama();
  const tx = useTx();
  const pool = LOAN_POOL!;
  const [text, setText] = useState("");
  const [p, setP] = useState<Plan>({ ...USUAL, health: 1.5, protectAt: 1.2 });
  const plan = { ...p, deposit: Number(text) || 0 };
  const set = (x: Partial<Plan>) => setP((v) => ({ ...v, ...x }));
  const raw = useTokenBalance(pool.token1);
  const balance = raw === undefined ? undefined : Number(raw) / 10 ** pool.token1.decimals;
  const market = useQuery({ queryKey: ["loan-price"], queryFn: async () => priceAtTick(pool, (await poolState(client, pool)).tick) });
  const price = market.data;
  const desks = useDesks(address);
  const lender = useQuery({ queryKey: ["lender"], queryFn: () => lenderHas(client) }).data;
  const wrong = problems(plan, balance, price && typeof lender === "number" ? { bnb: lender, price } : undefined);
  const s = price && plan.deposit > 0 ? split(plan, price) : null;
  const table = price && plan.deposit > 0 ? outcomes(plan, price, MOVES) : null;

  /** Confirming takes a while: if the price has left what is on this page, the owner looks again before borrowing. */
  const stillThere = async (seen: number) => {
    const now = priceAtTick(pool, (await poolState(client, pool)).tick);
    if (Math.abs(now / seen - 1) > 0.01) throw new Error(`BNB moved to ${fmt(now, 5)} meanwhile, so the numbers here changed. Look again, then press once more: nothing was borrowed yet.`);
  };
  const submit = () =>
    tx
      .run(async () => {
        const seen = price!;
        const amount = toRaw(text, pool.token1.decimals);
        const empty = desks.data?.find(isEmptyDesk); // one that was closed is used again
        const at = empty ? { number: null, address: empty.address } : await nextDesk(client, address!);
        const before: Step[] = [...(at.number === null ? [] : [makeDesk(at.number)]), ...(await allow(client, address!, pool.token1, at.address, amount))];
        const list = [...before, ...(plan.hidden ? [DESK_ASK.seal] : []), DESK_ASK.open];
        if (plan.hidden) {
          tx.say("Encrypting your level on this device…"); // before the wallet is asked for anything
          before.push(sealDesk(at.address, await seal(client, wallet!, PRIVATE!.health, [healthLevel(plan.protectAt)])));
        }
        const cost = await deskMaxCost(client);
        tx.plan(list);
        if (await tx.canBatch()) {
          await stillThere(seen);
          await tx.sendBatch("Open the loan", [...before, await openDesk(client, at.address, plan, cost, await deadline(client))]);
        } else {
          for (const x of before) await tx.sendStep(x);
          await stillThere(seen);
          await tx.sendStep(await openDesk(client, at.address, plan, cost, await deadline(client))); // at the price of this moment
        }
        router.push(`/borrow/${at.address}`);
      }, "Your loan is open");

  const asks = [...(desks.data?.some(isEmptyDesk) ? [] : [{ ...DESK_ASK.make, first: true }]), { label: `Allow ${pool.token1.symbol}`, why: "For this amount only." }, ...(plan.hidden ? [DESK_ASK.seal] : []), DESK_ASK.open];
  const button = returning ? "Finding your wallet…" : !isConnected ? "Connect wallet" : !plan.deposit ? "Enter an amount" : "Open the loan";
  return (
    <Page>
      <Link href="/borrow" className="flex items-center gap-1 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]">
        <ArrowLeft className="h-4 w-4" /> Loans
      </Link>
      <h1 className="page-h sm">
        New <em>loan.</em>
      </h1>

      <TokenBox label="Your dollars" token={pool.token1} value={text} onChange={setText} balance={raw} dim={s ? `${dollars(s.collateral)} backs the loan, ${dollars(s.lp)} joins the borrowed BNB` : undefined} />

      <fieldset>
        <legend className="label mb-2">How much to borrow</legend>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="How much to borrow">
          {STARTS.map((x) => (
            <button key={x.h} role="radio" aria-checked={p.health === x.h} className="choice" data-on={p.health === x.h} onClick={() => set({ health: x.h, protectAt: x.h === 1.3 ? 1.15 : x.h === 1.5 ? 1.2 : 1.3 })}>
              <span className="text-[13px] font-medium text-[var(--ink)]">
                {x.name} <span className="font-normal text-[var(--muted)]">{x.h.toFixed(1)}</span>
              </span>
              <span className="text-[12px] leading-snug text-[var(--muted)]">{x.text}</span>
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="label mb-2">Range, each way</legend>
        <div className="flex gap-2">
          {WIDTHS.map((w) => (
            <button key={w} className="chip" data-on={p.widthPct === w} aria-pressed={p.widthPct === w} onClick={() => set({ widthPct: w })}>
              ±{w}%
            </button>
          ))}
        </div>
      </fieldset>

      <div className="card flex flex-col gap-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          {p.hidden ? <Lock className="h-4 w-4 text-[var(--glow)]" /> : <LockOpen className="h-4 w-4 text-[var(--muted)]" />}
          <label className="text-[14px] font-medium text-[var(--ink)]" htmlFor="protect">
            Protect at health
          </label>
          <span className="text-[15px] font-semibold tabular-nums">{p.protectAt.toFixed(2)}</span>
          <label className="ml-auto flex cursor-pointer items-center gap-2 text-[13px] text-[var(--ink2)]">
            <input type="checkbox" checked={p.hidden} onChange={(e) => set({ hidden: e.target.checked })} /> Keep it hidden
          </label>
        </div>
        <input id="protect" type="range" className="w-full accent-[var(--glow)]" min={1.05} max={Math.max(1.06, p.health - 0.05)} step={0.01} value={p.protectAt} onChange={(e) => set({ protectAt: Number(e.target.value) })} />
        <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
          If BNB rises {moveToHealth(p.health, p.protectAt).toFixed(0)}%, the position is closed and all of it goes to the loan. At {moveToHealth(p.health, 1).toFixed(0)}% it would be liquidated, and a liquidator would take {PENALTY_PCT}% extra.
          {p.hidden && ` If the hidden level cannot be read in time, a public one at ${FLOOR} still acts.`}
        </p>
        <label className="flex cursor-pointer items-start gap-2 text-[13px] text-[var(--ink2)]">
          <input type="checkbox" className="mt-0.5" checked={p.repayBelow} onChange={(e) => set({ repayBelow: e.target.checked })} />
          If BNB falls out of the range, pay the loan back with what the position has become
        </label>
      </div>

      {s && price && (
        <div className="card p-4 text-[13px]">
          <div className="grid gap-3 sm:grid-cols-3">
            <Fact label="You borrow" value={`${fmt(s.borrowed, 4)} BNB`} sub={dollars(s.borrowedUsd)} />
            <Fact label="Position" value={dollars(s.position)} sub={`${fmt(price * (1 - p.widthPct / 100), 5)} – ${fmt(price * (1 + p.widthPct / 100), 5)}`} />
            <Fact label="Backs the loan" value={dollars(s.collateral)} sub={pool.token1.symbol} />
          </div>
          {table && (
            <details className="mt-4 border-t border-[var(--line2)] pt-3">
              <summary className="cursor-pointer text-[12.5px] text-[var(--muted)]">What it is worth if BNB moves</summary>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-right text-[12.5px] tabular-nums">
                  <thead className="text-[var(--muted)]">
                    <tr>
                      <th className="py-1 text-left font-medium">BNB</th>
                      {table.map((o) => (
                        <th key={o.movePct} className="py-1 pl-3 font-medium">
                          {pct(o.movePct)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        ["This loan", "withLoan"],
                        ["Same position, no loan", "plain"],
                        ["Half BNB, half dollars", "hold"],
                      ] as const
                    ).map(([name, k]) => (
                      <tr key={k} className="border-t border-[var(--line2)]">
                        <td className="py-1.5 text-left text-[var(--ink2)]">{name}</td>
                        {table.map((o) => (
                          <td key={o.movePct} className="py-1.5 pl-3">
                            {whole(o[k])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-[12px] leading-relaxed text-[var(--muted)]">Before trading fees earned and loan interest, and without the protection acting. A loan makes the position less tied to BNB&apos;s price; it still loses when BNB moves far either way.</p>
            </details>
          )}
        </div>
      )}

      <SeenByOthers
        hidden={p.hidden ? ["The health at which your loan is protected"] : ["Nothing: this level is public"]}
        seen={["Your wallet, the loan, the position and its range", ...(p.hidden ? ["That a hidden level exists, and the public one under it", "After each question: whether the level was reached at that moment"] : ["The health at which it is protected"]), "The moment it acts"]}
      />

      {isConnected && ((market.isError && !price) || (desks.isError && !desks.data)) && <Failed text="The network did not answer." retry={() => (void market.refetch(), void desks.refetch())} busy={market.isFetching || desks.isFetching} />}
      {!!plan.deposit && isConnected && wrong.map((w) => <p key={w} role="alert" className="text-[12.5px] text-[var(--amber)]">{w}</p>)}
      <button
        className="btn btn-dark w-full !rounded-[14px] !py-3.5 !text-[15px]"
        disabled={returning || (isConnected && (!!wrong.length || tx.state.busy || !price || !desks.data || (plan.hidden && !wallet)))}
        onClick={!isConnected ? () => connect() : submit}
      >
        {tx.state.busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        {tx.state.busy ? (tx.state.list ? `Step ${tx.state.list.at + 1} of ${tx.state.list.asks.length}` : tx.state.message) : button}
      </button>
      {tx.state.busy ? (
        <AskList list={tx.state.list} />
      ) : (
        <TxLine state={tx.state} />
      )}
      {!tx.state.busy && isConnected && !wrong.length && <AskPreview asks={asks as never} />}
      {TEST_LENDER && <p className="text-[12px] leading-relaxed text-[var(--muted)]">{TEST_LENDER_NOTE}</p>}
      {CHAIN_ID === 97 && balance === 0 && !tx.state.busy && (
        <button className="btn btn-light self-center" onClick={tx.faucet}>
          Get free test dollars
        </button>
      )}
    </Page>
  );
}

export function Fact({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <div className="label mb-0.5">{label}</div>
      <div className="text-[15px] font-medium">{value}</div>
      {sub && <div className="mt-0.5 text-[12.5px] text-[var(--muted)]">{sub}</div>}
    </div>
  );
}
