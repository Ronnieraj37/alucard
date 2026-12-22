"use client";

// The box to check a wallet, on the app pages: paste an address or an ENS name, or use the wallet that is connected.
import { ArrowRight, Wallet } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useAccount } from "wagmi";

export const looksLikeWallet = (t: string) => /^0x[0-9a-fA-F]{40}$/.test(t) || /^[^\s/]+\.[a-z]{2,}$/i.test(t);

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
  const open = (t: string) => router.push(`/wallet/${encodeURIComponent(t)}`);
  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!looksLikeWallet(t)) return setError("Paste a wallet address (0x…) or an ENS name.");
    setText("");
    open(t);
  };
  const isMine = !!mine && current?.toLowerCase() === mine.toLowerCase();
  return (
    <form action="/wallet" onSubmit={go} noValidate className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <label htmlFor="check-wallet" className="sr-only">
          Wallet address or ENS name
        </label>
        <input
          id="check-wallet"
          name="w"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          placeholder="0x… wallet address or ENS name"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!!error}
          className="input min-w-0 flex-1 basis-[260px]"
        />
        <button type="submit" className="btn btn-dark !rounded-full">
          Check <ArrowRight className="h-4 w-4" />
        </button>
        {mine && !isMine && (
          <button type="button" className="btn btn-light !rounded-full" onClick={() => open(mine)}>
            <Wallet className="h-4 w-4" /> My wallet
          </button>
        )}
      </div>
      {error && <p className="text-[13px] text-[var(--amber)]">{error}</p>}
    </form>
  );
}
