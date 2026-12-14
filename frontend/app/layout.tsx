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
const description = "Run your own strategy on a Uniswap v4 position: exit, move the money into another pool and back, re-range, compound. Live on the Sepolia testnet.";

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
