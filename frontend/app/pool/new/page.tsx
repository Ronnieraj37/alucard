import type { Metadata } from "next";
import AddLiquidity from "@/components/AddLiquidity";

export const metadata: Metadata = { title: "New position · Alucard" };

export default function Page() {
  return <AddLiquidity />;
}
