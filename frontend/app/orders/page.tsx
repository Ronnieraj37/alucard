import type { Metadata } from "next";
import { InBrowser } from "@/app/providers";
import Orders from "@/components/private/Orders";

const description = "Limit and stop orders whose prices and sizes are encrypted: nobody can read them before the market gets there. BNB Chain testnet.";
export const metadata: Metadata = { title: "Hidden orders · Alucard", description };

export default function Page() {
  return (
    <InBrowser title="Hidden orders" text={description}>
      <Orders />
    </InBrowser>
  );
}
