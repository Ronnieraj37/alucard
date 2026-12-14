"use client";

import { useQueryClient } from "@tanstack/react-query";
import { withHeadroom } from "@/lib/gas";
import { useCallback, useState } from "react";
import { type Abi, maxUint256 } from "viem";
import { useAccount, useBalance, useConfig, useConnect, usePublicClient, useReadContract, useSendTransaction, useWriteContract } from "wagmi";
import { getCapabilities, sendCalls, waitForCallsStatus } from "wagmi/actions";
import { type Step } from "./autopilot";
import { CHAIN_ID } from "./chain";
import { errorName, firstLine } from "./errors";
import { testTokenAbi } from "./generated/abis";
import { HUMAN_ERRORS } from "./human";
import { type Token } from "./pools";
import { toast } from "@/components/Toasts";

export type TxState = { busy: boolean; message: string | null; error: string | null; hash: string | null };

/** Run one or more writes in order, waiting for each to be mined, with a plain status line for the user. */
export function useTx() {
  const client = usePublicClient();
  const config = useConfig();
  const queries = useQueryClient();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();
  const { address } = useAccount();
  const [state, setState] = useState<TxState>({ busy: false, message: null, error: null, hash: null });

  const send = useCallback(
    async (label: string, req: { address: `0x${string}`; abi: Abi; functionName: string; args?: readonly unknown[]; value?: bigint }) => {
      setState((s) => ({ ...s, busy: true, message: `${label}: confirm in your wallet…`, error: null }));
      // A run can take another path once the price moves, so an estimate made a moment before the block can fall short: add room. Only the gas
      // used is paid. A failing estimate is thrown here, with the contract's reason, before the wallet opens.
      const estimate = await client!.estimateContractGas({ ...(req as object), account: address } as never);
      const hash = await writeContractAsync({ ...req, gas: withHeadroom(estimate) } as never);
      setState((s) => ({ ...s, message: `${label}: waiting for the block…`, hash }));
      const id = toast({ tone: "pending", title: `${label}: submitted`, body: "Waiting for the block…", hash });
      const receipt = await client!.waitForTransactionReceipt({ hash });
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
    async ({ label, call }: Step) => {
      setState((s) => ({ ...s, busy: true, message: `${label}: confirm in your wallet…`, error: null }));
      const gas = withHeadroom(await client!.estimateGas({ account: address, ...call }));
      const hash = await sendTransactionAsync({ ...call, gas });
      setState((s) => ({ ...s, message: `${label}: waiting for the block…`, hash }));
      const id = toast({ tone: "pending", title: `${label}: submitted`, body: "Waiting for the block…", hash });
      const receipt = await client!.waitForTransactionReceipt({ hash });
      toast({ id, tone: receipt.status === "success" ? "ok" : "error", title: `${label}: ${receipt.status === "success" ? "confirmed" : "failed on-chain"}`, hash });
      if (receipt.status !== "success") throw new Error(`${label} failed on-chain`);
      return receipt;
    },
    [address, client, sendTransactionAsync],
  );

  /** Whether this wallet can send several steps as one transaction, all or nothing (EIP-5792). */
  const canBatch = useCallback(async () => {
    try {
      const c = (await getCapabilities(config, { chainId: CHAIN_ID as never })) as { atomic?: { status?: string } };
      return c?.atomic?.status === "supported" || c?.atomic?.status === "ready";
    } catch {
      return false;
    }
  }, [config]);

  /** Every step in one confirmation: all of them happen, or none. */
  const sendBatch = useCallback(
    async (label: string, steps: Step[]) => {
      setState((s) => ({ ...s, busy: true, message: `${label}: confirm in your wallet…`, error: null }));
      const { id } = await sendCalls(config, { calls: steps.map((s) => s.call), forceAtomic: true, chainId: CHAIN_ID as never });
      setState((s) => ({ ...s, message: `${label}: waiting for the block…` }));
      const r = await waitForCallsStatus(config, { id, timeout: 180_000 });
      const hash = r.receipts?.at(-1)?.transactionHash;
      toast({ tone: r.status === "success" ? "ok" : "error", title: `${label}: ${r.status === "success" ? "confirmed" : "failed on-chain"}`, hash });
      if (r.status !== "success") throw new Error(`${label} failed on-chain`);
    },
    [config],
  );

  const say = useCallback((message: string) => setState((s) => ({ ...s, busy: true, message, error: null })), []);

  const run = useCallback(async (fn: () => Promise<unknown>, done = "Done") => {
    try {
      await fn();
      setState({ busy: false, message: done, error: null, hash: null });
      return true;
    } catch (e) {
      const msg = explain(e);
      setState({ busy: false, message: null, error: msg, hash: null });
      // a failure on-chain already has its own notice; a refusal before sending gets one here
      if (!(e instanceof Error && e.message.endsWith("failed on-chain"))) toast({ tone: "error", title: "Not sent", body: msg });
      return false;
    } finally {
      queries.invalidateQueries(); // balances, positions and prices on screen: also after a failure halfway
    }
  }, [queries]);

  return { state, send, sendStep, sendBatch, canBatch, say, ensureAllowance, run };
}

/** Turn wallet and revert errors into one short sentence. */
export function explain(e: unknown): string {
  const name = errorName(e);
  if (name) return HUMAN_ERRORS[name] ?? `The contract refused: ${name}`;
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

/** Opens the wallet's connect window: for every button that needs a wallet first. */
export function useConnectWallet() {
  const { connect, connectors } = useConnect();
  return () => connect({ connector: connectors[0] });
}
