import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/swap", "/pool", "/pool/new", "/keeper", "/study", "/docs"].map((path) => ({ url: `https://www.alucard.finance${path}` }));
}
