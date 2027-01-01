// A wallet's real Uniswap positions (Ethereum, Base, Arbitrum), what each really made, and what each would have made with
// a plan. The positions and their history are read by api/wallet.py; the plans are made here, with the same code the app
// uses to write a plan for the contract (encodeRules), so the plan shown is the plan replayed.
import { type Pool, POOLS, priceAtTick, priceRange, rangeAround, tickAtPrice } from "./pools";
import { type Rules, TEMPLATES, describeBack, describeLane, emptyLane, encodeRules, isValid, validate } from "./rules";
import { pack } from "./share";

export const NETWORKS = { ethereum: "Ethereum", base: "Base", arbitrum: "Arbitrum" } as const;
export type Network = keyof typeof NETWORKS;

/** One position as api/wallet.py lists it. */
export type WalletPosition = {
  net: Network;
  v: 3 | 4;
  id: string;
  block: number;
  /** The block it left this wallet in, if it did: it is followed only until then. */
  until: number | null;
  opened: number;
  open: boolean;
  symbols: [string, string];
  decimals: [number, number];
  baseIs0: boolean;
  fee: number;
  spacing: number;
  ticks: [number, number];
  /** the pool's tick when it was opened */
  tick: number;
  dollars: boolean;
  /** why it cannot be compared; null when it can */
  why: string | null;
};

/** What api/wallet.py found for one position. Money is in dollars of its own day. */
export type Result = {
  opened: number;
  ended: number;
  open: boolean;
  days: number;
  paidIn: number;
  fees: number;
  /** what it really made: money out + what is still in + fees - money in */
  real: number;
  inRange: number;
  hold: number;
  entryPrice: number;
  endPrice: number;
  /** each plan's gain over the same position without a plan, in the same replay; null: it could not run */
  gains?: (number | null)[];
  best?: number | null;
  /** the replay without a plan earned this many times the fees it really earned */
  feeCheck?: number | null;
  /** the replay's fees are too far from the real ones to trust it */
  rough?: boolean;
  /** the replay without a plan's fees, in dollars (from the pool's own counter for its range) */
  replayFees?: number;
  /** the estimate that plans moving the range use was too far off, so those plans were left out */
  movesLeftOut?: boolean;
  /** how far the replay without a plan was from the real fees, in dollars: a smaller gain is not shown as better */
  noise?: number;
  why?: string;
  rows: number;
  everySec: number;
  chart?: { t: number[]; price: number[]; plan: number[]; was: number[] };
  range?: [number, number];
  events?: { t: number; price: number; side: string; note: string[] }[];
};

/** The pool of a position, in the shape the rule code needs. Its index is a made-up one: every rule reads its own pool. */
export const HOME = 0x7e5f;
export function poolOf(p: WalletPosition): Pool {
  const tok = (i: 0 | 1) => ({ symbol: p.symbols[i], address: `0x${String(i + 1).repeat(40)}` as `0x${string}`, decimals: p.decimals[i] });
  const [t0, t1] = [tok(0), tok(1)];
  const [base, quote] = p.baseIs0 ? [t0, t1] : [t1, t0];
  return {
    name: `${base.symbol}/${quote.symbol}`,
    index: HOME,
    key: { currency0: t0.address, currency1: t1.address, fee: p.fee, tickSpacing: p.spacing, hooks: "0x0000000000000000000000000000000000000000" },
    token0: t0,
    token1: t1,
    base,
    quote,
    baseIs0: p.baseIs0,
    hooked: false,
    label: `${base.symbol} / ${quote.symbol} · ${p.fee / 10_000}%`,
  };
}

// ---------------------------------------------------------------- the plans tried

type Make = (p: Pool, price: number, range: [number, number]) => Rules | null;
export type PlanIdea = { id: string; name: string; make: Make };

const template = (id: string) => TEMPLATES.find((t) => t.id === id)!;
const lane = (id: string, side: "down" | "up"): Make => (p, price, range) => template(id).build(p, price, range)?.[side] ? ({ down: emptyLane(), up: emptyLane(), [side]: template(id).build(p, price, range)![side] } as Rules) : null;
const both = (down: Make, up: Make): Make => (p, price, range) => {
  const a = down(p, price, range);
  const b = up(p, price, range);
  return a && b ? { ...a, up: b.up } : null;
};
const fromTemplate = (id: string): Make => (p, price, range) => template(id).build(p, price, range);

