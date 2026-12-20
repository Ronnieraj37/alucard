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

const title = `${APP_NAME}: ${TAGLINE}`;
const description = "Build a full plan for a Uniswap v4 position: your own prices and conditions, partial exits, re-ranging, moves to another pool and back. Replay it on real swaps before you sign. Testnet.";

export const metadata: Metadata = {
  metadataBase: new URL("https://www.alucard.finance"),
  title,
  description,
  // the picture comes from app/opengraph-image.jpg
  openGraph: { type: "website", siteName: APP_NAME, title, description, url: "/" },
  twitter: { card: "summary_large_image", title, description },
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
