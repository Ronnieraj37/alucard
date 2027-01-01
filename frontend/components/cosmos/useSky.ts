"use client";

import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { createCosmos, type Scene, type View } from "./gl";
import { PART_AT, PATH_LENGTH, P_MAX, P_MIN, type PartId, type Sim, fresh, linesOf, out, partOf, pathAt, say, simAt, sold, step, usd } from "./sim";

export type Act = "hero" | "plan";
const SPRING = 10; // the planet needs about half a second from one screen to the other
const SPEED = 1.7; // how fast the story plays
const IDLE = 5; // seconds after the last touch before it plays by itself again
/** A price as a distance from the planet, in planet radii. */
const SPAN = 1.32;
const orbit = (price: number) => 1.5 + ((price - P_MIN) / (P_MAX - P_MIN)) * SPAN;

/** The planet beside the headline, or under the wallet box on a phone. */
const heroPose = (w: number, h: number, copy: number): View =>
  w < 900 ? { cx: w * 0.5, cy: (copy + h) / 2, r: Math.max(24, Math.min(w * 0.17, (h - copy) * 0.27)), tilt: 0.42, roll: 0.25, dim: h - copy < 90 ? 0 : 1, veil: 0 } : { cx: w * 0.735, cy: h * 0.42, r: Math.min(w * 0.102, h * 0.19), tilt: 0.4, roll: 0.25, dim: 1, veil: 0.56 };
/** The planet beside the plan, where it was beside the headline. On a phone: between the plan's words and its parts. */
function planPose(w: number, h: number, start: number, top: number, bottom: number): View {
  const room = bottom - top;
  if (w < 900) return { cx: w * 0.5, cy: top + room * 0.46, r: Math.max(30, Math.min(w * 0.155, room * 0.24)), tilt: 0.42, roll: 0.2, dim: 1, veil: 0 };
  return { cx: w * 0.72, cy: start + h * 0.5, r: Math.min(w * 0.095, h * 0.2), tilt: 0.42, roll: 0.22, dim: 1, veil: 0.4 };
}
/** The planet's horizon under the last screen, always below its words. */
function endPose(w: number, h: number, words: number): View {
  const r = Math.max(w * 0.56, h * 0.5);
  return { cx: w * 0.5, cy: Math.max(h + r * 0.64, words + 28 + r), r, tilt: 0.1, roll: -0.1, dim: 1, veil: 0 };
}
/** Where the second moon is, on the screen, in planet radii from the planet. */
const WALLET = { wide: [1.75, -1.42], phone: [2.1, -1.75] };
const mix = (a: View, b: View, k: number): View => Object.fromEntries((Object.keys(a) as (keyof View)[]).map((n) => [n, a[n] + (b[n] - a[n]) * k])) as View;

/** The planet, the simulated position in its ring, and the controls to play with it.
 *
 * The first screen and the plan share one pinned stage (`pin`, which holds the canvas): one scroll changes from
 * one to the other, and the planet travels. The canvas is part of the page, so the browser itself scrolls it away with
 * the words. The last screen has its own canvas (`horizon`): the same drawing, copied. Nothing is drawn off the screen. */
