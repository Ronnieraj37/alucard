import type { MetadataRoute } from "next";
import { SUPPORTED } from "@/lib/chain";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/pool/new", "/pool", ...(SUPPORTED.includes(97) ? ["/borrow", "/orders", "/proof"] : []), "/keeper", "/docs", "/list"].map((path) => ({ url: `https://www.alucard.finance${path}` }));
}
