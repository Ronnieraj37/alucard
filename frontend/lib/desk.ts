// A loan and the position it pays for: how to size them, what they are worth when the price moves, and the calls that open,
// protect and close them (src/loans/LoanDesk.sol).
import { type Abi, type PublicClient, encodeFunctionData, erc20Abi, maxUint256, parseAbi } from "viem";
import { type Step, burnMins, runCostNow, suggestMaxCost } from "./autopilot";
import { autopilotAbi, hiddenOrdersAbi, loanDeskAbi, keepersAbi, loanDesksAbi, sealedHealthAbi, sealedPlansAbi, testTokenAbi } from "./generated/abis";
import { mintable, poolState } from "./mix";
import { CORE, type Pool, type Token, ZERO, amountsFor, rangeAround, toRaw } from "./pools";
import { ACL, LOAN_POOL, PRIVATE, aclAbi } from "./private";
import { ACT, CHECK, encodeSide, offSide } from "./side";
import { type Rules } from "./rules";
import { type Sealed } from "./zama";

/** Venus counts 80% of a stablecoin's value for its loans, and liquidates by the same number (LoanDesk reads it live). */
export const THRESHOLD = 0.8;
/** What a liquidator takes on top of what it repays. */
export const PENALTY_PCT = 10;
/** The health a new loan may start at. Under it, a normal day would already set off the protection. */
export const START = { min: 1.15, max: 3, usual: 1.4 } as const;
/** The public level under a hidden one: the rule runs there even when nothing can be decrypted. */
export const FLOOR = 1.03;
/** A loan that would start under this part of the chosen health does not open. */
const SLACK = 0.97;
/** How much more of each coin opening may take when the price moves meanwhile: about 0.1% of price in a ±10% range. */
const DRIFT = 0.01;

export type Plan = {
  deposit: number; // stablecoin put in
  health: number; // at the start
  widthPct: number; // of the range, each way
  protectAt: number; // health at which the position is used for the loan
  hidden: boolean; // whether that level is encrypted
  repayBelow: boolean; // price under the range: pay the loan back with what the position has become
};
export const USUAL: Plan = { deposit: 0, health: START.usual, widthPct: 10, protectAt: 1.15, hidden: true, repayBelow: true };

const spAt = (pool: Pool, price: number) => Math.sqrt(price * 10 ** (pool.token1.decimals - pool.token0.decimals));
const rangeAt = (pool: Pool, price: number, widthPct: number) => rangeAround(pool, Math.floor((2 * Math.log(spAt(pool, price))) / Math.log(1.0001)), widthPct);

/** What to supply and what to borrow, so that the loan starts at the chosen health and the range takes all of both. A range
 * of ±10% in price is not even around it: it takes a little more of the stablecoin than of the borrowed coin. */
export function split(p: Pick<Plan, "deposit" | "health" | "widthPct">, price: number, pool: Pool = LOAN_POOL!) {
  const range = rangeAt(pool, price, p.widthPct);
  const [a0, a1] = amountsFor(spAt(pool, price), ...range, 1);
  const per = a1 / 10 ** pool.token1.decimals / ((a0 / 10 ** pool.token0.decimals) * price); // stablecoin per dollar borrowed
  const borrowedUsd = (p.deposit * THRESHOLD) / (p.health + per * THRESHOLD);
  const lp = borrowedUsd * per;
  return { borrowedUsd, borrowed: borrowedUsd / price, lp, collateral: p.deposit - lp, position: borrowedUsd + lp, range };
}

/** BNB the test lender has left to lend. Null where the lender is Venus itself: it has plenty. */
export async function lenderHas(client: PublicClient): Promise<number | null> {
  if (!CORE.testVenus) return null;
  const vBnb = await client.readContract({ address: CORE.testVenus, abi: parseAbi(["function vBnb() view returns (address)"]), functionName: "vBnb" });
  return Number(await client.getBalance({ address: vBnb })) / 1e18;
}

/** Problems with a plan, in words. Empty = fine. `lendable`: the BNB the lender has, and its price. */
export function problems(p: Plan, balance?: number, lendable?: { bnb: number; price: number }): string[] {
  const out: string[] = [];
  if (!(p.deposit > 0)) return ["Enter an amount."];
  if (balance !== undefined && p.deposit > balance) out.push("That is more than your wallet has.");
  if (split(p, 500).position < 12) out.push("Too small: the position must be worth more than $12.");
  if (lendable) {
    const wants = split(p, lendable.price).borrowed * (1 + DRIFT);
    if (wants > lendable.bnb) out.push(`The test lender has ${lendable.bnb.toPrecision(2)} BNB left. Put in at most $${Math.floor(((p.deposit * lendable.bnb) / wants) * 0.99)}.`);
  }
  if (!(p.health >= START.min && p.health <= START.max)) out.push(`Start between ${START.min} and ${START.max}.`);
  if (!(p.widthPct >= 1 && p.widthPct <= 50)) out.push("The range can be 1% to 50% each way.");
  if (!(p.protectAt < p.health * SLACK - 0.005)) out.push("Protect at a lower health than you start with.");
  if (!(p.protectAt > FLOOR)) out.push(`Protect above ${FLOOR}: closer to 1 there may be no time left.`);
  return out;
}

