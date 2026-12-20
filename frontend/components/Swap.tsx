"use client";

import { useAppKit } from "@reown/appkit/react";
import { useQuery } from "@tanstack/react-query";
import { CHAIN_ID, CHAINS } from "@/lib/chain";
import { ArrowDown, Info } from "lucide-react";
import { useMemo, useState } from "react";
import { type PublicClient } from "viem";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import { AskList, BandNote, Menu, TokenBox, TokenIcon, TokenPill, TxLine } from "@/components/ui";
import { allowance, burnMins, closeCall, usdOf } from "@/lib/autopilot";
import { ruleBookAbi } from "@/lib/generated/abis";
import { deadline, useOpenPosition } from "@/lib/open";
import { CORE, MIN_POSITION_USD, POOLS, type Token, TOKENS, fmt, priceAtTick, priceRange, toRaw } from "@/lib/pools";
import { type Position, usePortfolio } from "@/lib/positions";
import { minOut as atLeast, quotes, routeLabel, routes, swapCall } from "@/lib/quote";
import { DEFAULT_ADVANCED, emptyLane, type Rules } from "@/lib/rules";
import { useTokenBalance, useTx } from "@/lib/tx";
import { FEE } from "@/lib/facts";

const tradable = (t: Token) => TOKENS.filter((x) => x.address !== t.address && routes(t, x).length > 0);

export default function Swap() {
  const [mode, setMode] = useState<"swap" | "limit">("swap");
  return (
    <div className="mx-auto flex max-w-[520px] flex-col gap-4 px-4 py-8">
      <div className="flex gap-1">
        {(["swap", "limit"] as const).map((m) => (
          <button
            key={m}
            onClick={() => setMode(m)}
            className={`rounded-full px-4 py-1.5 text-[15px] font-semibold ${mode === m ? "bg-[var(--line2)] text-[var(--ink)]" : "text-[var(--muted)] hover:text-[var(--ink)]"}`}
          >
            {m === "swap" ? "Swap" : "Limit"}
          </button>
        ))}
      </div>
      {mode === "swap" ? <MarketSwap /> : <LimitOrder />}
      {mode === "limit" && <MyLimitOrders />}
    </div>
  );
}

// ---------------------------------------------------------------- market swap

