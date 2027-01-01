import type { Metadata } from "next";
import Positions from "@/components/Positions";
import { InBrowser } from "@/app/providers";

const description = "The Uniswap v4 positions in your wallet. Add a plan to one, see what it waits for, change it or take it off. The positions stay in your wallet.";
export const metadata: Metadata = { title: "Your positions · Alucard", description };

export default function Page() {
  return (
    <InBrowser narrow title="Your positions" text={description}>
      <Positions />
    </InBrowser>
  );
}
