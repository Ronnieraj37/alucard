import type { Metadata } from "next";
import Positions from "@/components/Positions";

export const metadata: Metadata = { title: "Your positions · Alucard" };

export default function Page() {
  return <Positions />;
}
