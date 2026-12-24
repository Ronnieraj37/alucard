"use client";

import { useQueryClient } from "@tanstack/react-query";
import { withHeadroom } from "@/lib/gas";
import { useCallback, useRef, useState } from "react";
import { encodeFunctionData } from "viem";
import { useAccount, useBalance, useConfig, usePublicClient, useReadContract, useSendTransaction, useSwitchChain } from "wagmi";
import { getCapabilities, sendCalls, waitForCallsStatus } from "wagmi/actions";
import { type Ask, type Step } from "./autopilot";
import { CHAIN, CHAIN_ID, GAS_FAUCETS, NATIVE } from "./chain";
import { errorName, firstLine } from "./errors";
import { faucetAbi, testTokenAbi } from "./generated/abis";
import { HUMAN_ERRORS } from "./human";
import { CORE, type Token } from "./pools";
import { toast } from "@/components/Toasts";

export type TxState = {
  busy: boolean;
  message: string | null;
  error: string | null;
  hash: string | null;
  list?: { asks: Ask[]; at: number; sent: boolean }; // what the wallet is asked for, and where we are
};

/** Move the list on to this question. One that was not foreseen is put in where it comes. */
function arrive(list: TxState["list"], ask: Ask): TxState["list"] {
  if (!list) return undefined;
  const at = list.at + (list.sent ? 1 : 0);
  const i = list.asks.findIndex((a, k) => k >= at && a.label === ask.label);
  if (i >= 0) return { asks: list.asks, at: i, sent: false };
  return { asks: [...list.asks.slice(0, at), ask, ...list.asks.slice(at)], at, sent: false };
}

/** Once a transaction is sent, any trouble while waiting for it (a timeout, the network not answering) means it may still
 * go through: never say it failed, or the user sends a second one. */
export const SENT_NOT_CONFIRMED = "It was sent, but the network has not confirmed it yet. Look at it in your wallet before you try again.";
function notYet(e: unknown): never {
  if ((e as Error)?.message === CANCELLED || (e as Error)?.message === REPLACED) throw e;
  throw new Error(SENT_NOT_CONFIRMED);
}
const CANCELLED = "You cancelled it in your wallet.";
const REPLACED = "Your wallet replaced it with another transaction, so it did not run.";

