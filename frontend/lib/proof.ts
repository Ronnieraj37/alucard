// What anyone can check about the hidden parts, without a wallet and without trusting this app: read from the chain, by the
// Proof page and by `npm run verify:bnb`. The recorded run is made by `npm run prove:live` (scripts/bot/live-proof.ts). The
// file only says where to look: what a step claims has to be in its transaction, by the right contract, about the right number.
import { type Abi, type Hex, type PublicClient, parseEventLogs } from "viem";
import { autopilotAbi, hiddenOrdersAbi, privateLensAbi, sealedPlansAbi } from "./generated/abis";
import recorded from "./generated/proof.json";
import { CORE } from "./pools";
import { ACL, PRIVATE, orderHandles, planHandles } from "./private";

/** `event`: what the contract must have said in it. `args`: what that event must say, besides the number of the order or plan. */
export type ProofStep = { what: string; tx: Hex; event: "Placed" | "PlanSealed" | "RuleSet" | "Asked" | "Answered" | "Filled" | "Ran"; args?: Record<string, string | number | boolean> };
export type ProofRun = {
  kind: "order" | "plan";
  id: string;
  owner: Hex;
  /** Our own test, so we can say what was hidden. */
  secret: string;
  /** From the question's block to the block that acted on the answer. */
  seconds: number;
  steps: ProofStep[];
};
export type ProofFile = { chainId: number; recordedAt: string; plans: Hex; runs: ProofRun[] };
export const titleOf = (r: ProofRun) => `${r.kind === "order" ? "Order" : "Position"} #${r.id}`;

/** The run recorded for this deployment, if there is one. */
export const PROOF = ((p: ProofFile | null) => (p && PRIVATE && p.plans.toLowerCase() === PRIVATE.plans.toLowerCase() ? p : null))(recorded as unknown as ProofFile | null);

export type Check = { ok: boolean; what: string; href?: { tx?: Hex; address?: Hex } };
const aclAbi = [
  { type: "function", name: "isAllowedForDecryption", stateMutability: "view", inputs: [{ name: "h", type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "persistAllowed", stateMutability: "view", inputs: [{ name: "h", type: "bytes32" }, { name: "who", type: "address" }], outputs: [{ type: "bool" }] },
] as const;
const countAbi = [{ type: "function", name: "count", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }] as const;
const getter = (name: string) => [{ type: "function", name, stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }] as const satisfies Abi;
/** EIP-1967: where a proxy keeps the address of its code, or of who gives it. Both empty: it is not one of those. */
const PROXY_SLOTS = ["0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc", "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50"] as const;
/** Nobody in particular: what this address may read, everybody may. */
const STRANGER = "0x000000000000000000000000000000000000dEaD";

const bad = (what: string) => (): Check => ({ ok: false, what: `${what}: could not be read just now` });

/** Every check, one by one, so that a page can show them as they come in. */
export async function* checks(client: PublicClient, proof: ProofFile | null = PROOF): AsyncGenerator<Check> {
  const at: [string, Hex][] = [
    ["Hidden plans", PRIVATE!.plans],
    ["Hidden orders", PRIVATE!.orders],
    ["Hidden loan levels", PRIVATE!.health],
    ["Who may ask", PRIVATE!.keepers],
  ];
  for (const [name, address] of at) {
    const [code, ...slots] = await Promise.all([client.getCode({ address }), ...PROXY_SLOTS.map((slot) => client.getStorageAt({ address, slot }))]);
    yield { ok: (code?.length ?? 0) > 4 && slots.every((s) => BigInt(s ?? "0x0") === 0n), what: `${name}: the contract is there, and not behind an upgradeable proxy`, href: { address } };
  }
  const same = async (address: Hex, name: string, want: Hex) => (await client.readContract({ address, abi: getter(name), functionName: name })).toLowerCase() === want.toLowerCase();
  yield { ok: await same(PRIVATE!.plans, "pilot", CORE.autopilot), what: "Hidden plans run on the same Autopilot as public ones", href: { address: CORE.autopilot } };
  yield { ok: (await Promise.all([PRIVATE!.plans, PRIVATE!.orders, PRIVATE!.health].map((a) => same(a, "keepers", PRIVATE!.keepers)))).every(Boolean), what: "All three ask the same list who may check" };

  // the newest hidden things of anyone: what does the public get of them?
  const done = new Set<string>();
  const orders = await client.readContract({ address: PRIVATE!.orders, abi: countAbi, functionName: "count" });
  if (orders > 0n) {
    done.add(`Order #${orders}`);
    yield await refused(client, `Order #${orders}`, () => orderHandles(client, orders));
  }
  const total = await client.readContract({ address: CORE.autopilot, abi: countAbi, functionName: "count" });
  const plans = await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "plans", args: [PRIVATE!.plans, total > 50n ? total - 50n : 0n, 50n] });
  const last = plans.filter((p) => p.plan > 0n).sort((a, b) => Number(b.plan - a.plan))[0];
  if (last) yield await refused(client, `The hidden plan of position #${last.id}`, () => planHandles(client, last.owner, last.id));

  if (!proof) return;
  yield { ok: proof.chainId === (await client.getChainId()), what: "The recorded run is of this chain" };
  for (const run of proof.runs) {
    const id = BigInt(run.id);
    if (!done.has(titleOf(run))) yield await refused(client, `${titleOf(run)}, after it acted`, () => (run.kind === "order" ? orderHandles(client, id) : planHandles(client, run.owner, id)));
    for (const s of run.steps) yield await stepHolds(client, id, run, s).catch(bad(s.what));
  }
}

/** Whether Zama's access list refuses every number of an order or plan, to the public and to a stranger. */
async function refused(client: PublicClient, what: string, handles: () => Promise<Hex[]>): Promise<Check> {
  try {
    const list = await handles();
    const may = await client.multicall({
      allowFailure: false,
      contracts: list.flatMap((h) => [
        { address: ACL, abi: aclAbi, functionName: "isAllowedForDecryption", args: [h] } as const,
        { address: ACL, abi: aclAbi, functionName: "persistAllowed", args: [h, STRANGER] } as const,
      ]),
    });
    return { ok: list.length > 0 && list.every((h) => BigInt(h) !== 0n) && !may.some(Boolean), what: `${what}: Zama's access list refuses all ${list.length} numbers, to the public and to a stranger`, href: { address: ACL } };
  } catch {
    return bad(what)();
  }
}

/** A step is what its transaction did: the event it claims, from the contract it should come from, about this order or plan. */
async function stepHolds(client: PublicClient, id: bigint, run: ProofRun, s: ProofStep): Promise<Check> {
  const [address, abi] = s.event === "RuleSet" || s.event === "Ran" ? [CORE.autopilot, autopilotAbi as Abi] : run.kind === "order" ? [PRIVATE!.orders, hiddenOrdersAbi as Abi] : [PRIVATE!.plans, sealedPlansAbi as Abi];
  const receipt = await client.getTransactionReceipt({ hash: s.tx });
  const said = parseEventLogs({ abi, eventName: s.event, logs: receipt.logs.filter((l) => l.address.toLowerCase() === address.toLowerCase()) }) as unknown as { args: Record<string, unknown> }[];
  const wants = Object.entries(s.args ?? {});
  const ok = receipt.status === "success" && said.some(({ args }) => (args.id ?? args.positionId) === id && wants.every(([k, v]) => String(args[k]).toLowerCase() === String(v).toLowerCase()));
  return { ok, what: s.what, href: { tx: s.tx } };
}
