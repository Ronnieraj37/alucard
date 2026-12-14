"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ROWS, RULE_IDS, pct, stat, study } from "@/lib/study";

const NAMES: [string, string][] = [
  ["alone", "As they were"],
  ["trailingStop", "Trailing stop"],
  ["stopLoss", "Stop loss"],
  ["exitRange", "Exit out of range"],
  ["follow", "Auto re-range"],
  ["compoundFees", "Compound"],
];
const LIMIT = 28; // percent at the top and bottom edge
const SORTED = [...ROWS].sort((a, b) => a.alone - b.alone);

/** Every position of the study as one line, worst on the left, as tall as its result. Pick a rule and they change. */
export default function Endings({ auto = false }: { auto?: boolean }) {
  const [rule, setRule] = useState("alone");
  const [at, setAt] = useState<number | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const goal = useMemo(() => (rule === "alone" ? SORTED.map((r) => r.alone) : SORTED.map((r) => r.with[RULE_IDS.indexOf(rule)])), [rule]);
  const now = useRef<number[]>(SORTED.map((r) => r.alone));
  const touched = useRef(false);

  // once, when it comes into view: from what happened to what a trailing stop would have done
  useEffect(() => {
    if (!auto) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        io.disconnect();
        setTimeout(() => !touched.current && setRule("trailingStop"), 1100);
      },
      { threshold: 0.6 },
    );
    io.observe(canvas.current!);
    return () => io.disconnect();
  }, [auto]);

  useEffect(() => {
    const c = canvas.current!;
    const g = c.getContext("2d")!;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const from = [...now.current];
    let raf = 0;
    const draw = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const [w, h] = [c.clientWidth, c.clientHeight];
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) [c.width, c.height] = [Math.round(w * dpr), Math.round(h * dpr)];
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const y = (v: number) => h / 2 - (Math.max(-LIMIT, Math.min(LIMIT, v)) / LIMIT) * (h / 2 - 6);
      const gap = w / SORTED.length;
      g.lineWidth = Math.max(0.8, Math.min(1.6, gap * 0.62));
      const strokes = (value: (i: number) => number, color: string) => {
        g.strokeStyle = color;
        g.beginPath();
        for (let i = 0; i < SORTED.length; i++) {
          const x = (i + 0.5) * gap;
          g.moveTo(x, h / 2);
          g.lineTo(x, y(value(i)));
        }
        g.stroke();
      };
      if (rule === "alone") strokes((i) => now.current[i], "#b9b2dc");
      else {
        strokes((i) => SORTED[i].alone, "rgba(185, 178, 220, 0.26)");
        strokes((i) => now.current[i], "#f77ab8");
      }
      g.strokeStyle = "rgba(255, 255, 255, 0.35)";
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(0, h / 2);
      g.lineTo(w, h / 2);
      g.stroke();
    };
    const began = performance.now();
    const tick = (t: number) => {
      let busy = false;
      for (let i = 0; i < goal.length; i++) {
        const k = calm ? 1 : Math.max(0, Math.min(1, (t - began - (i / goal.length) * 420) / 620));
        now.current[i] = from[i] + (goal[i] - from[i]) * (1 - (1 - k) ** 4);
        busy ||= k < 1;
      }
      draw();
      if (busy) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [goal, rule]);

  const s = stat(rule);
  const row = at === null ? null : SORTED[at];
  const point = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(SORTED.length - 1, Math.floor(((e.clientX - r.left) / r.width) * SORTED.length))));
  };
  return (
    <div className="en">
      <div className="en-pick" role="radiogroup" aria-label="Rule">
        {NAMES.map(([id, name]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={rule === id}
            className="chip"
            data-on={rule === id}
            onClick={() => {
              touched.current = true;
              setRule(id);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="en-plot" onPointerMove={point} onPointerLeave={() => setAt(null)}>
        <canvas ref={canvas} role="img" aria-label={`${study.picked} positions, ${NAMES.find((n) => n[0] === rule)![1]}: 9 in 10 ended between ${pct(s.p[0])} and ${pct(s.p[4])}.`} />
        <span className="en-y top">+{LIMIT}%</span>
        <span className="en-y mid">0</span>
        <span className="en-y low">−{LIMIT}%</span>
        {row && <i className="en-cursor" style={{ left: `${((at! + 0.5) / SORTED.length) * 100}%` }} />}
      </div>
      <div className="en-read">
        {row ? (
          <p>
            Position #{row.id}, ${row.usd.toLocaleString("en-US")}, {Math.round(row.days)} days: <b>{pct(row.alone)}</b>
            {rule !== "alone" && (
              <>
                {" "}
                as it was, <b>{pct(row.with[RULE_IDS.indexOf(rule)])}</b> with the rule
              </>
            )}
          </p>
        ) : (
          <p>
            1 in 20 ended below <b>{pct(s.p[0])}</b>. 1 in 20 ended above <b>{pct(s.p[4])}</b>.{" "}
            {rule !== "alone" && (
              <span>
                Better than no rule for {s.better}, worse for {s.worse}.
              </span>
            )}
          </p>
        )}
      </div>
    </div>
  );
}
