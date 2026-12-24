// Everything the app sends to open a position and to put a rule on one. Positions are ordinary Uniswap v4 NFTs in the
// user's wallet; a rule is attached with Uniswap's own `subscribe`, and Autopilot (src/Autopilot.sol) checks it.
import { type Abi, type PublicClient, encodeAbiParameters, encodeFunctionData, encodePacked, erc20Abi, maxUint256, parseAbi } from "viem";
import { ACTIONS, HAS_ROUTER, UNIVERSAL_ROUTER, permit2Abi, poolManagerAbi, positionManagerAbi, universalRouterAbi } from "./abis-extra";
import { NATIVE } from "./chain";
import { pricesAbi } from "./generated/abis";
import { type Mix, driftFor, mintable, poolState } from "./mix";
import { CORE, type Pool, type Token, ZERO, amountsFor, floorTo, liquidityFor, maxUsable, minUsable, ticksForPct } from "./pools";
import { type Call, hopsOf, minOut, quotes, swapCall } from "./quote";
import { type Advanced, type Rules, conditionOf, encodeRules, expiryOf, has, isApr, legPools } from "./rules";

/** One thing the wallet is asked for, and why, in words for the list beside the button. */
export type Ask = { label: string; why: string; first?: boolean }; // first: not asked again next time
export type Step = { label: string; why?: string; first?: boolean; call: Call };
export const ASK = {
  sign: { label: "Sign for your tokens", why: "Free. Lets Uniswap use them for this and later deposits, for 30 days.", first: true },
  signNft: { label: "Sign for the strategy", why: "Free. Lets Alucard carry it out on this position." },
  open: { label: "Open the position", why: "It goes to your wallet." },
  swapOpen: { label: "Open the position", why: "Swaps what the range needs and opens it, together. It goes to your wallet." },
  openWithStrategy: { label: "Open the position with its strategy", why: "Both together. The position goes to your wallet." },
  attach: { label: "Switch on the strategy", why: "You can change it or take it off whenever you like." },
  change: { label: "Change the strategy", why: "The position itself stays as it is." },
  second: { label: "Open the second position", why: "Where the money goes while it is away. Almost empty for now." },
  batch: { label: "Confirm once", why: "Your wallet does everything together: all of it happens, or none." },
} satisfies Record<string, Ask>;

const posm = CORE.positionManager;
const pilot = CORE.autopilot;
const posmCall = (functionName: string, args: readonly unknown[]) => encodeFunctionData({ abi: positionManagerAbi as unknown as Abi, functionName, args });

// ------------------------------------------------------------------ what a run costs

// the fixed gas amounts (GAS_* in src/Prices.sol)
const GAS = { exit: 480_000, sell: 140_000, fees: 750_000, move: 1_250_000 };
const MARGIN = 1.2;
// the new storage slots a run leaves behind (SLOTS_* in src/Prices.sol): paid on top where a slot costs more than 22,100 gas
const SLOTS = { exit: 3, move: 11, follow: 14 };
const STORAGE_GAS = parseAbi(["function storageGas() view returns (uint256)"]);

/** The gas a rule's most expensive run is paid for. `storageGas` is what the contract measured a new slot to cost extra. */
export function gasUnits(r: Rules, storageGas = 0): number {
  const lanes = [r.down, r.up, ...(r.plan ? [r.plan.back.down, r.plan.back.up] : [])].filter((l) => l.trigger);
  return Math.max(
    GAS.exit + SLOTS.exit * storageGas,
    ...lanes.map((l) => {
      if (has(l, "follow")) return GAS.move + SLOTS.follow * storageGas;
      if (has(l, "move")) return GAS.move + SLOTS.move * storageGas;
      return (has(l, "readd") ? GAS.fees : has(l, "convert") ? GAS.exit + GAS.sell : GAS.exit) + SLOTS.exit * storageGas;
    }),
  );
}

export async function usdOf(client: PublicClient, token: Token, raw: bigint): Promise<number | null> {
  const [ok, v] = await client.readContract({ address: CORE.prices, abi: pricesAbi, functionName: "usd", args: [token.address, raw] });
  return ok ? Number(v) / 1e8 : null;
}

/** What a run of this rule costs at today's gas price, in dollars. */
export async function runCostNow(client: PublicClient, r: Rules): Promise<number> {
  const [gas, storageGas] = await Promise.all([
    client.getGasPrice(),
    client.readContract({ address: CORE.prices, abi: STORAGE_GAS, functionName: "storageGas" }).catch(() => 0n), // not in the first deployment
  ]);
  const units = BigInt(Math.ceil(gasUnits(r, Number(storageGas)) * MARGIN));
  return (await usdOf(client, { symbol: NATIVE, address: ZERO, decimals: 18, native: true }, units * gas)) ?? 0;
}