/** Every plan tried on a position: the app's ready-made plans that need no other pool, one of each idea (a sweep of
 * distances would only find the one that fitted the past best), and a stop on the way down joined with taking profit
 * on the way up. The best one is shown as picked in hindsight. */
export const IDEAS: PlanIdea[] = [
  ...["stopLoss", "confirmedStop", "trailingStop", "exitRange", "takeProfit", "ladder", "bracket", "waitReenter", "follow", "compoundFees", "aprExit"].map((id) => ({ id, name: template(id).name, make: fromTemplate(id) })),
  { id: "stopLadder", name: "Stop loss and take profit in steps", make: both(lane("stopLoss", "down"), lane("ladder", "up")) },
];

export type Tried = { idea: PlanIdea; rules: Rules; name: string };

/** The plans for one position, made at its opening price and range, and the words the contract would get for each. */
/** A range wider than this either side of the price (a full range is the widest) is never left in practice: the plans
 * that act when the price leaves the range act at this much below and above the price it was opened at instead. */
export const WIDE_PCT = 50;
export const LEVEL_PCT = 10;

/** For a wide range, "leaves my range" (and "back in my range") becomes the price LEVEL_PCT below or above the price at
 * the start, so a stop, a take profit or a move still has a place to act. */
function levelsFor(pool: Pool, rules: Rules, ref: [number, number]): Rules {
  const [lo, hi] = priceRange(pool, ref[0], ref[1]);
  const fix = (lane: Rules["down"], side: "down" | "up"): Rules["down"] =>
    lane.trigger?.kind === "leave" ? { ...lane, trigger: { kind: "price", price: side === "down" ? lo : hi } } : lane;
  // the way back "in my range": rising back past the low level, or falling back past the high one
  const back = (lane: Rules["down"], side: "down" | "up"): Rules["down"] =>
    lane.trigger?.backIn ? { ...lane, trigger: { kind: "price", price: side === "up" ? lo : hi } } : fix(lane, side);
  const out: Rules = { ...rules, down: fix(rules.down, "down"), up: fix(rules.up, "up") };
  if (rules.plan) out.plan = { ...rules.plan, back: { down: back(rules.plan.back.down, "down"), up: back(rules.plan.back.up, "up") } };
  return out;
}

export function plansFor(pos: WalletPosition) {
  const pool = poolOf(pos);
  const price = priceAtTick(pool, pos.tick);
  const [plo, phi] = priceRange(pool, pos.ticks[0], pos.ticks[1]);
  const wide = plo < price * (1 - WIDE_PCT / 100) && phi > price * (1 + WIDE_PCT / 100);
  const ref = wide ? rangeAround(pool, pos.tick, LEVEL_PCT) : pos.ticks;
  const tried: Tried[] = [];
  const orders = [];
  for (const idea of IDEAS) {
    let rules: Rules | null = null;
    try {
      rules = idea.make(pool, price, ref);
      if (rules && wide) rules = levelsFor(pool, rules, ref);
    } catch {
      rules = null;
    }
    if (!rules || !isValid(validate(pool, rules, pos.ticks))) continue;
    const enc = encodeRules(pool, rules, pos.ticks);
    // on a wide range "out of range" means the price levels above
    const name = wide && idea.id === "exitRange" ? `Exit ${LEVEL_PCT}% below or above the start price` : idea.name;
    tried.push({ idea, rules, name: name.replace("{base}", pool.base.symbol).replace("{quote}", pool.quote.symbol) });
    orders.push({
      lower: enc.lower.toString(),
      upper: enc.upper.toString(),
      home: enc.home,
      away: { ...enc.away, shared: null },
      awayLower: enc.awayLower.toString(),
      awayUpper: enc.awayUpper.toString(),
    });
  }
  return { pool, price, tried, orders };
}

