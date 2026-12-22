"use client";

// The wallet check with no wallet chosen yet: a connected wallet opens straight away, else paste one.
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import WalletCheck, { useConnected } from "@/components/WalletCheck";

export default function WalletStart() {
  const router = useRouter();
  const mine = useConnected();
  useEffect(() => {
    if (mine) router.replace(`/wallet/${mine}`);
  }, [mine, router]);
  return (
    <div className="mx-auto w-full max-w-[1240px] px-4 pb-20 pt-6 md:px-6">
      <h1 className="page-h sm">Check a wallet</h1>
      <p className="mt-2 max-w-[62ch] text-[15px] leading-relaxed text-[var(--muted)]">
        Paste any wallet. Each of its Uniswap v3 and v4 positions on Ethereum, Base and Arbitrum is replayed on its own pool&apos;s real history, next to what it really made. Read-only: nothing to sign.
      </p>
      <div className="card mt-6 max-w-[760px] p-5 md:p-6">
        <WalletCheck />
        <p className="mt-3 text-[13px] text-[var(--muted)]">Connect your wallet at the top and your own positions open here by themselves.</p>
      </div>
    </div>
  );
}