/** The limit to sign when the owner did not choose one: room for gas to rise 10x from today (an exit should still happen
 * on a bad day, when gas is expensive), and at least 25 cents. Only the real cost is ever charged. */
export const suggestMaxCost = (now: number) => Math.max(0.25, Math.ceil(now * 10 * 100) / 100);

/** A run's gas is capped at a share of what it moves (MAX_COST_BPS); below this value, keepers may wait for cheaper gas. */
export const smallestSensible = (now: number) => now * 3 * 10;

// ------------------------------------------------------------------ a rule, as Autopilot's Config

export const CONFIG = [
  {
    type: "tuple",
    components: [
      { name: "lower", type: "uint256" },
      { name: "upper", type: "uint256" },
      { name: "slippage", type: "uint8" },
      { name: "maxCostCents", type: "uint24" },
      { name: "expiry", type: "uint32" },
      { name: "condition", type: "address" },
      { name: "legs", type: "uint8" },
      { name: "parkId", type: "uint256" },
      { name: "awayLower", type: "uint256" },
      { name: "awayUpper", type: "uint256" },
    ],
  },
] as const;

/** `adv.maxCostUsd` must be set (see suggestMaxCost). `parkId`: the second position of a rule that parks. */
export function configOf(pool: Pool, r: Rules, range: [number, number], adv: Advanced, parkId = 0n): `0x${string}` {
  const enc = encodeRules(pool, r, range);
  const legs = !r.plan ? 0 : r.plan.where === "wait" ? 1 : 2;
  return encodeAbiParameters(CONFIG, [
    {
      lower: enc.lower,
      upper: enc.upper,
      slippage: Math.min(100, Math.max(1, Math.round(adv.slippagePct * 10))),
      maxCostCents: Math.min(2 ** 24 - 1, Math.max(1, Math.ceil(adv.maxCostUsd * 100))),
      expiry: expiryOf(adv),
      condition: conditionOf(r) ?? ZERO,
      legs,
      parkId: legs === 2 ? parkId : 0n,
      awayLower: enc.awayLower,
      awayUpper: enc.awayUpper,
    },
  ]);
}

/** The tokens a waiting rule holds (in the PoolManager, in the owner's name), which Autopilot must be able to bring back. */
function waitTokens(pool: Pool, r: Rules): Token[] {
  if (r.plan?.where !== "wait") return [];
  const out = new Set<Token>();
  for (const l of [r.down, r.up]) {
    const m = l.trigger && l.actions.find((a) => a.kind === "move");
    if (!m) continue;
    if (m.to) out.add(pool[m.to]);
    else [pool.token0, pool.token1].forEach((t) => out.add(t));
  }
  return [...out];
}

/** Approvals a rule needs besides the one for its own position. */
async function ruleApprovals(client: PublicClient, owner: `0x${string}`, pool: Pool, r: Rules): Promise<Step[]> {
  const steps: Step[] = [];
  if ((has(r.down, "follow") || has(r.up, "follow")) && !(await client.readContract({ address: posm, abi: positionManagerAbi, functionName: "isApprovedForAll", args: [owner, pilot] })))
    steps.push({ label: "Let Alucard open the next range for you", why: "Re-ranging opens a new position in your name.", first: true, call: { to: posm, data: posmCall("setApprovalForAll", [pilot, true]), value: 0n } });
  for (const t of waitTokens(pool, r)) {
    const id = BigInt(t.address);
    const has_ = await client.readContract({ address: CORE.poolManager, abi: poolManagerAbi, functionName: "allowance", args: [owner, pilot, id] });
    // only an unlimited one: it never runs out, so two waiting rules cannot use up each other's
    if (has_ < maxUint256)
      steps.push({
        label: `Let Alucard bring your waiting ${t.symbol} back`,
        why: "It can only go back into your position.",
        first: true,
        call: { to: CORE.poolManager, data: encodeFunctionData({ abi: poolManagerAbi, functionName: "approve", args: [pilot, id, maxUint256] }), value: 0n },
      });
  }
  return steps;
}

// ------------------------------------------------------------------ allowances for minting and swapping

