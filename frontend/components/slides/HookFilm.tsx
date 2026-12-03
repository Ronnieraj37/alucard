"use client";

// The hook, as one film: orders are placed, the hook keeps them, one swap crosses them, the hook carries them out before
// that swap ends, and the picture pulls back to the whole system. Everything is drawn from one clock (t, in seconds), so
// it can be paused, replayed and jumped through. It stays on the last frame.
import { Pause, Play, RotateCcw } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTimeline } from "./useTimeline";

const END = 42;
const CHAPTERS = [
  { at: 0, name: "Orders", h: "Set a price.", em: "Walk away.", p: "A limit order, or an exit for your liquidity. Each one is just a line on the chart." },
  { at: 9, name: "The hook", h: "The hook", em: "remembers them.", p: "Our contract is attached to the pool. It keeps every level; nobody has to watch." },
  { at: 14.5, name: "A swap", h: "Then someone", em: "makes a swap.", p: "An ordinary trade, by anyone. It pushes the price down through both levels." },
  { at: 21, name: "Done inside it", h: "Same transaction:", em: "everything runs.", p: "Before the swap ends, the hook does what each level says. No bot, no second transaction." },
  { at: 32.5, name: "The system", h: "And that is", em: "Alucard.", p: "Simple exits run inside swaps. Longer strategies run through keepers. Chainlink guards both." },
];

/* ------------------------------------------------------------------ motion */

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const out = (x: number) => 1 - Math.pow(1 - x, 4);
const inOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
/** 0 before a, 1 after b, eased between. */
const go = (t: number, a: number, b: number, e = out) => e(clamp((t - a) / (b - a)));
/** 0 → 1 → 0 over a..b. */
const bump = (t: number, a: number, b: number) => Math.sin(Math.PI * clamp((t - a) / (b - a)));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const rnd = (n: number) => {
  const s = Math.sin(n * 127.1 + 3.7) * 43758.5453;
  return s - Math.floor(s);
};

type P = [number, number];
/** A point on a cubic curve. */
const bez = (a: P, b: P, c: P, e: P, k: number): P => {
  const m = 1 - k;
  return [0, 1].map((i) => m * m * m * a[i] + 3 * m * m * k * b[i] + 3 * m * k * k * c[i] + k * k * k * e[i]) as P;
};

/* ------------------------------------------------------------------ the chart */

const L = 40; // chart left
const R = 1010; // chart right
const Y = (price: number) => 70 + ((1720 - price) / 180) * 520;
const LIMIT = 1650;
const EXIT = 1600;
const NOW = 0.56; // where the swap starts, as a part of the width
const PEAK = 0.8;

function priceAt(u: number) {
  const wander = 1684 + 11 * Math.sin(u * 17) + 6 * Math.sin(u * 41 + 1) + 2.5 * Math.sin(u * 97);
  if (u <= NOW) return wander;
  const from = 1684 + 11 * Math.sin(NOW * 17) + 6 * Math.sin(NOW * 41 + 1) + 2.5 * Math.sin(NOW * 97);
  return mix(from, 1572, inOut(clamp((u - NOW) / (PEAK - NOW)))) + 1.6 * Math.sin((u - NOW) * 120) * clamp((u - NOW) / 0.04);
}
const X = (u: number) => L + u * (R - L - 70);

/** How far the line has been drawn at t. */
const head = (t: number) => (t < 16.6 ? mix(0.03, NOW, go(t, 0.2, 9.5, (x) => x)) : t < 20.2 ? mix(NOW, PEAK, go(t, 16.6, 20.2, (x) => x)) : mix(PEAK, 0.97, go(t, 31, 35, inOut)));
const crossT = (price: number) => {
  for (let t = 16.6; t < 20.2; t += 0.02) if (priceAt(head(t)) <= price) return t;
  return 20.2;
};
const T_LIMIT = crossT(LIMIT);
const T_EXIT = crossT(EXIT);

const ORB: P = [1350, 215]; // the hook, while the chart is on stage
const N = 64; // dots standing for 500 LPs

