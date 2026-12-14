import type { Metadata } from "next";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import "./globals.css";
import { APP_NAME, TAGLINE } from "@/lib/brand";
import { Providers } from "./providers";
import Header from "@/components/Header";
import PageViews from "@/components/PageViews";

const geist = Geist({ subsets: ["latin"], variable: "--font-geist" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });
const instrument = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--font-instrument" });

export const metadata: Metadata = {
  title: `${APP_NAME}: ${TAGLINE}`,
  description: "Run your own strategy on a Uniswap v4 position: exit, move the money into another pool and back, re-range, compound. Limit orders too.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable} ${instrument.variable}`}>
      <body>
        <Providers>
          <Header />
          <main>{children}</main>
        </Providers>
        <PageViews />
      </body>
    </html>
  );
}
