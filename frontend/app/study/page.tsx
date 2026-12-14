import type { Metadata } from "next";
import Study from "@/components/Study";

const title = "What real LPs would have got · Alucard";
const description = "508 real Uniswap ETH/USDC positions, replayed swap by swap: as they were, and with five rules. Every result is shown, good and bad.";

export const metadata: Metadata = {
  title,
  description,
  openGraph: { title, description, url: "/study" },
  twitter: { card: "summary_large_image", title, description },
};

export default function Page() {
  return <Study />;
}
