import type { Metadata } from "next";
import { InBrowser } from "@/app/providers";
import WalletLookup from "@/components/WalletLookup";

const description = "A wallet's Uniswap positions on Ethereum, Base and Arbitrum: what each really made, and what the best of our plans would have made with the same money over the same time.";
export const metadata: Metadata = { title: "Wallet check · Alucard", description };

export default async function Page({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  return (
    <InBrowser title="Wallet check" text={description}>
      {/* a new wallet starts from nothing: no address, list or result of the one before */}
      <WalletLookup key={address} name={decodeURIComponent(address)} />
    </InBrowser>
  );
}
