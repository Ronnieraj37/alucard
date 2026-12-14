"use client";

import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { createCosmos, type Scene, type View } from "./gl";
import { P_MAX, P_MIN, RULES, type RuleId, type Sim, fresh, lineOf, pathAt, pathLength, say, step } from "./sim";

export type Pose = "hero" | "near" | "far" | "side" | "horizon";
const IDLE = 5; // seconds after the last touch before it plays by itself again
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
/** A price as a distance from the planet, in planet radii. */
const orbit = (price: number) => 1.5 + ((price - P_MIN) / (P_MAX - P_MIN)) * 1.6;

/** Where the camera is for each part of the page. */
function poseOf(p: Pose, w: number, h: number): View {
  const phone = w < 900;
  if (p === "near") return phone ? { cx: w * 1.08, cy: h * 0.24, r: w * 0.36, tilt: 0.2, roll: 0.42, dim: 0.34, veil: 0 } : { cx: w * 0.84, cy: h * 0.5, r: Math.min(w * 0.19, h * 0.4), tilt: 0.2, roll: 0.36, dim: 1, veil: 0.46 };
  if (p === "far") return { cx: w * 0.5, cy: -h * 0.34, r: Math.min(w * 0.3, 260), tilt: 0.12, roll: 0.1, dim: 0.3, veil: 0 };
  if (p === "side") return { cx: w * (phone ? 1.1 : 0.97), cy: h * 0.24, r: w * (phone ? 0.34 : 0.13), tilt: 0.62, roll: -0.5, dim: phone ? 0.4 : 0.7, veil: 0 };
  if (p === "horizon") {
    const r = Math.max(w * 0.56, h * 0.5);
    return { cx: w * 0.5, cy: h + r * 0.62, r, tilt: 0.1, roll: -0.1, dim: 1, veil: 0 };
  }
  return phone
    ? { cx: w * 0.5, cy: h * 0.56, r: Math.min(w * 0.14, h * 0.08), tilt: 0.5, roll: 0.2, dim: 1, veil: 0 }
    : { cx: w * 0.735, cy: h * 0.42, r: Math.min(w * 0.102, h * 0.19), tilt: 0.4, roll: 0.25, dim: 1, veil: 0.56 };
}
/** Where the second moon is, on the screen, in planet radii from the planet. */
const WALLET = { wide: [1.75, -1.42], phone: [2.1, -1.75] };
const mix = (a: View, b: View, k: number): View => Object.fromEntries((Object.keys(a) as (keyof View)[]).map((n) => [n, a[n] + (b[n] - a[n]) * k])) as View;

