"use client";

// A wallet's Uniswap positions on Ethereum, Base and Arbitrum: what each really made, and the plan that would have done
// best with the same money over the same time. Read-only: nothing to sign, no wallet needed.
import { ArrowRight, Check, ChevronDown, Loader2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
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
/** "again": it could not be read and is asked for again in a moment, without holding a place in the queue. */
type Compared = { state: "waiting" | "loading" | "again" | "done" | "error"; result?: Result; error?: string; tries?: number };
const AT_ONCE = 4;
const FIRST = 5; // cards shown before "Show all"
/** The free archive nodes of each network take this many positions at once. */
const PER_NETWORK: Record<Network, number> = { ethereum: 3, base: 2, arbitrum: 1 };

/** The service itself stops after a minute; a little more, and a lost request ends too instead of loading for ever. */
const PATIENCE = 75_000;

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(PATIENCE) }).catch(() => {
    throw new Error("It could not be read just now.");
  });
  let body: (T & { error?: string }) | null = null;
  try {
    body = await res.json();
  } catch {
    // not JSON: the service itself is down
  }
  if (!res.ok || !body) throw new Error(body?.error ?? "This check is not available right now. Try again in a moment.");
  return body;
}

/** The positions on every network, as they arrive, and each one compared, a few at a time. For one wallet: another one is a
 * new component (see its page). */
function useWallet(address: string, pin: PositionRef | null) {
  const nets = Object.keys(NETWORKS) as Network[];
  const [lists, setLists] = useState<Listed[]>(nets.map((net) => ({ net, state: "loading", positions: [] })));
  const [done, setDone] = useState<Record<string, Compared>>({});

  /** Read one network's list, or read it again. */
  const list = useCallback(
    (net: Network) => {
      const set = (x: Listed) => setLists((l) => l.map((o) => (o.net === net ? x : o)));
      set({ net, state: "loading", positions: [] });
      getJson<{ positions: Omit<WalletPosition, "net">[]; more: boolean }>(`/api/wallet?net=${net}&address=${address}${pin?.net === net ? `&pin=${pin.v}:${pin.id}` : ""}`)
        .then((r) => set({ net, state: "done", positions: r.positions.map((p) => ({ ...p, net })), more: r.more }))
        .catch((e: Error) => set({ net, state: "error", error: e.message, positions: [] }));
    },
    [address, pin?.net, pin?.v, pin?.id],
  );
  useEffect(() => nets.forEach(list), [list]); // eslint-disable-line react-hooks/exhaustive-deps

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
          setDone((d) => ({ ...d, [key(p)]: tries < 3 ? { state: "again", tries } : { state: "error", error: e.message } }));
          if (tries < 3) setTimeout(() => setDone((d) => ({ ...d, [key(p)]: { state: "waiting", tries } })), 4000 * tries);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions, done]);

  /** Put positions that failed back in the queue. */
  const retry = (ps: WalletPosition[]) => setDone((d) => ({ ...d, ...Object.fromEntries(ps.map((p) => [key(p), { state: "waiting", tries: 0 } as Compared])) }));

  return { lists, positions, compared: (p: WalletPosition) => done[key(p)] ?? ({ state: "waiting" } as Compared), key, list, retry };
}