function Beam({ a, b, k, color, w = 2.5 }: { a: P; b: P; k: number; color: string; w?: number }) {
  // a comet travelling a → b: a fading trail behind a bright head
  if (k <= 0 || k >= 1) return null;
  const c1: P = [mix(a[0], b[0], 0.45), a[1]];
  const c2: P = [mix(a[0], b[0], 0.55), b[1]];
  const tail = Array.from({ length: 22 }, (_, i) => bez(a, c1, c2, b, clamp(k - i * 0.014)));
  return (
    <g>
      {tail.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={(w * 2.4 * (22 - i)) / 22} fill={color} opacity={((22 - i) / 22) * 0.35} />
      ))}
      <circle cx={tail[0][0]} cy={tail[0][1]} r={w * 2} fill="#fff" />
    </g>
  );
}

const wire = (a: P, b: P) => `M${a[0]} ${a[1]} C${mix(a[0], b[0], 0.45)} ${a[1]} ${mix(a[0], b[0], 0.55)} ${b[1]} ${b[0]} ${b[1]}`;

function Orb({ x, y, r, t, hot }: { x: number; y: number; r: number; t: number; hot: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <circle r={r * 2.5} fill="url(#hf-glow)" opacity={0.5 + 0.5 * hot} />
      {[1.75, 1.45].map((m, i) => (
        <g key={m} transform={`rotate(${-16 + i * 9}) scale(1 .3)`}>
          <circle r={r * m} fill="none" stroke={i ? "#b594ff" : "#f7a8cf"} strokeOpacity={0.45 + 0.4 * hot} strokeWidth="2.4" vectorEffect="non-scaling-stroke" />
          {[0, 1].map((j) => {
            const ang = t * (i ? -1.5 : 1.1) + j * Math.PI;
            return <ellipse key={j} cx={Math.cos(ang) * r * m} cy={Math.sin(ang) * r * m} rx={4.5} ry={15} fill="#fff" opacity="0.9" />;
          })}
        </g>
      ))}
      <circle r={r} fill="url(#hf-orb)" />
      <circle r={r} fill="#fff" opacity={hot * 0.22} />
    </g>
  );
}

