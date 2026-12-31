"use client";

import { useAppKit } from "@reown/appkit/react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownUp, Loader2, Plus, ShieldCheck, X } from "lucide-react";
import { useEffect, useState } from "react";
import { isAddress } from "viem";
import { useAccount } from "wagmi";
import { KeeperChoice, OnBnb, Page, Reveal, SeenByOthers, Share, useZama } from "@/components/private/common";
import { AskList, Empty, Failed, Loading, Menu, PoolIcons, Suffix, TokenBox, TxLine } from "@/components/ui";
import { checkNow } from "@/lib/ask";
import { allow, cancelOrder, fillOrder, placeOrder } from "@/lib/desk";
import { poolState } from "@/lib/mix";
import { POOLS, type Pool, fmt, pctForTicks, priceAtTick, toRaw } from "@/lib/pools";
import { errorName } from "@/lib/errors";
import { type Order, type OrderStep, PRIVATE, STEPS, TICK_BASE, orderHandles, orderLevels, meant, orderSteps, priceOfTick, roomFor, useKeeper, useMayRead, useOrders } from "@/lib/private";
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
  // ?of=0x…: someone's orders, for whom they let read them
  const [of, setOf] = useState<`0x${string}` | null>(null);
  useEffect(() => {
    const x = new URLSearchParams(window.location.search).get("of");
    if (x && isAddress(x)) setOf(x);
  }, []);
  return (
    <OnBnb what="Hidden orders run">
      <Page>
        <div className="mb-2">
          <h1 className="page-h">
            Hidden <em>orders.</em>
          </h1>
          <p className="page-sub max-w-[62ch]">Take profit, stop a loss, or both in one order. Nobody can read the prices, the sizes, or which is which.</p>
        </div>
        {of ? <Of owner={of} /> : (
          <>
            <NewOrder />
            <Mine />
          </>
        )}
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
  const [steps, setSteps] = useState([{ price: "", share: 100 }]);
  const [slippage, setSlippage] = useState(1);
  const [days, setDays] = useState(30);
  const [tip, setTip] = useState(0);
  const [sell, buy] = selling ? [pool.base, pool.quote] : [pool.quote, pool.base];
  const keeper = useKeeper(address).data;
  const balance = useTokenBalance(sell);
  const market = useQuery({ queryKey: ["order-pool", pool.index], enabled: !!client, queryFn: () => poolState(client, pool) });
  const state = market.data;
  const now = state ? priceAtTick(pool, state.tick) : null;
  // a step waits for a rise or a fall: whichever takes the market from today's price to its own
  const plan: OrderStep[] = steps.map((x) => ({ price: Number(x.price) || 0, share: x.share / 100, up: !!now && Number(x.price) > now }));
  const isStop = (x: OrderStep) => x.price > 0 && x.up !== selling; // sell lower, or buy higher: to limit a loss, not at a better price
  const price = plan[0].price;
  const total = Math.round(meant(plan) * 100); // whichever side comes first: both are of the same deposit
  const several = steps.length > 1 || total < 100;
  const bracket = plan.some(isStop) && plan.some((x) => x.price > 0 && !isStop(x));
  const reset = () => setSteps([{ price: "", share: 100 }]);
  const setStep = (i: number, x: Partial<(typeof steps)[number]>) => setSteps((all) => all.map((y, k) => (k === i ? { ...y, ...x } : y)));
  const round5 = (x: number) => String(Number(x.toPrecision(5)));
  /** One more step like the last: a little further, for what its side leaves (or half of the last step). */
  const addStep = () =>
    setSteps((all) => {
      const [last, like] = [all[all.length - 1], plan[plan.length - 1]];
      const left = 100 - all.reduce((t, x, i) => t + (plan[i].up === like.up ? x.share : 0), 0);
      const share = left > 0 ? left : Math.max(1, Math.floor(last.share / 2));
      return [...(left > 0 ? all : [...all.slice(0, -1), { ...last, share: last.share - share }]), { price: round5(like.price * (like.up ? 1.03 : 0.97)), share }];
    });
  /** The other side: a stop for all that the first one means to trade. */
  const addStop = () => now && setSteps((all) => [...all, { price: round5(now * (selling ? 0.95 : 1.05)), share: total }]);
  const n = Number(amount) || 0;
  const zeroForOne = sell.address === pool.token0.address;
  const raw = n > 0 ? toRaw(amount, sell.decimals) : 0n;
  const kept = plan.filter((x) => x.price > 0 && !isStop(x)); // the steps that promise their price need room in the pool
  const biggest = kept.length ? (raw * BigInt(Math.round(Math.max(...kept.map((x) => x.share)) * 100))) / 100n : 0n;
  const room = state && biggest > 0n ? roomFor({ zeroForOne, rise: zeroForOne, sell: biggest, market: state.tick + TICK_BASE }, pool, state) : 0;
  const large = room > slippage * 100;
  const short = balance !== undefined && raw > balance;
  const close = !!now && plan.some((x) => x.price > 0 && Math.abs(x.price / now - 1) < 0.002);

  const submit = () =>
    tx
      .run(async () => {
        const before = await allow(client, address!, sell, PRIVATE!.orders, raw);
        tx.say("Encrypting your prices and sizes on this device…");
        const s = await seal(client, wallet!, PRIVATE!.orders, orderLevels(pool, plan), "euint32");
        const place = placeOrder({ pool, sell, amount: raw, tip: toRaw(tip, sell.decimals), slippagePct: slippage, expiry: days ? Math.floor(Date.now() / 1000) + days * 86_400 : 0 }, s);
        tx.plan([...before, place]);
        if (before.length && (await tx.canBatch())) await tx.sendBatch("Place the hidden order", [...before, place]);
        else for (const x of [...before, place]) await tx.sendStep(x);
      }, "Your order is waiting")
      .then((ok) => ok && (setAmount(""), reset()));

  const ready = n > 0 && tip < n && plan.every((x) => x.price > 0 && x.share > 0) && total <= 100 && !short && !close && !!now && !!wallet;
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
              onPick={(p) => (setPool(p), reset(), setAmount(""), setTip(0), setPicking(false))}
              render={(p) => (
                <>
                  <PoolIcons pool={p} /> <span className="font-semibold">{p.label}</span>
                </>
              )}
            />
          )}
        </div>
        <button className="btn btn-light !p-3" onClick={() => (setSelling((x) => !x), setAmount(""), reset(), setTip(0))} aria-label={selling ? `Buy ${pool.base.symbol} instead` : `Sell ${pool.base.symbol} instead`}>
          <ArrowDownUp className="h-4 w-4" />
        </button>
      </div>
      <TokenBox label={several ? "You deposit" : selling ? "You sell" : "You pay"} token={sell} value={amount} onChange={setAmount} balance={balance} />
      <div className="flex flex-col gap-3 rounded-[12px] bg-[var(--paper)] p-4 shadow-[inset_0_0_0_1px_var(--line2)]">
        {steps.map((x, i) => (
          <div key={i}>
            <label className="mb-1 block text-[13px] text-[var(--muted)]" htmlFor={`order-price-${i}`}>
              {!i ? "When" : bracket && plan[i].up !== plan[i - 1].up ? "Or when" : "And when"} 1 {pool.base.symbol} is
            </label>
            <div className="flex items-center gap-3">
              <input
                id={`order-price-${i}`}
                className={`min-w-0 flex-1 bg-transparent font-medium outline-none placeholder:text-[var(--muted2)] ${several ? "text-[22px]" : "text-[30px]"}`}
                placeholder={now ? fmt(now * (selling ? 1.05 : 0.95), 4).replace(/,/g, "") : "0"}
                inputMode="decimal"
                value={x.price}
                onChange={(e) => {
                  const v = e.target.value.replace(",", ".");
                  if (/^\d*\.?\d*$/.test(v)) setStep(i, { price: v });
                }}
              />
              <span className="text-[15px] font-semibold">{pool.quote.symbol}</span>
              {several && (
                <span className="w-24">
                  <Suffix value={x.share || undefined} suffix="%" onChange={(v) => setStep(i, { share: Math.min(100, Math.max(0, Math.floor(Number(v) || 0))) })} />
                </span>
              )}
              {steps.length > 1 && (
                <button className="text-[var(--muted)] hover:text-[var(--ink)]" onClick={() => setSteps((all) => all.filter((_, k) => k !== i))} aria-label={`Remove step ${i + 1}`}>
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <div className="mt-1 text-[12.5px] text-[var(--muted)]">
              {now && plan[i].price > 0 ? `${isStop(plan[i]) ? "Stop-loss" : "At this price or better"} · ${Math.abs((plan[i].price / now - 1) * 100).toFixed(1)}% ${plan[i].up ? "above" : "below"} today` : "Only you can read this"}
              {several && n > 0 && x.share > 0 && ` · ${fmt((n * x.share) / 100)} ${sell.symbol}`}
            </div>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--line2)] pt-3 text-[12.5px] text-[var(--muted)]">
          {steps.length < STEPS && (
            <button className="btn btn-light !py-1.5" onClick={addStep} disabled={!(price > 0)}>
              <Plus className="h-3.5 w-3.5" /> Add a step
            </button>
          )}
          {steps.length < STEPS && price > 0 && !plan.some(isStop) && (
            <button className="btn btn-light !py-1.5" onClick={addStop}>
              <ShieldCheck className="h-3.5 w-3.5" /> Add a stop-loss
            </button>
          )}
          {!several && (
            <button className="underline underline-offset-4 hover:text-[var(--ink)]" onClick={() => setStep(0, { share: 50 })}>
              Trade only part of it
            </button>
          )}
          {several && <span>{total < 100 ? `${100 - total}% is never traded: it hides how much you mean to. You can take it back any time.` : bracket ? "Whichever comes first. What one side trades is gone for the other." : "Others see the deposit, not the steps."}</span>}
        </div>
      </div>

      {now && price > 0 && !close && (
        <p className="px-1 text-[13px] leading-relaxed text-[var(--ink2)]">
          {[
            kept.length > 0 && `${selling ? "Sells" : "Buys"} at your price${kept.length > 1 ? "s" : ""} or better, before the pool's ${pool.key.fee / 10_000}% fee${n > 0 && !large ? `, once the market is about ${Math.max(0.1, pctForTicks(room)).toFixed(1)}% past ${kept.length > 1 ? "each" : "it"}` : ""}.`,
            plan.some(isStop) && `The stop-loss ${selling ? "sells" : "buys"} at the price of that moment, at most ${slippage}% off. It cannot promise your price.`,
          ].filter(Boolean).join(" ")}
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
      {total > 100 && <p className="text-[12.5px] text-[var(--amber)]">The steps add up to {total}%: at most 100%.</p>}
      {close && <p className="text-[12.5px] text-[var(--amber)]">That is today&apos;s price. Choose one a little further away.</p>}
      {large && <p className="text-[12.5px] text-[var(--amber)]">Large for this pool: within {slippage}% it may never fill. Use a smaller amount, or allow more.</p>}
      <button className="btn btn-dark w-full !rounded-[14px] !py-3.5 !text-[15px]" disabled={returning || (isConnected && (!ready || tx.state.busy))} onClick={isConnected ? submit : () => connect()}>
        {tx.state.busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        {tx.state.busy ? tx.state.message : returning ? "Finding your wallet…" : !isConnected ? "Connect wallet" : short ? `Not enough ${sell.symbol}` : !n ? "Enter an amount" : !plan.every((x) => x.price > 0) ? "Enter your price" : `${selling ? "Sell" : "Buy"} at ${several ? "hidden prices" : "a hidden price"}`}
      </button>
      {tx.state.busy ? <AskList list={tx.state.list} /> : <TxLine state={tx.state} />}
      <SeenByOthers
        hidden={["Your prices", "Which is a stop-loss and which a take-profit", "How many steps there are, and the size of each", "How much of the deposit you mean to trade"]}
        seen={[`Your wallet, and a deposit of ${n || "some"} ${sell.symbol} that waits for ${buy.symbol}`, keeper ? "That questions are asked, but not the answers" : "After each question: how much is due by now", "Each trade, when it happens"]}
      />
      {address && <KeeperChoice owner={address} mine />}
    </div>
  );
}

function Mine() {
  const { address } = useAccount();
  return address ? <List owner={address} /> : null;
}

/** Someone else's orders: everyone sees that they are there, and who they let sees what is in them. */
function Of({ owner }: { owner: `0x${string}` }) {
  return (
    <>
      <p className="text-[13px] text-[var(--ink2)]">
        Orders of <span className="font-mono">{owner.slice(0, 6)}…{owner.slice(-4)}</span>. If they let your wallet read them, “Show me” works here.
      </p>
      <List owner={owner} />
    </>
  );
}

function List({ owner }: { owner: `0x${string}` }) {
  const q = useOrders(owner);
  if (q.isLoading) return <Loading text="Reading the orders…" />;
  if (!q.data) return <Failed text="The orders could not be read." retry={() => q.refetch()} busy={q.isFetching} />;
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
  const mine = !!address && address.toLowerCase() === o.owner.toLowerCase();
  const mayRead = mine || !!useMayRead(o.owner, address, PRIVATE!.orders).data;
  const quiet = !!useKeeper(o.owner).data;
  const selling = o.sell.address === o.pool.base.address;
  const say = (x: OrderStep[]) => {
    const line = (y: OrderStep) => `${fmt(y.share * o.amount)} ${o.sell.symbol} at ${fmt(y.price)} ${o.pool.quote.symbol}${y.up !== selling ? " (stop-loss)" : ""}`;
    return x.map(line).join(x.some((y) => y.up !== x[0].up) ? ", or " : ", ") || "nothing to trade";
  };
  const check = () =>
    tx.run(async () => {
      let answered = false;
      // both sides, as a keeper does; one whose answer follows from an earlier one is skipped
      for (const rise of [true, false]) {
        try {
          const yes = await checkNow(tx, client, wallet!, { kind: "order", order: o, rise }, quiet);
          answered = true;
          if (yes) return;
        } catch (e) {
          if (errorName(e) !== "AnswerKnown") throw e;
        }
      }
      if (!answered) throw new Error("Nothing new to ask at this price.");
    }, "Answered. The list shows what it says.");
  const told = [o.raw.rise, o.raw.fall].flatMap((k) => [k.due > 0 && `${Math.round((k.due / 1e6) * 100)}% was due at ${fmt(priceOfTick(o.pool, k.dueAt))}`, k.noneAt > 0 && `nothing more was due at ${fmt(priceOfTick(o.pool, k.noneAt))}`]).filter(Boolean);
  return (
    <details>
      <summary className="row cursor-pointer list-none">
        <PoolIcons pool={o.pool} />
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium text-[var(--ink)]">
            {fmt(o.amount)} {o.sell.symbol} → {o.buy.symbol}
          </div>
          <div className="text-[12.5px] text-[var(--muted)]">
            Hidden prices{o.filled > 0 && ` · ${Math.round(o.filled * 100)}% traded`}
          </div>
        </div>
        <span className={`pill ${o.status === "expired" ? "amber" : o.due ? "accent" : "blue"}`}>{o.status === "expired" ? "Ended" : o.due ? "Reached" : "Waiting"}</span>
      </summary>
      <div className="flex flex-col gap-3 px-4 pb-4 text-[13px]">
        {o.status === "expired" && <p className="text-[var(--ink2)]">It did not trade in time. {mine ? "The money is still yours: take it back." : ""}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {mayRead && <Reveal contract={PRIVATE!.orders} owner={o.owner} handles={() => orderHandles(client, o.id)} show={(v) => say(orderSteps(o.pool, v))} />}
          {mine && <Share contract={PRIVATE!.orders} what="every hidden order of yours" path={`/orders?of=${address}`} />}
          {o.status === "open" &&
            (o.due ? (
              <button className="btn btn-dark !py-1.5" disabled={tx.state.busy} onClick={() => tx.run(() => tx.sendStep(fillOrder(o.id, o.dueRise, address!)), "Filled")}>
                Fill it
              </button>
            ) : (
              <button className="btn btn-light !py-1.5" disabled={!wallet || tx.state.busy} onClick={check} title={quiet ? "Only you can read the answer." : "Anyone can ask. Only the answer becomes public."}>
                Check it now
              </button>
            ))}
          {mine && (
            <button className="btn btn-danger !py-1.5" disabled={tx.state.busy} onClick={() => tx.run(() => tx.sendStep(cancelOrder(o.id, address!)), "Back in your wallet")}>
              Take it back
            </button>
          )}
        </div>
        <p className="text-[12.5px] text-[var(--muted)]">
          Others know so far: {told.join(", and ") || "only the deposit"}.
        </p>
        <TxLine state={tx.state} />
      </div>
    </details>
  );
}