export async function allowance(client: PublicClient, owner: `0x${string}`, t: Token, spender: `0x${string}`, amount: bigint): Promise<Step[]> {
  if (t.native || amount === 0n) return [];
  const has_ = await client.readContract({ address: t.address, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
  if (has_ >= amount) return [];
  return [{ label: `Allow ${t.symbol}`, why: "Nothing is moved yet.", first: true, call: { to: t.address, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, maxUint256] }), value: 0n } }];
}

type Permit2Detail = { token: `0x${string}`; amount: bigint; expiration: number; nonce: number };
/** The wallet's own allowances to Permit2, and what `spender` may then take from it: the missing ones. */
async function permit2Needs(client: PublicClient, owner: `0x${string}`, need: [Token, bigint][], spender: `0x${string}` = posm): Promise<{ steps: Step[]; details: Permit2Detail[] }> {
  const steps: Step[] = [];
  const details: Permit2Detail[] = [];
  for (const [t, amount] of need) {
    if (t.native || amount === 0n) continue;
    steps.push(...(await allowance(client, owner, t, CORE.permit2, amount)));
    const [has_, until, nonce] = await client.readContract({ address: CORE.permit2, abi: permit2Abi, functionName: "allowance", args: [owner, t.address, spender] });
    if (has_ < amount || until < Date.now() / 1000 + 900) details.push({ token: t.address, amount: (1n << 160n) - 1n, expiration: Math.floor(Date.now() / 1000) + 30 * 86400, nonce });
  }
  return { steps, details };
}

/** The same allowances as transactions, for wallets that send everything in one batch. */
const permit2Approvals = (details: Permit2Detail[]): Step[] =>
  details.map((d) => ({
    label: "Let Uniswap use your tokens",
    call: { to: CORE.permit2, data: encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [d.token, posm, d.amount, d.expiration] }), value: 0n },
  }));

const PERMIT_BATCH = {
  PermitBatch: [{ name: "details", type: "PermitDetails[]" }, { name: "spender", type: "address" }, { name: "sigDeadline", type: "uint256" }],
  PermitDetails: [{ name: "token", type: "address" }, { name: "amount", type: "uint160" }, { name: "expiration", type: "uint48" }, { name: "nonce", type: "uint48" }],
};
async function signPermit2(chainId: number, details: Permit2Detail[], spender: `0x${string}`, deadline: bigint, sign: Sign) {
  const message = { details, spender, sigDeadline: deadline };
  const signature = await sign({ domain: { name: "Permit2", chainId, verifyingContract: CORE.permit2 }, types: PERMIT_BATCH, primaryType: "PermitBatch", message });
  return { message, signature };
}
async function permit2Data(chainId: number, owner: `0x${string}`, details: Permit2Detail[], deadline: bigint, sign: Sign): Promise<`0x${string}`> {
  const { message, signature } = await signPermit2(chainId, details, posm, deadline, sign);
  return posmCall("permitBatch", [owner, message, signature]);
}

// ------------------------------------------------------------------ the second position of a rule that parks

export type Park = { pool: Pool; range: [number, number]; liquidity: bigint; max0: bigint; max1: bigint };

/** An (almost) empty position in the other pool, around its price now. The rule fills and empties it. */
export async function parkFor(client: PublicClient, home: Pool, r: Rules): Promise<Park | null> {
  if (r.plan?.where !== "park") return null;
  const { away } = legPools(home, r.plan);
  const { sp, tick } = await poolState(client, away);
  const s = away.key.tickSpacing;
  const w = Math.max(s, ticksForPct(r.plan.parkWidthPct ?? 0.5));
  const range: [number, number] = [Math.max(minUsable(s), floorTo(tick - w, s)), Math.min(maxUsable(s), floorTo(tick + w, s) + s)];
  // about a thousandth of a dollar of each, and never a liquidity of zero
  const tiny = (t: Token) => 10 ** Math.max(0, t.decimals - 3) / (/^(WETH|ETH|WBTC|BTCB|BNB)$/.test(t.symbol) ? 1000 : 1);
  const L = Math.min(liquidityFor(sp, range[0], range[1], tiny(away.token0), true), liquidityFor(sp, range[0], range[1], tiny(away.token1), false));
  return { pool: away, range, liquidity: BigInt(Math.max(1000, Math.floor(L))), max0: BigInt(Math.ceil(tiny(away.token0) * 1.1)) + 10n, max1: BigInt(Math.ceil(tiny(away.token1) * 1.1)) + 10n };
}

