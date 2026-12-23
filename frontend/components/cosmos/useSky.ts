"use client";

import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { createCosmos, type Scene, type View } from "./gl";
import { PART_AT, PATH_LENGTH, P_MAX, P_MIN, type PartId, type Sim, fresh, linesOf, out, partOf, pathAt, say, simAt, sold, step } from "./sim";

export type Pose = "hero" | "demo" | "near" | "far" | "side" | "horizon";
const IDLE = 5; // seconds after the last touch before it plays by itself again
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
/** A price as a distance from the planet, in planet radii. */
const SPAN = 1.32;
const orbit = (price: number) => 1.5 + ((price - P_MIN) / (P_MAX - P_MIN)) * SPAN;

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
  // the first screen: the planet sits still beside the words; the plan plays in the screen after ("demo")
  if (p === "hero" && phone) return { cx: w * 0.86, cy: h * 0.17, r: w * 0.09, tilt: 0.5, roll: 0.2, dim: 0.55, veil: 0 };
  return phone
    ? { cx: w * 0.5, cy: h * 0.56, r: Math.min(w * 0.14, h * 0.08), tilt: 0.5, roll: 0.2, dim: 1, veil: 0 }
    : { cx: w * 0.735, cy: h * 0.42, r: Math.min(w * 0.102, h * 0.19), tilt: 0.4, roll: 0.25, dim: 1, veil: 0.56 };
}
/** Where the second moon is, on the screen, in planet radii from the planet. */
const WALLET = { wide: [1.75, -1.42], phone: [2.1, -1.75] };
const mix = (a: View, b: View, k: number): View => Object.fromEntries((Object.keys(a) as (keyof View)[]).map((n) => [n, a[n] + (b[n] - a[n]) * k])) as View;

/** The planet behind the page, the simulated position in its ring, and the controls to play with it. The plan plays
 * only while the `demo` screen is in view; elsewhere the ring is whole and nothing moves but the planet. */
