"use client";

import { Check, ChevronDown, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatUnits } from "viem";
import { useReadContracts } from "wagmi";
import { pricesAbi, ruleBookAbi } from "@/lib/generated/abis";
import { type Ask } from "@/lib/autopilot";
import { CHAIN_ID } from "@/lib/chain";
import { CORE, type Pool, type Token, fmt, pctForTicks, priceAtTick } from "@/lib/pools";
import { type TxState } from "@/lib/tx";

export function TxLine({ state }: { state: TxState }) {
  if (state.error) return <div className="text-[12px] text-[var(--rose)]">{state.error}</div>;
  if (state.message) return <div className={`text-[12px] ${state.busy ? "text-[var(--muted)]" : "text-[var(--sage)]"}`}>{state.message}</div>;
  return null;
}

/** What the wallet asks for, one line each. While it runs: what is done, and what it waits for now. One question needs no list. */
export function AskList({ list }: { list?: TxState["list"] }) {
  if (!list || list.asks.length < 2) return null;
  return (
    <ol className="asks" aria-live="polite">
      {list.asks.map((a, i) => {
        const state = i < list.at ? "done" : i === list.at ? "now" : "next";
        return (
          <li key={i} data-state={state} aria-current={state === "now" ? "step" : undefined}>
            <span className="asks-n">{state === "done" ? <Check className="h-3.5 w-3.5" /> : state === "now" && list.sent ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : i + 1}</span>
            <span>
              <b>{a.label}</b>
              {state === "now" ? <i>{list.sent ? "Sent. Waiting for the block…" : "Confirm in your wallet"}</i> : state === "next" && a.why ? <i>{a.why}</i> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
/** Before anything is sent: how often the wallet will ask, and for what. */
export function AskPreview({ asks }: { asks: Ask[] }) {
  const later = asks.filter((a) => !a.first).length;
  if (asks.length < 2) return <p className="px-1 text-center text-[12.5px] text-[var(--muted)]">Your wallet will ask once.</p>;
  return (
    <details className="asks-pre">
      <summary>
        Your wallet will ask {times(asks.length)}
        {later < asks.length ? `. Next time, only ${times(later)}` : ""} <ChevronDown className="h-3.5 w-3.5" />
      </summary>
      <ol className="asks">
        {asks.map((a, i) => (
          <li key={i} data-state="next">
            <span className="asks-n">{i + 1}</span>
            <span>
              <b>{a.label}</b>
              <i>{a.why}</i>
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** A menu under its button: closes on a click elsewhere and on Escape. */
export function useMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  return { open, setOpen, ref };
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="label mb-1">{label}</div>
      {children}
      {hint && <div className="mt-1 text-[12px] text-[var(--muted)]">{hint}</div>}
    </div>
  );
}

/** Number input with a unit on the right. Keeps what the user typed while it is not a valid number yet. */
export function Suffix({ value, suffix, onChange }: { value: number | undefined; suffix: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value === undefined || isNaN(value) ? "" : String(value));
  const typing = useRef(false);
  useEffect(() => {
    if (!typing.current) setText(value === undefined || isNaN(value) ? "" : String(value));
    typing.current = false;
  }, [value]);
  return (
    <div className="relative">
      <input
        className="input pr-16"
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          typing.current = true;
          setText(e.target.value);
          onChange(e.target.value);
        }}
      />
      <span className="pointer-events-none absolute right-3 top-2 text-[13px] text-[var(--muted)]">{suffix}</span>
    </div>
  );
}

/** Uniswap-style token amount box. */
export function TokenBox({
  label,
  token,
  value,
  onChange,
  balance,
  readOnly,
  right,
  dim,
}: {
  label: string;
  token: Token;
  value: string;
  onChange?: (v: string) => void;
  balance?: bigint;
  readOnly?: boolean;
  right?: React.ReactNode;
  dim?: string;
}) {
  const have = balance === undefined ? undefined : Number(balance) / 10 ** token.decimals;
  const all = balance === undefined ? "" : formatUnits(balance, token.decimals); // exact: the whole balance, never a wei more
  return (
    <div className="rounded-[12px] bg-[var(--paper)] p-4 shadow-[inset_0_0_0_1px_var(--line2)]">
      {label !== token.symbol && <div className="mb-1 text-[13px] text-[var(--muted)]">{label}</div>}
      <div className="flex items-center gap-3">
        <input
          className="min-w-0 flex-1 bg-transparent text-[30px] font-medium outline-none placeholder:text-[var(--muted2)]"
          placeholder="0"
          inputMode="decimal"
          value={value}
          readOnly={readOnly}
          onChange={(e) => {
            const v = e.target.value.replace(",", ".");
            if (/^\d*\.?\d*$/.test(v)) onChange?.(v); // digits and one dot, nothing else
          }}
        />
        {right ?? <TokenPill token={token} />}
      </div>
      <div className="mt-1 flex justify-between text-[12px] text-[var(--muted)]">
        <span>{dim ?? ""}</span>
        {have !== undefined && (
          <button className="hover:text-[var(--ink)]" onClick={() => onChange?.(all)} disabled={readOnly}>
            Balance {fmt(have)}
          </button>
        )}
      </div>
    </div>
  );
}

const TOKEN_COLORS: Record<string, string> = {
  WETH: "#627eea",
  ETH: "#627eea",
  WBTC: "#f7931a",
  USDC: "#2775ca",
  USDT: "#26a17b",
  DAI: "#f5ac37",
  LINK: "#2a5ada",
  BNB: "#f0b90b",
  BTCB: "#f7931a",
};

export function TokenIcon({ symbol, size = 20 }: { symbol: string; size?: number }) {
  return (
    <span
      className="grid shrink-0 place-items-center rounded-full font-bold text-white"
      style={{ width: size, height: size, background: TOKEN_COLORS[symbol] ?? "#888", fontSize: size * 0.42 }}
    >
      {symbol.slice(0, 1)}
    </span>
  );
}

export function TokenPill({ token, onClick }: { token: Token; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--white)] py-1 pl-1 pr-3 text-[15px] font-semibold ${onClick ? "hover:border-[var(--glow)]" : "cursor-default"}`}
    >
      <TokenIcon symbol={token.symbol} size={24} />
      {token.symbol}
      {onClick && <ChevronDown className="h-4 w-4 text-[var(--muted)]" />}
    </button>
  );
}

export function PoolIcons({ pool }: { pool: Pool }) {
  return (
    <span className="flex">
      <TokenIcon symbol={pool.base.symbol} size={22} />
      <span className="-ml-1.5">
        <TokenIcon symbol={pool.quote.symbol} size={22} />
      </span>
    </span>
  );
}

/** Simple popover list. */
export function Menu<T>({
  items,
  render,
  onPick,
  onClose,
  anchored,
  current,
}: {
  items: T[];
  render: (t: T) => React.ReactNode;
  onPick: (t: T) => void;
  onClose: () => void;
  /** Open in place, under the button it belongs to (the button's parent must be `relative`). */
  anchored?: boolean;
  current?: T;
}) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  if (anchored)
    return (
      <>
        <div className="fixed inset-0 z-40" onClick={onClose} aria-hidden />
        <div role="listbox" className="pop absolute inset-x-0 top-[calc(100%+6px)] z-50 max-h-[min(60vh,420px)] overflow-y-auto p-1.5">
          {items.map((t, i) => (
            <button
              key={i}
              role="option"
              aria-selected={t === current}
              autoFocus={t === current}
              className="flex w-full items-center gap-3 rounded-[9px] px-3 py-2.5 text-left hover:bg-[var(--line2)] focus-visible:bg-[var(--line2)] focus-visible:outline-none aria-selected:bg-[rgba(255,255,255,0.06)]"
              onClick={() => onPick(t)}
            >
              {render(t)}
            </button>
          ))}
        </div>
      </>
    );
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" onClick={onClose}>
      <div className="card max-h-[70vh] w-full max-w-sm overflow-y-auto p-2 shadow-xl" onClick={(e) => e.stopPropagation()}>
        {items.map((t, i) => (
          <button key={i} className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left hover:bg-[var(--line2)]" onClick={() => onPick(t)}>
            {render(t)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Empty({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="card flex flex-col items-center gap-3 p-10 text-center text-[13px] text-[var(--muted)]">
      {text}
      {children}
    </div>
  );
}

/** A page or a part of it that is still being read. */
export function Loading({ text }: { text: string }) {
  return (
    <div role="status" className="card flex items-center justify-center gap-2 p-10 text-[13px] text-[var(--muted)]">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {text}
    </div>
  );
}

/** What could not be read, and a way to ask again. */
export function Failed({ text, retry, busy }: { text: string; retry: () => void; busy?: boolean }) {
  return (
    <Empty text={text}>
      <button className="btn btn-light !rounded-full" onClick={retry} disabled={busy}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Try again
      </button>
    </Empty>
  );
}

/** Plans run only while a pool's price is near Chainlink's: say so when it is not, and by how much. */
export function BandNote({ pool }: { pool: Pool }) {
  const { data } = useReadContracts({
    contracts: [
      { chainId: CHAIN_ID, address: CORE.ruleBook, abi: ruleBookAbi, functionName: "tickOf", args: [pool.index] },
      { chainId: CHAIN_ID, address: CORE.prices, abi: pricesAbi, functionName: "pairTick", args: [pool.key.currency0, pool.key.currency1] },
      { chainId: CHAIN_ID, address: CORE.prices, abi: pricesAbi, functionName: "bandOf", args: [pool.key.currency0, pool.key.currency1] },
    ],
    query: { refetchInterval: 30_000 },
  });
  const [near, link, band] = data ?? [];
  if (near?.status !== "success" || link?.status !== "success" || near.result[0]) return null;
  const width = band?.status === "success" ? `within ${+pctForTicks(band.result).toFixed(1)}%` : "near it";
  const text = link.result[0]
    ? (() => {
        const off = (priceAtTick(pool, near.result[1]) / priceAtTick(pool, link.result[1]) - 1) * 100;
        return `This pool's price is ${Math.abs(off).toFixed(1)}% ${off < 0 ? "below" : "above"} Chainlink's. Plans here wait until it is back ${width}; swaps and deposits still use the pool's price.`;
      })()
    : "Chainlink has no fresh price for this pair right now, so plans here wait.";
  return (
    <p role="status" className="rounded-[10px] bg-[var(--amber-lt)] px-3 py-2 text-[12.5px] text-[var(--amber)]">
      {text}
    </p>
  );
}
