"use client";

// An address or an ENS name from the page's address, made into an address (ENS is read on Ethereum, from a public node).
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { isAddress } from "viem";
import WalletReport from "@/components/WalletReport";
import { positionOf, resolveWallet } from "@/lib/wallet";

export default function WalletLookup({ name }: { name: string }) {
  const [address, setAddress] = useState<string | null>(isAddress(name) ? name.toLowerCase() : null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (isAddress(name)) return;
    let live = true; // the visitor may leave before the answer is there
    setError(null);
    resolveWallet(name)
      .then((a) => live && setAddress(a.toLowerCase()))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [name, tries]);
  if (address) return <WalletReport address={address} pin={positionOf(name)} />;
  return (
    <div className="mx-auto max-w-[1240px] px-4 py-16 text-center md:px-6">
      {error ? (
        <>
          <p className="text-[15px]">{error}</p>
          <div className="mt-5 flex justify-center gap-2">
            <button className="btn btn-dark !rounded-full" onClick={() => setTries((n) => n + 1)}>
              Try again
            </button>
            <Link href="/wallet" className="btn btn-light !rounded-full">
              Another wallet
            </Link>
          </div>
        </>
      ) : (
        <p role="status" className="flex items-center justify-center gap-2 text-[var(--muted)]">
          <Loader2 className="h-4 w-4 animate-spin" /> Looking up {name}…
        </p>
      )}
    </div>
  );
}
