import type { Metadata } from "next";
import { InBrowser } from "@/app/providers";
import Proof from "@/components/private/Proof";

const description = "Check what Alucard hides on BNB Chain, without a wallet: what anyone can read of a hidden plan or order, and every transaction of a recorded run.";
export const metadata: Metadata = { title: "Check it yourself · Alucard", description };

export default function Page() {
  return (
    <InBrowser title="Check it yourself" text={description}>
      <Proof />
    </InBrowser>
  );
}