/** Run one or more writes in order, waiting for each to be mined, with a plain status line for the user. */
export function useTx() {
  const client = usePublicClient({ chainId: CHAIN_ID });
  const config = useConfig();
  const queries = useQueryClient();
  const { sendTransactionAsync } = useSendTransaction();
  const { address, connector, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const [state, setState] = useState<TxState>({ busy: false, message: null, error: null, hash: null });
  // a list on the page already says how each step goes: it gets one notice, at the end
  const listed = useRef<{ hash?: string } | null>(null);

  /** One step (see lib/autopilot): simulated first, so a step that would fail never opens the wallet. A run can take another path
   * once the price moves, so the gas limit gets room over that estimate; only the gas used is paid. */
  const sendStep = useCallback(
    async ({ label, why, call }: Step) => {
      setState((s) => ({ ...s, busy: true, message: `${label}: confirm in your wallet…`, error: null, list: arrive(s.list, { label, why: why ?? "" }) }));
      const gas = withHeadroom(await client!.estimateGas({ account: address, ...call }));
      // from the account and on the chain the flow began with: if the wallet was switched meanwhile, it stops here
      const hash = await sendTransactionAsync({ ...call, gas, account: address, chainId: CHAIN_ID as never });
      setState((s) => ({ ...s, message: `${label}: waiting for the block…`, hash, list: s.list && { ...s.list, sent: true } }));
      const id = listed.current ? undefined : toast({ tone: "pending", title: `${label}: submitted`, body: "Waiting for the block…", hash });
      // a wallet can speed a transaction up (same call, fine), or cancel or replace it (another call: ours did not run)
      let swapped: string | null = null;
      const receipt = await client!
        .waitForTransactionReceipt({ hash, timeout: 600_000, onReplaced: (r) => (swapped = r.reason === "repriced" ? null : r.reason === "cancelled" ? CANCELLED : REPLACED) })
        .catch((e) => {
          if (!listed.current) toast({ id, tone: "error", title: `${label}: not confirmed yet`, body: SENT_NOT_CONFIRMED, hash });
          return notYet(e);
        });
      if (swapped) {
        if (!listed.current) toast({ id, tone: "error", title: `${label}: not run`, body: swapped, hash: receipt.transactionHash });
        throw new Error(swapped);
      }
      const ok = receipt.status === "success";
      const mined = receipt.transactionHash; // a sped-up transaction is mined under its new hash
      if (listed.current && ok) listed.current.hash = mined;
      else toast({ id, tone: ok ? "ok" : "error", title: `${label}: ${ok ? "confirmed" : "failed on-chain"}`, hash: mined });
      if (!ok) throw new Error(`${label} failed on-chain`);
      return receipt;
    },
    [address, client, sendTransactionAsync],
  );

  /** Whether this wallet can send several steps as one transaction, all or nothing (EIP-5792). */
  const canBatch = useCallback(async () => {
    if (connector?.id === "walletConnect") return false; // on a phone every question opens the wallet app, this one too
    try {
      const c = (await getCapabilities(config, { chainId: CHAIN_ID as never })) as { atomic?: { status?: string } };
      return c?.atomic?.status === "supported" || c?.atomic?.status === "ready";
    } catch {
      return false;
    }
  }, [config, connector]);

  /** Every step in one confirmation: all of them happen, or none. */
  const sendBatch = useCallback(
    async (label: string, steps: Step[]) => {
      setState((s) => ({ ...s, busy: true, message: `${label}: confirm in your wallet…`, error: null }));
      const { id } = await sendCalls(config, { account: address, calls: steps.map((s) => s.call), forceAtomic: true, chainId: CHAIN_ID as never });
      setState((s) => ({ ...s, message: "Sent. Waiting for the network…" }));
      const slow = setTimeout(() => setState((s) => ({ ...s, message: "Still waiting. Check the request in your wallet…" })), 45_000);
      const r = await waitForCallsStatus(config, { id, timeout: 600_000 })
        .catch((e) => {
          if (!listed.current) toast({ tone: "error", title: `${label}: not confirmed yet`, body: SENT_NOT_CONFIRMED });
          return notYet(e);
        })
        .finally(() => clearTimeout(slow));
      const hash = r.receipts?.at(-1)?.transactionHash;
      const ok = r.status === "success";
      toast({ tone: ok ? "ok" : "error", title: `${label}: ${ok ? "confirmed" : "failed on-chain"}`, hash });
      if (!ok) throw new Error(`${label} failed on-chain`);
      return r.receipts ?? [];
    },
    [address, config],
  );

  /** Show the whole list of what the wallet will ask. */
  const plan = useCallback((asks: (Ask | Step)[]) => {
    listed.current = asks.length > 1 ? {} : null;
    setState((s) => ({ ...s, busy: true, error: null, list: { asks: asks.map((a) => ({ label: a.label, why: a.why ?? "" })), at: 0, sent: false } }));
  }, []);
  /** The same for a signature, which is not a transaction. */
  const signing = useCallback(async <T,>(ask: Ask, go: () => Promise<T>): Promise<T> => {
    setState((s) => ({ ...s, message: `${ask.label}: confirm in your wallet…`, list: arrive(s.list, ask) }));
    const signed = await go();
    setState((s) => ({ ...s, list: s.list && { ...s.list, sent: true } }));
    return signed;
  }, []);

  const say = useCallback((message: string) => setState((s) => ({ ...s, busy: true, message, error: null })), []);

  const run = useCallback(async (fn: () => Promise<unknown>, done = "Done") => {
    try {
      // a wallet on another network is asked to switch first, for every action in the app
      if (address && chainId !== CHAIN_ID) {
        setState((s) => ({ ...s, busy: true, message: "Switch the network in your wallet…", error: null }));
        await switchChainAsync({ chainId: CHAIN_ID as never });
      }
      await fn();
      setState({ busy: false, message: done, error: null, hash: null });
      if (listed.current) toast({ tone: "ok", title: done, hash: listed.current.hash });
      return true;
    } catch (e) {
      const msg = explain(e);
      setState({ busy: false, message: null, error: msg, hash: null });
      // a failure on-chain already has its own notice, and a list shows the reason under itself; any other refusal gets one here
      const told = e instanceof Error && (e.message.endsWith("failed on-chain") || [CANCELLED, REPLACED, SENT_NOT_CONFIRMED].includes(e.message));
      if (!listed.current && !told) toast({ tone: "error", title: "Not sent", body: msg, link: msg === NO_ETH ? { href: GAS_FAUCETS[CHAIN_ID], label: `Where to get free test ${NATIVE}` } : undefined });
      return false;
    } finally {
      listed.current = null;
      queries.invalidateQueries(); // balances, positions and prices on screen: also after a failure halfway
    }
  }, [address, chainId, queries, switchChainAsync]);

  /** Test tokens: one transaction, the faucet contract mints every one of them to the caller. */
  const faucet = () => run(() => sendStep({ label: "Get test tokens", call: { to: CORE.faucet, data: encodeFunctionData({ abi: faucetAbi, functionName: "drip" }), value: 0n } }), CHAIN_ID === 97 ? "Added 100k tUSDT, 100k tUSDC and 2 tBTCB" : "Added 100 tWETH, 5 tWBTC, 500k tUSDC/tUSDT/tDAI, 20k tLINK");

  return { state, sendStep, sendBatch, canBatch, plan, signing, say, run, faucet };
}

const NO_ETH = `There is not enough ${CHAIN.name} ${NATIVE} in your wallet. You need a little for the network fee. It is free.`;

/** Turn wallet and revert errors into one short sentence. */
export function explain(e: unknown): string {
  const name = errorName(e);
  if (name) return HUMAN_ERRORS[name] ?? `The contract refused: ${name}`;
  if (/ConnectorAccountNotFound|ConnectorChainMismatch|ChainMismatch/.test(String((e as Error)?.name) + String(((e as Error)?.cause as Error)?.name))) return "Your wallet was switched to another account or network. Switch back, or start again.";
  if (/user rejected|user denied/i.test(String((e as Error)?.message))) return "You cancelled in your wallet.";
  if (/exceeds the balance of the account|insufficient funds/i.test(String((e as Error)?.message))) return NO_ETH;
  return firstLine(e);
}

/** Balance of a token (native ETH or ERC20) for the connected wallet. */
export function useTokenBalance(token: Token): bigint | undefined {
  const { address } = useAccount();
  const native = useBalance({ chainId: CHAIN_ID, address, query: { enabled: !!address && !!token.native } });
  const erc20 = useReadContract({
    chainId: CHAIN_ID,
    address: token.address,
    abi: testTokenAbi,
    functionName: "balanceOf",
    args: [address ?? "0x0000000000000000000000000000000000000000"],
    query: { enabled: !!address && !token.native },
  });
  return token.native ? native.data?.value : (erc20.data as bigint | undefined);
}
