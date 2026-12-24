"use client";

import { Check, Copy, Eye, EyeOff, Loader2, Lock, UserPlus } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { type PublicClient, isAddress } from "viem";
import { useAccount, usePublicClient, useSwitchChain, useWalletClient } from "wagmi";
import { Empty, TxLine } from "@/components/ui";
import { type Step } from "@/lib/autopilot";
import { CHAIN_ID, SUPPORTED, explorerAddress, setChain } from "@/lib/chain";
import { PRIVATE } from "@/lib/private";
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
          All that <a className="underline" href={explorerAddress(stored!.contract)} target="_blank" rel="noreferrer">the contract</a> stores of it: {raw.map((h) => <code key={h} className="block break-all text-[11.5px]">{h}</code>)}
        </p>
      )}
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

/** An encrypted value of one's own: a signature in the wallet shows it, here only. */
export function Reveal({ contract, handles, show }: { contract: `0x${string}`; handles: () => Promise<`0x${string}`[]>; show: (v: bigint[]) => string }) {
  const { client, wallet } = useZama();
  const [state, setState] = useState<{ text?: string; error?: string; busy?: boolean }>({});
  const go = async () => {
    setState({ busy: true });
    try {
      setState({ text: show(await reveal(client, wallet!, contract, await handles())) });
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

/** Let one other wallet read a hidden value: an accountant, a partner. For good: Zama has no way to take it back. */
export function Share({ step, what }: { step: (to: `0x${string}`) => Step; what: string }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const tx = useTx();
  if (!open)
    return (
      <button className="btn btn-light !py-1.5" onClick={() => setOpen(true)}>
        <UserPlus className="h-3.5 w-3.5" /> Share
      </button>
    );
  return (
    <form
      className="flex w-full flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void tx.run(() => tx.sendStep(step(to.trim() as `0x${string}`)), "Shared").then((ok) => ok && (setTo(""), setOpen(false)));
      }}
    >
      <label className="text-[12.5px] text-[var(--muted)]" htmlFor={`share-${what}`}>
        This wallet can read {what} from then on. It cannot be taken back; storing a new one hides that again.
      </label>
      <div className="flex gap-2">
        <input id={`share-${what}`} className="input" placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value)} spellCheck={false} />
        <button className="btn btn-dark" disabled={!isAddress(to.trim()) || tx.state.busy}>
          Share
        </button>
      </div>
      <TxLine state={tx.state} />
    </form>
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