/** The price of BNB (as a move in %) at which the loan reaches a health, before anything is done. Infinity: never. */
export const moveToHealth = (start: number, at: number) => (start / at - 1) * 100;

export type Outcome = { movePct: number; withLoan: number; plain: number; hold: number };
/** What the deposit is worth after one move of the price and no trading fees: the desk, an ordinary position with the same
 * money and range, and half and half in the wallet. The desk is counted as if closed there. */
export function outcomes(p: Plan, price: number, moves: number[], pool: Pool = LOAN_POOL!): Outcome[] {
  const s = split(p, price, pool);
  const range = s.range;
  const worth = (at: number) => {
    const [a0, a1] = amountsFor(spAt(pool, at), range[0], range[1], 1);
    return (a0 / 10 ** pool.token0.decimals) * at + a1 / 10 ** pool.token1.decimals;
  };
  const start = worth(price);
  return moves.map((movePct) => {
    const at = price * (1 + movePct / 100);
    const lp = worth(at) / start;
    return { movePct, withLoan: s.collateral + s.position * lp - s.borrowed * at, plain: p.deposit * lp, hold: p.deposit * (1 + movePct / 200) };
  });
}

// ------------------------------------------------------------------ calls

const call = (to: `0x${string}`, abi: Abi, functionName: string, args: readonly unknown[], value = 0n) => ({ to, data: encodeFunctionData({ abi, functionName, args }), value });
const e18 = (x: number) => BigInt(Math.round(x * 1e6)) * 10n ** 12n;

export const DESK_ASK = {
  make: { label: "Create your loan account", why: "A small contract that only you control. It holds the loan and the position." },
  seal: { label: "Store your hidden level", why: "Encrypted on this device. Only you can read it, and whom you let." },
  open: { label: "Borrow and open the position", why: "All in one: supply, borrow, open, and switch the protection on." },
} as const;

/** The rule of a desk: at the health level, and (if chosen) when the price falls under the range, take everything out. What
 * comes out can only pay the loan, back it, or go to the owner. */
export function deskRule(p: Pick<Plan, "repayBelow" | "hidden">, maxCostUsd: number) {
  const exit = { ...offSide(), actions: ACT.REMOVE | ACT.KEEP_FEES, removeBps: 10_000 };
  return {
    lower: p.repayBelow ? encodeSide({ ...exit, checker: CHECK.EDGE }) : encodeSide(offSide()),
    upper: encodeSide({ ...exit, checker: CHECK.EXTERNAL }),
    slippage: 10,
    maxCostCents: Math.max(1, Math.ceil(maxCostUsd * 100)),
    expiry: 0,
    condition: p.hidden ? PRIVATE!.health : ZERO, // zero: the desk's own, public condition
    legs: 0,
    parkId: 0n,
    awayLower: 0n,
    awayUpper: 0n,
  };
}

/** What a run of a desk's rule costs today, and the limit its owner signs. */
export async function deskMaxCost(client: PublicClient): Promise<number> {
  const exit: Rules = { down: { trigger: { kind: "card", contract: PRIVATE!.health }, actions: [{ kind: "withdraw", pct: 100 }], repeat: false }, up: { trigger: null, actions: [], repeat: false } };
  return suggestMaxCost(await runCostNow(client, exit));
}

/** Whether a desk's rule pays the loan back when the price falls under the range. */
export async function repaysBelow(client: PublicClient, id: bigint): Promise<boolean> {
  const rule = await client.readContract({ address: CORE.autopilot, abi: autopilotAbi, functionName: "ruleOf", args: [id] });
  return rule.owner === ZERO || rule.lower !== encodeSide(offSide());
}

/** The next free number for a desk of this owner, and the address it will have. */
export async function nextDesk(client: PublicClient, owner: `0x${string}`): Promise<{ number: bigint; address: `0x${string}` }> {
  const mine = await client.readContract({ address: PRIVATE!.desks, abi: loanDesksAbi, functionName: "desksOf", args: [owner] });
  const number = BigInt(mine.length);
  return { number, address: await client.readContract({ address: PRIVATE!.desks, abi: loanDesksAbi, functionName: "deskOf", args: [owner, number] }) };
}

