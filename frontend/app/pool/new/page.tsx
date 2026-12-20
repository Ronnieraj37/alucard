import type { Metadata } from "next";
import AddLiquidity from "@/components/AddLiquidity";
import { InBrowser } from "@/app/providers";

const description = "Open a Uniswap v4 position with one token or two, and give it a plan: sell at a price, take profit in steps, follow the price, or move to another pool and come back. Test the plan on real swaps first. On a test network, with free test tokens.";
export const metadata: Metadata = { title: "New position · Alucard", description };

export default function Page() {
  return (
    <InBrowser title="New position" text={description}>
      <AddLiquidity />
    </InBrowser>
  );
}
