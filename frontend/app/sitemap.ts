import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/backtest", "/pool/new", "/pool", "/swap", "/keeper", "/compare", "/docs"].map((path) => ({ url: `https://www.alucard.finance${path}` }));
}
