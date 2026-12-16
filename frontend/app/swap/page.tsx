import type { Metadata } from "next";
import Swap from "@/components/Swap";

export const metadata: Metadata = { title: "Swap and limit orders · Alucard" };

export default function Page() {
  return <Swap />;
}