export const makeDesk = (number: bigint): Step => ({ ...DESK_ASK.make, call: call(PRIVATE!.desks, loanDesksAbi as Abi, "make", [number]) });
export async function allow(client: PublicClient, owner: `0x${string}`, t: Token, spender: `0x${string}`, amount: bigint): Promise<Step[]> {
  if (t.native) return [];
  const has = await client.readContract({ address: t.address, abi: erc20Abi, functionName: "allowance", args: [owner, spender] }).catch(() => 0n);
  if (has >= amount) return [];
  // exactly what is needed: the spender is an account of one's own, or holds the money until the order fills
  return [{ label: `Allow ${t.symbol}`, why: "For this amount only.", call: call(t.address, erc20Abi as Abi, "approve", [spender, amount]) }];
}
export const sealDesk = (desk: `0x${string}`, s: Sealed): Step => ({ ...DESK_ASK.seal, call: call(PRIVATE!.health, sealedHealthAbi as Abi, "seal", [desk, s.handles[0], s.proof, e18(FLOOR)]) });
export const healthLevel = (h: number) => e18(h);

/** Supply, borrow, mint and attach, at the price of this moment. */
export async function openDesk(client: PublicClient, desk: `0x${string}`, p: Plan, maxCostUsd: number, deadline: bigint): Promise<Step> {
  const pool = LOAN_POOL!;
  const { sp } = await poolState(client, pool);
  const s = split(p, sp * sp * 10 ** (pool.token0.decimals - pool.token1.decimals), pool);
  const range = s.range;
  // the position is sized for today's price; the price may move a little until the transaction lands, so a little more of
  // both may be taken. What is not used repays the loan and backs it, in the same transaction.
  const { liquidity } = mintable(sp, range, toRaw(s.borrowed, pool.token0.decimals), toRaw(s.lp, pool.token1.decimals), 0);
  const room = 1 + DRIFT;
  const [borrow, lp] = [toRaw(s.borrowed * room, pool.token0.decimals), toRaw(s.lp * room, pool.token1.decimals)];
  const total = toRaw(p.deposit, pool.token1.decimals);
  return {
    ...DESK_ASK.open,
    call: call(desk, loanDeskAbi as Abi, "open", [
      {
        key: { currency0: pool.key.currency0, currency1: pool.key.currency1, fee: pool.key.fee, tickSpacing: pool.key.tickSpacing, hooks: pool.key.hooks },
        collateral: total - lp,
        lpStable: lp,
        borrow,
        tickLower: range[0],
        tickUpper: range[1],
        liquidity,
        minHealth: e18(p.health * SLACK),
        deadline,
        protectBelow: p.hidden ? 0n : e18(p.protectAt),
        config: deskRule(p, maxCostUsd),
      },
    ]),
  };
}

/** BNB to send along so that closing pays the whole debt: what the position does not cover, and a little for interest. What
 * is not needed comes back. */
