"use client";

import { Check, Copy, Eye, EyeOff, Loader2, Lock, LockOpen, Radar, UserPlus } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { type PublicClient, isAddress } from "viem";
import { useAccount, usePublicClient, useSwitchChain, useWalletClient } from "wagmi";
import { Empty, TxLine } from "@/components/ui";
import { CHAIN_ID, SUPPORTED, explorerAddress, setChain } from "@/lib/chain";
import { chooseKeeper, letRead, stopReading } from "@/lib/desk";
import { PRIVATE, useKeeper, useMayRead } from "@/lib/private";
import { explain, useTx } from "@/lib/tx";
import { reveal } from "@/lib/zama";

export const Page = ({ children }: { children: ReactNode }) => <div className="mx-auto flex max-w-[760px] flex-col gap-4 px-4 py-8">{children}</div>;

/** Loans and hidden prices exist on BNB Chain only: elsewhere, one button goes there. */
export function OnBnb({ what, children }: { what: string; children: ReactNode }) {
  const { isConnected } = useAccount();
  const { switchChain } = useSwitchChain();
  if (PRIVATE) return children;
  return (
    <Page>
      <Empty text={SUPPORTED.includes(97) ? `${what} on BNB Chain's testnet.` : `${what} on BNB Chain's testnet, and are not deployed there yet.`}>
        {SUPPORTED.includes(97) && (
          <button className="btn btn-dark" onClick={() => (isConnected ? switchChain({ chainId: 97 as never }, { onSuccess: () => setChain(97) }) : setChain(97))}>
            Go to BNB Chain
          </button>
        )}
      </Empty>
    </Page>
  );
}

/** The connected wallet as Zama's library wants it. */
export function useZama() {
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  const { data: wallet } = useWalletClient({ chainId: CHAIN_ID as never });
  return { client, wallet };
}

/** Two short lists: what stays hidden, and what everyone can read. The second one is as long as it honestly is. */
export function SeenByOthers({ hidden, seen, stored }: { hidden: string[]; seen: string[]; stored?: { contract: `0x${string}`; handles: () => Promise<`0x${string}`[]>; key: string } }) {
  const [open, setOpen] = useState(false);
  const raw = useQuery({ queryKey: ["stored", stored?.key], enabled: open && !!stored, refetchInterval: false, queryFn: () => stored!.handles() }).data;
  return (
    <details className="card p-4 text-[13px]" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-[var(--ink)]">
        <EyeOff className="h-4 w-4 text-[var(--glow)]" /> What others can see
      </summary>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <List title="Hidden" icon={<Lock className="h-3.5 w-3.5 text-[var(--sage)]" />} items={hidden} />
        <List title="Public" icon={<Eye className="h-3.5 w-3.5 text-[var(--amber)]" />} items={seen} />
      </div>
      {!!raw?.length && (
        <p className="mt-3 border-t border-[var(--line2)] pt-3 text-[12px] leading-relaxed text-[var(--muted)]">
          What <a className="underline" href={explorerAddress(stored!.contract)} target="_blank" rel="noreferrer">the contract</a> stores of it: {raw.length} encrypted {raw.length === 1 ? "number" : `numbers, always ${raw.length} of them`}{raw.length > 3 && ". The first three"}: {raw.slice(0, 3).map((h) => <code key={h} className="block break-all text-[11.5px]">{h}</code>)}
        </p>
      )}
      <p className="mt-3 text-[12px]">
        <Link className="underline underline-offset-4 hover:text-[var(--ink)]" href="/proof">
          Check it yourself, without a wallet
        </Link>
      </p>
    </details>
  );
}
const List = ({ title, icon, items }: { title: string; icon: ReactNode; items: string[] }) => (
  <div>
    <div className="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--ink2)]">
      {icon} {title}
    </div>
    <ul className="flex flex-col gap-1 text-[12.5px] leading-snug text-[var(--muted)]">
      {items.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ul>
  </div>
);

/** An encrypted value of one's own, or of an `owner` who lets one read it: a signature in the wallet shows it, here only. */
export function Reveal({ contract, owner, handles, show }: { contract: `0x${string}`; owner?: `0x${string}`; handles: () => Promise<`0x${string}`[]>; show: (v: bigint[]) => string }) {
  const { client, wallet } = useZama();
  const [state, setState] = useState<{ text?: string; error?: string; busy?: boolean }>({});
  const go = async () => {
    setState({ busy: true });
    try {
      setState({ text: show(await reveal(client, wallet!, contract, await handles(), owner)) });
    } catch (e) {
      const m = explain(e);
      setState({ error: /cancelled/.test(m) ? m : "Zama did not answer. It is stored safely: try again in a few minutes." });
    }
  };
  if (state.text)
    return (
      <span className="inline-flex items-center gap-2 text-[14px] font-medium text-[var(--ink)]">
        {state.text}
        <button className="text-[var(--muted)] hover:text-[var(--ink)]" onClick={() => setState({})} aria-label="Hide it again">
          <EyeOff className="h-4 w-4" />
        </button>
      </span>
    );
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button className="btn btn-light !py-1.5" onClick={go} disabled={!wallet || state.busy} title="One signature. Nothing is sent to the chain.">
        {state.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Eye className="h-3.5 w-3.5" />} {state.busy ? "Reading…" : "Show me"}
      </button>
      {state.error && <span className="text-[12px] text-[var(--rose)]">{state.error}</span>}
    </span>
  );
}

