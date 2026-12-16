import type { Metadata } from "next";
import Keeper from "@/components/Keeper";

export const metadata: Metadata = { title: "Keeper · Alucard" };

export default function Page() {
  return <Keeper />;
}