function MarketSwap() {
  const { address, isConnected } = useAccount();
  const { open: connect } = useAppKit();
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  const [tokIn, setTokIn] = useState(TOKENS.find((t) => t.symbol === "WETH")!);
  const [tokOut, setTokOut] = useState(TOKENS.find((t) => t.symbol === "USDC")!);
  const [amount, setAmount] = useState("");
  const [menu, setMenu] = useState<"in" | "out" | null>(null);
  const [route, setRoute] = useState<string | null>(null); // a route's label, null = best price
  const balIn = useTokenBalance(tokIn);
  const balOut = useTokenBalance(tokOut);
  const tx = useTx();
  const amt = parseFloat(amount);

  const quote = useQuery({
    queryKey: ["quote", tokIn.address, tokOut.address, amount],
    enabled: amt > 0 && !!client,
    staleTime: 10_000,
    queryFn: () => quotes(client, tokIn, tokOut, toRaw(amount, tokIn.decimals)),
  });
  const chosen = quote.data?.find((x) => routeLabel(x) === route) ?? quote.data?.[0];
  const out = chosen ? Number(chosen.out) / 10 ** tokOut.decimals : 0;
  const minOut = chosen ? atLeast(chosen.out, 50) : 0n; // 0.5% slippage
  const short = balIn !== undefined && amt > 0 && toRaw(amount, tokIn.decimals) > balIn;

  const flip = () => {
    setTokIn(tokOut);
    setTokOut(tokIn);
    setAmount(out ? trim(out) : "");
  };

  const swap = () =>
    tx.run(async () => {
      if (!chosen || !address) return;
      const steps = [...(await allowance(client, address, tokIn, CORE.swapRouter, chosen.amountIn)), { label: `Swap ${fmt(amt)} ${tokIn.symbol}`, why: `You get at least ${fmt(Number(minOut) / 10 ** tokOut.decimals)} ${tokOut.symbol}.`, call: swapCall(chosen, minOut, address, await deadline(client)) }];
      if (steps.length > 1 && (await tx.canBatch())) await tx.sendBatch(steps[1].label, steps);
      else {
        tx.plan(steps);
        for (const x of steps) await tx.sendStep(x);
      }
      setAmount("");
    }, "Swapped");

  const label = !isConnected ? "Connect wallet" : !(amt > 0) ? "Enter an amount" : short ? `Not enough ${tokIn.symbol}` : quote.isFetching ? "Getting a price…" : !chosen ? "No route for this size" : "Swap";

  return (
    <div className="card flex flex-col gap-1 p-2">
      <TokenBox label="You pay" token={tokIn} value={amount} onChange={setAmount} balance={balIn} right={<TokenPill token={tokIn} onClick={() => setMenu("in")} />} />
      <div className="relative z-10 -my-3 flex justify-center">
        <button className="grid h-9 w-9 place-items-center rounded-[12px] border-4 border-[#0b0d2a] bg-[var(--white2)] text-[var(--ink2)] transition-colors hover:bg-[var(--steel)] hover:text-white" aria-label="Switch the two tokens" onClick={flip}>
          <ArrowDown className="h-4 w-4" />
        </button>
      </div>
      <TokenBox label="You receive" token={tokOut} value={out ? trim(out) : ""} readOnly balance={balOut} right={<TokenPill token={tokOut} onClick={() => setMenu("out")} />} />
      {chosen && amt > 0 && (
        <div className="flex flex-col gap-1 px-3 py-2 text-[12px] text-[var(--muted)]">
          <div className="flex justify-between">
            <span>Rate</span>
            <span className="text-[var(--ink)]">
              1 {tokIn.symbol} = {fmt(out / amt)} {tokOut.symbol}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>Route</span>
            {quote.data!.length > 1 ? (
              <select className="max-w-[300px] rounded border border-[var(--line)] bg-[var(--white)] px-1 py-0.5 text-right text-[12px] text-[var(--ink)]" value={routeLabel(chosen)} onChange={(e) => setRoute(e.target.value)} aria-label="Route">
                {quote.data!.map((x, i) => (
                  <option key={routeLabel(x)} value={routeLabel(x)}>
                    {routeLabel(x)}
                    {i === 0 ? " · best price" : ""}
                  </option>
                ))}
              </select>
            ) : (
              <span>{routeLabel(chosen)}</span>
            )}
          </div>
          <div className="flex justify-between">
            <span>Minimum received (0.5% slippage)</span>
            <span>
              {fmt(Number(minOut) / 10 ** tokOut.decimals)} {tokOut.symbol}
            </span>
          </div>
        </div>
      )}
      <button className="btn btn-dark m-1 !rounded-[14px] !py-3.5 !text-[15px]" disabled={isConnected && (label !== "Swap" || tx.state.busy)} onClick={isConnected ? swap : () => connect()}>
        {tx.state.busy ? tx.state.message : label}
      </button>
      <div className="px-2 pb-1">{tx.state.busy ? <AskList list={tx.state.list} /> : <TxLine state={tx.state} />}</div>
      {menu && (
        <Menu
          items={menu === "in" ? TOKENS : tradable(tokIn)}
          onClose={() => setMenu(null)}
          onPick={(t) => {
            if (menu === "in") {
              setTokIn(t);
              if (!routes(t, tokOut).length) setTokOut(tradable(t)[0]);
            } else setTokOut(t);
            setMenu(null);
          }}
          render={(t) => (
            <>
              <TokenIcon symbol={t.symbol} size={28} />
              <span className="font-semibold">{t.symbol}</span>
              <span className="text-[12px] text-[var(--muted)]">{t.native ? `${CHAINS[CHAIN_ID].short} ETH` : `Test ${t.symbol}`}</span>
            </>
          )}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- limit order

function LimitOrder() {
  const { isConnected } = useAccount();
  const { open: connect } = useAppKit();
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  const [poolIndex, setPoolIndex] = useState(POOLS[0].index);
  const pool = POOLS.find((p) => p.index === poolIndex)!;
  const [sellBase, setSellBase] = useState(true);
  const sell = sellBase ? pool.base : pool.quote;
  const get = sellBase ? pool.quote : pool.base;
  const [amount, setAmount] = useState("");
  const [priceText, setPriceText] = useState("");
  const [menu, setMenu] = useState(false);
  const bal = useTokenBalance(sell);
  const tx = useTx();

  const { data: state } = useReadContract({ chainId: CHAIN_ID, address: CORE.ruleBook, abi: ruleBookAbi, functionName: "poolState", args: [poolIndex] });
  const tick = state ? Number(state[1]) : undefined;
  // prices are always of the base token in the quote token (USDC per WETH), whichever way the order goes
  const market = tick === undefined ? 0 : priceAtTick(pool, tick);
  const target = parseFloat(priceText) || 0;

  /** The bucket (one tick spacing wide) that sells at or above the target price. */
  const bucket = useMemo(() => {
    if (tick === undefined || !(target > 0)) return null;
    const s = pool.key.tickSpacing;
    const sellToken0 = sell.address === pool.token0.address;
    // price of token0 in token1 at the target (raw ticks rise with it)
    const p0in1 = pool.baseIs0 ? target : 1 / target;
    const t = Math.log(p0in1 * 10 ** (pool.token1.decimals - pool.token0.decimals)) / Math.log(1.0001);
    // selling token0 fills as the tick rises through [tl, tl+s]: start at or above the target.
    // selling token1 fills as the tick falls: end at or below the target.
    const tl = sellToken0 ? Math.ceil(t / s) * s : Math.floor(t / s) * s - s;
    const valid = sellToken0 ? tick < tl : tick >= tl + s;
    const a = priceAtTick(pool, tl);
    const b = priceAtTick(pool, tl + s);
    return { tl, sellToken0, valid, lo: Math.min(a, b), hi: Math.max(a, b) };
  }, [tick, target, pool, sell, sellBase]);

  const amt = parseFloat(amount);
  const fill = bucket ? Math.sqrt(bucket.lo * bucket.hi) : 0; // the average price it fills at
  const receive = bucket && amt > 0 ? (sellBase ? amt * fill : amt / fill) : 0;
  const short = bal !== undefined && amt > 0 && toRaw(amount, sell.decimals) > bal;

  const worth = useQuery({ queryKey: ["limit-usd", sell.address, amount], enabled: amt > 0 && !!client, queryFn: () => usdOf(client, sell, toRaw(amount, sell.decimals)) });
  const tiny = worth.data !== null && worth.data !== undefined && worth.data < MIN_POSITION_USD;

  // a limit order is an ordinary position one step wide, just past the price: crossing it sells everything, and its
  // rule then takes it all out before the price can come back
  const { open } = useOpenPosition(tx);
  const place = () =>
    tx.run(async () => {
      if (!bucket) return;
      const raw = toRaw(amount, sell.decimals);
      const exit: Rules["up"] = { trigger: { kind: "leave", bufferPct: 0 }, actions: [{ kind: "withdraw", pct: 100 }], repeat: false };
      await open({
        pool,
        range: [bucket.tl, bucket.tl + pool.key.tickSpacing],
        have0: bucket.sellToken0 ? raw : 0n,
        have1: bucket.sellToken0 ? 0n : raw,
        rules: sellBase ? { down: emptyLane(), up: exit } : { down: exit, up: emptyLane() },
        adv: DEFAULT_ADVANCED,
        swap: false,
      });
      setAmount("");
    }, "Limit order placed. Once the price has crossed it, the tokens are sent to your wallet.");

  const label = !isConnected
    ? "Connect wallet"
    : !(amt > 0)
      ? "Enter an amount"
      : !(target > 0)
        ? "Set a price"
        : bucket && !bucket.valid
          ? `Price must be ${sellBase ? "above" : "below"} the market (${fmt(market)})`
          : short
            ? `Not enough ${sell.symbol}`
            : tiny
              ? `A limit order needs $${MIN_POSITION_USD} or more`
              : "Place limit order";

  return (
    <div className="card flex flex-col gap-2 p-2">
      <div className="rounded-[16px] bg-[var(--line2)] p-4">
        <div className="flex items-center justify-between text-[13px] text-[var(--muted)]">
          <span>
            {sellBase ? "Sell" : "Buy"} when 1 {pool.base.symbol} is worth
          </span>
          <button className="text-[var(--ink)] hover:underline" onClick={() => setPriceText(trim(market))}>
            Market {fmt(market)}
          </button>
        </div>
        <div className="mt-1 flex items-center gap-2">
          <input aria-label="Price" inputMode="decimal" className="min-w-0 flex-1 bg-transparent text-[30px] font-medium outline-none" placeholder={trim(market)} value={priceText} onChange={(e) => setPriceText(e.target.value)} />
          <TokenPill token={pool.quote} />
        </div>
        <div className="mt-2 flex gap-1.5">
          {[1, 2, 5, 10].map((d) => (
            <button key={d} className="chip" onClick={() => setPriceText(trim(market * (1 + ((sellBase ? 1 : -1) * d) / 100)))}>
              {sellBase ? "+" : "−"}
              {d}%
            </button>
          ))}
        </div>
      </div>
      <BandNote pool={pool} />
      <TokenBox label="Sell" token={sell} value={amount} onChange={setAmount} balance={bal} right={<TokenPill token={sell} onClick={() => setMenu(true)} />} />
      <div className="relative z-10 -my-4 flex justify-center">
        <button className="grid h-9 w-9 place-items-center rounded-[12px] border-4 border-[#0b0d2a] bg-[var(--white2)] text-[var(--ink2)] transition-colors hover:bg-[var(--steel)] hover:text-white" aria-label="Switch buy and sell" onClick={() => { setSellBase(!sellBase); setPriceText(""); }}>
          <ArrowDown className="h-4 w-4" />
        </button>
      </div>
      <TokenBox label="Receive (about)" token={get} value={receive ? trim(receive) : ""} readOnly right={<TokenPill token={get} />} />
      {bucket && bucket.valid && amt > 0 && (
        <div className="flex gap-2 px-3 py-1 text-[12px] text-[var(--muted)]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {sellBase ? "Sells" : "Buys"} as the price moves {sellBase ? "up" : "down"} through {fmt(bucket.lo)} – {fmt(bucket.hi)} {pool.quote.symbol} and earns the pool&apos;s fees while it does. Then a keeper sends you the {get.symbol}; you pay its gas and {FEE.exitPct}%. Cancel any time before.
          </span>
        </div>
      )}
      <button className="btn btn-dark m-1 !rounded-[14px] !py-3.5 !text-[15px]" disabled={isConnected && (label !== "Place limit order" || tx.state.busy)} onClick={isConnected ? place : () => connect()}>
        {tx.state.busy ? tx.state.message : label}
      </button>
      <div className="px-2 pb-1">{tx.state.busy ? <AskList list={tx.state.list} /> : <TxLine state={tx.state} />}</div>
      {menu && (
        <Menu
          items={POOLS.flatMap((p) => [
            { p, base: true },
            { p, base: false },
          ])}
          onClose={() => setMenu(false)}
          onPick={(x) => {
            setPoolIndex(x.p.index);
            setSellBase(x.base);
            setPriceText("");
            setMenu(false);
          }}
          render={(x) => {
            const s = x.base ? x.p.base : x.p.quote;
            const g = x.base ? x.p.quote : x.p.base;
            return (
              <>
                <TokenIcon symbol={s.symbol} size={26} />
                <span className="font-semibold">
                  Sell {s.symbol} for {g.symbol}
                </span>
                <span className="ml-auto text-[12px] text-[var(--muted)]">{x.p.key.fee / 10_000}%</span>
              </>
            );
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- your limit orders

/** A position one step wide whose only rule takes everything out on the far side. */
const isLimit = (p: Position) => {
  const r = p.rule?.rules;
  if (!r || r.plan || p.tickUpper - p.tickLower !== p.pool.key.tickSpacing || !!r.up.trigger === !!r.down.trigger) return false;
  const l = r.up.trigger ? r.up : r.down;
  return l.trigger?.kind === "leave" && l.actions.length >= 1 && l.actions.every((a) => a.kind === "withdraw" || a.kind === "collect");
};

function MyLimitOrders() {
  const { address } = useAccount();
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  const tx = useTx();
  const q = usePortfolio(address);
  const orders = q.data?.positions.filter(isLimit);
  const cancel = (p: Position) =>
    tx.run(async () => {
      await tx.sendStep({ label: "Cancel order", call: closeCall([{ id: p.id, pool: p.pool, mins: await burnMins(client, p.id, p.pool) }], address!, await deadline(client)) });
    }, "Order cancelled, tokens returned");

  if (!address) return null;
  return (
    <div className="flex flex-col gap-2">
      <div className="px-1 text-[15px] font-semibold">Your limit orders</div>
      <TxLine state={tx.state} />
      {q.isLoading && <div className="card p-4 text-center text-[13px] text-[var(--muted)]">Loading…</div>}
      {orders?.length === 0 && <div className="card p-4 text-center text-[13px] text-[var(--muted)]">No open limit orders.</div>}
      {orders?.map((p) => {
        const sellsBase = !!p.rule!.rules.up.trigger;
        const [sold, got] = sellsBase ? [p.pool.base, p.pool.quote] : [p.pool.quote, p.pool.base];
        const [lo, hi] = priceRange(p.pool, p.tickLower, p.tickUpper);
        const amount = sold.address === p.pool.token0.address ? p.amount0 : p.amount1;
        return (
          <div key={String(p.id)} className="card flex items-center gap-3 p-3 text-[13px]">
            <TokenIcon symbol={sold.symbol} size={26} />
            <div className="flex-1">
              <div className="font-semibold">{amount > 0 ? `Sell ${fmt(amount)} ${sold.symbol} → ${got.symbol}` : `Sold for ${got.symbol}: on its way to your wallet`}</div>
              <div className="text-[12px] text-[var(--muted)]">
                at {fmt(lo)}–{fmt(hi)} {p.pool.quote.symbol} per {p.pool.base.symbol} · {p.pool.label}
              </div>
            </div>
            <button className="btn btn-light" disabled={tx.state.busy} onClick={() => cancel(p)}>
              Cancel
            </button>
          </div>
        );
      })}
    </div>
  );
}

function trim(n: number) {
  if (!isFinite(n) || n === 0) return "";
  return n >= 1 ? String(Number(n.toPrecision(7))) : String(Number(n.toPrecision(5)));
}
