import type { Metadata } from "next";
import { notFound } from "next/navigation";
import PositionDetail from "@/components/PositionDetail";
import { InBrowser } from "@/app/providers";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  return { title: `Position #${(await params).id} · Alucard` };
}

/** A Uniswap v4 position, by the number of its NFT. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^\d{1,30}$/.test(id)) notFound();
  return (
    <InBrowser>
      <PositionDetail id={BigInt(id)} />
    </InBrowser>
  );
}
