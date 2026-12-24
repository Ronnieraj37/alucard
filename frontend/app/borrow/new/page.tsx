import type { Metadata } from "next";
import { InBrowser } from "@/app/providers";
import NewLoan from "@/components/private/NewLoan";

const description = "Open a loan and the position it pays for in one go: how much to borrow, the range, and the hidden level at which the position goes to the loan.";
export const metadata: Metadata = { title: "New loan · Alucard", description };

export default function Page() {
  return (
    <InBrowser title="New loan" text={description}>
      <NewLoan />
    </InBrowser>
  );
}
