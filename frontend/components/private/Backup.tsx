"use client";

import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useAccount } from "wagmi";
import { CopyAddress } from "@/components/private/common";
import { Suffix, TxLine } from "@/components/ui";
import { THRESHOLD, sendStable, settleDesk } from "@/lib/desk";
import { fmt, toRaw } from "@/lib/pools";
import { LOAN_POOL } from "@/lib/private";
import { COINS, type Coin } from "@/lib/topup";
import { useTokenBalance, useTx } from "@/lib/tx";

/** More dollars behind the loan. Any wallet can add them, so the one you are known by need not. */
export function Backup({ desk, health, debtUsd, locked, onBusy }: { desk: `0x${string}`; health: number | null; debtUsd: number; locked: boolean; onBusy: (b: boolean) => void }) {
  const { address } = useAccount();
  const tx = useTx();
  useEffect(() => onBusy(tx.state.busy), [onBusy, tx.state.busy]);
  const [sent, setSent] = useState(false); // it is in the loan account, and only has to be used: never send it twice
  const token = LOAN_POOL!.token1;
  const [way, setWay] = useState<"wallet" | "far">("wallet");
  const [amount, setAmount] = useState(0);
  const raw = useTokenBalance(token);
  const short = raw !== undefined && amount > 0 && toRaw(amount, token.decimals) > raw;
  const after = health !== null && isFinite(health) && debtUsd > 0 && amount > 0 ? health + (amount * THRESHOLD) / debtUsd : null;
  const add = () =>
    tx.run(async () => {
      if (!sent) {
        await tx.sendStep(sendStable(desk, amount));
        setSent(true);
        setAmount(0);
      }
      await tx.sendStep(settleDesk(desk));
      setSent(false);
    }, "Added. It backs the loan now.");
  return (
    <details className="card p-4 text-[13px]">
      <summary className="cursor-pointer font-medium text-[var(--ink)]">Add backup money</summary>
      <div className="mt-3 flex flex-col gap-3">
        <div className="flex gap-2" role="radiogroup" aria-label="Where it comes from">
          <button role="radio" aria-checked={way === "wallet"} className="chip" data-on={way === "wallet"} onClick={() => setWay("wallet")}>
            A wallet
          </button>
          <button role="radio" aria-checked={way === "far"} className="chip" data-on={way === "far"} onClick={() => setWay("far")}>
            Zcash or another coin
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-44">
            <Suffix value={amount || undefined} suffix={token.symbol} onChange={(v) => setAmount(Number(v) || 0)} />
          </div>
          {way === "wallet" && (
            <button className="btn btn-dark" disabled={!address || (!sent && (!(amount > 0) || short)) || tx.state.busy || locked} onClick={add}>
              {sent ? "It arrived: use it for the loan" : "Add from this wallet"}
            </button>
          )}
          {short && way === "wallet" && <span className="text-[12px] text-[var(--amber)]">Not enough {token.symbol} in this wallet.</span>}
          {after && !(short && way === "wallet") && <span className="text-[12.5px] text-[var(--muted)]">Health {health!.toFixed(2)} → {after.toFixed(2)}</span>}
        </div>
        {way === "wallet" ? (
          <>
            <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">Or send test {token.symbol} to the loan&apos;s own address from any wallet. It can only help the loan or go to its owner, whoever sends it.</p>
            <CopyAddress address={desk} />
          </>
        ) : (
          <Far usd={amount} />
        )}
        <TxLine state={tx.state} />
      </div>
    </details>
  );
}

/** Paying in Zcash through NEAR Intents: a live price, and why it stops there on a testnet. */
function Far({ usd }: { usd: number }) {
  const [coin, setCoin] = useState<Coin>("ZEC");
  const q = useQuery({
    queryKey: ["topup", coin, Math.round(usd)],
    enabled: usd >= 5,
    refetchInterval: 60_000,
    queryFn: async () => {
      const r = (await (await fetch("/api/topup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ usd, coin }) })).json()) as { ok: boolean; error?: string; pay: number; seconds: number | null };
      if (!r.ok) throw new Error(r.error);
      return r;
    },
  });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        {(Object.keys(COINS) as Coin[]).map((c) => (
          <button key={c} className="chip" data-on={c === coin} aria-pressed={c === coin} onClick={() => setCoin(c)}>
            {COINS[c].name}
          </button>
        ))}
      </div>
      <p className="text-[13px] text-[var(--ink2)]" aria-live="polite">
        {usd < 5 ? (
          "Enter an amount to see today's price."
        ) : q.isFetching && !q.data ? (
          <span className="inline-flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Asking NEAR Intents…
          </span>
        ) : q.data ? (
          <>
            ${Math.round(usd).toLocaleString("en-US")} costs about <b>{fmt(q.data.pay, 4)} {coin}</b> right now{q.data.seconds ? `, and takes about ${Math.max(1, Math.round(q.data.seconds / 60))} min` : ""}.
          </>
        ) : (
          (q.error as Error)?.message
        )}
      </p>
      <p className="rounded-[10px] bg-[var(--amber-lt)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--amber)]">
        A real price, but only a preview. NEAR Intents pays out real money on BNB Chain itself, and this loan is on the testnet. Do not send real coins to its address.
      </p>
      <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">Sent from a shielded Zcash address, the payment does not show which wallet of yours it came from. That it arrived, and how much, is public.</p>
    </div>
  );
}