/** A plan in words, one line per thing it does. */
export function planWords(pool: Pool, rules: Rules): string[] {
  const out = [describeLane(pool, "down", rules.down, rules.plan), describeLane(pool, "up", rules.up, rules.plan)].filter((x): x is string => !!x);
  if (rules.plan) out.push(...describeBack(pool, rules.plan));
  return out;
}

/** A link that opens the same plan on our testnet, on the testnet pool of the same kind: the same range width around
 * today's price there, and the plan made the same way. */
export function tryLink(pos: WalletPosition, idea: PlanIdea, testnetPrice: (p: Pool) => number | undefined): string | null {
  const own = poolOf(pos);
  const kind = (s: string) => (["USDC", "USDT", "DAI", "USDbC", "USD₮0"].includes(s) ? "USD" : ["ETH", "WETH"].includes(s) ? "ETH" : ["WBTC", "cbBTC"].includes(s) ? "BTC" : s);
  const same = (p: Pool) => kind(p.base.symbol) === kind(own.base.symbol) && kind(p.quote.symbol) === kind(own.quote.symbol);
  const pool = POOLS.find((p) => same(p) && p.key.fee === pos.fee) ?? POOLS.find(same) ?? POOLS.find((p) => p.base.symbol === "WETH" && p.quote.symbol === "USDC");
  const price = pool && testnetPrice(pool);
  if (!pool || !price) return null;
  // the range: as far below and above the price as the real one was when it opened
  const open = priceAtTick(own, pos.tick);
  const [a, b] = [priceAtTick(own, pos.ticks[0]), priceAtTick(own, pos.ticks[1])].sort((x, y) => x - y);
  const full = pos.ticks[1] - pos.ticks[0] > 1_700_000;
  const loPct = Math.max(-95, (a / open - 1) * 100);
  const hiPct = Math.min(1_000, (b / open - 1) * 100);
  const range = full ? ({ full: true } as const) : { loPct: Math.round(loPct * 10) / 10, hiPct: Math.round(hiPct * 10) / 10 };
  const ticks: [number, number] = full ? [0, 0] : [Math.round(tickAtPrice(pool, price * (1 + range.loPct! / 100))), Math.round(tickAtPrice(pool, price * (1 + range.hiPct! / 100)))];
  const rules = idea.make(pool, price, ticks.sort((x, y) => x - y) as [number, number]);
  return rules ? `/pool/new?p=${pack({ pool, price, range, rules })}` : null;
}

/** Uniswap's position managers (v3, v4) and two public nodes, on each network the check reads. The second is asked when the first does not answer. */
const OWNERS: Record<Network, { nft: Record<3 | 4, string>; rpcs: string[] }> = {
  ethereum: { nft: { 3: "0xc36442b4a4522e871399cd717abdd847ab11fe88", 4: "0xbd216513d74c8cf14cf4747e6aaa6420ff64ee9e" }, rpcs: ["https://eth-mainnet.public.blastapi.io", "https://ethereum-rpc.publicnode.com"] },
  base: { nft: { 3: "0x03a520b32c04bf3beef7beb72e919cf822ed34f1", 4: "0x7c5f5a4bbd8fd63184577525326123b519429bdc" }, rpcs: ["https://base-mainnet.public.blastapi.io", "https://base-rpc.publicnode.com"] },
  arbitrum: { nft: { 3: "0xc36442b4a4522e871399cd717abdd847ab11fe88", 4: "0xd88f38f930b7952f2db2432cb002e7abbf3dd869" }, rpcs: ["https://arbitrum-one.public.blastapi.io", "https://arbitrum-one-rpc.publicnode.com"] },
};
const NET_NAMES: Record<string, Network> = { ethereum: "ethereum", mainnet: "ethereum", base: "base", arbitrum: "arbitrum", arbitrum_one: "arbitrum" };
export type PositionRef = { net: Network; v: 3 | 4; id: string };

/** A Uniswap position link (app.uniswap.org/positions/v3/base/123, or the older /pool/123?chain=base), or our short
 *  form base-v3-123: the position it names. LPs post these links, and each one leads to its owner's wallet. */
