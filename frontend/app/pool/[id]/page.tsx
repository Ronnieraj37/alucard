import { notFound } from "next/navigation";
import PositionDetail from "@/components/PositionDetail";
import SharedDetail from "@/components/SharedDetail";

// 12 = a strategy run by keepers, s12 = one the hook runs inside swaps
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^s?\d{1,30}$/.test(id)) notFound();
  return id.startsWith("s") ? <SharedDetail id={BigInt(id.slice(1))} /> : <PositionDetail id={BigInt(id)} />;
}
