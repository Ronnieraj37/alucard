import { ImageResponse } from "next/og";

// The picture X, Telegram and Discord show under a link to the site.
export const alt = "Alucard: your liquidity, with your rules. Live on the Sepolia testnet.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "64px 72px", color: "#f4f2ff", backgroundColor: "#05061a", backgroundImage: "radial-gradient(circle at 88% 18%, rgba(239,123,180,0.55), rgba(106,79,214,0.35) 28%, rgba(5,6,26,0) 60%)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 20, fontSize: 34 }}>
          <svg viewBox="0 0 64 64" width="64" height="64">
            <ellipse cx="32" cy="32" rx="29" ry="9" transform="rotate(-18 32 32)" fill="none" stroke="#ef7bb4" strokeWidth="3" opacity="0.6" />
            <circle cx="32" cy="32" r="13" fill="#b565cf" />
            <path d="M8 38 Q32 25 56 26" transform="rotate(-18 32 32)" fill="none" stroke="#ffd3ea" strokeWidth="3" strokeLinecap="round" />
          </svg>
          Alucard
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: 92, lineHeight: 1.05, letterSpacing: -3 }}>Your liquidity,</div>
          <div style={{ display: "flex", fontSize: 92, lineHeight: 1.05, letterSpacing: -3, color: "#f7a8cf" }}>with your rules.</div>
          <div style={{ display: "flex", marginTop: 28, fontSize: 32, lineHeight: 1.4, color: "#b9b5d3", maxWidth: 860 }}>Stops, re-ranging and compounding for Uniswap v4 positions that stay in your own wallet.</div>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 26, color: "#a09cba" }}>
          <span>alucard.finance</span>
          <span>Testnet · not audited yet</span>
        </div>
      </div>
    ),
    size,
  );
}
