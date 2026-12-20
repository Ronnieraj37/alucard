import type { Metadata } from "next";
import Keeper from "@/components/Keeper";
import { InBrowser } from "@/app/providers";

const description = "Anyone can run a step of a plan once its condition is true, and is paid the gas and a margin for it. See what is ready now, and run it from here or with your own bot.";
export const metadata: Metadata = { title: "Keeper · Alucard", description };

export default function Page() {
  return (
    <InBrowser title="The keeper" text={description}>
      <Keeper />
    </InBrowser>
  );
}