export function useSky(canvas: RefObject<HTMLCanvasElement | null>, page: RefObject<HTMLElement | null>, stage: RefObject<HTMLElement | null>, demo: RefObject<HTMLElement | null>) {
  const els = useRef<Record<string, HTMLElement | null>>({});
  const label = useCallback((k: string) => (el: HTMLElement | null) => void (els.current[k] = el), []);
  const jump = useRef((_move?: boolean) => {});
  const sim = useRef<Sim>(fresh());
  const ctl = useRef({ want: 2400, hand: -99, t: 0, play: true, still: false });
  const [part, setPart] = useState<PartId | null>(null);
  const [text, setText] = useState(() => say(fresh()));
  const [ran, setRan] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [still, setStill] = useState(false); // reduced motion: nothing to play or pause

  const start = useCallback((t = 0) => {
    const s = (sim.current = simAt(t));
    Object.assign(ctl.current, { t, want: s.price });
    setPart(partOf(s));
    setRan(s.runs > 0);
    setText(say(s));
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
    let stops: { at: number; pose: View; name: string }[] = [];
    let [lookX, lookY, toX, toY, onHero, demoAt] = [0, 0, 0, 0, false, 0];
    const s3: Scene = { lo: 0, hi: 0, price: 0, lines: [0, 0], left: 1, fees: 0, pulse: 0, stream: -1, moon: [0, 0], wallet: [0, 0, 0] };
    const toward = (a: number, b: number, k: number) => a + (b - a) * k;

    const measure = () => {
      [w, h] = [window.innerWidth, window.innerHeight];
      gl?.resize(w, h, Math.min(window.devicePixelRatio || 1, quality));
      stops = [...page.current!.querySelectorAll<HTMLElement>("[data-pose]")].map((el) => {
        const r = el.getBoundingClientRect();
        return { at: Math.max(0, r.top + window.scrollY + Math.min(r.height, h * 1.4) / 2 - h / 2), pose: poseOf(el.dataset.pose as Pose, w, h), name: el.dataset.pose! };
      });
      // the ring stays faint up to where the headline ends
      for (const [st, el] of [[stops[0], stage.current], [stops.find((x) => x.name === "demo"), demo.current]] as const) {
        const title = el?.querySelector("h1 em, h2 em")?.getBoundingClientRect();
        if (st && title && st.pose.veil) st.pose.veil = title.right / w + 0.13;
      }
      // on a phone the planet takes the room between the words and the dock
      const shown = stops.find((x) => x.name === "demo");
      demoAt = shown?.at ?? -1e9;
      const [copy, dock] = [".lo-demo-copy", ".lo-dock"].map((q) => demo.current?.querySelector(q)?.getBoundingClientRect());
      if (shown && copy && dock && w < 900) {
        const room = dock.top - copy.bottom;
        Object.assign(shown.pose, { cy: (copy.bottom + dock.top) / 2 + window.scrollY - shown.at - 6, r: Math.max(34, Math.min(w * 0.14, room * 0.24)) });
      }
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
      onHero = Math.abs(y - demoAt) < h * 0.3; // (the plan's screen)
      if (c.still) return { ...(k < 0.5 ? a : b).pose };
      return { ...v, tilt: v.tilt + lookY * 0.07, roll: v.roll + lookX * 0.05, cx: v.cx - lookX * w * 0.008, cy: v.cy - lookY * h * 0.008 };
    };

    /** k = how far everything moves toward where it belongs. */
    const paint = (k: number) => {
      const s = sim.current;
      const v = view();
      const st = Math.sin(v.tilt);
      const lines = linesOf(s);
      const gone = onHero ? out(s) : 0; // further down the page the ring is whole again
      s3.price = orbit(s.price);
      s3.lo = toward(s3.lo || orbit(s.lo), orbit(s.lo), k);
      s3.hi = toward(s3.hi || orbit(s.hi), orbit(s.hi), k);
      for (const i of [0, 1]) s3.lines[i] = lines[i] && onHero ? orbit(lines[i].price) : 0;
      s3.left = toward(s3.left, 1 - gone, k * 0.55);
      if (Math.abs(s3.left - 1) < 0.004) s3.left = 1;
      s3.fees = s.away ? 0 : s.fees;
      // the moon sways at the near right of its orbit, so that it can be held
      const a = -0.42 + 0.2 * Math.sin(clock * 0.21);
      s3.moon = [Math.cos(a) * s3.price, Math.sin(a) * s3.price * st];
      const phone = w < 900;
      const big = toward(s3.wallet[2], gone > 0 ? Math.sqrt(gone) : 0, k * 0.4);
      const [cr, sr] = [Math.cos(v.roll), Math.sin(v.roll)];
      const [wx, wy] = phone ? WALLET.phone : WALLET.wide;
      s3.wallet = [cr * wx + sr * wy, cr * wy - sr * wx, big];
      gl?.draw(v, s3, clock);

      const put = (key: string, x: number, y: number, show: boolean) => {
        const el = els.current[key];
        if (!el) return;
        el.style.opacity = show && onHero ? "1" : "0";
        if (show) el.style.transform = `translate3d(${Math.min(w - 64, v.cx + (cr * x - sr * y) * v.r).toFixed(1)}px, ${(v.cy - (sr * x + cr * y) * v.r).toFixed(1)}px, 0)`;
      };
      const on = (radius: number, angle: number): [number, number] => [Math.cos(angle) * radius, Math.sin(angle) * radius * st];
      put("price", ...s3.moon, true);
      put("lo", ...on(s3.lo, -1.95), !s.away);
      put("hi", ...on(s3.hi, -1.95), !s.away);
      put("line", ...on(s3.lines[0], -2.5), true);
      put("line2", ...on(s3.lines[1], -2.5), !!lines[1]);
      put("wallet", s3.wallet[0] - sr * 0.32, s3.wallet[1] - cr * 0.32, gone > 0);
      const write = (key: string, t: string) => {
        const el = els.current[key];
        if (el && el.textContent !== t) el.textContent = t;
      };
      write("priceT", usd(s.price));
      write("loT", usd(s.lo));
      write("hiT", usd(s.hi));
      write("lineT", lines[0].label);
      if (lines[1]) write("line2T", lines[1].label);
      if (gone > 0) write("walletT", s.away ? "earning in USDC / USDT" : `${Math.round(sold(s) * 100)}% in the wallet`);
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

      const held = clock - c.hand < IDLE;
      if (onHero || held) {
        if (c.play && !held) {
          c.t += dt;
          if (c.t > PATH_LENGTH + 1.6) start();
          else c.want = pathAt(c.t);
        }
        const cur = sim.current;
        const before = cur.runs;
        const go = (c.want - cur.price) * (1 - Math.exp(-dt * (held ? 9 : 14)));
        step(cur, cur.price + Math.max(-900 * dt, Math.min(900 * dt, go)), dt);
        if (cur.runs !== before) {
          setRan(true);
          s3.pulse = 1;
          if (cur.last?.part !== "back") s3.stream = 0;
        }
        setPart(partOf(cur));
        const words = say(cur);
        setText((t) => (t === words ? t : words));
      }
      paint(1 - Math.exp(-dt * 5));
    };

    /** Reduced motion: nothing moves by itself, each change is drawn once. */
    jump.current = (move = true) => {
      const s = sim.current;
      const from = s.price;
      // then it stays there long enough for a hold
      for (let i = 1; move && i <= 120; i++) step(s, from + (c.want - from) * Math.min(1, i / 40), 0.02);
      s3.wallet[2] = Math.sqrt(out(s));
      s3.left = 1 - out(s);
      setRan(s.runs > 0);
      setPart(partOf(s));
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
    const area = demo.current!;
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
      const perPx = (P_MAX - P_MIN) / (SPAN * poseOf("demo", w, h).r);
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
  }, [canvas, page, stage, demo, start]);

  const redraw = () => ctl.current.still && jump.current();
  return {
    label,
    part,
    text,
    ran,
    playing,
    still,
    /** Play it from where this part begins (all of it without one). */
    play(p?: PartId) {
      Object.assign(ctl.current, { hand: -99, play: !ctl.current.still });
      setPlaying(!ctl.current.still);
      start(p ? PART_AT[p] + (ctl.current.still ? 2 : 0) : 0);
      if (ctl.current.still) jump.current(false);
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
