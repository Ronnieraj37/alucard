import { notFound } from "next/navigation";
import PositionDetail from "@/components/PositionDetail";

/** A Uniswap v4 position, by the number of its NFT. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^\d{1,30}$/.test(id)) notFound();
  return <PositionDetail id={BigInt(id)} />;
}
