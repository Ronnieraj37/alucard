import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/pool/new", "/pool", "/swap", "/keeper", "/docs"].map((path) => ({ url: `https://www.alucard.finance${path}` }));
}