export function positionOf(text: string): PositionRef | null {
  const t = text.trim();
  const ref = (net: string | null | undefined, v: string, id: string): PositionRef | null => {
    const n = net && Object.hasOwn(NET_NAMES, net.toLowerCase()) ? NET_NAMES[net.toLowerCase()] : null;
    return n && /^\d{1,78}$/.test(id) && BigInt(id) < 2n ** 256n ? { net: n, v: Number(v) as 3 | 4, id: BigInt(id).toString() } : null;
  };
  const short = t.match(/^(ethereum|base|arbitrum)-v([34])-(\d+)$/i);
  if (short) return ref(short[1], short[2], short[3]);
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    return null;
  }
  if (url.hostname !== "app.uniswap.org") return null;
  // the older app kept its route after a #: app.uniswap.org/#/pool/123?chain=base
  const route = url.hash.startsWith("#/") ? new URL(url.hash.slice(1), "https://x") : url;
  const now = route.pathname.match(/^\/positions\/v([34])\/([a-z_]+)\/(\d+)\/?$/i);
  if (now) return ref(now[2], now[1], now[3]);
  const old = route.pathname.match(/^\/pools?\/(\d+)\/?$/i);
  if (old) return ref(route.searchParams.get("chain") ?? url.searchParams.get("chain") ?? "ethereum", "3", old[1]);
  return null;
}
export const positionKey = (p: PositionRef) => `${p.net}-v${p.v}-${p.id}`;

/** Who holds a position now: the wallet to check. (A vault or a smart wallet can hold it too: then that is what opens.) */
async function ownerOf({ net, v, id }: PositionRef): Promise<`0x${string}`> {
  const { nft, rpcs } = OWNERS[net];
  const call = { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: nft[v], data: `0x6352211e${BigInt(id).toString(16).padStart(64, "0")}` }, "latest"] };
  const down = `Position #${id} could not be looked up just now. Try again, or paste the owner's wallet.`;
  type Answer = { result?: unknown; error?: { message?: string } };
  const ask = async (rpc: string): Promise<Answer> => {
    const res = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(call), cache: "no-store", signal: AbortSignal.timeout(6000) });
    const a: Answer = res.ok ? await res.json() : {};
    // a node that refuses says nothing about the position
    if (a.result || /revert/i.test(a.error?.message ?? "")) return a;
    throw new Error(down);
  };
  const out = await ask(rpcs[0]).catch(() => ask(rpcs[1])).catch((): Answer => {
    throw new Error(down);
  });
  if (out.error) {
    // ownerOf reverts for a token that was never made or was burned; any other error is the node's
    if (/revert/i.test(out.error.message ?? "")) throw new Error(`There is no Uniswap v${v} position #${id} on ${NETWORKS[net]} now (it was never made, or it was closed and burned). Paste the owner's wallet instead.`);
    throw new Error(down);
  }
  const word = typeof out.result === "string" ? out.result.match(/^0x0{24}([0-9a-fA-F]{40})$/) : null;
  if (!word || /^0+$/.test(word[1])) throw new Error(down);
  return `0x${word[1].toLowerCase()}`;
}

/** An address, an ENS name, or a Uniswap position link, made into the wallet to check. */
export async function resolveWallet(text: string): Promise<`0x${string}`> {
  const t = text.trim();
  const { isAddress, createPublicClient, fallback, http } = await import("viem");
  if (isAddress(t)) return t;
  const pos = positionOf(t);
  if (pos) return ownerOf(pos);
  if (!/^[^\s/]+\.[a-z]{2,}$/i.test(t)) throw new Error("That is not a wallet address (0x and 40 characters) or an ENS name.");
  const [{ mainnet }, { normalize }] = await Promise.all([import("viem/chains"), import("viem/ens")]);
  const client = createPublicClient({ chain: mainnet, transport: fallback([http("https://rpc.mevblocker.io"), http("https://ethereum-rpc.publicnode.com")]) });
  let a: `0x${string}` | null = null;
  try {
    a = await client.getEnsAddress({ name: normalize(t) });
  } catch {
    throw new Error(`${t} could not be looked up just now. Try again, or paste the address.`);
  }
  if (!a) throw new Error(`${t} does not point to an address.`);
  return a;
}
