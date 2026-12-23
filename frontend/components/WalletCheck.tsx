"use client";

// The box to check a wallet, on the app pages: paste an address or an ENS name, or use the wallet that is connected.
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

export default function WalletCheck({ current }: { current?: string }) {
  const router = useRouter();
  const mine = useConnected();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [opening, start] = useTransition(); // until the report's page is there
  const open = (t: string) => start(() => router.push(walletPath(t)));
  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!looksLikeWallet(t)) return setError("Paste a wallet address (0x…), an ENS name or a Uniswap position link.");
    setText("");
    open(t);
  };
  const isMine = !!mine && current?.toLowerCase() === mine.toLowerCase();
  return (
    <form action="/wallet" onSubmit={go} noValidate className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <label htmlFor="check-wallet" className="sr-only">
          Wallet, ENS name or Uniswap position link
        </label>
        <input
          id="check-wallet"
          name="w"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          placeholder="Wallet, ENS name or Uniswap position link"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!!error}
          className="input min-w-0 flex-1 basis-[260px]"
        />
        <button type="submit" className="btn btn-dark !rounded-full" disabled={opening}>
          Check {opening ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Opening" /> : <ArrowRight className="h-4 w-4" />}
        </button>
        {mine && !isMine && (
          <button type="button" className="btn btn-light !rounded-full" disabled={opening} onClick={() => open(mine)}>
            <Wallet className="h-4 w-4" /> My wallet
          </button>
        )}
      </div>
      {error && <p className="text-[13px] text-[var(--amber)]">{error}</p>}
    </form>
  );
}