/** What to swap so that there is a little of a token the parking position needs and the wallet lacks. */
async function parkTopUp(client: PublicClient, owner: `0x${string}`, home: Pool, park: Park, deadline: bigint): Promise<Step[]> {
  const steps: Step[] = [];
  for (const [t, need] of [[park.pool.token0, park.max0], [park.pool.token1, park.max1]] as const) {
    if (t.native || t.address === home.token0.address || t.address === home.token1.address) continue;
    const balance = await client.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
    if (balance >= need) continue;
    const from = park.pool.token0.address === t.address ? park.pool.token1 : park.pool.token0;
    const amount = (from.address === park.pool.token0.address ? park.max0 : park.max1) * 10n; // about a cent
    const [q] = await quotes(client, from, t, amount, [park.pool]);
    if (!q || q.out < need) throw new Error(`You need a little ${t.symbol} to open the second position.`);
    steps.push(...(await allowance(client, owner, from, CORE.swapRouter, amount)));
    steps.push({ label: `Swap a cent of ${from.symbol} for ${t.symbol}`, why: "The second position needs a trace of it.", call: swapCall(q, minOut(q.out, 100), owner, deadline) });
  }
  return steps;
}

// ------------------------------------------------------------------ minting

type MintPart = { pool: Pool; range: [number, number]; liquidity: bigint; max0: bigint; max1: bigint };
const KEY = { type: "tuple", components: [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }] } as const;
const keyOf = (p: Pool) => [p.key.currency0, p.key.currency1, p.key.fee, p.key.tickSpacing, p.key.hooks] as const;

function unlockData(actions: [number, `0x${string}`][]): `0x${string}` {
  return encodeAbiParameters(
    [{ type: "bytes" }, { type: "bytes[]" }],
    [encodePacked(actions.map(() => "uint8"), actions.map(([a]) => a)), actions.map(([, p]) => p)],
  );
}

const mintAction = (p: MintPart, owner: `0x${string}`): [number, `0x${string}`] => [
  ACTIONS.MINT_POSITION,
  encodeAbiParameters(
    [KEY, { type: "int24" }, { type: "int24" }, { type: "uint256" }, { type: "uint128" }, { type: "uint128" }, { type: "address" }, { type: "bytes" }],
    [keyOf(p.pool), p.range[0], p.range[1], p.liquidity, p.max0, p.max1, owner, "0x"],
  ),
];

/** One PositionManager call that mints these positions to the owner, pays for them and returns unused ETH. */
export function mintData(parts: MintPart[], owner: `0x${string}`, deadline: bigint): { data: `0x${string}`; value: bigint } {
  const currencies = [...new Set(parts.flatMap((p) => [p.pool.key.currency0, p.pool.key.currency1]))];
  const actions = parts.map((p) => mintAction(p, owner));
  for (const c of currencies) actions.push([ACTIONS.CLOSE_CURRENCY, encodeAbiParameters([{ type: "address" }], [c])]);
  const value = parts.filter((p) => p.pool.token0.native).reduce((s, p) => s + p.max0, 0n);
  if (value > 0n) actions.push([ACTIONS.SWEEP, encodeAbiParameters([{ type: "address" }, { type: "address" }], [ZERO, owner])]);
  return { data: posmCall("modifyLiquidities", [unlockData(actions), deadline]), value };
}

/** The wallet signs typed data. Two uses, both inside the one transaction that opens a position: letting Uniswap take the
 * tokens (Permit2), and approving an NFT that is only minted there (ETH pools: the NFT's plain `approve` refuses a
 * transaction that carries ETH). */
export type Sign = (typed: {
  domain: { name: string; chainId: number; verifyingContract: `0x${string}` };
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
}) => Promise<`0x${string}`>;