export async function closeExtra(client: PublicClient, d: { address: `0x${string}`; id: bigint; debt: number; idleBorrowed: number; liquidity: bigint; range: [number, number] }): Promise<number> {
  const pool = LOAN_POOL!;
  const { sp } = await poolState(client, pool);
  const inLp = d.id ? amountsFor(sp, d.range[0], d.range[1], Number(d.liquidity))[0] / 10 ** pool.token0.decimals : 0;
  // with the interest since it was last counted; without an answer, a little more is sent instead
  const owed = await client
    .simulateContract({ address: await client.readContract({ address: d.address, abi: loanDeskAbi, functionName: "vDebt" }), abi: parseAbi(["function borrowBalanceCurrent(address) returns (uint256)"]), functionName: "borrowBalanceCurrent", args: [d.address] })
    .then((r) => Number(r.result) / 10 ** pool.token0.decimals, () => d.debt * 1.005);
  const short = owed * 1.001 - inLp * 0.995 - d.idleBorrowed;
  return d.debt > 0 && short > 0 ? short : 0;
}
/** `mins`: what the position must give at least, so that nobody can push the pool's price just before it closes. */
export const closeDesk = (desk: `0x${string}`, to: `0x${string}`, extra: bigint, mins: readonly [bigint, bigint] = [0n, 0n]): Step => ({
  label: "Close the loan",
  why: "",
  call: call(desk, loanDeskAbi as Abi, "close", [mins[0], mins[1], extra, to], extra),
});
export const closeMins = (client: PublicClient, d: { id: bigint; liquidity: bigint }) => (d.id && d.liquidity ? burnMins(client, d.id, LOAN_POOL!, 50) : Promise.resolve([0n, 0n] as [bigint, bigint]));
export const protectDesk = (desk: `0x${string}`, upper: boolean, payTo: `0x${string}`): Step => ({ label: "Protect the loan", call: call(desk, loanDeskAbi as Abi, "protect", [upper, payTo]) });
export const settleDesk = (desk: `0x${string}`): Step => ({ label: "Use it for the loan", call: call(desk, loanDeskAbi as Abi, "settle", []) });
export const sweepDesk = (desk: `0x${string}`, to: `0x${string}`): Step => ({ label: "Take it out", call: call(desk, loanDeskAbi as Abi, "sweep", [to]) });
export const withdrawDesk = (desk: `0x${string}`, amount: number, to: `0x${string}`): Step => ({ label: "Take collateral out", call: call(desk, loanDeskAbi as Abi, "withdrawCollateral", [toRaw(amount, LOAN_POOL!.token1.decimals), to]) });
export const setDeskRule = (desk: `0x${string}`, p: Pick<Plan, "repayBelow" | "hidden" | "protectAt">, maxCostUsd: number): Step => ({
  label: "Change the protection",
  call: call(desk, loanDeskAbi as Abi, "setRule", [deskRule(p, maxCostUsd), p.hidden ? 0n : e18(p.protectAt)]),
});
/** Money for the loan, from any wallet: it can only repay it, back it, or go to its owner. */
export const sendStable = (desk: `0x${string}`, amount: number): Step => ({ label: "Add backup money", call: call(LOAN_POOL!.token1.address, testTokenAbi as Abi, "transfer", [desk, toRaw(amount, LOAN_POOL!.token1.decimals)]) });

// ------------------------------------------------------------------ hidden exits and orders

export const SEAL_PLAN = { label: "Store your hidden conditions", why: "Encrypted on this device. Only you can read them, and whom you let." };
export const sealPlan = (id: bigint, s: Sealed): Step => ({ ...SEAL_PLAN, call: call(PRIVATE!.plans, sealedPlansAbi as Abi, "seal", [id, s.handles, s.proof]) });
/** 0 = anyone may ask. */
export const chooseKeeper = (keeper: `0x${string}` | null): Step => ({
  label: keeper ? "Name your keeper" : "Let anyone ask",
  why: keeper ? "Only it and you may ask from then on." : "",
  call: call(PRIVATE!.keepers, keepersAbi as Abi, "choose", [keeper ?? ZERO]),
});

export type NewOrder = { pool: Pool; sell: Token; amount: bigint; tip: bigint; slippagePct: number; expiry: number };
export function placeOrder(o: NewOrder, s: Sealed): Step {
  const zeroForOne = o.sell.address === o.pool.token0.address;
  const k = o.pool.key;
  const args = [[k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks], zeroForOne, Math.round(o.slippagePct * 10), o.amount, o.tip, o.expiry, s.handles, s.proof];
  args[0] = { currency0: k.currency0, currency1: k.currency1, fee: k.fee, tickSpacing: k.tickSpacing, hooks: k.hooks } as never;
  return { label: "Place the hidden order", why: "Prices and sizes are encrypted on this device before they leave it.", call: call(PRIVATE!.orders, hiddenOrdersAbi as Abi, "place", args, o.sell.native ? o.amount : 0n) };
}
export const cancelOrder = (id: bigint, to: `0x${string}`): Step => ({ label: "Take the order back", call: call(PRIVATE!.orders, hiddenOrdersAbi as Abi, "cancel", [id, to]) });
export const fillOrder = (id: bigint, rise: boolean, to: `0x${string}`): Step => ({ label: "Fill the order", call: call(PRIVATE!.orders, hiddenOrdersAbi as Abi, "fill", [id, rise, to]) });

/** Let a wallet read everything of yours that a contract hides, until a date. Zama's own access list keeps it, and gives it
 * by contract, not by plan or order. */
export const letRead = (contract: `0x${string}`, who: `0x${string}`, days: number): Step => ({
  label: "Let them read it",
  why: "They can look, not change anything. You can stop it any time.",
  call: call(ACL, aclAbi as Abi, "delegateForUserDecryption", [who, contract, BigInt(Math.floor(Date.now() / 1000) + days * 86_400)]),
});
export const stopReading = (contract: `0x${string}`, who: `0x${string}`): Step => ({ label: "Stop sharing", why: "", call: call(ACL, aclAbi as Abi, "revokeDelegationForUserDecryption", [who, contract]) });
export const UNLIMITED = maxUint256;
