// Are the contracts the app points at the ones in src/? Compares their code on the chain with what `forge build` made,
// leaving out what is only known at deployment: immutables, and the address of the Steps library.
//   forge build src && (cd frontend && npm run check:live)
import { readFileSync } from "node:fs";
import { type Hex, createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";

type Refs = Record<string, { start: number; length: number }[]>;
type Artifact = { deployedBytecode: { object: string; immutableReferences?: Refs; linkReferences?: Record<string, Refs> } };

const root = new URL("../../", import.meta.url);
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const client = createPublicClient({ chain: sepolia, transport: http(process.env.RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com") });
const at = read<Record<"autopilot" | "ruleBook" | "prices" | "scanner", Hex>>("deployments/sepolia-v2.json");

let different = 0;
/** Compare one contract; returns the library address it was linked with. */
async function compare(name: string, address: Hex): Promise<Hex | undefined> {
  const { object, immutableReferences = {}, linkReferences = {} } = read<Artifact>(`out/${name}.sol/${name}.json`).deployedBytecode;
  const live = ((await client.getCode({ address })) ?? "0x").slice(2);
  const links = Object.values(linkReferences).flatMap((file) => Object.values(file).flat());
  const hide = [...Object.values(immutableReferences).flat(), ...links];
  if (name === "Steps") hide.push({ start: 1, length: 20 }); // a library keeps its own address, so it is never called directly
  const plain = (code: string) => hide.reduce((c, { start, length }) => c.slice(0, start * 2) + "0".repeat(length * 2) + c.slice((start + length) * 2), code);
  const same = plain(live) === plain(object.replace(/^0x/, ""));
  if (!same) different++;
  console.log(`${same ? "same     " : "DIFFERENT"} ${name} ${address}`);
  return links[0] && `0x${live.slice(links[0].start * 2, links[0].start * 2 + 40)}`;
}

const steps = await compare("Autopilot", at.autopilot);
await Promise.all([compare("RuleBook", at.ruleBook), compare("Prices", at.prices), compare("Scanner", at.scanner), compare("Steps", steps!)]);
if (different) {
  console.error("The contracts on Sepolia are not the ones in src/: deploy them again, or say so in deployments/README.md.");
  process.exit(1);
}
