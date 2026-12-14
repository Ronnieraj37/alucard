"use client";

import { useQueryClient } from "@tanstack/react-query";
import { withHeadroom } from "@/lib/gas";
import { useCallback, useRef, useState } from "react";
import { type Abi, maxUint256 } from "viem";
import { useAccount, useBalance, useConfig, usePublicClient, useReadContract, useSendTransaction, useWriteContract } from "wagmi";
import { getCapabilities, sendCalls, waitForCallsStatus } from "wagmi/actions";
import { type Ask, type Step } from "./autopilot";
import { CHAIN_ID } from "./chain";
import { errorName, firstLine } from "./errors";
import { testTokenAbi } from "./generated/abis";
import { HUMAN_ERRORS } from "./human";
import { type Token } from "./pools";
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

/** A transaction that was sent may still go through: never say it failed, or the user sends a second one. */
function notYet(e: unknown): never {
  if (/^WaitFor(TransactionReceipt|CallsStatus)TimeoutError$/.test((e as Error)?.name)) throw new Error("It was sent, but the network has not confirmed it yet. Look at it in your wallet before you try again.");
  throw e;
}

/** Run one or more writes in order, waiting for each to be mined, with a plain status line for the user. */
export function useTx() {
  const client = usePublicClient();
  const config = useConfig();
  const queries = useQueryClient();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();
  const { address, connector } = useAccount();
  const [state, setState] = useState<TxState>({ busy: false, message: null, error: null, hash: null });
  // a list on the page already says how each step goes: it gets one notice, at the end
  const listed = useRef<{ hash?: string } | null>(null);

  const send = useCallback(
    async (label: string, req: { address: `0x${string}`; abi: Abi; functionName: string; args?: readonly unknown[]; value?: bigint }) => {
      setState((s) => ({ ...s, busy: true, message: `${label}: confirm in your wallet…`, error: null }));
      // A run can take another path once the price moves, so an estimate made a moment before the block can fall short: add room. Only the gas
      // used is paid. A failing estimate is thrown here, with the contract's reason, before the wallet opens.
      const estimate = await client!.estimateContractGas({ ...(req as object), account: address } as never);
      const hash = await writeContractAsync({ ...req, gas: withHeadroom(estimate), account: address, chainId: CHAIN_ID } as never);
      setState((s) => ({ ...s, message: `${label}: waiting for the block…`, hash }));
      const id = toast({ tone: "pending", title: `${label}: submitted`, body: "Waiting for the block…", hash });
      const receipt = await client!.waitForTransactionReceipt({ hash, timeout: 600_000 }).catch(notYet);
      if (receipt.status !== "success") {
        toast({ id, tone: "error", title: `${label}: failed on-chain`, hash });
        throw new Error(`${label} failed on-chain`);
      }
      toast({ id, tone: "ok", title: `${label}: confirmed`, hash });
      return receipt;
    },
    [address, client, writeContractAsync],
  );

  /** Approve `spender` for `amount` of `token` if the allowance is not enough already. */
  const ensureAllowance = useCallback(
    async (token: Token, spender: `0x${string}`, amount: bigint) => {
      if (token.native || amount === 0n || !address) return;
      const allowance = await client!.readContract({
        address: token.address,
        abi: testTokenAbi,
        functionName: "allowance",
        args: [address, spender],
      });
      if (allowance >= amount) return;
      await send(`Approve t${token.symbol}`, {
        address: token.address,
        abi: testTokenAbi as Abi,
        functionName: "approve",
        args: [spender, maxUint256],
      });
    },
    [address, client, send],
  );

  /** One step (see lib/autopilot): simulated first, so a step that would fail never opens the wallet. */
  const sendStep = useCallback(
    async ({ label, why, call }: Step) => {
      setState((s) => ({ ...s, busy: true, message: `${label}: confirm in your wallet…`, error: null, list: arrive(s.list, { label, why: why ?? "" }) }));
      const gas = withHeadroom(await client!.estimateGas({ account: address, ...call }));
      // from the account and on the chain the flow began with: if the wallet was switched meanwhile, it stops here
      const hash = await sendTransactionAsync({ ...call, gas, account: address, chainId: CHAIN_ID as never });
      setState((s) => ({ ...s, message: `${label}: waiting for the block…`, hash, list: s.list && { ...s.list, sent: true } }));
      const id = listed.current ? undefined : toast({ tone: "pending", title: `${label}: submitted`, body: "Waiting for the block…", hash });
      const receipt = await client!.waitForTransactionReceipt({ hash, timeout: 600_000 }).catch(notYet);
      const ok = receipt.status === "success";
      if (listed.current && ok) listed.current.hash = hash;
      else toast({ id, tone: ok ? "ok" : "error", title: `${label}: ${ok ? "confirmed" : "failed on-chain"}`, hash });
      if (receipt.status !== "success") throw new Error(`${label} failed on-chain`);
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
      const r = await waitForCallsStatus(config, { id, timeout: 600_000 }).catch(notYet).finally(() => clearTimeout(slow));
      const hash = r.receipts?.at(-1)?.transactionHash;
      toast({ tone: r.status === "success" ? "ok" : "error", title: `${label}: ${r.status === "success" ? "confirmed" : "failed on-chain"}`, hash });
      if (r.status !== "success") throw new Error(`${label} failed on-chain`);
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
      await fn();
      setState({ busy: false, message: done, error: null, hash: null });
      if (listed.current) toast({ tone: "ok", title: done, hash: listed.current.hash });
      return true;
    } catch (e) {
      const msg = explain(e);
      setState({ busy: false, message: null, error: msg, hash: null });
      // a failure on-chain already has its own notice, and a list shows the reason under itself; any other refusal gets one here
      if (!listed.current && !(e instanceof Error && e.message.endsWith("failed on-chain"))) toast({ tone: "error", title: "Not sent", body: msg });
      return false;
    } finally {
      listed.current = null;
      queries.invalidateQueries(); // balances, positions and prices on screen: also after a failure halfway
    }
  }, [queries]);

  return { state, send, sendStep, sendBatch, canBatch, plan, signing, say, ensureAllowance, run };
}

/** Turn wallet and revert errors into one short sentence. */
export function explain(e: unknown): string {
  const name = errorName(e);
  if (name) return HUMAN_ERRORS[name] ?? `The contract refused: ${name}`;
  if (/ConnectorAccountNotFound|ConnectorChainMismatch|ChainMismatch/.test(String((e as Error)?.name) + String(((e as Error)?.cause as Error)?.name))) return "Your wallet was switched to another account or network. Switch back, or start again.";
  if (/user rejected|user denied/i.test(String((e as Error)?.message))) return "You cancelled in your wallet.";
  return firstLine(e);
}

/** Balance of a token (native ETH or ERC20) for the connected wallet. */
export function useTokenBalance(token: Token): bigint | undefined {
  const { address } = useAccount();
  const native = useBalance({ address, query: { enabled: !!address && !!token.native } });
  const erc20 = useReadContract({
    address: token.address,
    abi: testTokenAbi,
    functionName: "balanceOf",
    args: [address ?? "0x0000000000000000000000000000000000000000"],
    query: { enabled: !!address && !token.native },
  });
  return token.native ? native.data?.value : (erc20.data as bigint | undefined);
}
