// The keeper's private side (BNB Chain): loan desks, hidden plans and hidden orders. Anyone can run it; it learns nothing
// that is not public, unless an owner named it as their only keeper: then it reads their answers alone, and keeps each no.
//
// Something hidden is found out by asking: "is it reached now?" Zama's key holders sign the answer, and it is brought back in
// the same transaction as what it is for. That takes seconds, sometimes much longer, and can fail. So questions are kept here
// and answered in the background: a round never waits for them, and a desk's public floor needs none.
//
// Each question costs gas and, asked in public, tells everyone "not yet". So it asks again only once a price has moved a
// step closer than before, closer at all after a minute, or for a hidden plan now and then: it may be waiting for a time.
// When it asks depends only on what everyone can see, so that says nothing about a plan either.
import { type Hex, type PublicClient, type TransactionReceipt, toFunctionSelector } from "viem";
import { autopilotAbi, hiddenOrdersAbi, loanDeskAbi, loanDesksAbi, pricesAbi, privateLensAbi, sealedHealthAbi, sealedPlansAbi } from "../../lib/generated/abis";
import { poolState } from "../../lib/mix";
import { CORE, type Pool, ZERO, poolByIndex } from "../../lib/pools";
import { FEES, METERS, PAST, PRICE, TRAIL } from "../../lib/hidden";
import { LOAN_POOL, PARTS, PRIVATE, type RawOrder, roomFor } from "../../lib/private";
import { type Answer, answer, peek } from "../../lib/zama";
import { type Env, reason } from "./env";
import { bid } from "./keeper";
import { type Outcome, Reserve, type Store, fromEnv } from "./reserve";

const PAGE = 50n;
const TICK_STEP = 5n; // ask again at once when the price is 0.05% nearer than the last no
const HEALTH_STEP = 3n * 10n ** 15n; // ... or a loan's health 0.003 lower
const PATIENT = 60_000; // ... or, this long after the last question, when it is nearer at all
const OPEN_EACH = 3; // questions waiting for their answers, for one level
const TRIES = 8; // bringing one answer back: then it is asked anew
const GIVE_UP = 30 * 60_000; // an answer that has not come by then: the price has moved on, a new question is asked
const RETRY = 15_000;
const SETTLE_USD = 1; // money lying in a desk is used once it is worth its gas
const PLAN_ROOM = 10; // ticks: a plan is asked this far behind the market, so that a yes survives a small bounce
const PLAN_CLOCK = Number(process.env.PLAN_CLOCK_MINUTES ?? 30) * 60_000; // ask a plan at least this often: it may wait for a time
const NOTE_STEP = 10; // ticks: a trailing stop's best price is noted when it moved this far
const SIDE_OFF = toFunctionSelector("SideOff()");

type Question = {
  subject: string;
  at: bigint;
  what: string;
  handle: Hex;
  contract: Hex;
  rising: boolean | null; // which way more is nearer; null: a plan, which has its own memory (#peak)
  quiet: boolean; // only we can read the answer, until `show`
  positive: (value: bigint) => boolean;
  show: () => Promise<TransactionReceipt | null>;
  act: (a: Answer) => Promise<TransactionReceipt | null>; // prove a yes, and do what it is for
  prove: (a: Answer) => Promise<TransactionReceipt | null>;
  tries: number;
  since: number;
  next: number;
  busy: boolean;
  got: Answer | null;
};
type Side = { at: bigint; due: boolean; noted: { since: number; best: number; awaySince: number }; next: { since: number; best: number; awaySince: number } };
type Plan = { id: bigint; plan: bigint; owner: Hex; keeper: Hex; lower: Side; upper: Side };
type Ways = Pick<Question, "positive" | "show" | "act" | "prove">;
export type PrivateRound = { desks: number; orders: number; plans: number; asked: number; answered: number; protected: number; filled: number; settled: number; ran: number; waitingAnswers: number; waits: string[] };
type Answerer = (handle: Hex) => Promise<Answer>;
type Peeker = (contract: Hex, handle: Hex) => Promise<bigint>;
const meter = (v: bigint, i: number) => Number((v >> BigInt(32 * i)) & 0xffffffffn);