export default function WalletReport({ address, pin = null }: { address: string; pin?: PositionRef | null }) {
  const { lists, positions, compared, key, list, retry } = useWallet(address, pin);
  const usable = positions.filter((p) => !p.why);
  const skipped = positions.filter((p) => p.why);
  const results = usable.map((p) => ({ p, c: compared(p) }));
  const finished = results.filter((x) => x.c.state === "done" && x.c.result && !x.c.result.why && !x.c.result.rough);
  const failed = results.filter((x) => x.c.state === "error").map((x) => x.p);
  const better = finished.filter((x) => x.c.result!.best != null && matters(x.c.result!.gains![x.c.result!.best!]!, x.c.result!.paidIn));
  const extra = better.reduce((s, x) => s + x.c.result!.gains![x.c.result!.best!]!, 0);
  const stops = finished.map((x) => ({ gain: stopGain(x.p, x.c.result!), paidIn: x.c.result!.paidIn })).filter((x): x is { gain: number; paidIn: number } => x.gain != null);
  const sum = (k: "gain" | "paidIn") => stops.reduce((s, x) => s + x[k], 0);
  // still working while a network's list or a position's replay is out: until then no total is a result
  const reading = lists.filter((l) => l.state === "loading").map((l) => NETWORKS[l.net]);
  const unread = lists.filter((l) => l.state === "error");
  const pending = results.filter((x) => x.c.state !== "done" && x.c.state !== "error").length;
  const working = reading.length > 0 || pending > 0;
  const checked = usable.length - pending;
  const missing = [...unread.map((l) => NETWORKS[l.net]), ...(failed.length ? [`${failed.length} position${failed.length > 1 ? "s" : ""}`] : [])];
  // the ones a plan beat by most first, then the others in time order
  const order = (x: (typeof results)[number]) => {
    const r = x.c.result;
    return r && r.best != null && !r.why && !r.rough ? -(r.gains![r.best] ?? 0) : 0;
  };
  // sorted once all are done, so cards do not jump while being read
  const sorted = working ? results : [...results].sort((a, b) => order(a) - order(b));
  const started = sorted.filter((x) => x.c.state !== "waiting" || x.c.tries !== undefined); // the rest are counted above
  const [all, setAll] = useState(false);
  const plans = useMemo(() => (usable[0] ? plansFor(usable[0]).tried.length : 0), [usable]);

  return (
    <div className="mx-auto w-full max-w-[1240px] px-4 pb-20 pt-6 md:px-6">
      <div className="max-w-[760px]">
        <WalletCheck current={address} />
      </div>
      <h1 className="page-h sm mt-6 break-all">{address.slice(0, 6) + "…" + address.slice(-4)}</h1>

      {(working || positions.length > 0) && (
        <section className="card mt-6 grid gap-6 p-5 md:grid-cols-[1.4fr_1fr_1fr] md:p-6" aria-busy={working}>
          <div>
            <div className="flex items-center gap-2 text-[13px] text-[var(--muted)]" role="status">
              {working ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden /> : missing.length ? <TriangleAlert className="h-4 w-4 shrink-0 text-[var(--amber)]" aria-hidden /> : <Check className="h-4 w-4 shrink-0 text-[var(--sage)]" aria-hidden />}
              {working ? (reading.length ? `Looking for positions on ${reading.join(", ")}…` : "Replaying each position with every plan…") : missing.length ? `Finished, without ${missing.join(" and ")}` : "Finished"}
            </div>
            {working ? (
              <>
                <div className="mt-1 text-[34px] font-semibold leading-tight tracking-tight tabular-nums">{usable.length ? `${checked} of ${usable.length} checked` : "Checking…"}</div>
                <Bar done={reading.length ? null : checked / usable.length} />
                <p className="mt-3 text-[13px] leading-relaxed text-[var(--muted)]">
                  {better.length ? `So far ${signed(extra)} with the best plan for each. The result comes when all are checked.` : "The result comes when all are checked."}
                </p>
              </>
            ) : (
              <>
                <div className="mt-1 text-[34px] font-semibold leading-tight tracking-tight">
                  {better.length ? <span className="text-[var(--sage)]">{signed(extra)}</span> : finished.length ? "No plan clearly did better" : "Nothing to compare"}
                </div>
                <p className="mt-2 max-w-[52ch] text-[13px] leading-relaxed text-[var(--muted)]">
                  {finished.length
                    ? better.length
                      ? `With the best plan for each, picked after the fact: ${better.length} of ${finished.length} would have made more with one of ${plans} plans. The past, not a promise.`
                      : `We tried ${plans} plans on ${finished.length > 1 ? `each of the ${finished.length} positions compared` : "the position compared"}.`
                    : "None of these positions could be compared reliably. The reasons are below."}
                </p>
                {stops.length > 0 && (
                  <p className="mt-2 max-w-[52ch] text-[13px] leading-relaxed text-[var(--muted)]">
                    With a plain stop loss on {stops.length === finished.length ? (stops.length > 1 ? "all of them" : "it") : `${stops.length} of them`}: <span className="text-[var(--ink)]">{about(sum("gain"), sum("paidIn"))}</span>.
                  </p>
                )}
                {failed.length > 0 && (
                  <button className="btn btn-light mt-3 !rounded-full" onClick={() => retry(failed)}>
                    Try {failed.length > 1 ? `the ${failed.length} positions` : "it"} again
                  </button>
                )}
              </>
            )}
          </div>
          <Stat label="Positions found" value={reading.length && !positions.length ? "…" : String(positions.length)} note={reading.length ? "so far" : undefined} />
          <Stat
            label="Compared"
            value={String(finished.length)}
            note={working ? (pending ? "Usually 5 to 30 seconds each" : undefined) : positions.length > finished.length ? `${positions.length - finished.length} not compared: see why below` : undefined}
          />
        </section>
      )}

      {unread.map((l) => (
        <p key={l.net} role="alert" className="mt-4 flex flex-wrap items-center gap-2 text-[13px] text-[var(--amber)]">
          <TriangleAlert className="h-4 w-4" aria-hidden />
          {NETWORKS[l.net]}: {l.error}
          <button className="btn btn-light !rounded-full !py-1.5" onClick={() => list(l.net)}>
            Try again
          </button>
        </p>
      ))}
      {lists.some((l) => l.more) && <p className="mt-4 text-[13px] text-[var(--muted)]">This wallet has many positions: the newest 40 on each network are shown.</p>}

      {!working && positions.length === 0 && !unread.length && (
        <div className="card mt-6 p-8 text-center">
          <p className="text-[15px]">No Uniswap v3 or v4 positions here on Ethereum, Base or Arbitrum.</p>
        </div>
      )}

      <div className="mt-6 flex flex-col gap-4">
        {started.slice(0, all ? undefined : FIRST).map(({ p, c }) => (
          <PositionCard key={key(p)} p={p} c={c} retry={() => retry([p])} />
        ))}
        {!all && started.length > FIRST && (
          <button className="btn btn-light self-center !rounded-full" onClick={() => setAll(true)}>
            Show all {started.length}
          </button>
        )}
      </div>

      {skipped.length > 0 && (
        <details className="mt-6 text-[13px] text-[var(--muted)]" open={!working && !usable.length}>
          <summary className="cursor-pointer">
            {skipped.length} position{skipped.length > 1 ? "s" : ""} not compared
          </summary>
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

      <p className="mt-8 text-[12px] text-[var(--muted2)]">
        <a href={CONTACT_X} target="_blank" rel="noreferrer" className="text-[var(--muted)] underline underline-offset-4">
          Questions? Find us on X
        </a>
        . Not affiliated with Uniswap Labs.
      </p>
    </div>
  );
}

/** How far the check is; no share yet (null) while positions are still being looked for. */
function Bar({ done }: { done: number | null }) {
  return (
    <div role="progressbar" aria-label="Positions checked" aria-valuemin={0} aria-valuemax={100} aria-valuenow={done === null ? undefined : Math.round(done * 100)} className="mt-3 h-1.5 max-w-[420px] overflow-hidden rounded-full bg-white/[0.08]">
      <div className={`h-full origin-left rounded-full bg-[var(--glow)] transition-transform duration-300 ${done === null ? "animate-pulse opacity-60" : ""}`} style={{ transform: `scaleX(${done === null ? 0.15 : Math.max(0.04, done)})` }} />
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
            <dl className="mt-4 grid grid-cols-2 gap-3 text-[13px]">
              <Fact label={r.open ? "Made so far" : "It made"} value={signed(r.real)} tone={r.real >= 0 ? "good" : "bad"} />
              <Fact label="Holding instead" value={signed(r.hold)} />
              <Fact label="Put in" value={money(r.paidIn)} />
              <Fact label="In range" value={`${Math.round(r.inRange * 100)}% of the time`} />
            </dl>
          )}
        </div>

        <div className="rounded-[14px] bg-white/[0.03] p-4 md:p-5">
          {c.state !== "done" && c.state !== "error" && (
            <div className="flex items-center gap-2 text-[13.5px] text-[var(--muted)]">
              <Loader2 className={`h-4 w-4 ${c.state === "loading" ? "animate-spin" : "opacity-40"}`} />
              {c.state === "loading" ? "Replaying its pool's history with each plan…" : c.state === "again" ? "No answer yet. Asking again in a few seconds…" : "Waiting its turn…"}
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
              Not compared: our replay gave {money(r.replayFees ?? 0)} of fees against {money(r.fees)} really earned, too far off to trust.
            </p>
          )}
          {shown && wins && (
            <>
              <div className="text-[13px] text-[var(--muted)]">Best of {made.tried.length} plans, picked after the fact</div>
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
                None of {made.tried.length} plans beat it by more than our replay can be off by.
              </p>
            </>
          )}
          {stop != null && (
            <p className="mt-4 border-t border-white/[0.06] pt-3 text-[13px] text-[var(--muted)]">
              With a plain stop loss: <span className="text-[var(--ink)]">{about(stop, r!.paidIn, Math.abs((r!.replayFees ?? r!.fees) - r!.fees))}</span>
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
      <details className="mt-8 max-w-[90ch] text-[12.5px] leading-relaxed text-[var(--muted)]">
        <summary className="cursor-pointer">How this is worked out</summary>
        We read its pool on {NETWORKS[p.net]} at {r.rows.toLocaleString()} moments of its life, about every {Math.max(1, Math.round(r.everySec / 60))} minutes, and replay it with each plan through the same
        rules the contract follows, paying gas at that day&apos;s price, our fees and the swaps&apos; costs. Money goes in and out at the same times as yours. A plan that keeps its range earns
        from the pool&apos;s own fee counter for that range, so without a plan the replay earns {money(r.replayFees ?? r.fees)} against {money(r.fees)} really
        earned. A plan that moves the range earns an estimate from the pool&apos;s total fees, which came to {Math.round((r.feeCheck ?? 1) * 100)}% of the real fees here
        {r.movesLeftOut ? ": too far off, so those plans are left out" : ""}. Prices between two moments, and a stop&apos;s exact fill, are estimates.
      </details>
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