function Pill({ x, y, w, h = 56, children, tone = "#f7a8cf", k = 1, fill = 0.12 }: { x: number; y: number; w: number; h?: number; children: ReactNode; tone?: string; k?: number; fill?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${mix(0.8, 1, k)})`} opacity={k}>
      <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={h / 2} fill="#0d1030" />
      <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={h / 2} fill={tone} fillOpacity={fill} stroke={tone} strokeOpacity="0.65" strokeWidth="1.6" />
      <text textAnchor="middle" dominantBaseline="central" className="hf-pill" y="1">
        {children}
      </text>
    </g>
  );
}

function Check({ x, y, k, r = 17 }: { x: number; y: number; k: number; r?: number }) {
  if (k <= 0) return null;
  return (
    <g transform={`translate(${x} ${y}) scale(${k})`}>
      <circle r={r} fill="#5ee0a6" />
      <path d={`M${-r * 0.42} 0 L${-r * 0.1} ${r * 0.34} L${r * 0.46} ${-r * 0.34}`} fill="none" stroke="#06281a" strokeWidth={r * 0.24} strokeLinecap="round" strokeLinejoin="round" />
    </g>
  );
}

/* ------------------------------------------------------------------ the film's two pictures */

function Chart({ t }: { t: number }) {
  const u = head(t);
  const n = Math.max(2, Math.ceil(u * 300));
  const pts: P[] = Array.from({ length: n + 1 }, (_, i) => {
    const v = (u * i) / n;
    return [X(v), Y(priceAt(v))];
  });
  const line = (from: number) =>
    pts
      .filter((q) => q[0] >= X(from) - 0.5)
      .map((q, i) => `${i ? "L" : "M"}${q[0].toFixed(1)} ${q[1].toFixed(1)}`)
      .join("");
  const [hx, hy] = pts[n];
  const yl = Y(LIMIT);
  const ye = Y(EXIT);
  const limitIn = go(t, 1.6, 2.8);
  const exitIn = go(t, 4, 5.2);
  const hitL = go(t, T_LIMIT, T_LIMIT + 0.5);
  const hitE = go(t, T_EXIT, T_EXIT + 0.5);
  const filled = go(t, 24.4, 25.1);
  const gone = go(t, 28.6, 29.6);
  const joined = Math.round(500 * go(t, 4.6, 8.4, inOut));
  const tag: P = [L + 170, 0];
  const swapper: P = [X(NOW) + 190, 46];
  const swapIn = go(t, 14.8, 15.7);

  // the dots: they fly up from below, become one bar, and after the exit go back out, each with its tokens
  const dots = Array.from({ length: N }, (_, i) => {
    const a = 4.3 + rnd(i) * 3.3;
    const from: P = [L + 40 + rnd(i + 90) * 900, 660 + rnd(i + 30) * 30];
    const to: P = [L + 350 + rnd(i + 200) * 560, ye];
    const k = go(t, a, a + 1.2, inOut);
    if (t < 28.6) {
      if (t < a || k >= 1) return null;
      const [x, y] = bez(from, [from[0], from[1] - 60], [to[0], to[1] + 90], to, k);
      return <circle key={i} cx={x} cy={y} r={5.5} fill="#c9bbff" opacity={Math.min(1, k * 5)} />;
    }
    const b = 28.6 + rnd(i + 11) * 1.1;
    const q = go(t, b, b + 1.7, inOut);
    if (t < b || q >= 1) return null;
    const [x, y] = bez(to, [to[0], to[1] + 70], [from[0], from[1] - 80], from, q);
    return <circle key={i} cx={x} cy={y} r={6} fill={i % 3 ? "#5ee0a6" : "#93b6ff"} opacity={Math.min(1, (1 - q) * 4)} />;
  });

  return (
    <g>
      <rect x="0" y="0" width="1060" height="690" rx="30" className="hf-panel" />
      {[1700, 1650, 1600, 1550].map((v) => (
        <g key={v}>
          <line x1={L} x2={R} y1={Y(v)} y2={Y(v)} stroke="#fff" strokeOpacity="0.05" />
          <text x={R + 6} y={Y(v)} textAnchor="end" dy="-8" className="hf-axis">
            {v.toLocaleString("en-US")}
          </text>
        </g>
      ))}
      <text x={L} y="42" className="hf-axis hf-strong">
        ETH price, in this pool
      </text>

      {/* the limit order */}
      <g opacity={limitIn}>
        <line x1={L} x2={mix(L, R, limitIn)} y1={yl} y2={yl} stroke={filled > 0.5 ? "#5ee0a6" : "#f7a8cf"} strokeWidth={2 + 3 * bump(t, T_LIMIT, T_LIMIT + 0.9)} strokeDasharray={filled > 0.5 ? undefined : "10 9"} strokeOpacity={mix(0.75, 0.4, filled)} />
        <Pill x={mix(-220, tag[0] + 15, go(t, 1.4, 2.6))} y={yl} w={330} tone={filled > 0.5 ? "#5ee0a6" : "#f7a8cf"} fill={0.12 + 0.35 * bump(t, T_LIMIT, T_LIMIT + 1.2)}>
          {filled > 0.5 ? "Limit order · bought" : "Limit: buy ETH at 1,650"}
        </Pill>
      </g>

      {/* the shared exit: 500 LPs, one position */}
      <g opacity={exitIn}>
        <line x1={L} x2={mix(L, R, exitIn)} y1={ye} y2={ye} stroke={gone > 0.5 ? "#5ee0a6" : "#b594ff"} strokeWidth={2 + 3 * bump(t, T_EXIT, T_EXIT + 0.9)} strokeDasharray={gone > 0.5 ? undefined : "10 9"} strokeOpacity={mix(0.75, 0.4, gone)} />
        <rect x={L + 350} y={ye - 11} width={560 * go(t, 4.8, 8.4, inOut)} height="22" rx="11" fill="url(#hf-bar)" opacity={mix(0.95, 0, gone)} />
        <Pill x={mix(-220, tag[0] + 15, go(t, 3.8, 5))} y={ye} w={330} tone={gone > 0.5 ? "#5ee0a6" : "#b594ff"} fill={0.14 + 0.35 * bump(t, T_EXIT, T_EXIT + 1.2)}>
          {gone > 0.5 ? "Exit · ready to collect" : t < 5 ? "Exit if ETH < 1,600" : `Exit < 1,600 · ${joined} LPs`}
        </Pill>
        <text x={L + 630} y={ye + 46} textAnchor="middle" className="hf-note" opacity={go(t, 8, 8.8) * (1 - go(t, 14.2, 15))}>
          one shared position
        </text>
      </g>
      {dots}

      {/* the price */}
      <path d={`${line(0)}L${hx.toFixed(1)} 640L${L} 640Z`} fill="url(#hf-area)" />
      <path d={line(0)} className="hf-line" />
      {u > NOW && <path d={line(NOW)} className="hf-line hf-swapline" />}
      <circle cx={hx} cy={hy} r={22 + 10 * Math.sin(t * 5)} fill="#f7a8cf" opacity="0.18" />
      <circle cx={hx} cy={hy} r="9" fill="#fff" className="hf-dot" />

      {/* the swapper */}
      {t > 14.6 && (
        <>
          <Pill x={swapper[0]} y={mix(-30, swapper[1], swapIn)} w={320} tone="#fbc34a" k={swapIn} fill={0.16}>
            A trader sells ETH
          </Pill>
          <Beam a={[swapper[0] - 60, swapper[1] + 28]} b={[X(NOW), Y(priceAt(NOW))]} k={go(t, 15.7, 16.6, inOut)} color="#fbc34a" w={3.4} />
          <Beam a={[ORB[0], ORB[1]]} b={swapper} k={go(t, 30, 31.2, inOut)} color="#fbc34a" w={3} />
          <Pill x={swapper[0] + 14} y={swapper[1] + 64} w={330} h={50} tone="#5ee0a6" k={go(t, 31.1, 31.8)}>
            gets most of the gas back
          </Pill>
        </>
      )}

      {/* crossings */}
      {[
        [yl, T_LIMIT],
        [ye, T_EXIT],
      ].map(([y, at]) => {
        const k = go(t, at, at + 1);
        return k > 0 && k < 1 ? <circle key={y} cx={X(head(at))} cy={y} r={12 + 90 * k} fill="none" stroke="#fff" strokeWidth={4 * (1 - k)} opacity={1 - k} /> : null;
      })}
      <text x={X(head(T_LIMIT)) + 30} y={yl - 16} className="hf-note" opacity={hitL * (1 - go(t, 22, 23))}>
        crossed
      </text>
      <text x={X(head(T_EXIT)) + 30} y={ye - 16} className="hf-note" opacity={hitE * (1 - go(t, 22, 23))}>
        crossed
      </text>
      <Check x={L + 352 + 22} y={yl} k={filled} />
      <Check x={L + 352 + 22} y={ye} k={gone} />
    </g>
  );
}

const TX = ["Swap starts", "Price moves", "Hook: afterSwap", "Done"];

function HookSide({ t }: { t: number }) {
  const on = go(t, 8.8, 10.2);
  const hot = Math.max(bump(t, 10.6, 12), bump(t, 12.2, 13.6), bump(t, 15.8, 17), clamp(Math.min(go(t, 21.8, 22.6), 1 - go(t, 30.6, 31.6))));
  const row = (i: number, at: number, done: number, tone: string, a: string, b: string) => {
    const k = go(t, at, at + 0.7);
    const now = bump(t, done - 1.6, done + 0.4);
    return (
      <g key={i} transform={`translate(${1130 + 30 * (1 - k)} ${398 + i * 88})`} opacity={k}>
        <rect width="470" height="72" rx="20" fill="#0d1030" />
        <rect width="470" height="72" rx="20" fill={tone} fillOpacity={0.08 + 0.2 * now} stroke={tone} strokeOpacity={0.35 + 0.6 * now} strokeWidth="1.6" />
        <text x="26" y="37" dominantBaseline="central" className="hf-row">
          {a}
        </text>
        <text x="414" y="37" textAnchor="end" dominantBaseline="central" className="hf-row hf-dim">
          {b}
        </text>
        <Check x={441} y={36} k={go(t, done, done + 0.5)} r={14} />
      </g>
    );
  };
  const phase = t < 15.7 ? -1 : t < 16.6 ? 0 : t < 21.6 ? 1 : t < 31 ? 2 : 3;
  const link = go(t, 25.6, 26.4);
  return (
    <g>
      <g opacity={on}>
        <text x={ORB[0]} y="28" textAnchor="middle" className="hf-tag">
          The Alucard hook
        </text>
        {row(0, 11.5, 24.6, "#f7a8cf", "1,650", "buy ETH")}
        {row(1, 13.1, 28.8, "#b594ff", "1,600", "exit, 500 LPs")}
      </g>
      {/* Chainlink is asked before liquidity is withdrawn */}
      <Pill x={1556} y={108} w={196} h={50} tone="#93b6ff" k={link * (1 - go(t, 31.4, 32))}>
        {t < 26.9 ? "Chainlink?" : "Chainlink ✓"}
      </Pill>
      <Beam a={ORB} b={[1556, 108]} k={go(t, 25.3, 26, inOut)} color="#93b6ff" />
      <Beam a={[1556, 108]} b={ORB} k={go(t, 26.9, 27.6, inOut)} color="#5ee0a6" />
      <g opacity={go(t, 29.4, 30.2) * (1 - go(t, 31.6, 32.2))}>
        <text x="1365" y="322" textAnchor="middle" className="hf-big">
          One withdrawal
        </text>
        <text x="1365" y="358" textAnchor="middle" className="hf-note">
          the same gas for 1 LP or 500
        </text>
      </g>

      {/* placing: each level tells the hook about itself */}
      <Beam a={[R, Y(LIMIT)]} b={ORB} k={go(t, 10.2, 11.4, inOut)} color="#f7a8cf" />
      <Beam a={[R, Y(EXIT)]} b={ORB} k={go(t, 11.8, 13, inOut)} color="#b594ff" />
      {/* the swap: before and after */}
      <Beam a={[X(NOW), Y(priceAt(NOW))]} b={ORB} k={go(t, 15.9, 17, inOut)} color="#fbc34a" />
      <Beam a={[X(PEAK), Y(priceAt(PEAK))]} b={ORB} k={go(t, 21, 22.2, inOut)} color="#fbc34a" w={4} />
      {/* it fills, then withdraws */}
      <Beam a={ORB} b={[L + 374, Y(LIMIT)]} k={go(t, 23.2, 24.5, inOut)} color="#f7a8cf" w={4} />
      <Beam a={ORB} b={[L + 640, Y(EXIT)]} k={go(t, 27.6, 28.8, inOut)} color="#b594ff" w={4} />

      {/* it is one transaction */}
      <g opacity={go(t, 15.2, 15.9)}>
        <text x="1130" y="612" className="hf-axis hf-strong">
          One transaction
        </text>
        {TX.map((s, i) => {
          const k = phase >= i ? 1 : 0;
          return (
            <g key={s} transform={`translate(${1130 + i * 119} 630)`}>
              <rect width="112" height="8" rx="4" fill="#fff" fillOpacity="0.1" />
              <rect width={112 * (i < phase ? 1 : i === phase ? go(t, [15.7, 16.6, 21.6, 31][i], [16.6, 20.4, 30.4, 31.5][i], (x) => x) : 0)} height="8" rx="4" fill={i === 2 ? "#f7a8cf" : i === 3 ? "#5ee0a6" : "#fbc34a"} />
              <text y="36" className="hf-tx" opacity={k ? 1 : 0.35}>
                {s.replace("Hook: afterSwap", "Hook acts")}
              </text>
            </g>
          );
        })}
      </g>
    </g>
  );
}

/* ------------------------------------------------------------------ the whole system */

type Node = { id: string; x: number; y: number; w: number; h: number; name: string; sub: string; tone: string; at: number };
const PM: P = [470, 345];
const NODES: Node[] = [
  { id: "pm", x: 470, y: 345, w: 300, h: 230, name: "Uniswap v4", sub: "PoolManager: every pool", tone: "#fbc34a", at: 34.4 },
  { id: "hook", x: 900, y: 150, w: 300, h: 190, name: "RuleHook", sub: "limit orders", tone: "#f7a8cf", at: 34.7 },
  { id: "shared", x: 1400, y: 150, w: 330, h: 120, name: "SharedPositions", sub: "shared exits", tone: "#b594ff", at: 36 },
  { id: "co", x: 900, y: 540, w: 330, h: 120, name: "ConditionalOrders", sub: "strategies of many steps", tone: "#93b6ff", at: 36.5 },
  { id: "rules", x: 1400, y: 380, w: 330, h: 110, name: "Rules", sub: "is it true? is the price real?", tone: "#93b6ff", at: 37 },
  { id: "feeds", x: 1400, y: 585, w: 330, h: 110, name: "PriceFeeds", sub: "Chainlink", tone: "#5ee0a6", at: 37.4 },
];
const ACTORS = [
  { x: 105, y: 100, name: "LPs", at: 35.4, tone: "#b594ff" },
  { x: 105, y: 345, name: "Traders", at: 35, tone: "#fbc34a" },
  { x: 110, y: 590, name: "LPs, keepers", at: 36.4, tone: "#93b6ff" },
];
const EDGES: { a: P; b: P; label?: string; lx?: number; ly?: number; tone: string; at: number; both?: boolean }[] = [
  { a: [185, 345], b: [320, 345], label: "swap", lx: 252, ly: 328, tone: "#fbc34a", at: 35.3 },
  { a: [620, 300], b: [750, 165], label: "before and after each swap", lx: 560, ly: 208, tone: "#f7a8cf", at: 35.6, both: true },
  { a: [1050, 150], b: [1235, 150], label: "crossed", lx: 1142, ly: 132, tone: "#b594ff", at: 36.3 },
  { a: [185, 85], b: [750, 110], label: "place limit orders, join exits", lx: 440, ly: 76, tone: "#b594ff", at: 36 },
  { a: [215, 590], b: [735, 560], label: "set a strategy, run its steps for a fee", lx: 470, ly: 622, tone: "#93b6ff", at: 37 },
  { a: [735, 515], b: [600, 460], label: "moves liquidity", lx: 585, ly: 516, tone: "#93b6ff", at: 37.2, both: true },
  { a: [1235, 185], b: [620, 345], label: "withdraws the group", lx: 900, ly: 322, tone: "#b594ff", at: 36.9 },
  { a: [1065, 520], b: [1235, 395], tone: "#93b6ff", at: 37.6 },
  { a: [1400, 210], b: [1400, 325], tone: "#b594ff", at: 37.6 },
  { a: [1400, 435], b: [1400, 530], tone: "#5ee0a6", at: 38, both: true },
];

function System({ t, live }: { t: number; live: number }) {
  return (
    <g>
      {EDGES.map((e, i) => {
        const k = go(t, e.at, e.at + 0.9, inOut);
        if (k <= 0) return null;
        const s = (live * 0.42 + i * 0.21) % 1;
        return (
          <g key={i}>
            <path d={wire(e.a, e.b)} fill="none" stroke={e.tone} strokeOpacity="0.5" strokeWidth="2.2" pathLength={1} strokeDasharray="1" strokeDashoffset={1 - k} />
            {k >= 1 && <Beam a={e.a} b={e.b} k={s} color={e.tone} w={1.7} />}
            {k >= 1 && e.both && <Beam a={e.b} b={e.a} k={(s + 0.5) % 1} color={e.tone} w={1.7} />}
            {e.label && (
              <text x={e.lx} y={e.ly} textAnchor="middle" className="hf-edge" opacity={go(t, e.at + 0.5, e.at + 1.1)}>
                {e.label}
              </text>
            )}
          </g>
        );
      })}
      {ACTORS.map((a) => (
        <Pill key={a.name} x={a.x} y={a.y} w={a.name.length > 8 ? 220 : 160} h={64} tone={a.tone} k={go(t, a.at, a.at + 0.7)}>
          {a.name}
        </Pill>
      ))}
      {NODES.map((n) => {
        const k = go(t, n.at, n.at + 0.8);
        const tall = n.id === "pm" || n.id === "hook";
        return (
          <g key={n.id} transform={`translate(${n.x} ${n.y + 18 * (1 - k)})`} opacity={k}>
            {n.id === "hook" || <rect x={-n.w / 2} y={-n.h / 2} width={n.w} height={n.h} rx="24" fill="#0d1030" fillOpacity={n.id === "pm" ? 0 : 0.95} />}
            <rect x={-n.w / 2} y={-n.h / 2} width={n.w} height={n.h} rx="24" fill={n.tone} fillOpacity="0.07" stroke={n.tone} strokeOpacity="0.5" strokeWidth="1.8" />
            <text textAnchor="middle" y={tall ? n.h / 2 - 48 : -8} className="hf-node">
              {n.name}
            </text>
            <text textAnchor="middle" y={tall ? n.h / 2 - 20 : 26} className="hf-sub">
              {n.sub}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/* ------------------------------------------------------------------ the slide */

/** Seconds since the film ended: the last picture keeps moving. */
function useIdle(on: boolean) {
  const [s, set] = useState(0);
  useEffect(() => {
    if (!on || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return set(0);
    const start = performance.now();
    let id = requestAnimationFrame(function step(now) {
      set((now - start) / 1000);
      id = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(id);
  }, [on]);
  return on ? s : 0;
}

export function HookFilm() {
  const { p, playing, play, stop, seek } = useTimeline(END * 1000, { delay: 500 });
  const t = p * END;
  const live = t + useIdle(p >= 1);
  const jump = (at: number) => {
    seek(at / END);
    play();
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "r" || e.key === "R") {
        seek(0);
        play();
      } else if (e.key === "p" || e.key === "P") playing ? stop() : play();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [playing, play, stop, seek]);

  let c = 0;
  CHAPTERS.forEach((x, i) => {
    if (t >= x.at) c = i;
  });
  const ch = CHAPTERS[c];
  // the chart shrinks into the pool, the orb moves to its place in the system
  const z = go(t, 32.5, 34.6, inOut);
  const s = mix(1, 0.235, z);
  const orb: P = [mix(ORB[0], 900, z), mix(ORB[1], 118, z)];
  const hot = Math.max(bump(t, 10.6, 12), bump(t, 12.2, 13.6), bump(t, 15.8, 17), Math.min(go(t, 21.8, 22.6), 1 - go(t, 30.6, 31.6)), z * (0.4 + 0.3 * Math.sin(live * 3)));

  return (
    <div className="hf">
      <div className="hf-head" key={c}>
        <h2 className="in">
          {ch.h} <em>{ch.em}</em>
        </h2>
        <p className="in" style={{ ["--d" as string]: "140ms" }}>
          {ch.p}
        </p>
      </div>
      <svg className="hf-svg" viewBox="0 0 1664 690" role="img" aria-label="Orders are placed on the chart, the hook remembers them, a swap crosses their prices, the hook fills and withdraws them in the same transaction, then the whole architecture.">
        <defs>
          <radialGradient id="hf-glow">
            <stop offset="0" stopColor="#e0619f" stopOpacity="0.55" />
            <stop offset="0.5" stopColor="#9277f5" stopOpacity="0.2" />
            <stop offset="1" stopColor="#9277f5" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="hf-orb" cx="0.32" cy="0.28" r="0.85">
            <stop offset="0" stopColor="#ffe3f1" />
            <stop offset="0.28" stopColor="#ef7bb4" />
            <stop offset="0.66" stopColor="#9277f5" />
            <stop offset="1" stopColor="#2a1f6b" />
          </radialGradient>
          <linearGradient id="hf-bar">
            <stop offset="0" stopColor="#9277f5" />
            <stop offset="1" stopColor="#e0619f" />
          </linearGradient>
          <linearGradient id="hf-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#9277f5" stopOpacity="0.22" />
            <stop offset="1" stopColor="#9277f5" stopOpacity="0" />
          </linearGradient>
          <clipPath id="hf-clip">
            <rect width="1060" height="690" rx="30" />
          </clipPath>
        </defs>
        <g opacity={mix(1, 0.95, z)} transform={`translate(${mix(302 * (1 - go(t, 8.2, 9.8, inOut)), PM[0] - 530 * 0.235, z)} ${mix(0, PM[1] - 30 - 345 * 0.235, z)}) scale(${s})`}>
          <g clipPath="url(#hf-clip)">
            <Chart t={t} />
          </g>
        </g>
        <g opacity={1 - go(t, 32.2, 33)}>
          <HookSide t={t} />
        </g>
        {t > 33.6 && <System t={t} live={live} />}
        <g opacity={go(t, 8.8, 10.2)}>
          <Orb x={orb[0]} y={orb[1]} r={mix(62, 34, z) * mix(0.6, 1, go(t, 8.8, 10.2))} t={live} hot={hot} />
        </g>
      </svg>
      <div className="hf-ctl">
        <button
          className="hf-btn hf-replay"
          onClick={(e) => {
            e.currentTarget.blur(); // so the space bar still turns the page
            jump(0);
          }}
          title="Replay (R)"
        >
          <RotateCcw size={22} /> Replay
        </button>
        <button className="hf-btn" onClick={() => (playing ? stop() : play())} title={playing ? "Pause (P)" : "Play (P)"} aria-label={playing ? "Pause" : "Play"}>
          {playing ? <Pause size={22} /> : <Play size={22} />}
        </button>
        <div className="hf-chs">
          {CHAPTERS.map((x, i) => {
            const end = CHAPTERS[i + 1]?.at ?? END;
            return (
              <button key={x.name} className={i === c ? "on" : ""} onClick={() => jump(x.at)}>
                <i>
                  <b style={{ transform: `scaleX(${clamp((t - x.at) / (end - x.at))})` }} />
                </i>
                {x.name}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