/** Everything it remembers between rounds. A restart only loses open questions: they are asked again as the price moves. */
export class PrivateKeeper {
  #questions = new Map<Hex, Question>();
  #answer: Answerer;
  #peek: Peeker;
  #askedLast = new Map<string, number>(); // when, by level
  #quietNo = new Map<string, bigint>(); // the furthest no that only we know, by level
  #peak = new Map<string, { at: number[]; since: number }>(); // the nearest meters a plan was asked about lately
  #noRate = new Set<string>(); // plans whose yes was lost to the fees' yearly rate: ask once without it
  #room = new Map<string, number>(); // more room than the formula says, for orders that turned out to need it
  #reserve: { it: Reserve; desk: string } | null = null;
  #now!: PrivateRound; // the round that is on: an answer often comes back in a later one than its question

  constructor(
    private e: Env,
    private log: (l: string) => void,
    opts: { answer?: Answerer; peek?: Peeker; reserveStore?: Store; env?: Record<string, string | undefined> } = {},
  ) {
    this.#answer = opts.answer ?? ((h) => answer(e.client, e.wallet!, h));
    this.#peek = opts.peek ?? ((c, h) => peek(e.client, e.wallet!, c, h));
    const c = opts.reserveStore ? fromEnv(opts.env ?? process.env) : null;
    if (c) this.#reserve = { it: new Reserve(c, opts.reserveStore!), desk: c.desk.toLowerCase() };
  }

