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
  useEffect(() => {
    if (isAddress(name)) return setAddress(name.toLowerCase());
    setAddress(null);
    setError(null);
    resolveWallet(name)
      .then((a) => setAddress(a.toLowerCase()))
      .catch((e: Error) => setError(e.message));
  }, [name]);
  if (address) return <WalletReport address={address} pin={positionOf(name)} />;
  return (
    <div className="mx-auto max-w-[1240px] px-4 py-16 text-center md:px-6">
      {error ? (
        <>
          <p className="text-[15px]">{error}</p>
          <Link href="/wallet" className="btn btn-dark !rounded-full mt-5 inline-flex">
            Try another
          </Link>
        </>
      ) : (
        <p className="flex items-center justify-center gap-2 text-[var(--muted)]">
          <Loader2 className="h-4 w-4 animate-spin" /> Looking up {name}…
        </p>
      )}
    </div>
  );
}
