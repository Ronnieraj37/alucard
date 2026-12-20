import type { Metadata } from "next";
import Swap from "@/components/Swap";
import { InBrowser } from "@/app/providers";

const description = "Swap test tokens through Uniswap v4 pools, or sell at a price you choose and earn pool fees while the order fills.";
export const metadata: Metadata = { title: "Swap and limit orders · Alucard", description };

export default function Page() {
  return (
    <InBrowser title="Swap" text={description}>
      <Swap />
    </InBrowser>
  );
}
