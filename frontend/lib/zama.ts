// Zama's encryption, for the prices and levels only their owner may read. Values are encrypted on this device for one
// contract and one wallet; Zama's service only ever sees the encrypted form and proves that it is well made.
//
// Loaded when it is first needed: it brings WebAssembly, which the rest of the app does without.
import { type Hex, type PublicClient, type WalletClient } from "viem";
import { CHAIN_ID, rpcUrl } from "./chain";

type Sdk = import("@zama-fhe/sdk").ZamaSDK;
/** What an encrypted input is on its way to a contract. */
export type Sealed = { handles: Hex[]; proof: Hex };
/** An answer made public, with the signatures of Zama's key holders: a yes or no (1 or 0), or for an order how much is due. */
export type Answer = { value: bigint; proof: Hex };
const number = (v: unknown) => (typeof v === "boolean" ? (v ? 1n : 0n) : BigInt(v as bigint));

let made: { sdk: Sdk; who: string } | null = null;

async function sdkFor(client: PublicClient, wallet: WalletClient): Promise<Sdk> {
  const who = wallet.account?.address ?? "";
  if (made?.who === who) return made.sdk;
  const [{ ZamaSDK }, { createConfig }, { bscTestnet }] = await Promise.all([import("@zama-fhe/sdk"), import("@zama-fhe/sdk/viem"), import("@zama-fhe/sdk/chains")]);
  if (CHAIN_ID !== bscTestnet.id) throw new Error("Hidden prices work on BNB Chain's testnet only.");
  const chain = { ...bscTestnet, network: rpcUrl() };
  // proofs are built in a worker in the browser, and in this process in the bot
  const relayer = typeof window === "undefined" ? (await import("@zama-fhe/sdk/node")).node() : (await import("@zama-fhe/sdk/web")).web();
  const config = createConfig({ chains: [chain], publicClient: client, walletClient: wallet, relayers: { [chain.id]: relayer } } as unknown as Parameters<typeof createConfig>[0]);
  made?.sdk.dispose();
  made = { sdk: new ZamaSDK(config), who };
  return made.sdk;
}

/** Encrypt numbers for `contract`, usable only in a transaction from this wallet. */
export async function seal(client: PublicClient, wallet: WalletClient, contract: Hex, values: bigint[], type: "euint64" | "euint32" = "euint64"): Promise<Sealed> {
  const sdk = await sdkFor(client, wallet);
  const r = await sdk
    .encrypt({ values: values.map((value) => ({ type, value })), contractAddress: contract, userAddress: wallet.account!.address })
    .catch((e: unknown) => {
      throw new Error("Zama's encryption service did not answer. Nothing was sent: try again.", { cause: e });
    });
  return { handles: [...r.encryptedValues] as Hex[], proof: r.inputProof };
}

/** Read encrypted numbers of one's own, or of an `owner` who lets this wallet read theirs. The wallet signs once; nothing is
 * sent. */
export async function reveal(client: PublicClient, wallet: WalletClient, contract: Hex, handles: Hex[], owner?: Hex): Promise<bigint[]> {
  const sdk = await sdkFor(client, wallet);
  const ask = handles.map((encryptedValue) => ({ encryptedValue, contractAddress: contract }));
  const guest = owner && owner.toLowerCase() !== wallet.account!.address.toLowerCase();
  const out = guest ? await sdk.decryption.delegatedDecryptValues(ask, owner) : await sdk.decryption.decryptValues(ask);
  return handles.map((h) => BigInt(out[h as keyof typeof out] as bigint));
}

/** The answer to a question only this wallet may read (its owner named a keeper). Proves nothing to a contract. */
export async function peek(client: PublicClient, wallet: WalletClient, contract: Hex, handle: Hex): Promise<bigint> {
  const sdk = await sdkFor(client, wallet);
  const out = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: contract }]);
  return number(out[handle as keyof typeof out]);
}

/** The public answer to a question that was asked on the chain. */
export async function answer(client: PublicClient, wallet: WalletClient, handle: Hex): Promise<Answer> {
  const sdk = await sdkFor(client, wallet);
  const r = await sdk.decryption.decryptPublicValues([handle]);
  return { value: number(r.clearValues[handle as keyof typeof r.clearValues]), proof: r.decryptionProof };
}