async function permitData(chainId: number, id: bigint, deadline: bigint, sign: Sign): Promise<`0x${string}`> {
  const nonce = BigInt(`0x${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("")}`);
  const signature = await sign({
    domain: { name: "Uniswap v4 Positions NFT", chainId, verifyingContract: posm },
    types: { Permit: [{ name: "spender", type: "address" }, { name: "tokenId", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
    primaryType: "Permit",
    message: { spender: pilot, tokenId: id, nonce, deadline },
  });
  return posmCall("permit", [pilot, id, deadline, nonce, signature]);
}

export type OpenInput = { pool: Pool; range: [number, number]; mix: Mix; rules?: Rules; adv: Advanced; owner: `0x${string}`; chainId: number };

function tokensNeeded(parts: { pool: Pool; max0: bigint; max1: bigint }[]): [Token, bigint][] {
  const need = new Map<string, [Token, bigint]>();
  for (const p of parts)
    for (const [t, a] of [[p.pool.token0, p.max0], [p.pool.token1, p.max1]] as const) need.set(t.address, [t, (need.get(t.address)?.[1] ?? 0n) + a]);
  return [...need.values()];
}

/** What comes before the position: allowances, the approvals its rule needs, and the swap. */
export async function beforeOpen(client: PublicClient, o: OpenInput, deadline: bigint, batched = false): Promise<Step[]> {
  const { owner, pool, mix } = o;
  const park = o.rules ? await parkFor(client, pool, o.rules) : null;
  const needs = await permit2Needs(client, owner, tokensNeeded(park ? [{ pool, ...mix }, park] : [{ pool, ...mix }]));
  const steps: Step[] = needs.steps;
  if (batched) steps.push(...permit2Approvals(needs.details)); // otherwise signed in openCalls
  if (mix.swap) {
    const { swap } = mix;
    steps.push(...(await allowance(client, owner, swap.tokenIn, CORE.swapRouter, swap.amountIn)));
    steps.push({ label: `Swap some ${swap.tokenIn.symbol} for ${swap.tokenOut.symbol}`, why: "The range needs both tokens.", call: swapCall(swap, swap.min, owner, deadline) });
  }
  if (park) steps.push(...(await parkTopUp(client, owner, pool, park, deadline)));
  if (o.rules) steps.push(...(await ruleApprovals(client, owner, pool, o.rules)));
  return steps;
}

/** The position and its rule, in one transaction: mint to the owner, approve Autopilot for that NFT, subscribe. If anybody
 * mints a position first, the number is another one and the whole transaction reverts; it can simply be sent again.
 * `batched`: part of a wallet batch (one confirmation for everything), where no signature is needed for ETH pools. */
export async function openCalls(client: PublicClient, o: OpenInput, deadline: bigint, sign: Sign, batched = false): Promise<Step[]> {
  const { owner, pool, mix, rules } = o;
  const home: MintPart = { pool, range: o.range, liquidity: mix.liquidity, max0: mix.max0, max1: mix.max1 };
  const park = rules ? await parkFor(client, pool, rules) : null;
  const parts = park ? [home, park] : [home];
  const mint = mintData(parts, owner, deadline);
  const { details } = batched ? { details: [] } : await permit2Needs(client, owner, tokensNeeded(parts));
  const first = details.length ? [await permit2Data(o.chainId, owner, details, deadline, sign)] : [];
  if (!rules) return [{ ...ASK.open, call: { to: posm, data: first.length ? posmCall("multicall", [[...first, mint.data]]) : mint.data, value: mint.value } }];
  const id = await client.readContract({ address: posm, abi: positionManagerAbi, functionName: "nextTokenId" });
  const ids = park ? [id, id + 1n] : [id];
  const subscribe = posmCall("subscribe", [id, pilot, configOf(pool, rules, o.range, o.adv, id + 1n)]);
  if (batched && mint.value > 0n)
    return [
      { label: "Open the position", call: { to: posm, data: mint.data, value: mint.value } },
      ...ids.map((i) => ({ label: "Allow Alucard to run its rule", call: { to: posm, data: posmCall("approve", [pilot, i]), value: 0n } })),
      { label: "Attach the rule", call: { to: posm, data: subscribe, value: 0n } },
    ];
  const approvals: `0x${string}`[] = [];
  for (const i of ids) approvals.push(mint.value > 0n ? await permitData(o.chainId, i, deadline, sign) : posmCall("approve", [pilot, i]));
  return [{ ...ASK.openWithStrategy, call: { to: posm, data: posmCall("multicall", [[...first, mint.data, ...approvals, subscribe]]), value: mint.value } }];
}

// ------------------------------------------------------------------ swapping and opening in one transaction

// Universal Router commands and placeholders
const CMD = { PERMIT2_TRANSFER_FROM: 0x02, PERMIT2_PERMIT_BATCH: 0x03, V4_SWAP: 0x10, V4_POSITION_MANAGER_CALL: 0x14 };
const ROUTER_ITSELF = "0x0000000000000000000000000000000000000002" as const;
const ADDR = { type: "address" } as const;
const UINT = { type: "uint256" } as const;

/** What a swap and a mint through the Universal Router take from the wallet: everything put in, of each token. */
export const swapOpenNeeds = (client: PublicClient, owner: `0x${string}`, pool: Pool, have0: bigint, have1: bigint) =>
  permit2Needs(client, owner, [[pool.token0, have0], [pool.token1, have1]], UNIVERSAL_ROUTER);

/** One transaction: swap, mint the position to the owner with what the swap gave, send back what is left over. The router
 * and the PositionManager keep nothing. The mint is sized for the least the swap may give (see planMix), and all of it
 * reverts if the price moves further than that. */
export async function swapOpenCall(client: PublicClient, o: OpenInput & { have0: bigint; have1: bigint }, deadline: bigint, sign: Sign): Promise<Step> {
  const { owner, pool, mix } = o;
  const swap = mix.swap!;
  const { details } = await swapOpenNeeds(client, owner, pool, o.have0, o.have1);
  const cmds: [number, `0x${string}`][] = [];
  if (details.length) {
    const { message, signature } = await signPermit2(o.chainId, details, UNIVERSAL_ROUTER, deadline, sign);
    const detail = { type: "tuple[]", name: "details", components: [{ name: "token", ...ADDR }, { name: "amount", type: "uint160" }, { name: "expiration", type: "uint48" }, { name: "nonce", type: "uint48" }] } as const;
    cmds.push([CMD.PERMIT2_PERMIT_BATCH, encodeAbiParameters([{ type: "tuple", components: [detail, { name: "spender", ...ADDR }, { name: "sigDeadline", ...UINT }] }, { type: "bytes" }], [message, signature])]);
  }

  const hops = hopsOf(swap);
  const one = swap.path.length === 1;
  const trade = one
    ? encodeAbiParameters(
        [{ type: "tuple", components: [{ ...KEY, name: "poolKey" }, { name: "zeroForOne", type: "bool" }, { name: "amountIn", type: "uint128" }, { name: "least", type: "uint128" }, { name: "hookData", type: "bytes" }] }],
        [{ poolKey: keyOf(swap.path[0]), zeroForOne: swap.tokenIn.address === swap.path[0].token0.address, amountIn: swap.amountIn, least: swap.min, hookData: "0x" }],
      )
    : encodeAbiParameters(
        [
          {
            type: "tuple",
            components: [
              { name: "currencyIn", ...ADDR },
              { name: "path", type: "tuple[]", components: [{ name: "intermediateCurrency", ...ADDR }, { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", ...ADDR }, { name: "hookData", type: "bytes" }] },
              { name: "amountIn", type: "uint128" },
              { name: "least", type: "uint128" },
            ],
          },
        ],
        [{ currencyIn: swap.tokenIn.address, path: hops, amountIn: swap.amountIn, least: swap.min }],
      );
  cmds.push([
    CMD.V4_SWAP,
    unlockData([
      [one ? ACTIONS.SWAP_EXACT_IN_SINGLE : ACTIONS.SWAP_EXACT_IN, trade],
      [ACTIONS.SETTLE, encodeAbiParameters([ADDR, UINT, { type: "bool" }], [swap.tokenIn.address, swap.amountIn, !swap.tokenIn.native])],
      // ETH stays in the router, which hands all of it on with the next call; a token goes straight to the PositionManager
      [ACTIONS.TAKE, encodeAbiParameters([ADDR, ADDR, UINT], [swap.tokenOut.address, swap.tokenOut.native ? ROUTER_ITSELF : posm, 0n])],
    ]),
  ]);
  // what was not swapped
  for (const [t, had] of [[pool.token0, o.have0], [pool.token1, o.have1]] as const) {
    const rest = had - (t.address === swap.tokenIn.address ? swap.amountIn : 0n);
    if (!t.native && rest > 0n) cmds.push([CMD.PERMIT2_TRANSFER_FROM, encodeAbiParameters([ADDR, ADDR, { type: "uint160" }], [t.address, posm, rest])]);
  }
  const currencies = [pool.key.currency0, pool.key.currency1];
  const mint = unlockData([
    mintAction({ pool, range: o.range, liquidity: mix.liquidity, max0: mix.max0, max1: mix.max1 }, owner),
    ...currencies.map((c): [number, `0x${string}`] => [ACTIONS.SETTLE, encodeAbiParameters([ADDR, UINT, { type: "bool" }], [c, 0n, false])]),
    ...currencies.map((c): [number, `0x${string}`] => [ACTIONS.SWEEP, encodeAbiParameters([ADDR, ADDR], [c, owner])]),
  ]);
  cmds.push([CMD.V4_POSITION_MANAGER_CALL, posmCall("modifyLiquidities", [mint, deadline])]);
  const data = encodeFunctionData({ abi: universalRouterAbi, functionName: "execute", args: [encodePacked(cmds.map(() => "uint8"), cmds.map(([c]) => c)), cmds.map(([, x]) => x), deadline] });
  return { ...ASK.swapOpen, call: { to: UNIVERSAL_ROUTER, data, value: pool.token0.native ? o.have0 : 0n } };
}

/** After a swap: the same plan at the price and with the tokens there are now. */
export async function remix(client: PublicClient, pool: Pool, range: [number, number], have0: bigint, have1: bigint, driftBps = driftFor(range)): Promise<Mix> {
  const { sp } = await poolState(client, pool);
  return { swap: null, ...mintable(sp, range, have0, have1, driftBps) };
}

/** Everything the wallet will be asked for, in order, so nobody is surprised. The same steps as open.ts takes;
 * none of the calls built here is sent, so their deadline is 0. */
export async function openAsks(client: PublicClient, o: OpenInput & { have0: bigint; have1: bigint }, batched: boolean): Promise<Ask[]> {
  if (batched) return [ASK.batch];
  const { owner, pool, mix, rules } = o;
  const asked = (steps: Step[]): Ask[] => steps.map(({ label, why, first }) => ({ label, why: why ?? "", first }));
  const park = rules ? await parkFor(client, pool, rules) : null;
  if (!mix.swap || !HAS_ROUTER) {
    const { details } = await permit2Needs(client, owner, tokensNeeded(park ? [{ pool, ...mix }, park] : [{ pool, ...mix }]));
    // a transaction that carries ETH cannot also approve the new NFTs: those are signed for
    const nfts = rules && (pool.token0.native || park?.pool.token0.native) ? (park ? 2 : 1) : 0;
    return [...asked(await beforeOpen(client, o, 0n)), ...(details.length ? [ASK.sign] : []), ...Array<Ask>(nfts).fill(ASK.signNft), rules ? ASK.openWithStrategy : ASK.open];
  }
  const needs = await swapOpenNeeds(client, owner, pool, o.have0, o.have1);
  const asks: Ask[] = [...asked(needs.steps), ...(needs.details.length ? [ASK.sign] : []), ASK.swapOpen];
  if (!rules) return asks;
  asks.push(...asked(await ruleApprovals(client, owner, pool, rules)));
  if (park) {
    const more = await permit2Needs(client, owner, tokensNeeded([park]));
    asks.push(...asked([...more.steps, ...(await parkTopUp(client, owner, pool, park, 0n))]).filter((a) => !asks.some((b) => b.label === a.label)));
    if (more.details.length) asks.push(ASK.sign);
    if (park.pool.token0.native) asks.push(ASK.second);
  }
  return [...asks, ASK.attach];
}

// ------------------------------------------------------------------ positions that exist already

export type AttachInput = { id: bigint; pool: Pool; range: [number, number]; rules: Rules; adv: Advanced; owner: `0x${string}`; chainId: number; subscriber: `0x${string}`; parkId?: bigint };

/** Put a rule on a position the owner has, or change the one it has. `parkId`: the second position, when there is one. */
export async function attachCalls(client: PublicClient, o: AttachInput, deadline: bigint, sign: Sign, batched = false): Promise<Step[]> {
  const { owner, pool, rules } = o;
  const steps = await ruleApprovals(client, owner, pool, rules);
  const park = o.parkId ? null : await parkFor(client, pool, rules);
  const calls: `0x${string}`[] = [];
  const parkId = park ? await client.readContract({ address: posm, abi: positionManagerAbi, functionName: "nextTokenId" }) : o.parkId;
  let value = 0n;
  if (park) {
    const needs = await permit2Needs(client, owner, tokensNeeded([park]));
    steps.push(...needs.steps, ...(batched ? permit2Approvals(needs.details) : []), ...(await parkTopUp(client, owner, pool, park, deadline)));
    if (!batched && needs.details.length) calls.push(await permit2Data(o.chainId, owner, needs.details, deadline, sign));
    const m = mintData([park], owner, deadline);
    value = m.value;
    calls.push(m.data);
    // a transaction with ETH cannot carry the plain approvals below: it goes first, on its own
    if (value > 0n) steps.push({ ...ASK.second, call: { to: posm, data: posmCall("multicall", [calls.splice(0)]), value } });
  }
  const all = await client.readContract({ address: posm, abi: positionManagerAbi, functionName: "isApprovedForAll", args: [owner, pilot] });
  for (const i of [o.id, ...(parkId ? [parkId] : [])]) {
    const fresh = park && i === parkId;
    const approved = fresh ? ZERO : (await client.readContract({ address: posm, abi: positionManagerAbi, functionName: "getApproved", args: [i] })).toLowerCase();
    // the contract accepts nobody else approved for one position alone (Steps.checkNeeds)
    const ok = approved === pilot.toLowerCase() || (all && approved === ZERO);
    if (!ok) calls.push(posmCall("approve", [pilot, i]));
  }
  // a position has one subscriber at a time: an earlier one (our old rule, or another app) is replaced
  if (o.subscriber !== ZERO) calls.push(posmCall("unsubscribe", [o.id]));
  // ... and nobody may follow the second one: it would run in the middle of our runs
  if (o.parkId && (await client.readContract({ address: posm, abi: positionManagerAbi, functionName: "subscriber", args: [o.parkId] })) !== ZERO)
    calls.push(posmCall("unsubscribe", [o.parkId]));
  // "fees earn less than" counts from now: fees earned before the rule go to the owner first
  // (a hidden plan always starts like that, so that it does not say whether it uses that condition)
  if (isApr(rules.down) || isApr(rules.up) || asksPlans(rules)) calls.push(posmCall("modifyLiquidities", [collectData(o.id, pool, owner), deadline]));
  calls.push(posmCall("subscribe", [o.id, pilot, configOf(pool, rules, o.range, o.adv, parkId)]));
  steps.push({ ...(o.subscriber.toLowerCase() === pilot.toLowerCase() ? ASK.change : ASK.attach), call: { to: posm, data: calls.length === 1 ? calls[0] : posmCall("multicall", [calls]), value: 0n } });
  return steps;
}

const asksPlans = (r: Rules) => !!CORE.sealedPlans && conditionOf(r)?.toLowerCase() === CORE.sealedPlans.toLowerCase();

/** End a rule: the position stays as it is. */
export const endCall = (id: bigint): Call => ({ to: posm, data: posmCall("unsubscribe", [id]), value: 0n });

/** Close positions at Uniswap: everything in them, with the fees, to the owner. Also ends their rules. */
/** The least a withdrawal may give of each token: what the position holds if the price moves `bps` either way before it is
 * mined (Uniswap's own app does the same). Without it, someone could push the price just before and take the difference. */
export async function burnMins(client: PublicClient, id: bigint, pool: Pool, bps = 50): Promise<[bigint, bigint]> {
  const [{ sp }, [, info], L] = await Promise.all([
    poolState(client, pool),
    client.readContract({ address: posm, abi: positionManagerAbi, functionName: "getPoolAndPositionInfo", args: [id] }),
    client.readContract({ address: posm, abi: positionManagerAbi, functionName: "getPositionLiquidity", args: [id] }),
  ]);
  const [tl, tu] = [Number(BigInt.asIntN(24, info >> 8n)), Number(BigInt.asIntN(24, info >> 32n))];
  const [least0] = amountsFor(sp * Math.sqrt(1 + bps / 10_000), tl, tu, Number(L)); // token0 is fewest at the highest price
  const [, least1] = amountsFor(sp * Math.sqrt(1 - bps / 10_000), tl, tu, Number(L));
  const floor = (x: number) => BigInt(Math.max(0, Math.floor(x * 0.99999))); // room for the float maths
  return [floor(least0), floor(least1)];
}

/** Take a position's fees out to its owner. */
const collectData = (id: bigint, pool: Pool, owner: `0x${string}`) =>
  unlockData([
    [ACTIONS.DECREASE_LIQUIDITY, encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint128" }, { type: "uint128" }, { type: "bytes" }], [id, 0n, 0n, 0n, "0x"])],
    [ACTIONS.TAKE_PAIR, encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "address" }], [pool.key.currency0, pool.key.currency1, owner])],
  ]);

export function closeCall(parts: { id: bigint; pool: Pool; mins?: [bigint, bigint] }[], owner: `0x${string}`, deadline: bigint): Call {
  const actions: [number, `0x${string}`][] = parts.flatMap(({ id, pool, mins = [0n, 0n] }) => [
    [ACTIONS.BURN_POSITION, encodeAbiParameters([{ type: "uint256" }, { type: "uint128" }, { type: "uint128" }, { type: "bytes" }], [id, mins[0], mins[1], "0x"])] as [number, `0x${string}`],
    [ACTIONS.TAKE_PAIR, encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "address" }], [pool.key.currency0, pool.key.currency1, owner])] as [number, `0x${string}`],
  ]);
  return { to: posm, data: posmCall("modifyLiquidities", [unlockData(actions), deadline]), value: 0n };
}