/** The planet behind the page, the simulated position in its ring, and the controls to play with it. */
export function useSky(canvas: RefObject<HTMLCanvasElement | null>, page: RefObject<HTMLElement | null>, stage: RefObject<HTMLElement | null>) {
  const els = useRef<Record<string, HTMLElement | null>>({});
  const label = useCallback((k: string) => (el: HTMLElement | null) => void (els.current[k] = el), []);
  const jump = useRef(() => {});
  const sim = useRef<Sim>(fresh("stop"));
  const ctl = useRef({ want: 2400, hand: -99, t: 0, play: true, locked: false, still: false });
  const [rule, setRule] = useState<RuleId>("stop");
  const [text, setText] = useState("In range, earning fees.");
  const [ran, setRan] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [still, setStill] = useState(false); // reduced motion: nothing to play or pause

  const start = useCallback((r: RuleId) => {
    sim.current = fresh(r);
    Object.assign(ctl.current, { t: 0, want: 2400 });
    setRule(r);
    setRan(false);
    setText(say(sim.current));
  }, []);

  useEffect(() => {
    const gl = createCosmos(canvas.current!);
    const c = ctl.current;
    c.still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (c.still) {
      c.play = false;
      setPlaying(false);
      setStill(true);
    }
    let [w, h, raf, last, clock, slow, quality] = [0, 0, 0, 0, 20, 0, 1.5];
    let stops: { at: number; pose: View }[] = [];
    let [lookX, lookY, toX, toY, onHero] = [0, 0, 0, 0, true];
    const s3: Scene = { lo: 0, hi: 0, price: 0, lines: [0, 0], left: 1, grown: 0, fees: 0, pulse: 0, stream: -1, moon: [0, 0], wallet: [0, 0, 0] };
    const toward = (a: number, b: number, k: number) => a + (b - a) * k;

    const measure = () => {
      [w, h] = [window.innerWidth, window.innerHeight];
      gl?.resize(w, h, Math.min(window.devicePixelRatio || 1, quality));
      stops = [...page.current!.querySelectorAll<HTMLElement>("[data-pose]")].map((el) => {
        const r = el.getBoundingClientRect();
        return { at: Math.max(0, r.top + window.scrollY + Math.min(r.height, h * 1.4) / 2 - h / 2), pose: poseOf(el.dataset.pose as Pose, w, h) };
      });
      // the ring stays faint up to where the headline ends
      const title = stage.current?.querySelector("h1 em")?.getBoundingClientRect();
      if (title && stops[0].pose.veil) stops[0].pose.veil = title.right / w + 0.13;
      stops[stops.length - 1].at = Math.max(1, document.documentElement.scrollHeight - h);
      paint(1);
    };

    const view = (): View => {
      const y = window.scrollY;
      let i = 0;
      while (i < stops.length - 2 && y > stops[i + 1].at) i++;
      const [a, b] = [stops[i], stops[i + 1]];
      const k = Math.max(0, Math.min(1, (y - a.at) / Math.max(1, b.at - a.at)));
      const v = mix(a.pose, b.pose, k * k * (3 - 2 * k));
      onHero = y < h * 0.5;
      if (c.still) return { ...stops[0].pose, dim: y < h * 0.4 ? 1 : 0.25 };
      return { ...v, tilt: v.tilt + lookY * 0.07, roll: v.roll + lookX * 0.05, cx: v.cx - lookX * w * 0.008, cy: v.cy - lookY * h * 0.008 };
    };

    /** k = how far everything moves toward where it belongs. */
    const paint = (k: number) => {
      const s = sim.current;
      const v = view();
      const st = Math.sin(v.tilt);
      const line = lineOf(s);
      const out = onHero ? s.out : 0; // further down the page the ring is whole again
      s3.price = orbit(s.price);
      s3.lo = toward(s3.lo || orbit(s.lo), orbit(s.lo), k);
      s3.hi = toward(s3.hi || orbit(s.hi), orbit(s.hi), k);
      s3.lines[0] = line && onHero ? orbit(line.price) : 0;
      s3.left = toward(s3.left, 1 - out, k * 0.55);
      if (Math.abs(s3.left - 1) < 0.004) s3.left = 1;
      s3.grown = toward(s3.grown, s.grown, k);
      s3.fees = s.fees;
      // the moon sways at the near right of its orbit, so that it can be held
      const a = -0.42 + 0.2 * Math.sin(clock * 0.21);
      s3.moon = [Math.cos(a) * s3.price, Math.sin(a) * s3.price * st];
      const phone = w < 900;
      const big = toward(s3.wallet[2], out > 0 ? Math.sqrt(out) : 0, k * 0.4);
      const [cr, sr] = [Math.cos(v.roll), Math.sin(v.roll)];
      const [wx, wy] = phone ? WALLET.phone : WALLET.wide;
      s3.wallet = [cr * wx + sr * wy, cr * wy - sr * wx, big];
      gl?.draw(v, s3, clock);

      const put = (key: string, x: number, y: number, show: boolean) => {
        const el = els.current[key];
        if (!el) return;
        el.style.opacity = show && onHero ? "1" : "0";
        if (show) el.style.transform = `translate3d(${(v.cx + (cr * x - sr * y) * v.r).toFixed(1)}px, ${(v.cy - (sr * x + cr * y) * v.r).toFixed(1)}px, 0)`;
      };
      const on = (radius: number, angle: number): [number, number] => [Math.cos(angle) * radius, Math.sin(angle) * radius * st];
      put("price", ...s3.moon, true);
      put("lo", ...on(s3.lo, -1.95), s.out < 1);
      put("hi", ...on(s3.hi, -1.95), s.out < 1);
      put("line", ...on(s3.lines[0], -2.5), !!line);
      put("wallet", s3.wallet[0] - sr * 0.32, s3.wallet[1] - cr * 0.32, s.out > 0);
      const write = (key: string, t: string) => {
        const el = els.current[key];
        if (el && el.textContent !== t) el.textContent = t;
      };
      write("priceT", usd(s.price));
      write("loT", usd(s.lo));
      write("hiT", usd(s.hi));
      if (line) write("lineT", line.label);
      const slider = els.current.slider as HTMLInputElement | null;
      if (slider) {
        if (document.activeElement !== slider) slider.value = String(Math.round(s.price));
        slider.setAttribute("aria-valuetext", usd(s.price));
      }
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const real = (now - last) / 1000;
      last = now;
      if (document.hidden) return;
      const dt = Math.min(0.033, real);
      // a slow machine gets fewer pixels
      slow = real > 0.024 && real < 0.2 ? slow + 1 : Math.max(0, slow - 0.5);
      if (slow > 40 && quality > 0.75) {
        quality = quality > 1 ? 1 : 0.75;
        slow = 0;
        gl?.resize(w, h, Math.min(window.devicePixelRatio || 1, quality));
      }
      clock += dt;
      lookX += (toX - lookX) * (1 - Math.exp(-dt * 3));
      lookY += (toY - lookY) * (1 - Math.exp(-dt * 3));
      s3.pulse = Math.max(0, s3.pulse - dt * 0.75);
      if (s3.stream >= 0) s3.stream = s3.stream > 1.1 ? -1 : s3.stream + dt * 0.5;

      const s = sim.current;
      const held = clock - c.hand < IDLE;
      if (onHero || held) {
        if (c.play && !held) {
          c.t += dt;
          if (c.t > pathLength(s.rule) + 1.6) start(c.locked ? s.rule : RULES[(RULES.findIndex((r) => r.id === s.rule) + 1) % RULES.length].id);
          else c.want = pathAt(s.rule, c.t);
        }
        const cur = sim.current;
        const before = cur.runs;
        const go = (c.want - cur.price) * (1 - Math.exp(-dt * (held ? 9 : 14)));
        step(cur, cur.price + Math.max(-900 * dt, Math.min(900 * dt, go)), dt);
        if (cur.runs !== before) {
          setRan(true);
          s3.pulse = 1;
          if (cur.out > 0) s3.stream = 0;
        }
        const words = say(cur);
        setText((t) => (t === words ? t : words));
      }
      paint(1 - Math.exp(-dt * 5));
    };

    /** Reduced motion: nothing moves by itself, each change is drawn once. */
    jump.current = () => {
      const s = sim.current;
      const from = s.price;
      for (let i = 1; i <= 40; i++) step(s, from + ((c.want - from) * i) / 40, 0.02);
      s3.wallet[2] = s.out > 0 ? Math.sqrt(s.out) : 0;
      s3.left = 1 - s.out;
      setRan(s.runs > 0);
      setText(say(s));
      paint(1);
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(page.current!);
    window.addEventListener("resize", measure);
    const onScroll = () => c.still && paint(1);
    window.addEventListener("scroll", onScroll, { passive: true });
    if (!c.still) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }

    // drag anywhere on the sky: out = a higher price, in = a lower one
    const area = stage.current!;
    let grab: { x: number; price: number; id: number } | null = null;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest("a, button, input, .lo-dock")) return;
      grab = { x: e.clientX, price: sim.current.price, id: e.pointerId };
      area.setPointerCapture(e.pointerId);
      area.classList.add("held");
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "mouse") [toX, toY] = [(e.clientX / w) * 2 - 1, (e.clientY / h) * 2 - 1];
      if (!grab || e.pointerId !== grab.id) return;
      const perPx = (P_MAX - P_MIN) / (1.6 * poseOf("hero", w, h).r);
      c.want = Math.max(P_MIN + 10, Math.min(P_MAX - 10, grab.price + (e.clientX - grab.x) * perPx));
      c.hand = clock;
      if (c.still) jump.current();
    };
    const up = () => {
      grab = null;
      area.classList.remove("held");
    };
    area.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", onScroll);
      area.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      gl?.destroy();
    };
  }, [canvas, page, stage, start]);

  const redraw = () => ctl.current.still && jump.current();
  return {
    label,
    rule,
    text,
    ran,
    playing,
    still,
    choose(r: RuleId) {
      Object.assign(ctl.current, { locked: true, hand: -99 });
      start(r);
      redraw();
    },
    again() {
      ctl.current.hand = -99;
      start(sim.current.rule);
      redraw();
    },
    toggle() {
      Object.assign(ctl.current, { play: !playing, hand: -99 });
      setPlaying(!playing);
    },
    /** The slider keeps the price until it is left. */
    hold(price: number) {
      Object.assign(ctl.current, { want: price, hand: 1e9 });
      redraw();
    },
    release() {
      ctl.current.hand = -99;
    },
  };
}
