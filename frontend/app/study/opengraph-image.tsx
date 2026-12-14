import { ImageResponse } from "next/og";
import study from "@/lib/study.json";

// The picture under a link to the study: its main finding, the good side and the bad side.
export const alt = "508 real Uniswap positions replayed: with a 5% trailing stop a bad ending went from -14.1% to -3.9%, and a good one from +14.0% to +2.8%.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const LIMIT = 16;
const x = (v: number) => ((v + LIMIT) / (2 * LIMIT)) * 1056;
const pct = (n: number) => `${n > 0 ? "+" : "-"}${Math.abs(n).toFixed(1)}%`;

function Bar({ name, id, color }: { name: string; id: string; color: string }) {
  const [lo, , , , hi] = study.stats.find((s) => s.id === id)!.p;
  return (
    <div style={{ display: "flex", flexDirection: "column", height: 124 }}>
      <div style={{ display: "flex", fontSize: 28, color: "#cdc8ea" }}>{name}</div>
      <div style={{ display: "flex", position: "relative", height: 84 }}>
        <div style={{ position: "absolute", left: x(lo), top: 14, width: x(hi) - x(lo), height: 22, borderRadius: 6, backgroundColor: color }} />
        <div style={{ position: "absolute", display: "flex", left: x(lo), top: 44, fontSize: 30 }}>{pct(lo)}</div>
        <div style={{ position: "absolute", display: "flex", left: x(hi) - 94, top: 44, width: 94, justifyContent: "flex-end", fontSize: 30 }}>{pct(hi)}</div>
      </div>
    </div>
  );
}

export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "56px 72px", color: "#f4f2ff", backgroundColor: "#05061a", backgroundImage: "radial-gradient(circle at 92% 8%, rgba(239,123,180,0.4), rgba(106,79,214,0.25) 26%, rgba(5,6,26,0) 55%)" }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: 58, letterSpacing: -2 }}>{`${study.picked} real LP positions, replayed`}</div>
          <div style={{ display: "flex", marginTop: 12, fontSize: 28, color: "#b9b5d3" }}>Where 9 in 10 of them ended, in dollars. Uniswap ETH/USDC, Apr to Oct 2026.</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <Bar name="As they were" id="alone" color="#7d7a9c" />
          <Bar name="With a 5% trailing stop" id="trailingStop" color="#9277f5" />
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 24, color: "#a09cba" }}>
          <span>alucard.finance/study</span>
          <span>A replay of the past, not a promise</span>
        </div>
      </div>
    ),
    size,
  );
}
