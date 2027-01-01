import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { InBrowser } from "@/app/providers";
import WalletStart from "@/components/WalletStart";

const description = "Paste any wallet. Its newest Uniswap v3 and v4 positions on Ethereum, Base and Arbitrum are replayed with 12 plans on their own pools' real history, next to what they really made.";
export const metadata: Metadata = { title: "Check a wallet · Alucard", description };

// a check sent before the page's script loaded arrives as /wallet?w=…
export default async function Page({ searchParams }: { searchParams: Promise<{ w?: string }> }) {
  const w = (await searchParams).w?.trim();
  if (w) redirect(`/wallet/${encodeURIComponent(w)}`);
  return (
    <InBrowser narrow title="Check a wallet" text={description}>
      <WalletStart />
    </InBrowser>
  );
}
