import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: { position: "bottom-left" },
  // no generated AGENTS.md in the repository
  agentRules: false,
  experimental: { agentUpgrade: false },
  // NEXT_DIST_DIR lets a second dev server run beside the first (e.g. one pointed at a local fork)
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // the hackathon deck described version 1
  async redirects() {
    return [
      { source: "/slides", destination: "/", permanent: false },
      { source: "/favicon.ico", destination: "/icon.svg", permanent: true },
      { source: "/study", destination: "/docs#study", permanent: true }, // the study is a section of the docs now
    ];
  },
  // a wallet app must not be shown inside another site's page, where clicks could be stolen (clickjacking)
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
  // In production Vercel serves api/backtest.py itself. In `next dev`, forward to the local Python server
  // (npm run dev:api) so the same URL works.
  async rewrites() {
    if (process.env.NODE_ENV !== "development") return [];
    return [{ source: "/api/backtest", destination: "http://127.0.0.1:8787/api/backtest" }];
  },
};

export default nextConfig;
