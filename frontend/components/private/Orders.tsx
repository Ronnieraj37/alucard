"use client";

import { useAppKit } from "@reown/appkit/react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownUp, Loader2 } from "lucide-react";
import { useState } from "react";
import { useAccount } from "wagmi";
import { OnBnb, Page, Reveal, SeenByOthers, Share, useZama } from "@/components/private/common";
import { AskList, Empty, Failed, Loading, Menu, PoolIcons, Suffix, TokenBox, TxLine } from "@/components/ui";
import { checkNow } from "@/lib/ask";
import { allow, cancelOrder, fillOrder, placeOrder, shareStep } from "@/lib/desk";
import { poolState } from "@/lib/mix";
import { POOLS, type Pool, fmt, pctForTicks, priceAtTick, toRaw } from "@/lib/pools";
import { type Order, PRIVATE, TICK_BASE, levelAt, orderHandle, priceOfLevel, roomFor, useOrders } from "@/lib/private";
import { useReturning } from "@/lib/returning";
import { useTokenBalance, useTx } from "@/lib/tx";
import { seal } from "@/lib/zama";

const ENDS = [
  { days: 1, name: "1 day" },
  { days: 7, name: "1 week" },
  { days: 30, name: "1 month" },
  { days: 0, name: "Never" },
];

export default function Orders() {
  return (
    <OnBnb what="Hidden orders run">
      <Page>
        <div className="mb-2">
          <h1 className="page-h">
            Hidden <em>orders.</em>
          </h1>
          <p className="page-sub max-w-[62ch]">Buy or sell at your price. Nobody can read that price before the market gets there.</p>
        </div>
        <NewOrder />
        <Mine />
      </Page>
    </OnBnb>
  );
}

