import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isAddress } from "viem";
import { InBrowser } from "@/app/providers";
import LoanDetail from "@/components/private/LoanDetail";

export const metadata: Metadata = { title: "Your loan · Alucard" };

export default async function Page({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!isAddress(address)) notFound();
  return (
    <InBrowser>
      <LoanDetail address={address} />
    </InBrowser>
  );
}