  /** Whether we may ask about this owner's levels, and whether the answer is ours alone. */
  #may(owner: Hex, keeper: Hex): { ask: boolean; quiet: boolean } {
    if (keeper === ZERO) return { ask: true, quiet: false };
    const me = this.e.account?.address.toLowerCase();
    return { ask: me === keeper.toLowerCase() || me === owner.toLowerCase(), quiet: true };
  }

  /** The desks: the main keeper leaves their rules to this one. */
  async owners(): Promise<Set<string>> {
    const out = new Set<string>();
    const n = await this.e.client.readContract({ address: PRIVATE!.desks, abi: loanDesksAbi, functionName: "count" });
    for (let i = 0n; i < n; i += 500n) for (const d of await this.e.client.readContract({ address: PRIVATE!.desks, abi: loanDesksAbi, functionName: "desks", args: [i, 500n] })) out.add(d.toLowerCase());
    return out;
  }

  /** `wait`: how long to wait for answers before the round ends (a keeper that runs once, not all day). */
  async round(dry = false, wait = 0): Promise<PrivateRound> {
    const r: PrivateRound = { desks: 0, orders: 0, plans: 0, asked: 0, answered: 0, protected: 0, filled: 0, settled: 0, ran: 0, waitingAnswers: 0, waits: [] };
    this.#now = r;
    const part = async (name: string, go: () => Promise<void>) => {
      try {
        await go();
      } catch (err) {
        r.waits.push(`${name}: could not be read (${reason(err)})`); // one part failing does not stop the others
      }
    };
    await this.#bringBack(r, dry);
    // loans first: they are the ones that can be liquidated
    await part("desks", () => this.#desks(r, dry));
    await part("orders", () => this.#orders(r, dry));
    await part("plans", () => this.#plans(r, dry));
    if (!dry) {
      this.#fetch();
      for (const until = Date.now() + wait; Date.now() < until && this.#questions.size; ) {
        await new Promise((ok) => setTimeout(ok, 2_000));
        this.#fetch();
        if ([...this.#questions.values()].some((q) => q.got && Date.now() >= q.next)) {
          await this.#bringBack(r, dry);
          await part("desks", () => this.#desks(r, dry));
          await part("orders", () => this.#orders(r, dry));
          await part("plans", () => this.#plans(r, dry));
        }
      }
    }
    r.waitingAnswers = this.#questions.size;
    return r;
  }

  // ---------------------------------------------------------------- loans

  async #desks(r: PrivateRound, dry: boolean) {
    const { client } = this.e;
    const n = await client.readContract({ address: PRIVATE!.desks, abi: loanDesksAbi, functionName: "count" });
    r.desks = Number(n);
    for (let from = 0n; from < n; from += PAGE) {
      for (const d of await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "desks", args: [PRIVATE!.desks, PRIVATE!.health, from, PAGE] })) {
        const name = `desk ${d.desk.slice(0, 8)}`;
        const send = (what: string, functionName: string, args: readonly unknown[]) => (dry ? this.#say(`${name}: ${what} (nothing sent)`) : this.#send(r, `${name}: ${what}`, d.desk, loanDeskAbi, functionName, args));

        let acted = false;
        for (const upper of [true, false]) {
          if (acted || (upper ? d.whyUpper : d.whyLower) !== "0x00000000" || d.id === 0n) continue;
          if (await send("protect", "protect", [upper, this.e.account?.address ?? ZERO])) ((acted = true), r.protected++);
        }
        if (acted) continue;
        const idle = await this.#usd(d.idleStable, d.debt > 0n ? d.idleBorrowed : 0n);
        if (d.debt > 0n && idle !== null && idle >= SETTLE_USD && (await send("use the money for the loan", "settle", []))) {
          r.settled++;
          continue; // everything read about it is old now: the next round looks again
        }

        const h = Number(d.health) / 1e18;
        const { ask, quiet } = this.#may(d.owner, d.keeper);
        const level = `${d.desk.toLowerCase()}, level ${d.round}`; // what is known of an older one says nothing about this
        if (ask && d.sealedLevel && d.priced && d.id !== 0n && h < 18 && d.health > d.floor && (d.yesAt === 0n || d.health > d.yesAt) && this.#worth(level, d.health, d.noAt, false, HEALTH_STEP)) {
          const upper = d.whyUpper !== SIDE_OFF; // the side that watches the loan
          await this.#ask(r, dry, level, `${name}: is it at its hidden level?`, PRIVATE!.health, sealedHealthAbi, [d.desk], false, quiet, (at) => ({
            positive: (v) => v === 1n,
            show: () => this.#send(this.#now, `${name}: make the yes public`, PRIVATE!.health, sealedHealthAbi, "show", [d.desk, at]),
            act: async (a) => {
              const done = await this.#send(this.#now, `${name}: protect`, PRIVATE!.health, sealedHealthAbi, "proveAndProtect", [d.desk, at, a.proof, upper, this.e.account!.address]);
              if (done) this.#now.protected++;
              return done;
            },
            prove: (a) => this.#send(this.#now, `${name}: bring the answer back`, PRIVATE!.health, sealedHealthAbi, "prove", [d.desk, at, a.value === 1n, a.proof]),
          }));
        }
        if (this.#reserve?.desk === d.desk.toLowerCase() && d.priced && idle !== null && !dry) this.#told(name, await this.#reserve.it.step({ health: h, debtUsd: Number(d.debtUsd) / 1e8, threshold: 0.8, idleUsd: idle }));
      }
    }
  }
  #last = "";
  /** What the private reserve did: said once, and never how much there is. */
  #told(name: string, o: Outcome) {
    const line = `${name}: private reserve ${o.did}: ${o.why}`;
    if (o.did !== "nothing" && line !== this.#last) this.log(line);
    this.#last = line;
  }
  /** null: there is no fresh price. */
  async #usd(stable: bigint, bnb: bigint): Promise<number | null> {
    if (!stable && !bnb) return 0;
    const one = async (t: Hex, a: bigint) => (a ? await this.e.client.readContract({ address: CORE.prices, abi: pricesAbi, functionName: "usd", args: [t, a] }) : ([true, 0n] as const));
    const [a, b] = [await one(LOAN_POOL!.token1.address, stable), await one(ZERO, bnb)];
    return a[0] && b[0] ? (Number(a[1]) + Number(b[1])) / 1e8 : null;
  }

  // ---------------------------------------------------------------- orders and exits

  async #orders(r: PrivateRound, dry: boolean) {
    const { client } = this.e;
    const n = await client.readContract({ address: PRIVATE!.orders, abi: hiddenOrdersAbi, functionName: "count" });
    r.orders = 0;
    for (let from = 1n; from <= n; from += PAGE) {
      for (const o of await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "orders", args: [PRIVATE!.orders, from, PAGE] })) {
        if (o.status !== 0) continue;
        r.orders++;
        await this.#order(r, dry, o as RawOrder & { keeper: Hex }).catch((err) => r.waits.push(`order #${o.id}: ${reason(err)}`)); // one order never stops the next
      }
    }
  }

  async #order(r: PrivateRound, dry: boolean, o: RawOrder & { keeper: Hex }) {
    const pool = poolByIndex(o.pool);
    if (!pool || o.market === 0 || (o.expiry && o.expiry * 1000 < Date.now())) return;
    // both sides, always: whether an order has a stop, a take-profit or both is hidden, and asking about one would guess
    for (const rise of [true, false]) if (await this.#orderSide(r, dry, o, pool, rise)) return; // it traded: all we read of it is old
  }

  /** One side of a hidden order. True when it traded. */
  async #orderSide(r: PrivateRound, dry: boolean, o: RawOrder & { keeper: Hex }, pool: Pool, rise: boolean): Promise<boolean> {
    const [known, due] = rise ? [o.rise, o.dueRise] : [o.fall, o.dueFall];
    const [name, limit, most] = [`order #${o.id}, ${rise ? "rise" : "fall"}`, rise === o.zeroForOne, o.slippage * 10];
    const subject = `${name}, after ${o.fills}`; // what is known of an answer is about what was left then
    const part = (parts: number) => (o.amount * BigInt(parts)) / BigInt(PARTS);
    const orders = (what: string, functionName: string, args: readonly unknown[]) => this.#send(this.#now, `${name}: ${what}`, PRIVATE!.orders, hiddenOrdersAbi, functionName, args);
    const me = this.e.account?.address ?? ZERO;
    if (due && dry) return !!this.#say(`${name}: fill (nothing sent)`);
    if (due && (await orders("fill", "fill", [o.id, rise, me]))) {
      this.#room.delete(subject);
      r.filled++;
      return true;
    }
    const tooTight = due > 0 && r.waits.at(-1)?.includes("SlippageLimit"); // and not a node that did not answer, say
    // not reached, or not far enough for all of it: ask, with the room it needs. How much is due is only known once it is:
    // until then, room for a quarter of what is left
    let room = 0;
    if (limit) {
      const wants = roomFor({ ...o, rise, sell: part(due || Math.ceil((PARTS - o.filled) / 4)) }, pool, await poolState(this.e.client, pool)) + (this.#room.get(subject) ?? 0);
      if (wants > most) r.waits.push(`${name}: large for what this pool holds, within its owner's slippage`);
      room = Math.min(wants, most); // the formula knows only the liquidity at today's price: the contract decides
    }
    const at = rise ? o.market - room : o.market + room;
    if (due && (rise ? at >= known.dueAt : at <= known.dueAt)) {
      if (tooTight && limit && room < most) this.#room.set(subject, (this.#room.get(subject) ?? 0) + Math.max(5, Math.ceil(room / 2)));
      return false;
    }
    const { ask, quiet } = this.#may(o.owner, o.keeper);
    if (!ask || !(due || this.#worth(subject, BigInt(at), BigInt(known.noneAt), rise, TICK_STEP))) return false;
    if (due && [...this.#questions.values()].some((q) => q.subject === subject)) return false; // the easier question is open already
    await this.#ask(r, dry, subject, `${name}: is the market there?`, PRIVATE!.orders, hiddenOrdersAbi, [o.id, rise, room], rise, quiet, (asked) => ({
      positive: (v) => v > 0n,
      show: () => orders("make the answer public", "show", [o.id, rise, Number(asked)]),
      act: async (x) => {
        const done = await orders("fill", "proveAndFill", [o.id, rise, Number(asked), Number(x.value), x.proof, me]);
        if (done) (this.#room.delete(subject), this.#now.filled++);
        return done;
      },
      prove: (x) => orders("bring the answer back", "prove", [o.id, rise, Number(asked), Number(x.value), x.proof]),
    }));
    return false;
  }

  async #plans(r: PrivateRound, dry: boolean) {
    const { client } = this.e;
    const n = await client.readContract({ address: CORE.autopilot, abi: autopilotAbi, functionName: "count" });
    r.plans = 0;
    for (let from = 0n; from < n; from += PAGE) {
      for (const p of await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "plans", args: [PRIVATE!.plans, from, PAGE] })) {
        if (p.owner === ZERO) continue;
        r.plans++;
        if (!p.priced || !p.plan) continue;
        for (const upper of [false, true]) if (await this.#planSide(r, dry, p, upper).catch((err) => void r.waits.push(`position #${p.id}: ${reason(err)}`))) break; // it ran: all we read of it is old
      }
    }
  }

  /** One side of a hidden plan. True when it ran. */
  async #planSide(r: PrivateRound, dry: boolean, p: Plan, upper: boolean): Promise<boolean> {
    const s = upper ? p.upper : p.lower;
    const name = `position #${p.id}, ${upper ? "upper" : "lower"} side`;
    const plans = <T extends string>(what: string, functionName: T, args: readonly unknown[]) => this.#send(this.#now, `${name}: ${what}`, PRIVATE!.plans, sealedPlansAbi, functionName, args);
    const me = this.e.account?.address ?? ZERO;
    const subject = `${name}, plan ${p.plan}`;
    const ran = (x: unknown) => {
      if (x) (this.#now.ran++, this.#peak.delete(subject));
      return !!x;
    };
    if (s.due) return dry ? (this.#say(`${name}: run (nothing sent)`), false) : ran(await plans("run", "run", [p.id, upper, me]));
    // a best price, or the moment it left its range: plans that wait for those need someone to write them down
    const [had, has] = [s.noted, s.next];
    if (!dry && (had.since !== has.since || !had.awaySince !== !has.awaySince || Math.abs(had.best - has.best) >= NOTE_STEP)) await plans("note the price", "note", [p.id, upper]);

    const { ask, quiet } = this.#may(p.owner, p.keeper);
    const peak = ask && this.#worthPlan(subject, s.at);
    if (!peak) return false;
    const rate = !this.#noRate.has(subject);
    const asked = await this.#ask(r, dry, subject, `${name}: are its hidden conditions met?`, PRIVATE!.plans, sealedPlansAbi, [p.id, upper, PLAN_ROOM, rate], null, quiet, (at) => ({
      positive: (v) => v === 1n,
      show: () => plans("make the yes public", "show", [p.id, upper, at]),
      act: async (a) => {
        const x = await plans("run", "proveAndRun", [p.id, upper, at, a.proof, me]);
        if (!ran(x) && rate && this.#now.waits.at(-1)?.includes("ConditionNotMet")) (this.#noRate.add(subject), this.#peak.delete(subject));
        return x;
      },
      prove: (a) => plans("bring the answer back", "prove", [p.id, upper, at, a.value === 1n, a.proof]),
    }));
    if (asked) (this.#peak.set(subject, peak), this.#noRate.delete(subject));
    return false;
  }

  /** The nearest meters asked about once this question is, or null: nothing came nearer, and it was asked not long ago. */
  #worthPlan(name: string, v: bigint): { at: number[]; since: number } | null {
    const now = Array.from({ length: METERS }, (_, i) => meter(v, i));
    const open = [...this.#questions.values()].filter((q) => q.subject === name).length;
    let peak = this.#peak.get(name);
    if (peak && Date.now() - peak.since > PLAN_CLOCK) peak = undefined;
    const rested = Date.now() - (this.#askedLast.get(name) ?? 0) > PATIENT;
    const step = rested ? 1 : Number(TICK_STEP);
    const nearer = !peak || [PRICE, PAST, TRAIL].some((m) => now[m] >= peak.at[m] + step) || now[FEES] > peak.at[FEES] * 1.05 + 10;
    if (!nearer || open >= OPEN_EACH) return null;
    return peak ? { ...peak, at: peak.at.map((x, i) => Math.max(x, now[i])) } : { at: now, since: Date.now() };
  }

  // ---------------------------------------------------------------- questions

  /** Whether asking about `at` now says enough more than the last no, and than the questions still open. */
  #worth(subject: string, at: bigint, no: bigint, rising: boolean, step: bigint): boolean {
    const ours = this.#quietNo.get(subject); // what only we were told counts as well
    if (ours !== undefined && (no === 0n || (rising ? ours > no : ours < no))) no = ours;
    const open = [...this.#questions.values()].filter((q) => q.subject === subject);
    if (open.length >= OPEN_EACH) return false;
    const nearer = (than: bigint, by: bigint) => (rising ? at >= than + by : at + by <= than);
    // an answer can take long: a price well past the one it is about is asked meanwhile
    if (open.some((q) => !nearer(q.at, step * 5n))) return false;
    const rested = Date.now() - (this.#askedLast.get(subject) ?? 0) > PATIENT;
    return no === 0n || nearer(no, rested ? 1n : step);
  }

  async #ask(r: PrivateRound, dry: boolean, subject: string, what: string, address: Hex, abi: unknown, args: readonly unknown[], rising: boolean | null, quiet: boolean, ways: (at: bigint) => Ways): Promise<boolean> {
    if (dry) return !!this.#say(`${what} (not asked)`);
    const receipt = await this.#send(r, what, address, abi, "ask", args);
    if (!receipt) return false;
    const log = receipt.logs.filter((l) => l.address.toLowerCase() === address.toLowerCase()).at(-1);
    if (!log) return false;
    const words = log.data.slice(2).match(/.{64}/g) ?? []; // (at, bytes32 handle), whatever is indexed before
    if (words.length < 2) return false;
    const [at, handle] = [BigInt(`0x${words[words.length - 2]}`), `0x${words[words.length - 1]}` as Hex];
    this.#askedLast.set(subject, Date.now());
    this.#questions.set(handle, { subject, at, what, handle, contract: address, rising, quiet, ...ways(at), tries: 0, since: Date.now(), next: 0, busy: false, got: null });
    r.asked++;
    return true;
  }

  /** Get the answers that are not there yet, without waiting for them. */
  #fetch() {
    for (const q of this.#questions.values()) {
      if (q.busy || q.got || Date.now() < q.next) continue;
      q.busy = true;
      void (q.quiet ? this.#peek(q.contract, q.handle).then((value): Answer => ({ value, proof: "0x" })) : this.#answer(q.handle))
        .then((a) => (q.got = a))
        .catch(() => (q.next = Date.now() + RETRY)) // often only "not ready yet"
        .finally(() => (q.busy = false));
    }
  }

  /** Do not wait before asking for a missing answer again (the end-to-end test). */
  async retryNow() {
    for (const q of this.#questions.values()) q.next = 0;
    this.#fetch();
  }

  async #bringBack(r: PrivateRound, dry: boolean) {
    for (const q of [...this.#questions.values()]) {
      if (q.got && !dry && Date.now() >= q.next) {
        const yes = q.positive(q.got.value);
        if (q.quiet && !yes) {
          // it stays with us: nobody else learns even that there was a no
          const no = this.#quietNo.get(q.subject);
          if (q.rising !== null && (no === undefined || (q.rising ? q.at > no : q.at < no))) this.#quietNo.set(q.subject, q.at); // they come in any order
          this.#questions.delete(q.handle);
          r.answered++;
        } else if (q.quiet) {
          // only a public answer can be proven: from here on it is as if it had been asked in public
          if (await q.show()) (Object.assign(q, { quiet: false, got: null, next: 0, tries: 0 }));
          else if (++q.tries >= TRIES) this.#questions.delete(q.handle);
          else q.next = Date.now() + RETRY;
        } else if ((yes && (await q.act(q.got))) || (await q.prove(q.got))) {
          this.log(`${q.what} ${yes ? "yes" : "no"}`);
          this.#questions.delete(q.handle);
          r.answered++;
        } else if (++q.tries >= TRIES) this.#questions.delete(q.handle); // filled, closed or changed meanwhile, most likely
        else q.next = Date.now() + RETRY;
      } else if (!dry && Date.now() - q.since > GIVE_UP) {
        r.waits.push(`${q.what} no answer came`);
        this.#questions.delete(q.handle);
      }
    }
  }

  // ---------------------------------------------------------------- sending

  #say(l: string): null {
    this.log(l);
    return null;
  }

  /** Simulated on the latest block first (someone else may have been first); null = not now, and why is in `waits`. */
  async #send(r: PrivateRound, what: string, address: Hex, abi: unknown, functionName: string, args: readonly unknown[]): Promise<TransactionReceipt | null> {
    const { client, wallet, account } = this.e;
    if (!wallet || !account) return null;
    const call = { address, abi, functionName, args, account } as never;
    try {
      const fees = await bid(this.e);
      const gas = await (client as PublicClient).estimateContractGas({ ...(call as object), maxFeePerGas: fees.max, maxPriorityFeePerGas: fees.tip } as never);
      const hash = await wallet.writeContract({ ...(call as object), gas: (gas * 13n) / 10n, chain: wallet.chain, maxFeePerGas: fees.max, maxPriorityFeePerGas: fees.tip } as never);
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") {
        r.waits.push(`${what}: someone else was first, or the price moved (${hash})`);
        return null;
      }
      this.log(`${what}: done ${hash}`);
      return receipt;
    } catch (err) {
      r.waits.push(`${what}: waits (${reason(err)})`);
      return null;
    }
  }
}