function NewOrder() {
  const { address, isConnected } = useAccount();
  const { open: connect } = useAppKit();
  const returning = useReturning();
  const { client, wallet } = useZama();
  const tx = useTx();
  const [pool, setPool] = useState<Pool>(POOLS[0]);
  const [picking, setPicking] = useState(false);
  const [selling, setSelling] = useState(true); // sells the base token; false: buys it
  const [amount, setAmount] = useState("");
  const [priceText, setPriceText] = useState("");
  const [slippage, setSlippage] = useState(1);
  const [days, setDays] = useState(30);
  const [tip, setTip] = useState(0);
  const [sell, buy] = selling ? [pool.base, pool.quote] : [pool.quote, pool.base];
  const balance = useTokenBalance(sell);
  const market = useQuery({ queryKey: ["order-pool", pool.index], enabled: !!client, queryFn: () => poolState(client, pool) });
  const state = market.data;
  const now = state ? priceAtTick(pool, state.tick) : null;
  const price = Number(priceText) || 0;
  const n = Number(amount) || 0;
  // sell higher or buy lower: a limit order. The other way round: a stop
  const limit = !!now && (selling ? price > now : price < now);
  const zeroForOne = sell.address === pool.token0.address;
  const raw = n > 0 ? toRaw(amount, sell.decimals) : 0n;
  const room = state && raw > 0n ? roomFor({ zeroForOne, rising: limit === zeroForOne, amount: raw, tip: tip < n ? toRaw(tip, sell.decimals) : 0n, market: BigInt(state.tick + TICK_BASE) }, pool, state) : 0;
  const large = limit && room > slippage * 100;
  const short = balance !== undefined && raw > balance;
  const close = !!now && price > 0 && Math.abs(price / now - 1) < 0.002;

  const submit = () =>
    tx
      .run(async () => {
        const steps = await allow(client, address!, sell, PRIVATE!.orders, raw);
        tx.say("Encrypting your price on this device…");
        const s = await seal(client, wallet!, PRIVATE!.orders, [levelAt(pool, price, limit === zeroForOne)]);
        const place = placeOrder({ pool, sell, limit, amount: raw, tip: toRaw(tip, sell.decimals), slippagePct: slippage, expiry: days ? Math.floor(Date.now() / 1000) + days * 86_400 : 0 }, s);
        tx.plan([...steps, place]);
        if (steps.length && (await tx.canBatch())) await tx.sendBatch("Place the hidden order", [...steps, place]);
        else for (const x of [...steps, place]) await tx.sendStep(x);
      }, "Your order is waiting")
      .then((ok) => ok && (setAmount(""), setPriceText("")));

  const ready = n > 0 && tip < n && price > 0 && !short && !close && !!now && !!wallet;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <button className="flex w-full items-center gap-3 rounded-[12px] bg-[var(--paper)] px-4 py-3 text-left shadow-[inset_0_0_0_1px_var(--line2)]" onClick={() => setPicking(true)} aria-haspopup="listbox" aria-expanded={picking}>
            <PoolIcons pool={pool} />
            <span className="font-semibold">{pool.label}</span>
            <span className="ml-auto text-[13px] tabular-nums text-[var(--muted)]">{now ? `${fmt(now)} ${pool.quote.symbol}` : "…"}</span>
          </button>
          {picking && (
            <Menu
              anchored
              items={POOLS}
              current={pool}
              onClose={() => setPicking(false)}
              onPick={(p) => (setPool(p), setPriceText(""), setAmount(""), setTip(0), setPicking(false))}
              render={(p) => (
                <>
                  <PoolIcons pool={p} /> <span className="font-semibold">{p.label}</span>
                </>
              )}
            />
          )}
        </div>
        <button className="btn btn-light !p-3" onClick={() => (setSelling((x) => !x), setAmount(""), setPriceText(""), setTip(0))} aria-label={selling ? `Buy ${pool.base.symbol} instead` : `Sell ${pool.base.symbol} instead`}>
          <ArrowDownUp className="h-4 w-4" />
        </button>
      </div>
      <TokenBox label={selling ? "You sell" : "You pay"} token={sell} value={amount} onChange={setAmount} balance={balance} />
      <div className="rounded-[12px] bg-[var(--paper)] p-4 shadow-[inset_0_0_0_1px_var(--line2)]">
        <label className="mb-1 block text-[13px] text-[var(--muted)]" htmlFor="order-price">
          When 1 {pool.base.symbol} is
        </label>
        <div className="flex items-center gap-3">
          <input
            id="order-price"
            className="min-w-0 flex-1 bg-transparent text-[30px] font-medium outline-none placeholder:text-[var(--muted2)]"
            placeholder={now ? fmt(now * (selling ? 1.05 : 0.95), 4).replace(/,/g, "") : "0"}
            inputMode="decimal"
            value={priceText}
            onChange={(e) => {
              const v = e.target.value.replace(",", ".");
              if (/^\d*\.?\d*$/.test(v)) setPriceText(v);
            }}
          />
          <span className="text-[15px] font-semibold">{pool.quote.symbol}</span>
        </div>
        <div className="mt-1 text-[12.5px] text-[var(--muted)]">{now && price > 0 ? `${Math.abs((price / now - 1) * 100).toFixed(1)}% ${price > now ? "above" : "below"} today` : "Only you can read this"}</div>
      </div>

      {now && price > 0 && !close && (
        <p className="px-1 text-[13px] leading-relaxed text-[var(--ink2)]">
          {limit
            ? `A limit order: ${selling ? "sells at" : "buys at"} your price or better, before the pool's ${pool.key.fee / 10_000}% fee${n > 0 && !large ? `. This size fills once the market is about ${Math.max(0.1, pctForTicks(room)).toFixed(1)}% past it` : ""}.`
            : `A stop: ${selling ? "sells" : "buys"} once the market is ${selling ? "down" : "up"} there, at the price of that moment, at most ${slippage}% off. It cannot promise your price.`}
        </p>
      )}
      <details className="text-[12.5px] text-[var(--muted)]">
        <summary className="cursor-pointer px-1">Slippage {slippage}%{tip ? ` · tip ${tip} ${sell.symbol}` : ""} · ends {days ? `in ${ENDS.find((e) => e.days === days)!.name}` : "never"}</summary>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <div className="w-32">
            <Suffix value={slippage} suffix="%" onChange={(v) => setSlippage(Math.min(10, Math.max(0.1, Number(v) || 1)))} />
          </div>
          <label className="flex items-center gap-2">
            Tip for whoever fills it
            <span className="w-32">
              <Suffix value={tip || undefined} suffix={sell.symbol} onChange={(v) => setTip(Math.max(0, Number(v) || 0))} />
            </span>
          </label>
          {ENDS.map((e) => (
            <button key={e.days} className="chip" data-on={e.days === days} aria-pressed={e.days === days} onClick={() => setDays(e.days)}>
              {e.name}
            </button>
          ))}
        </div>
      </details>
      {market.isError && !state && <Failed text="The price could not be read." retry={() => market.refetch()} busy={market.isFetching} />}
      {n > 0 && tip >= n && <p className="text-[12.5px] text-[var(--amber)]">The tip is taken from the amount, so it must be smaller.</p>}
      {close && <p className="text-[12.5px] text-[var(--amber)]">That is today&apos;s price. Choose one a little further away.</p>}
      {large && <p className="text-[12.5px] text-[var(--amber)]">Large for this pool: within {slippage}% it may never fill. Use a smaller amount, or allow more.</p>}
      <button className="btn btn-dark w-full !rounded-[14px] !py-3.5 !text-[15px]" disabled={returning || (isConnected && (!ready || tx.state.busy))} onClick={isConnected ? submit : () => connect()}>
        {tx.state.busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        {tx.state.busy ? tx.state.message : returning ? "Finding your wallet…" : !isConnected ? "Connect wallet" : short ? `Not enough ${sell.symbol}` : !n ? "Enter an amount" : !price ? "Enter your price" : `${selling ? "Sell" : "Buy"} at a hidden price`}
      </button>
      {tx.state.busy ? <AskList list={tx.state.list} /> : <TxLine state={tx.state} />}
      <SeenByOthers
        hidden={["Your price"]}
        seen={[`Your wallet, and that ${n || "an amount of"} ${sell.symbol} waits for ${buy.symbol}`, "Whether it waits for a rise or a fall", "After each question: whether the market was there", "The fill, when it happens"]}
      />
    </div>
  );
}

