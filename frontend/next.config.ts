import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: { position: "bottom-left" },
  // no generated AGENTS.md in the repository
  agentRules: false,
  // proxyTimeout: the local stand-in for /api/wallet may take up to a minute, as the function may on Vercel
  experimental: { agentUpgrade: false, proxyTimeout: 70_000 },
  // NEXT_DIST_DIR lets a second dev server run beside the first (e.g. one pointed at a local fork)
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // the hackathon deck described version 1
  async redirects() {
    return [
      { source: "/slides", destination: "/", permanent: false },
      { source: "/favicon.ico", destination: "/icon.svg", permanent: true },
      { source: "/study", destination: "/docs#study", permanent: true }, // the study is a section of the docs now
      // checking a wallet replaced the two replay pages
      { source: "/backtest", destination: "/", permanent: true },
      { source: "/compare", destination: "/", permanent: true },
      // Alucard is plans for LP positions: the swap and limit-order page is gone
      { source: "/swap", destination: "/pool", permanent: true },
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
  // In production Vercel serves api/backtest.py and api/wallet.py itself. In `next dev`, forward to the local Python server
  // (npm run dev:api) so the same URLs work.
  async rewrites() {
    if (process.env.NODE_ENV !== "development") return [];
    return [
      { source: "/api/backtest", destination: "http://127.0.0.1:8787/api/backtest" },
      { source: "/api/wallet", destination: "http://127.0.0.1:8788/api/wallet" },
    ];
  },
};

export default nextConfig;