const READERS = "alucard.readers"; // whom this browser let read what: the chain has it by address only, so it cannot list them
const readers = (key: string): `0x${string}`[] => {
  try {
    return JSON.parse(localStorage.getItem(READERS) ?? "{}")[key] ?? [];
  } catch {
    return [];
  }
};
function remember(key: string, list: string[]) {
  try {
    localStorage.setItem(READERS, JSON.stringify({ ...JSON.parse(localStorage.getItem(READERS) ?? "{}"), [key]: list }));
  } catch {
    // no storage: sharing works, only the list below is not kept
  }
}
const TIMES = [
  { days: 1, name: "1 day" },
  { days: 7, name: "1 week" },
  { days: 30, name: "1 month" },
];

/** Let another wallet read what one hides in a contract, until a date: an accountant, a partner. `path`: where they look. */
export function Share({ contract, what, path }: { contract: `0x${string}`; what: string; path: string }) {
  const { address } = useAccount();
  const key = `${contract}:${address}`.toLowerCase();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [days, setDays] = useState(7);
  const [list, setList] = useState<`0x${string}`[]>([]);
  const tx = useTx();
  const who = to.trim() as `0x${string}`;
  const save = (l: `0x${string}`[]) => (remember(key, l), setList(l));
  if (!open)
    return (
      <button className="btn btn-light !py-1.5" onClick={() => (setList(readers(key)), setOpen(true))}>
        <UserPlus className="h-3.5 w-3.5" /> Share
      </button>
    );
  return (
    <form
      className="flex w-full flex-col gap-2 rounded-[12px] bg-[var(--line2)] p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void tx.run(() => tx.sendStep(letRead(contract, who, days)), "Shared").then((ok) => ok && (save([...list.filter((x) => !same(x, who)), who]), setTo("")));
      }}
    >
      <label className="text-[12.5px] text-[var(--muted)]" htmlFor={`share-${contract}`}>
        This wallet can read {what}, also ones you add later, until the day you choose. It cannot change or move anything.
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input id={`share-${contract}`} className="input min-w-0 flex-1" placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value)} spellCheck={false} />
        {TIMES.map((t) => (
          <button key={t.days} type="button" className="chip" data-on={t.days === days} aria-pressed={t.days === days} onClick={() => setDays(t.days)}>
            {t.name}
          </button>
        ))}
        <button className="btn btn-dark" disabled={!isAddress(who) || same(who, address) || tx.state.busy}>
          Share
        </button>
      </div>
      {!!list.length && (
        <div className="flex flex-col gap-1.5 border-t border-[var(--line)] pt-2">
          {list.map((x) => (
            <Reader key={x} owner={address!} who={x} contract={contract} busy={tx.state.busy} stop={() => tx.run(() => tx.sendStep(stopReading(contract, x)), "They can no longer read it").then((ok) => ok && save(list.filter((y) => y !== x)))} />
          ))}
          <button type="button" className="self-start text-[12.5px] underline underline-offset-4 hover:text-[var(--ink)]" onClick={() => void navigator.clipboard.writeText(location.origin + path)}>
            Copy the link they open
          </button>
        </div>
      )}
      <TxLine state={tx.state} />
    </form>
  );
}
function Reader({ owner, who, contract, busy, stop }: { owner: `0x${string}`; who: `0x${string}`; contract: `0x${string}`; busy: boolean; stop: () => void }) {
  const until = useMayRead(owner, who, contract).data;
  return (
    <div className="flex items-center gap-2 text-[12.5px] text-[var(--ink2)]">
      <span className="font-mono">{short(who)}</span>
      <span className="text-[var(--muted)]">{until === undefined ? "…" : until ? `until ${new Date(until * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : "ended"}</span>
      <button type="button" className="ml-auto underline underline-offset-4 hover:text-[var(--ink)]" disabled={busy} onClick={stop}>
        {until ? "Stop" : "Remove"}
      </button>
    </div>
  );
}

/** One switch for the whole plan, not one per side: on one side alone it would say which side has something to hide. */
export function HideSwitch({ on, set }: { on: boolean; set: (on: boolean) => void }) {
  return (
    <div className="mt-3 flex w-full max-w-[520px] text-left items-start gap-3 rounded-[12px] border border-[var(--line)] bg-[var(--card,var(--paper))] px-4 py-3">
      {on ? <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[var(--glow)]" /> : <LockOpen className="mt-0.5 h-4 w-4 shrink-0 text-[var(--muted)]" />}
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium text-[var(--ink)]" id="hide-plan">
          Hide my conditions
        </div>
        <p className="text-[12px] leading-relaxed text-[var(--muted)]">
          {on ? "When it acts is encrypted: which conditions, their numbers, and which side. What it does stays public." : "Everyone can read when this plan acts, and trade against it."}
        </p>
      </div>
      <button type="button" role="switch" aria-checked={on} aria-labelledby="hide-plan" onClick={() => set(!on)} className={`relative mt-0.5 h-6 w-10 shrink-0 rounded-full transition-colors ${on ? "bg-[var(--ink)]" : "bg-[var(--line)]"}`}>
        <span className={`absolute left-1 top-1 h-4 w-4 rounded-full bg-[var(--paper)] transition-transform ${on ? "translate-x-4" : ""}`} />
      </button>
    </div>
  );
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Who may ask whether a hidden level is reached: anyone, with public answers, or one keeper of the owner's choice. It is one
 * choice for everything they hide. */
export function KeeperChoice({ owner, mine }: { owner: `0x${string}`; mine: boolean }) {
  const { data: keeper, isLoading } = useKeeper(owner);
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState<string>(PRIVATE?.bot ?? "");
  const tx = useTx();
  const who = !keeper ? "Anyone" : same(keeper, PRIVATE?.bot) ? "Only Alucard's keeper and the owner" : `Only ${short(keeper)} and the owner`;
  const choose = (k: `0x${string}` | null) => tx.run(() => tx.sendStep(chooseKeeper(k)), k ? "Only your keeper may ask now" : "Anyone may ask now").then((ok) => ok && setOpen(false));
  if (isLoading) return null;
  return (
    <div className="card flex flex-col gap-3 p-4 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <Radar className="h-4 w-4 text-[var(--glow)]" />
        <span className="font-medium text-[var(--ink)]">Who may check it</span>
        <span className="text-[var(--ink2)]">{who}</span>
        {mine && (
          <button className="btn btn-light ml-auto !py-1.5" onClick={() => setOpen((x) => !x)} aria-expanded={open}>
            Change
          </button>
        )}
      </div>
      <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
        {keeper
          ? "A “not yet” stays with whoever asked. Nothing becomes public until it acts. If that keeper is off, only the owner can step in."
          : "Every answer is public. Each “not yet” is a small hint for someone who watches."}
      </p>
      {open && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void choose(to.trim() as `0x${string}`);
          }}
        >
          <label className="text-[12.5px] text-[var(--muted)]" htmlFor="keeper-address">
            One keeper only, for everything you hide. It learns each answer, never your numbers, and it cannot move your money.
          </label>
          <div className="flex flex-wrap gap-2">
            <input id="keeper-address" className="input min-w-0 flex-1" placeholder="0x… the keeper's address" value={to} onChange={(e) => setTo(e.target.value)} spellCheck={false} />
            <button className="btn btn-dark" disabled={!isAddress(to.trim()) || same(to.trim(), keeper) || tx.state.busy}>
              Only this one
            </button>
            {keeper && (
              <button type="button" className="btn btn-light" disabled={tx.state.busy} onClick={() => void choose(null)}>
                Let anyone ask
              </button>
            )}
          </div>
          <TxLine state={tx.state} />
        </form>
      )}
    </div>
  );
}

export function CopyAddress({ address }: { address: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="input flex items-center justify-between gap-2 text-left font-mono !text-[12.5px]"
      onClick={() => void navigator.clipboard.writeText(address).then(() => (setDone(true), setTimeout(() => setDone(false), 1500)))}
      aria-label="Copy the address"
    >
      <span className="truncate">{address}</span>
      {done ? <Check className="h-4 w-4 shrink-0 text-[var(--sage)]" /> : <Copy className="h-4 w-4 shrink-0 text-[var(--muted)]" />}
    </button>
  );
}

/** Where a loan stands between safe and liquidated. */
export function HealthBar({ health, protectAt, start }: { health: number | null; protectAt?: number | null; start?: number }) {
  const at = (h: number) => `${Math.min(100, Math.max(0, (Math.log(h) / Math.log(2.5)) * 100))}%`; // 1 at the left, 2.5 at the right
  const now = health ?? start;
  if (now === undefined) return null;
  const tone = now < 1.05 ? "var(--rose)" : now < 1.2 ? "var(--amber)" : "var(--sage)";
  return (
    <div role="img" aria-label={`Health ${isFinite(now) ? now.toFixed(2) : "no debt"}. At 1.00 the loan can be liquidated.`}>
      <div className="relative h-2 rounded-full bg-[var(--line2)]">
        <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: at(Math.max(1, now)), background: tone }} />
        {!!protectAt && <div className="absolute -inset-y-1 w-0.5 rounded bg-[var(--ink)]" style={{ left: at(protectAt) }} />}
      </div>
      <div className="relative mt-1.5 h-4 text-[11.5px] text-[var(--muted)]">
        <span className="absolute left-0">1.00 liquidated</span>
        {!!protectAt && protectAt > 1.1 && (
          <span className="absolute -translate-x-1/2 max-sm:hidden" style={{ left: `max(150px, ${at(protectAt)})` }}>
            {protectAt.toFixed(2)} protected
          </span>
        )}
        <span className="absolute right-0">2.50</span>
      </div>
    </div>
  );
}
