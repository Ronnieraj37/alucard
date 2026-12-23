"use client";

// A wallet's Uniswap positions on Ethereum, Base and Arbitrum: what each really made, and the plan that would have done
// best with the same money over the same time. Read-only: nothing to sign, no wallet needed.
import { ArrowRight, ChevronDown, Loader2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { LineChart } from "@/components/Backtest";
import Waitlist from "@/components/Waitlist";
import WalletCheck from "@/components/WalletCheck";
import { CONTACT_X } from "@/lib/facts";
import { fmt } from "@/lib/pools";
import { historiesFor } from "@/lib/replay";
import { NETWORKS, type Network, type PositionRef, type Result, type WalletPosition, planWords, plansFor, tryLink } from "@/lib/wallet";

const C_PLAN = "#f7a8cf";
const C_WAS = "#7d7a9c";

const money = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 })}`;
const signed = (n: number) => (n > 0 ? "+" : "") + money(n);
const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const pair = (p: WalletPosition) => (p.baseIs0 ? p.symbols : [p.symbols[1], p.symbols[0]]).join(" / ");
/** Less than this is no real difference: a rounding of fees and gas. */
const matters = (gain: number, paidIn: number) => gain > Math.max(1, paidIn * 0.001);

type Listed = { net: Network; state: "loading" | "done" | "error"; error?: string; positions: WalletPosition[]; more?: boolean };
type Compared = { state: "waiting" | "loading" | "done" | "error"; result?: Result; error?: string; tries?: number };
const AT_ONCE = 4;
/** The free archive nodes of each network take this many positions at once. */
const PER_NETWORK: Record<Network, number> = { ethereum: 3, base: 2, arbitrum: 1 };

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  let body: (T & { error?: string }) | null = null;
  try {
    body = await res.json();
  } catch {
    // not JSON: the service itself is down
  }
  if (!res.ok || !body) throw new Error(body?.error ?? "This check is not available right now. Try again in a moment.");
  return body;
}

/** The positions on every network, as they arrive, and each one compared, three at a time. */
function useWallet(address: string, pin: PositionRef | null) {
  const nets = Object.keys(NETWORKS) as Network[];
  const [lists, setLists] = useState<Listed[]>(nets.map((net) => ({ net, state: "loading", positions: [] })));
  const [done, setDone] = useState<Record<string, Compared>>({});

  useEffect(() => {
    let live = true;
    setLists(nets.map((net) => ({ net, state: "loading", positions: [] })));
    setDone({});
    nets.forEach((net, i) =>
      getJson<{ positions: Omit<WalletPosition, "net">[]; more: boolean }>(`/api/wallet?net=${net}&address=${address}${pin?.net === net ? `&pin=${pin.v}:${pin.id}` : ""}`)
        .then((r) => live && setLists((l) => l.map((x, k) => (k === i ? { net, state: "done", positions: r.positions.map((p) => ({ ...p, net })), more: r.more } : x))))
        .catch((e: Error) => live && setLists((l) => l.map((x, k) => (k === i ? { net, state: "error", error: e.message, positions: [] } : x)))),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, pin?.net, pin?.v, pin?.id]);

  // newest first; a position the visitor came for by its link comes before all
  const pinned = (p: WalletPosition) => !!pin && p.net === pin.net && p.v === pin.v && p.id === pin.id;
  const positions = useMemo(() => lists.flatMap((l) => l.positions).sort((a, b) => Number(pinned(b)) - Number(pinned(a)) || b.opened - a.opened), [lists]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = (p: WalletPosition) => `${p.net}:${p.v}:${p.id}`;

  // compare the ones that can be compared, newest first, a few at a time, and fewer at once on networks whose free
  // nodes refuse more. A position that could not be read is tried again twice, a little later
  useEffect(() => {
    const busy = (net?: Network) => positions.filter((p) => done[key(p)]?.state === "loading" && (!net || p.net === net)).length;
    let free = AT_ONCE - busy();
    const taken: Partial<Record<Network, number>> = {};
    for (const p of positions) {
      if (free <= 0) break;
      const c = done[key(p)];
      if (p.why || (c && c.state !== "waiting")) continue;
      if (busy(p.net) + (taken[p.net] ?? 0) >= PER_NETWORK[p.net]) continue;
      taken[p.net] = (taken[p.net] ?? 0) + 1;
      free--;
      const tries = (c?.tries ?? 0) + 1;
      setDone((d) => ({ ...d, [key(p)]: { state: "loading", tries } }));
      const { orders } = plansFor(p);
      getJson<Result>("/api/wallet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ net: p.net, v: p.v, id: p.id, block: p.block, until: p.until ?? undefined, orders }) })
        .then((result) => setDone((d) => ({ ...d, [key(p)]: { state: "done", result } })))
        .catch((e: Error) => {
          if (tries < 3) setTimeout(() => setDone((d) => ({ ...d, [key(p)]: { state: "waiting", tries } })), 4000 * tries);
          else setDone((d) => ({ ...d, [key(p)]: { state: "error", error: e.message === "Failed to fetch" ? "It could not be read just now." : e.message } }));
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions, done]);

  /** Put a position that failed back in the queue. */
  const retry = (p: WalletPosition) =>
    setDone((d) => {
      const { [key(p)]: _, ...rest } = d;
      return rest;
    });

  return { lists, positions, compared: (p: WalletPosition) => done[key(p)] ?? ({ state: "waiting" } as Compared), key, retry };
}

export default function WalletReport({ address, pin = null }: { address: string; pin?: PositionRef | null }) {
  const { lists, positions, compared, key, retry } = useWallet(address, pin);
  const listing = lists.some((l) => l.state === "loading");
  const usable = positions.filter((p) => !p.why);
  const skipped = positions.filter((p) => p.why);
  const results = usable.map((p) => ({ p, c: compared(p) }));
  const finished = results.filter((x) => x.c.state === "done" && x.c.result && !x.c.result.why && !x.c.result.rough);
  const better = finished.filter((x) => x.c.result!.best != null && matters(x.c.result!.gains![x.c.result!.best!]!, x.c.result!.paidIn));
  const extra = better.reduce((s, x) => s + x.c.result!.gains![x.c.result!.best!]!, 0);
  const stops = finished.map((x) => stopGain(x.p, x.c.result!)).filter((g): g is number => g != null);
  const stopTotal = stops.reduce((s, g) => s + g, 0);
  const pending = results.filter((x) => x.c.state === "waiting" || x.c.state === "loading").length;
  // the ones a plan beat by most first, then the others in time order
  const order = (x: (typeof results)[number]) => {
    const r = x.c.result;
    return r && r.best != null && !r.why && !r.rough ? -(r.gains![r.best] ?? 0) : 0;
  };
  // sorted once all are done, so cards do not jump while being read
  const sorted = pending ? results : [...results].sort((a, b) => order(a) - order(b));
  const plans = useMemo(() => (usable[0] ? plansFor(usable[0]).tried.length : 0), [usable]);

  return (
    <div className="mx-auto w-full max-w-[1240px] px-4 pb-20 pt-6 md:px-6">
      <div className="max-w-[760px]">
        <WalletCheck current={address} />
      </div>
      <h1 className="page-h sm mt-6 break-all">{address.slice(0, 6) + "…" + address.slice(-4)}</h1>
      <p className="mt-1 text-[13px] text-[var(--muted)]">Uniswap v3 and v4 positions on Ethereum, Base and Arbitrum</p>

      <section className="card mt-6 grid gap-6 p-5 md:grid-cols-[1.4fr_1fr_1fr] md:p-6" aria-live="polite">
        <div>
          <div className="text-[13px] text-[var(--muted)]">Each position with its own best plan, picked after the fact</div>
          <div className="mt-1 text-[34px] font-semibold leading-tight tracking-tight">
            {finished.length ? (better.length ? <span className="text-[var(--sage)]">{signed(extra)}</span> : "No plan did better") : listing || pending ? <Loader2 className="mt-2 h-7 w-7 animate-spin text-[var(--muted)]" /> : "—"}
          </div>
          <p className="mt-2 max-w-[52ch] text-[13px] leading-relaxed text-[var(--muted)]">
            {finished.length
              ? `${better.length} of ${finished.length} ${finished.length === 1 ? "position" : "positions"} would have made more with one of the ${plans} plans we tried. Each plan is replayed on the real prices and picked after the fact: it shows what a plan can do, not what it will do.`
              : "Each position is replayed on its own pool's real history, with each of our ready-made plans."}
          </p>
          {stops.length > 0 && (
            <p className="mt-2 max-w-[52ch] text-[13px] leading-relaxed text-[var(--muted)]">
              One plan you could have chosen on day one, a plain stop loss on every position: <span className="text-[var(--ink)]">{about(stopTotal, finished.reduce((s, x) => s + x.c.result!.paidIn, 0))}</span>.
            </p>
          )}
        </div>
        <Stat label="Positions found" value={listing ? "…" : String(positions.length)} note={skipped.length ? `${skipped.length} not compared` : undefined} />
        <Stat label="Compared" value={`${finished.length}${pending ? ` · ${pending} to go` : ""}`} note={pending ? "Each takes 5 to 30 seconds" : undefined} />
      </section>

      {lists
        .filter((l) => l.state === "error")
        .map((l) => (
          <p key={l.net} className="mt-4 flex items-center gap-2 text-[13px] text-[var(--amber)]">
            <TriangleAlert className="h-4 w-4" />
            {NETWORKS[l.net]}: {l.error}
          </p>
        ))}
      {lists.some((l) => l.more) && <p className="mt-4 text-[13px] text-[var(--muted)]">This wallet has many positions: the newest 40 on each network are shown.</p>}

      {!listing && positions.length === 0 && lists.every((l) => l.state === "done") && (
        <div className="card mt-6 p-8 text-center">
          <p className="text-[15px]">No Uniswap v3 or v4 positions found for this wallet on Ethereum, Base or Arbitrum.</p>
          <p className="mt-2 text-[13px] text-[var(--muted)]">Positions held by a vault or another app belong to that app&apos;s address, not to yours.</p>
        </div>
      )}

      <div className="mt-6 flex flex-col gap-4">
        {sorted.map(({ p, c }) => (
          <PositionCard key={key(p)} p={p} c={c} retry={() => retry(p)} />
        ))}
      </div>

      {skipped.length > 0 && (
        <details className="mt-6 text-[13px] text-[var(--muted)]">
          <summary className="cursor-pointer">{skipped.length} positions not compared</summary>
          <ul className="mt-3 flex flex-col gap-1.5">
            {skipped.map((p) => (
              <li key={key(p)}>
                {pair(p)} · {NETWORKS[p.net]} · v{p.v} #{p.id}: {p.why}
              </li>
            ))}
          </ul>
        </details>
      )}

      <section className="mt-10 border-t border-[var(--line)] pt-8">
        <h2 className="text-[15px] font-semibold">Hear when plans are ready to try</h2>
        <div className="mt-3">
          <Waitlist />
        </div>
      </section>

      <p className="mt-8 text-[13.5px] text-[var(--muted)]">
        Questions about your results, or want a plan for your positions?{" "}
        <a href={CONTACT_X} target="_blank" rel="noreferrer" className="text-[var(--ink)] underline underline-offset-4">
          Contact us on X
        </a>
      </p>
      <p className="mt-3 text-[12px] text-[var(--muted2)]">Uniswap is a trademark of Uniswap Labs. Alucard is independent and not affiliated with or endorsed by Uniswap Labs.</p>
    </div>
  );
}

/** What a plain stop loss would have changed: the one plan here a user could pick before knowing how the price moves. */
function stopGain(p: WalletPosition, r: Result) {
  const i = plansFor(p).tried.findIndex((t) => t.idea.id === "stopLoss");
  const g = i < 0 ? null : r.gains?.[i];
  return g == null ? null : g;
}
const about = (g: number, paidIn: number, noise = 0) => (matters(Math.abs(g), paidIn) && Math.abs(g) > noise ? `${money(Math.abs(g))} ${g > 0 ? "more" : "less"}` : "about the same");

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <div className="text-[13px] text-[var(--muted)]">{label}</div>
      <div className="mt-1 text-[24px] font-semibold">{value}</div>
      {note && <div className="mt-1 text-[12.5px] text-[var(--muted)]">{note}</div>}
    </div>
  );
}

function PositionCard({ p, c, retry }: { p: WalletPosition; c: Compared; retry: () => void }) {
  const [open, setOpen] = useState(false);
  const r = c.result;
  const made = useMemo(() => plansFor(p), [p]);
  const best = r && r.best != null ? made.tried[r.best] : undefined;
  const gain = r && r.best != null ? r.gains![r.best]! : 0;
  const shown = r && !r.why && !r.rough;
  const wins = shown && best && matters(gain, r.paidIn);
  const link = wins ? tryLink(p, best.idea, (q) => historiesFor(q)[0]?.last) : null;
  const stop = shown && best?.idea.id !== "stopLoss" ? stopGain(p, r) : null;

  return (
    <article className="card overflow-hidden">
      <div className="grid gap-5 p-5 md:grid-cols-[1fr_1.25fr] md:p-6">
        <div>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h2 className="text-[18px] font-semibold">{pair(p)}</h2>
            <span className="text-[13px] text-[var(--muted)]">
              {p.fee / 10_000}% · v{p.v} · {NETWORKS[p.net]} · {p.until ? "moved out of this wallet" : p.open ? "open" : "closed"}
            </span>
          </div>
          <div className="mt-0.5 text-[12.5px] text-[var(--muted)]">
            #{p.id} · {r && !r.why ? `${day(r.opened)} to ${r.open ? "now" : day(r.ended)} (${Math.max(1, Math.round(r.days))} days)` : `opened ${day(p.opened)}`}
          </div>
          {r && !r.why && (
            <dl className="mt-4 grid grid-cols-3 gap-3 text-[13px]">
              <Fact label={r.open ? "Made so far" : "It made"} value={signed(r.real)} tone={r.real >= 0 ? "good" : "bad"} />
              <Fact label="Fees earned" value={money(r.fees)} />
              <Fact label="In range" value={`${Math.round(r.inRange * 100)}% of the time`} />
              <Fact label="Put in" value={money(r.paidIn)} />
              <Fact label={`Price of ${pair(p).split(" / ")[0]}`} value={`${fmt(r.entryPrice)} → ${fmt(r.endPrice)}`} />
              <Fact label="Holding instead" value={signed(r.hold)} />
            </dl>
          )}
        </div>

        <div className="rounded-[14px] bg-white/[0.03] p-4 md:p-5">
          {c.state !== "done" && c.state !== "error" && (
            <div className="flex items-center gap-2 text-[13.5px] text-[var(--muted)]">
              <Loader2 className={`h-4 w-4 ${c.state === "loading" ? "animate-spin" : "opacity-40"}`} />
              {c.state === "loading" ? "Replaying its pool's history with each plan…" : "Waiting its turn"}
            </div>
          )}
          {c.state === "error" && (
            <div className="flex flex-wrap items-center gap-3 text-[13.5px] text-[var(--amber)]">
              {c.error}
              <button className="btn btn-light !rounded-full" onClick={retry}>
                Try again
              </button>
            </div>
          )}
          {r?.why && <p className="text-[13.5px] text-[var(--muted)]">Not compared: {r.why}</p>}
          {r && !r.why && r.rough && (
            <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">
              Not compared: our replay of its fees came to {money(r.replayFees ?? 0)} against {money(r.fees)} really earned, too far off to trust what a plan would have done.
            </p>
          )}
          {shown && wins && (
            <>
              <div className="text-[13px] text-[var(--muted)]">The best of {made.tried.length} plans, picked after the fact, would have made</div>
              <div className="mt-0.5 text-[28px] font-semibold leading-tight text-[var(--sage)]">{signed(gain)} more</div>
              <div className="mt-3 text-[15px] font-medium">{best.name}</div>
              <ul className="mt-1.5 flex flex-col gap-1 text-[13.5px] leading-relaxed text-[var(--muted)]">
                {planWords(made.pool, best.rules).map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {link && (
                  <Link href={link} className="btn btn-dark !rounded-full">
                    Try this plan on testnet
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                )}
                <button className="btn btn-light !rounded-full" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
                  {open ? "Hide" : "See"} how
                  <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} />
                </button>
              </div>
            </>
          )}
          {shown && !wins && (
            <>
              <div className="text-[18px] font-semibold">No plan clearly did better</div>
              <p className="mt-1.5 text-[13.5px] leading-relaxed text-[var(--muted)]">
                None of the {made.tried.length} plans we tried would have made more with the same money over the same time, by more than our replay can be off by.
              </p>
            </>
          )}
          {stop != null && (
            <p className="mt-4 border-t border-white/[0.06] pt-3 text-[13px] text-[var(--muted)]">
              A plain stop loss, a plan you could have picked on day one: <span className="text-[var(--ink)]">{about(stop, r!.paidIn, Math.abs((r!.replayFees ?? r!.fees) - r!.fees))}</span>
            </p>
          )}
        </div>
      </div>
      {open && r && shown && best && <Details p={p} r={r} names={made.tried.map((t) => t.name)} />}
    </article>
  );
}

function Fact({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" }) {
  return (
    <div>
      <dt className="text-[12px] text-[var(--muted)]">{label}</dt>
      <dd className={`mt-0.5 font-medium ${tone === "good" ? "text-[var(--sage)]" : tone === "bad" ? "text-[var(--rose)]" : ""}`}>{value}</dd>
    </div>
  );
}

function Details({ p, r, names }: { p: WalletPosition; r: Result; names: string[] }) {
  const ch = r.chart!;
  const ranked = r.gains!.map((g, i) => ({ g, n: names[i] })).filter((x): x is { g: number; n: string } => x.g != null).sort((a, b) => b.g - a.g);
  return (
    <div className="border-t border-[var(--line)] p-5 md:p-6">
      <div className="grid gap-8 lg:grid-cols-2">
        <div>
          <h3 className="text-[14px] font-semibold">Gain so far, with the plan and as it was</h3>
          <div className="mb-2 mt-1 flex flex-wrap gap-4 text-[12px] text-[var(--muted)]">
            <Key color={C_PLAN} text="With the plan" />
            <Key color={C_WAS} text="As it was" />
          </div>
          <LineChart
            t={ch.t}
            series={[
              { name: "With the plan", color: C_PLAN, values: ch.plan },
              { name: "As it was", color: C_WAS, values: ch.was },
            ]}
            markers={(r.events ?? []).map((e) => e.t)}
            format={money}
            height={220}
          />
        </div>
        <div>
          <h3 className="text-[14px] font-semibold">Price of {pair(p).split(" / ")[0]}, and the position&apos;s range</h3>
          <div className="mb-2 mt-1 h-[18px]" />
          <LineChart t={ch.t} series={[{ name: "Price", color: "#c9bbff", values: ch.price }]} band={{ lo: ch.t.map(() => r.range![0]), hi: ch.t.map(() => r.range![1]) }} markers={(r.events ?? []).map((e) => e.t)} format={(n) => fmt(n)} height={220} />
        </div>
      </div>
      <div className="mt-8 grid gap-8 lg:grid-cols-2">
        <div>
          <h3 className="text-[14px] font-semibold">What the plan did</h3>
          <ol className="mt-2 flex flex-col gap-1.5 text-[13px] text-[var(--muted)]">
            {(r.events ?? []).slice(0, 12).map((e, i) => (
              <li key={i}>
                <span className="text-[var(--ink)]">{day(e.t)}</span> at {fmt(e.price)}: {e.note.join(", ")}
              </li>
            ))}
            {!r.events?.length && <li>Nothing: it only changed how fees were counted.</li>}
          </ol>
        </div>
        <div>
          <h3 className="text-[14px] font-semibold">Every plan we tried, against the position as it was</h3>
          <ol className="mt-2 grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-[13px]">
            {ranked.map((x) => (
              <li key={x.n} className="contents">
                <span className="text-[var(--muted)]">{x.n}</span>
                <span className={x.g > 0 ? "text-[var(--sage)]" : x.g < 0 ? "text-[var(--rose)]" : "text-[var(--muted)]"}>{signed(x.g)}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
      <p className="mt-8 max-w-[90ch] text-[12.5px] leading-relaxed text-[var(--muted)]">
        How this is worked out: we read its pool on {NETWORKS[p.net]} at {r.rows.toLocaleString()} moments of its life, about every {Math.max(1, Math.round(r.everySec / 60))} minutes, and replay it with each plan through the same
        rules the contract follows, paying gas at that day&apos;s price, our fees and the swaps&apos; costs. Money goes in and out at the same times as yours. A plan that keeps its range earns
        from the pool&apos;s own fee counter for that range, so without a plan the replay earns {money(r.replayFees ?? r.fees)} against {money(r.fees)} really
        earned. A plan that moves the range earns an estimate from the pool&apos;s total fees, which came to {Math.round((r.feeCheck ?? 1) * 100)}% of the real fees here
        {r.movesLeftOut ? ": too far off, so those plans are left out" : ""}. Prices between two moments, and a stop&apos;s exact fill, are estimates.
      </p>
    </div>
  );
}

function Key({ color, text }: { color: string; text: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <svg width="18" height="6" aria-hidden="true">
        <line x1="0" y1="3" x2="18" y2="3" stroke={color} strokeWidth="2" />
      </svg>
      {text}
    </span>
  );
}
