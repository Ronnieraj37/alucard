// Shared by the v2 bots: which chain, the clients, and sending a transaction safely.
import { createPublicClient, createWalletClient, http, type Account, type Hex, type PublicClient, type WalletClient } from "viem";
import { nonceManager, privateKeyToAccount } from "viem/accounts";
import { CHAIN, CHAIN_ID, rpcUrl } from "../../lib/chain";
import { errorName, firstLine } from "../../lib/errors";
import { CORE } from "../../lib/pools";

export type Env = { client: PublicClient; wallet: WalletClient | null; account: Account | null; testnet: boolean; chainId: number };

/** `key` empty = read only. The RPC address may hold an API key: it is never printed. */
export function env(key: string | undefined, rpc = process.env.RPC_URL ?? rpcUrl()): Env {
  if (!CORE.autopilot) throw new Error(`v2 is not deployed on chain ${CHAIN_ID}: run script/Deploy.s.sol, then npm run sync`);
  const client = createPublicClient({ chain: CHAIN, transport: http(rpc), pollingInterval: 1_000 }) as PublicClient;
  const account = key ? privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex, { nonceManager }) : null;
  const wallet = account ? createWalletClient({ account, chain: CHAIN, transport: http(rpc) }) : null;
  return { client, wallet, account, testnet: !!CHAIN.testnet, chainId: CHAIN_ID };
}

/** The contract's own reason for a failed call, or the first line of the message (never the RPC address). */
export const reason = (e: unknown): string => errorName(e) ?? firstLine(e);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
