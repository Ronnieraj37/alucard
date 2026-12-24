// The keeper's private side (BNB Chain): loan desks, hidden exits and hidden orders. Anyone can run it; it learns nothing
// that is not public.
//
// A hidden level is found out by asking: "is it reached at today's price?" The contract publishes only the yes or no, Zama's
// key holders sign it, and the signed answer is brought back. That takes seconds, sometimes much longer, and can fail. So
// questions are kept here and answered in the background: a round never waits for them, and a desk's public floor needs none.
//
// Each question costs a little gas and tells everyone "not yet at this price". So it asks again only once the price has
// moved a step closer than the last "no", or closer at all after a minute.
import { type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { autopilotAbi, hiddenOrdersAbi, loanDeskAbi, loanDesksAbi, pricesAbi, privateLensAbi, sealedHealthAbi, sealedPlansAbi } from "../../lib/generated/abis";
import { poolState } from "../../lib/mix";
import { CORE, ZERO, poolByIndex } from "../../lib/pools";
import { LOAN_POOL, PRIVATE, type RawOrder, roomFor } from "../../lib/private";
import { type Answer, answer } from "../../lib/zama";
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

type Question = { subject: string; at: bigint; what: string; handle: Hex; tries: number; prove: (a: Answer) => Promise<TransactionReceipt | null>; since: number; next: number; busy: boolean; got: Answer | null };
export type PrivateRound = { desks: number; orders: number; plans: number; asked: number; answered: number; protected: number; filled: number; settled: number; waitingAnswers: number; waits: string[] };
type Answerer = (handle: Hex) => Promise<Answer>;

/** Everything it remembers between rounds. A restart only loses open questions: they are asked again as the price moves. */
export class PrivateKeeper {
  #questions = new Map<Hex, Question>();
  #answer: Answerer;
  #askedLast = new Map<string, number>(); // when, by level
  #room = new Map<bigint, number>(); // more room than the formula says, for orders that turned out to need it
  #reserve: { it: Reserve; desk: string } | null = null;

  constructor(
    private e: Env,
    private log: (l: string) => void,
    opts: { answer?: Answerer; reserveStore?: Store; env?: Record<string, string | undefined> } = {},
  ) {
    this.#answer = opts.answer ?? ((h) => answer(e.client, e.wallet!, h));
    const c = opts.reserveStore ? fromEnv(opts.env ?? process.env) : null;
    if (c) this.#reserve = { it: new Reserve(c, opts.reserveStore!), desk: c.desk.toLowerCase() };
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
    const r: PrivateRound = { desks: 0, orders: 0, plans: 0, asked: 0, answered: 0, protected: 0, filled: 0, settled: 0, waitingAnswers: 0, waits: [] };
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
        if ([...this.#questions.values()].some((q) => q.got)) {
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
        if (d.sealedLevel && d.priced && d.id !== 0n && h < 18 && d.health > d.floor && (d.yesAt === 0n || d.health > d.yesAt) && this.#worth(name, d.health, d.noAt, false, HEALTH_STEP)) {
          await this.#ask(r, dry, name, `${name}: is it at its hidden level?`, PRIVATE!.health, sealedHealthAbi, [d.desk], (at) => (a) =>
            this.#send(r, `${name}: bring the answer back`, PRIVATE!.health, sealedHealthAbi, "prove", [d.desk, at, a.yes, a.proof]),
          );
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
        await this.#order(r, dry, o as RawOrder).catch((err) => r.waits.push(`order #${o.id}: ${reason(err)}`)); // one order never stops the next
      }
    }
  }

  async #order(r: PrivateRound, dry: boolean, o: RawOrder) {
    const pool = poolByIndex(o.pool);
    if (!pool || o.market === 0n || (o.expiry && o.expiry * 1000 < Date.now())) return;
    const [name, limit, most] = [`order #${o.id}`, o.rising === o.zeroForOne, o.slippage * 10];
    if (o.due && dry) return void this.#say(`${name}: fill (nothing sent)`);
    if (o.due && (await this.#send(r, `${name}: fill`, PRIVATE!.orders, hiddenOrdersAbi, "fill", [o.id, this.e.account!.address]))) {
      this.#room.delete(o.id);
      return void r.filled++;
    }
    const tooTight = o.due && r.waits.at(-1)?.includes("SlippageLimit"); // and not a node that did not answer, say
    // not reached, or not far enough for all of it: ask, with the room it needs
    let room = 0;
    if (limit) {
      const wants = roomFor(o, pool, await poolState(this.e.client, pool)) + (this.#room.get(o.id) ?? 0);
      if (wants > most) r.waits.push(`${name}: large for what this pool holds, within its owner's slippage`);
      room = Math.min(wants, most); // the formula knows only the liquidity at today's price: the contract decides
    }
    const at = o.rising ? o.market - BigInt(room) : o.market + BigInt(room);
    if (o.yesAt !== 0n && (o.rising ? at >= o.yesAt : at <= o.yesAt)) {
      if (tooTight && limit && room < most) this.#room.set(o.id, (this.#room.get(o.id) ?? 0) + Math.max(5, Math.ceil(room / 2)));
      return;
    }
    if (!this.#worth(name, at, o.noAt, o.rising, TICK_STEP)) return;
    await this.#ask(r, dry, name, `${name}: is the market there?`, PRIVATE!.orders, hiddenOrdersAbi, [o.id, room], (asked) => (x) =>
      this.#send(r, `${name}: bring the answer back`, PRIVATE!.orders, hiddenOrdersAbi, "prove", [o.id, asked, x.yes, x.proof]),
    );
  }

  async #plans(r: PrivateRound, dry: boolean) {
    const { client } = this.e;
    const n = await client.readContract({ address: CORE.autopilot, abi: autopilotAbi, functionName: "count" });
    for (let from = 0n; from < n; from += PAGE) {
      for (const p of await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "plans", args: [PRIVATE!.plans, from, PAGE] })) {
        if (p.owner === ZERO) continue;
        r.plans++;
        for (const upper of [false, true]) {
          const name = `position #${p.id}, ${upper ? "upper" : "lower"} side`;
          if (!p.priced || !(upper ? p.askUpper : p.askLower) || !this.#worth(name, p.at, upper ? p.noUpper : p.noLower, upper, TICK_STEP)) continue;
          await this.#ask(r, dry, name, `${name}: is its hidden price reached?`, PRIVATE!.plans, sealedPlansAbi, [p.id, upper], (at) => (a) =>
            this.#send(r, `${name}: bring the answer back`, PRIVATE!.plans, sealedPlansAbi, "prove", [p.id, upper, at, a.yes, a.proof]),
          );
        }
      }
    }
  }

  // ---------------------------------------------------------------- questions

  /** Whether asking about `at` now says enough more than the last no, and than the questions still open. */
  #worth(subject: string, at: bigint, no: bigint, rising: boolean, step: bigint): boolean {
    const open = [...this.#questions.values()].filter((q) => q.subject === subject);
    if (open.length >= OPEN_EACH) return false;
    const nearer = (than: bigint, by: bigint) => (rising ? at >= than + by : at + by <= than);
    // an answer can take long: a price well past the one it is about is asked meanwhile
    if (open.some((q) => !nearer(q.at, step * 5n))) return false;
    const rested = Date.now() - (this.#askedLast.get(subject) ?? 0) > PATIENT;
    return no === 0n || nearer(no, rested ? 1n : step);
  }

  async #ask(r: PrivateRound, dry: boolean, subject: string, what: string, address: Hex, abi: unknown, args: readonly unknown[], then: (at: bigint) => Question["prove"]) {
    if (dry) return this.#say(`${what} (not asked)`);
    const receipt = await this.#send(r, what, address, abi, "ask", args);
    if (!receipt) return;
    const log = receipt.logs.find((l) => l.address.toLowerCase() === address.toLowerCase());
    if (!log) return;
    const words = log.data.slice(2).match(/.{64}/g) ?? []; // (uint64 at, bytes32 handle), whatever is indexed before
    if (words.length < 2) return;
    const [at, handle] = [BigInt(`0x${words[words.length - 2]}`), `0x${words[words.length - 1]}` as Hex];
    this.#askedLast.set(subject, Date.now());
    this.#questions.set(handle, { subject, at, what, handle, tries: 0, prove: then(at), since: Date.now(), next: 0, busy: false, got: null });
    r.asked++;
  }

  /** Ask Zama for the answers that are not there yet, without waiting for them. */
  #fetch() {
    for (const q of this.#questions.values()) {
      if (q.busy || q.got || Date.now() < q.next) continue;
      q.busy = true;
      void this.#answer(q.handle)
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
        if (await q.prove(q.got)) {
          this.log(`${q.what} ${q.got.yes ? "yes" : "no"}`);
          this.#questions.delete(q.handle);
          r.answered++;
        } else if (++q.tries >= TRIES) this.#questions.delete(q.handle); // filled, closed or changed meanwhile, most likely
        else q.next = Date.now() + RETRY;
      } else if (Date.now() - q.since > GIVE_UP) {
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
