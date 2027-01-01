"use client";

// The box to check a wallet, on the app pages: paste an address or an ENS name, or use the wallet that is connected.
import { useAppKit } from "@reown/appkit/react";
import { ArrowRight, Loader2, Wallet } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { useAccount } from "wagmi";
import { positionKey, positionOf } from "@/lib/wallet";

export const looksLikeWallet = (t: string) => /^0x[0-9a-fA-F]{40}$/.test(t) || /^[^\s/]+\.[a-z]{2,}$/i.test(t) || !!positionOf(t);
/** The report's page for what was pasted: a position link becomes its short form (base-v3-123). */
export const walletPath = (t: string) => {
  const p = positionOf(t);
  return `/wallet/${encodeURIComponent(p ? positionKey(p) : t)}`;
};

/** Turns the connected wallet's address into a link only in the browser, where the wallet is known. */
export function useConnected() {
  const { address } = useAccount();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted ? address : undefined;
}

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** One box, one button: it checks what was pasted, else the connected wallet, else it connects one and goes on. */
export function useWalletBox(current?: string) {
  const router = useRouter();
  const mine = useConnected();
  const { open: connect } = useAppKit();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false); // a wallet was asked for here: its report opens once it is connected
  const [opening, start] = useTransition(); // until the report's page is there
  const isMine = !!mine && current?.toLowerCase() === mine.toLowerCase();
  const go = (t: string) => start(() => router.push(walletPath(t)));
  useEffect(() => {
    if (!asked || !mine) return;
    setAsked(false);
    start(() => router.push(`/wallet/${mine}`));
  }, [asked, mine, router]);
  return {
    mine,
    error,
    opening,
    /** Nothing was pasted and no wallet is connected: the button connects one. */
    connects: !text.trim() && !mine,
    /** Nothing was pasted, and the connected wallet is not the one on the page: the button opens its report. */
    opensMine: !text.trim() && !!mine && !isMine,
    input: {
      name: "w",
      value: text,
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
        setText(e.target.value);
        setError(null);
      },
      autoComplete: "off",
      spellCheck: false,
      "aria-invalid": !!error,
    },
    submit: (e: React.FormEvent) => {
      e.preventDefault();
      const t = text.trim();
      if (!t && !mine) {
        setAsked(true);
        return void connect();
      }
      if (!t && mine && !isMine) return go(mine);
      if (!looksLikeWallet(t)) return setError("Paste a wallet address (0x…), an ENS name or a Uniswap position link.");
      setText("");
      go(t);
    },
  };
}

export default function WalletCheck({ current }: { current?: string }) {
  const box = useWalletBox(current);
  const Icon = box.opening ? Loader2 : box.connects || box.opensMine ? Wallet : ArrowRight;
  return (
    <form action="/wallet" onSubmit={box.submit} noValidate className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <label htmlFor="check-wallet" className="sr-only">
          Wallet, ENS name or Uniswap position link
        </label>
        <input id="check-wallet" {...box.input} placeholder="Wallet, ENS name or Uniswap position link" className="input min-w-0 flex-1 basis-[260px]" />
        <button type="submit" className="btn btn-dark min-w-[168px] !rounded-full" disabled={box.opening}>
          {box.connects ? "Connect wallet" : box.opensMine ? "My wallet" : "Check"} <Icon className={`h-4 w-4 ${box.opening ? "animate-spin" : ""}`} aria-label={box.opening ? "Opening" : undefined} />
        </button>
      </div>
      {box.error && <p className="text-[13px] text-[var(--amber)]">{box.error}</p>}
    </form>
  );
}
