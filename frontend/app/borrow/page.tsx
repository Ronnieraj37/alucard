import type { Metadata } from "next";
import { InBrowser } from "@/app/providers";
import Loans from "@/components/private/Loans";

const description = "Borrow BNB against dollars, earn trading fees with it, and let the position pay the loan down at a level nobody can read. BNB Chain testnet.";
export const metadata: Metadata = { title: "Loans · Alucard", description };

export default function Page() {
  return (
    <InBrowser title="Loans" text={description}>
      <Loans />
    </InBrowser>
  );
}
