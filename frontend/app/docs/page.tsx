import type { Metadata } from "next";
import Docs from "@/components/docs/Docs";

export const metadata: Metadata = { title: "Docs · Alucard", description: "How Alucard works: checking a wallet, plans on Uniswap liquidity, keepers, and the internals." };

export default function Page() {
  return (
    <>
      <h1 className="sr-only">Alucard docs</h1>
      <Docs />
    </>
  );
}