function Mine() {
  const { address } = useAccount();
  const q = useOrders(address);
  if (!address) return null;
  if (q.isLoading) return <Loading text="Reading your orders…" />;
  if (!q.data) return <Failed text="Your orders could not be read." retry={() => q.refetch()} busy={q.isFetching} />;
  if (!q.data.length) return <Empty text="No orders yet." />;
  const [open, done] = [q.data.filter((o) => o.status === "open" || o.status === "expired"), q.data.filter((o) => o.status === "filled" || o.status === "cancelled")];
  return (
    <>
      {!!open.length && (
        <section>
          <h2 className="mb-2 !font-sans text-[12.5px] font-medium text-[var(--muted)]">Waiting</h2>
          <div className="list">
            {open.map((o) => (
              <Row key={String(o.id)} o={o} />
            ))}
          </div>
        </section>
      )}
      {!!done.length && (
        <section>
          <h2 className="mb-2 !font-sans text-[12.5px] font-medium text-[var(--muted)]">Finished</h2>
          <div className="list">
            {done.slice(0, 10).map((o) => (
              <div key={String(o.id)} className="row">
                <PoolIcons pool={o.pool} />
                <div className="min-w-0 flex-1 text-[14px]">
                  {fmt(o.amount)} {o.sell.symbol} {o.status === "filled" && `→ ${fmt(o.got)} ${o.buy.symbol}`}
                </div>
                <span className={`pill ${o.status === "filled" ? "sage" : "muted"}`}>{o.status === "filled" ? "Filled" : "Taken back"}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function Row({ o }: { o: Order }) {
  const { address } = useAccount();
  const { client, wallet } = useZama();
  const tx = useTx();
  const up = o.raw.rising === o.pool.baseIs0; // of the base token's price
  const known = [o.raw.yesAt, o.raw.noAt].map((l) => (l ? priceOfLevel(o.pool, l) : null));
  const check = () => tx.run(async () => void (await checkNow(tx, client, wallet!, { kind: "order", order: o })), "Answered. The list shows what it says.");
  return (
    <details>
      <summary className="row cursor-pointer list-none">
        <PoolIcons pool={o.pool} />
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium text-[var(--ink)]">
            {fmt(o.amount)} {o.sell.symbol} → {o.buy.symbol}
          </div>
          <div className="text-[12.5px] text-[var(--muted)]">
            {o.limit ? "Limit" : "Stop"} · waits for a {up ? "rise" : "fall"}
          </div>
        </div>
        <span className={`pill ${o.status === "expired" ? "amber" : o.due ? "accent" : "blue"}`}>{o.status === "expired" ? "Ended" : o.due ? "Reached" : "Waiting"}</span>
      </summary>
      <div className="flex flex-col gap-3 px-4 pb-4 text-[13px]">
        {o.status === "expired" && <p className="text-[var(--ink2)]">It did not fill in time. The money is still yours: take it back.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Reveal contract={PRIVATE!.orders} handles={async () => [await orderHandle(client, o.id)]} show={([v]) => `1 ${o.pool.base.symbol} = ${fmt(priceOfLevel(o.pool, v) ?? 0)} ${o.pool.quote.symbol}`} />
          <Share what={`order ${o.id}'s price`} step={(to) => shareStep.order(o.id, to)} />
          {o.status === "open" &&
            (o.due ? (
              <button className="btn btn-dark !py-1.5" disabled={tx.state.busy} onClick={() => tx.run(() => tx.sendStep(fillOrder(o.id, address!)), "Filled")}>
                Fill it
              </button>
            ) : (
              <button className="btn btn-light !py-1.5" disabled={!wallet || tx.state.busy} onClick={check} title="Anyone can ask. Only the yes or no becomes public.">
                Check it now
              </button>
            ))}
          <button className="btn btn-danger !py-1.5" disabled={tx.state.busy} onClick={() => tx.run(() => tx.sendStep(cancelOrder(o.id, address!)), "Back in your wallet")}>
            Take it back
          </button>
        </div>
        <p className="text-[12.5px] text-[var(--muted)]">
          Others know so far: {[known[0] && `the market reached it at ${fmt(known[0])}`, known[1] && `it was not reached at ${fmt(known[1])}`].filter(Boolean).join(", and ") || "nothing about the price"}.
        </p>
        <TxLine state={tx.state} />
      </div>
    </details>
  );
}
