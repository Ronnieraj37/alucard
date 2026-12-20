import type { Metadata } from "next";
import Link from "next/link";
import BacktestPage from "@/components/BacktestPage";
import { InBrowser } from "@/app/providers";

const title = "Backtest a plan on real Uniswap swaps · Alucard";
const description = "Replay a plan for a Uniswap position on every real swap of six months: exits, steps, moves to another pool and back. Next to no plan and to just holding. No wallet needed.";
export const metadata: Metadata = { title, description, alternates: { canonical: "/backtest" }, openGraph: { title, description, url: "/backtest" } };

export default function Page() {
  return (
    <>
      <div className="mx-auto max-w-[1240px] px-4 pt-8">
        <h1 className="page-h">What would your plan have done?</h1>
        <p className="mt-2 max-w-[62ch] text-[15px] leading-relaxed text-[var(--ink2)]">
          Replay it on every real swap of 5 April to 3 October 2026, beside the same position with no plan and beside just holding. No wallet needed.{" "}
          <Link href="/compare" className="underline underline-offset-2 hover:text-white">
            See what other tools do
          </Link>
          .
        </p>
      </div>
      <InBrowser>
        <BacktestPage />
      </InBrowser>
    </>
  );
}
