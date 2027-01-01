"use client";

// The wallet check with no wallet chosen yet: a connected wallet opens straight away, else paste one.
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import WalletCheck, { useConnected } from "@/components/WalletCheck";
import { Loading } from "@/components/ui";
import { useReturning } from "@/lib/returning";

export default function WalletStart() {
  const router = useRouter();
  const mine = useConnected();
  const returning = useReturning();
  useEffect(() => {
    if (mine) router.replace(`/wallet/${mine}`);
  }, [mine, router]);
  return (
    <div className="mx-auto w-full max-w-[760px] px-4 py-8">
      <h1 className="page-h">Check a wallet</h1>
      <p className="page-sub mb-6 mt-3">See how its Uniswap positions did, with and without a plan. Ethereum, Base and Arbitrum.</p>
      {mine || returning ? <Loading text="Finding your wallet…" /> : <WalletCheck />}
    </div>
  );
}
