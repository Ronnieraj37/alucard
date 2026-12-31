// What anyone can check about the hidden parts, without a wallet and without trusting this app: read from the chain, by the
// Proof page and by `npm run verify:bnb`. The recorded run is made by `npm run prove:live` (scripts/bot/live-proof.ts).
import { type Abi, type Hex, type PublicClient } from "viem";
import { privateLensAbi } from "./generated/abis";
import recorded from "./generated/proof.json";
import { CORE } from "./pools";
import { ACL, PRIVATE } from "./private";

export type ProofStep = { what: string; tx: Hex };
export type ProofRun = {
  title: string;
  /** Our own test, so we can say what was hidden. */
  secret: string;
  /** From the question's block to the block that acted on the answer, in seconds. */
  seconds: number;
  handles: Hex[]; // its encrypted numbers
  steps: ProofStep[];
};
export type ProofFile = { chainId: number; recordedAt: string; plans: Hex; runs: ProofRun[] };

/** The run recorded for this deployment, if there is one. */
export const PROOF = ((p: ProofFile | null) => (p && PRIVATE && p.plans.toLowerCase() === PRIVATE.plans.toLowerCase() ? p : null))(recorded as unknown as ProofFile | null);

export type Check = { ok: boolean; what: string; href?: { tx?: Hex; address?: Hex } };
const aclAbi = [
  { type: "function", name: "isAllowedForDecryption", stateMutability: "view", inputs: [{ name: "h", type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "persistAllowed", stateMutability: "view", inputs: [{ name: "h", type: "bytes32" }, { name: "who", type: "address" }], outputs: [{ type: "bool" }] },
] as const;
const getter = (name: string) => [{ type: "function", name, stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }] as const satisfies Abi;
/** EIP-1967: where a proxy keeps the address of its code. Empty in a contract that cannot be upgraded. */
const PROXY_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
/** Nobody in particular: what this address may read, everybody may. */
const STRANGER = "0x000000000000000000000000000000000000dEaD";

/** Every check, one by one, so that a page can show them as they come in. */
export async function* checks(client: PublicClient, proof: ProofFile | null = PROOF): AsyncGenerator<Check> {
  const at: [string, Hex][] = [
    ["Hidden plans", PRIVATE!.plans],
    ["Hidden orders", PRIVATE!.orders],
    ["Hidden loan levels", PRIVATE!.health],
    ["Who may ask", PRIVATE!.keepers],
  ];
  for (const [name, address] of at) {
    const [code, proxy] = await Promise.all([client.getCode({ address }), client.getStorageAt({ address, slot: PROXY_SLOT })]);
    yield { ok: (code?.length ?? 0) > 4 && BigInt(proxy ?? "0x0") === 0n, what: `${name}: the code is there, and it is no proxy, so it cannot be changed`, href: { address } };
  }
  const same = async (address: Hex, name: string, want: Hex) => (await client.readContract({ address, abi: getter(name), functionName: name })).toLowerCase() === want.toLowerCase();
  yield { ok: await same(PRIVATE!.plans, "pilot", CORE.autopilot), what: "Hidden plans run on the same Autopilot as public ones", href: { address: CORE.autopilot } };
  yield { ok: (await Promise.all([PRIVATE!.plans, PRIVATE!.orders, PRIVATE!.health].map((a) => same(a, "keepers", PRIVATE!.keepers)))).every(Boolean), what: "All three ask the same list who may check" };

  // the newest hidden things of anyone: what does the public get of them?
  const handles = await newest(client);
  for (const { what, handle } of handles) {
    const [all, one] = await Promise.all([
      client.readContract({ address: ACL, abi: aclAbi, functionName: "isAllowedForDecryption", args: [handle] }),
      client.readContract({ address: ACL, abi: aclAbi, functionName: "persistAllowed", args: [handle, STRANGER] }),
    ]);
    yield { ok: !all && !one, what: `${what}: Zama's access list refuses the public and a stranger`, href: { address: ACL } };
  }
  if (!proof) return;
  for (const run of proof.runs) {
    const open = await Promise.all(run.handles.map((h) => client.readContract({ address: ACL, abi: aclAbi, functionName: "isAllowedForDecryption", args: [h] })));
    yield { ok: open.length > 0 && !open.some(Boolean), what: `${run.title}: all ${open.length} of its numbers are still unreadable, after it acted` };
    for (const s of run.steps) {
      const r = await client.getTransactionReceipt({ hash: s.tx }).catch(() => null);
      yield { ok: r?.status === "success", what: s.what, href: { tx: s.tx } };
    }
  }
}

/** One encrypted number each of the newest hidden order and the newest hidden plan. */
async function newest(client: PublicClient): Promise<{ what: string; handle: Hex }[]> {
  const out: { what: string; handle: Hex }[] = [];
  const one = async (what: string, address: Hex, functionName: string, args: readonly unknown[], input: readonly { type: string }[], size?: number) => {
    const abi = [{ type: "function", name: functionName, stateMutability: "view", inputs: input.map((i, k) => ({ name: `a${k}`, ...i })), outputs: [{ type: size ? `bytes32[${size}]` : "bytes32[]" }] }] as const;
    const list = (await client.readContract({ address, abi: abi as unknown as Abi, functionName, args }).catch(() => [])) as Hex[];
    if (list.length) out.push({ what, handle: list[0] });
  };
  const count = await client.readContract({ address: PRIVATE!.orders, abi: [{ type: "function", name: "count", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }] as const, functionName: "count" });
  if (count > 0n) await one(`Order #${count}`, PRIVATE!.orders, "stepsOf", [count], [{ type: "uint256" }], 9);
  const total = await client.readContract({ address: CORE.autopilot, abi: [{ type: "function", name: "count", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }] as const, functionName: "count" });
  const plans = await client.readContract({ address: PRIVATE!.lens, abi: privateLensAbi, functionName: "plans", args: [PRIVATE!.plans, total > 50n ? total - 50n : 0n, 50n] });
  const last = plans.filter((p) => p.plan > 0n).sort((a, b) => Number(b.plan - a.plan))[0];
  if (last) await one(`The hidden plan of position #${last.id}`, PRIVATE!.plans, "levelsOf", [last.owner, last.id], [{ type: "address" }, { type: "uint256" }]);
  return out;
}