export function useSky(canvas: RefObject<HTMLCanvasElement | null>, horizon: RefObject<HTMLCanvasElement | null>, pin: RefObject<HTMLElement | null>, demo: RefObject<HTMLElement | null>) {
  const els = useRef<Record<string, HTMLElement | null>>({});
  const label = useCallback((k: string) => (el: HTMLElement | null) => void (els.current[k] = el), []);
  const jump = useRef((_move?: boolean) => {});
  const sim = useRef<Sim>(fresh());
  const ctl = useRef({ want: 2400, hand: -99, t: 0, play: true, still: false, asked: null as PartId | null });
  const [part, setPart] = useState<PartId | null>(null);
  const [text, setText] = useState(() => say(fresh()));
  const [ran, setRan] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [act, setAct] = useState<Act>("hero");
  const [still, setStill] = useState(false); // reduced motion: nothing to play or pause

  const start = useCallback((t = 0) => {
    const s = (sim.current = simAt(t));
    Object.assign(ctl.current, { t, want: s.price, asked: null });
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
    const last2d = horizon.current!.getContext("2d");
    let [w, h, raf, last, clock, slow, quality] = [0, 0, 0, 0, 20, 0, 1.5];
    let [lookX, lookY, toX, toY, from, travel, tall, endAt, endH, turn] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    let [pinned, now, acting] = [true, "hero" as Act, false]; // acting: the plan is on the screen
    let beat = 16; // how long a frame takes here at its slowest, in ms
    let [trip, speed] = [0, 0]; // from beside the headline (0) to the plan (1), on a spring: it starts and stops softly
    let poses: Record<Act | "end", View>;
    const s3: Scene = { lo: 0, hi: 0, price: 0, lines: [0, 0], left: 1, fees: 0, pulse: 0, stream: -1, moon: [0, 0], wallet: [0, 0, 0] };
    const toward = (a: number, b: number, k: number) => a + (b - a) * k;

    const size = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, quality);
      gl?.resize(w, tall, ratio);
      Object.assign(horizon.current!, { width: Math.round(w * ratio), height: Math.round(endH * ratio) });
    };
    const measure = () => {
      if (!pin.current) return; // the page is being left
      const [stage, plan, end] = [pin.current!, demo.current!, horizon.current!];
      const wrap = stage.parentElement!;
      [w, h] = [document.documentElement.clientWidth, window.innerHeight];
      pinned = getComputedStyle(stage).position === "sticky"; // on a very low screen the two simply follow each other
      from = wrap.getBoundingClientRect().top + window.scrollY;
      tall = stage.offsetHeight;
      travel = wrap.offsetHeight - tall;
      endH = end.offsetHeight;
      endAt = end.getBoundingClientRect().top + window.scrollY;
      size();
      const [words, copy, dock] = [".lo-hero-copy", ".lo-demo .lo-h2", ".lo-dock"].map((q) => stage.querySelector<HTMLElement>(q)!);
      const edge = (el: HTMLElement, side: "top" | "bottom") => el.getBoundingClientRect()[side] - stage.getBoundingClientRect().top;
      const form = end.parentElement!.querySelector("form")!.getBoundingClientRect().bottom + window.scrollY - endAt;
      poses = { hero: heroPose(w, pinned ? tall : plan.offsetTop, words.offsetTop + words.offsetHeight), plan: planPose(w, h, pinned ? 0 : plan.offsetTop, edge(copy, "bottom"), edge(dock, "top")), end: endPose(w, endH, form) };
      // the ring stays faint up to where the headline ends
      const title = stage.querySelector("h1 em")?.getBoundingClientRect();
      if (title && poses.hero.veil) poses.hero.veil = title.right / w + 0.13;
      drawEnd(); // once now, so that its first time is not while scrolling
      paint(1, 0);
    };

    const view = (k: number, dt: number): View => {
      const y = window.scrollY - from;
      // soon after leaving the first screen, and until the page is back at it
      const next: Act = (pinned ? y > travel * (now === "plan" ? 0.06 : 0.12) : y > demo.current!.offsetTop - h * 0.5) ? "plan" : "hero";
      if (next !== now) {
        setAct((now = next));
        c.hand = -99;
        if (!c.still) start(); // each time from its beginning, and a whole ring beside the headline
      }
      const goal = now === "plan" ? 1 : 0;
      if (k === 1) [trip, speed] = [goal, 0];
      else {
        const [e, d] = [Math.exp(-SPRING * dt), trip - goal];
        const p = (speed + SPRING * d) * dt;
        [trip, speed] = [goal + (d + p) * e, (speed - SPRING * p) * e];
      }
      // scrolling on opens the ring a little
      turn = toward(turn, Math.max(0, Math.min(1, y / Math.max(1, travel))) * 0.16, k);
      acting = now === "plan" && y - travel < tall * 0.8;
      const v = mix(poses.hero, poses.plan, trip);
      v.tilt += turn * trip;
      return look(v);
    };
    const look = (v: View): View => (c.still ? v : { ...v, tilt: v.tilt + lookY * 0.07, roll: v.roll + lookX * 0.05, cx: v.cx - lookX * w * 0.008, cy: v.cy - lookY * h * 0.008 });

    /** The planet's horizon, when the last screen is in view. */
    const drawEnd = () => {
      gl?.draw(look(poses.end), { ...s3, lines: [0, 0], left: 1, wallet: [0, 0, 0] }, clock, 0);
      const el = horizon.current!;
      last2d?.clearRect(0, 0, el.width, el.height);
      last2d?.drawImage(canvas.current!, 0, 0, el.width, el.height, 0, 0, el.width, el.height);
    };

    /** k = how far everything moves toward where it belongs. */
    const paint = (k: number, dt: number) => {
      const y = window.scrollY;
      const v = view(k, dt);
      if (y > from + travel + tall) return void (y + h > endAt && drawEnd());
      const s = sim.current;
      const st = Math.sin(v.tilt);
      const lines = linesOf(s);
      const gone = acting ? out(s) : 0; // away from the plan the ring is whole
      s3.price = orbit(s.price);
      s3.lo = toward(s3.lo || orbit(s.lo), orbit(s.lo), k);
      s3.hi = toward(s3.hi || orbit(s.hi), orbit(s.hi), k);
      for (const i of [0, 1]) s3.lines[i] = lines[i] && acting ? orbit(lines[i].price) * (s.away ? -1 : 1) : 0;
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
      gl?.draw(v, s3, clock, window.scrollY);

      const put = (key: string, x: number, y: number, show: boolean) => {
        const el = els.current[key];
        if (!el) return;
        el.style.opacity = show && acting ? "1" : "0";
        if (show) el.style.transform = `translate3d(${Math.min(w - (key === "wallet" ? 88 : 60), v.cx + (cr * x - sr * y) * v.r).toFixed(1)}px, ${(v.cy - (sr * x + cr * y) * v.r).toFixed(1)}px, 0)`;
      };
      const on = (radius: number, angle: number): [number, number] => [Math.cos(angle) * radius, Math.sin(angle) * radius * st];
      put("price", ...s3.moon, true);
      const front = phone ? -2.35 : -1.95; // where their names are, away from the price's
      put("line", ...on(Math.abs(s3.lines[0]), front), true);
      put("line2", ...on(s3.lines[1], front), !!lines[1]);
      if (els.current.line) els.current.line.dataset.part = s.away ? "back" : "stop";
      put("wallet", s3.wallet[0] - sr * 0.32, s3.wallet[1] - cr * 0.32, gone > 0);
      const write = (key: string, t: string) => {
        const el = els.current[key];
        if (el && el.textContent !== t) el.textContent = t;
      };
      write("priceT", usd(s.price));
      write("lineT", lines[0].label);
      if (lines[1]) write("line2T", lines[1].label);
      if (gone > 0) write("walletT", s.away ? "earning in USDC / USDT" : `${Math.round(sold(s) * 100)}% in the wallet`);
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const real = (now - last) / 1000;
      last = now;
      if (document.hidden) return;
      beat = Math.max(real * 1000, beat * 0.95);
      const dt = Math.min(0.033, real);
      // a slow machine gets fewer pixels, sooner the slower it is; the fewest only without a graphics card
      slow = real > 0.024 && real < 5 ? slow + Math.min(10, real * 40) : Math.max(0, slow - 0.5);
      if (slow > 40 && quality > (real > 0.05 ? 0.4 : 0.75)) {
        quality = quality > 1 ? 1 : quality > 0.75 ? 0.75 : 0.4;
        slow = 0;
        size();
      }
      clock += dt;
      lookX += (toX - lookX) * (1 - Math.exp(-dt * 3));
      lookY += (toY - lookY) * (1 - Math.exp(-dt * 3));
      s3.pulse = Math.max(0, s3.pulse - dt * 1.2);
      if (s3.stream >= 0) s3.stream = s3.stream > 1.1 ? -1 : s3.stream + dt * 0.85;

      const held = clock - c.hand < IDLE;
      if (acting || held) {
        if (c.play && !held) {
          c.t += dt * SPEED;
          if (c.t > PATH_LENGTH + 1.6) start();
          else c.want = pathAt(c.t);
        }
        const cur = sim.current;
        const before = cur.runs;
        const go = (c.want - cur.price) * (1 - Math.exp(-dt * (held ? 12 : 20)));
        step(cur, cur.price + Math.max(-1500 * dt, Math.min(1500 * dt, go)), dt * SPEED);
        if (cur.runs !== before) {
          setRan(true);
          s3.pulse = 1;
          if (cur.last?.part !== "back") s3.stream = 0;
        }
        // a chosen part stays lit until the story gets there
        const at = partOf(cur);
        if (held || at === c.asked) c.asked = null;
        setPart(c.asked ?? at);
        const words = say(cur);
        setText((t) => (t === words ? t : words));
      }
      paint(1 - Math.exp(-dt * 8), dt);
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
      paint(1, 0);
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    window.addEventListener("resize", measure);
    const onScroll = () => c.still && paint(1, 0);
    window.addEventListener("scroll", onScroll, { passive: true });
    if (!c.still) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }

    // One scroll is one step between the first screen and the plan, however hard: the page jumps to the other one (it is
    // pinned, so nothing but the planet is seen to move) and the rest of that scroll, its momentum too, is ignored.
    // Below the plan the page scrolls as any other. Touch has the same from CSS (scroll-snap).
    let [until, seen, size_, sum] = [0, 0, 0, 0];
    const wheel = (e: WheelEvent) => {
      if (!pinned || !e.cancelable || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const [t, d] = [e.timeStamp, Math.abs(e.deltaY)];
      const again = t > until && (t - seen > Math.max(150, Math.min(beat * 5, 2000)) || d > size_ * 1.6 + 4); // a new scroll: after a pause (a slow computer sends them late), or it speeds up again
      [seen, size_] = [t, d];
      if (until && !again) return e.preventDefault();
      if (again) [until, sum] = [0, 0];
      const y = window.scrollY - from;
      if (e.deltaY > 0 ? now === "plan" : y > travel + 1 || y <= 0) return; // on from the plan, or back to it
      e.preventDefault();
      sum += e.deltaY;
      if (Math.abs(sum) < 12) return; // a finger resting on the trackpad
      until = t + 700;
      window.scrollTo({ top: from + (sum > 0 ? travel : 0), behavior: "instant" });
    };
    const stage_ = pin.current!;
    stage_.addEventListener("wheel", wheel, { passive: false });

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
      const perPx = (P_MAX - P_MIN) / (SPAN * poses.plan.r);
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
      stage_.removeEventListener("wheel", wheel);
      area.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      gl?.destroy();
    };
  }, [canvas, horizon, pin, demo, start]);

  return {
    label,
    act,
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
      if (p) setPart((ctl.current.asked = p));
      if (ctl.current.still) jump.current(false);
    },
    toggle() {
      Object.assign(ctl.current, { play: !playing, hand: -99 });
      setPlaying(!playing);
    },
  };
}
