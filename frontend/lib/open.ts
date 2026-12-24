"use client";

// Opening a position, start to end: one confirmation where the wallet can batch, otherwise as few as Uniswap allows.
import { useCallback } from "react";
import { type Log, type PublicClient, erc20Abi, parseEventLogs } from "viem";
import { useAccount, usePublicClient, useSignTypedData, useWalletClient } from "wagmi";
import { HAS_ROUTER, positionManagerAbi } from "./abis-extra";
import { ASK, type Sign, attachCalls, beforeOpen, openAsks, openCalls, remix, runCostNow, suggestMaxCost, swapOpenCall, swapOpenNeeds } from "./autopilot";
import { CHAIN_ID } from "./chain";
import { SEAL_PLAN, sealPlan } from "./desk";
import { hide } from "./hidden";
import { planMix } from "./mix";
import { CORE, type Pool, ZERO } from "./pools";
import { type Advanced, type Rules } from "./rules";
import { PRIVATE } from "./private";
import { useTx } from "./tx";
import { type Sealed, seal } from "./zama";

/** Settings with a gas limit in them: the owner's, or one with room over today's price. */
export async function withMaxCost(client: PublicClient, adv: Advanced, rules: Rules): Promise<Advanced> {
  return adv.maxCostUsd > 0 ? adv : { ...adv, maxCostUsd: suggestMaxCost(await runCostNow(client, rules)) };
}

/** 20 minutes from now by the chain's clock: a computer's own clock can be wrong. */
export const deadline = async (client: PublicClient) => (await client.getBlock()).timestamp + 1200n;

export function useSign(): Sign {
  const { signTypedDataAsync } = useSignTypedData();
  const { address } = useAccount();
  // always the account the flow began with: if the wallet was switched meanwhile, it stops here
  return useCallback((t) => signTypedDataAsync({ ...t, account: address } as never), [address, signTypedDataAsync]);
}

/** The first position a transaction minted to `owner` (a rule that parks mints its second one after it). */
function mintedId(logs: Log[], owner: string): bigint {
  const t = parseEventLogs({ abi: positionManagerAbi, eventName: "Transfer", logs, strict: true }).find(
    (l) => l.address.toLowerCase() === CORE.positionManager.toLowerCase() && l.args.from === ZERO && l.args.to.toLowerCase() === owner.toLowerCase(),
  );
  if (!t) throw new Error("The position was opened. Find it on the Pool page.");
  return t.args.id;
}

type Target = { pool: Pool; range: [number, number]; rules?: Rules; adv: Advanced };
export type OpenOrder = Target & {
  have0: bigint;
  have1: bigint;
  swap?: boolean; // false: only what is there, without a swap
  onOpened?: (id: bigint) => void; // open, with its strategy still to come
};

export function useOpenPosition(tx: ReturnType<typeof useTx>) {
  const client = usePublicClient({ chainId: CHAIN_ID }) as PublicClient;
  const { address } = useAccount();
  const signData = useSign();
  const { data: wallet } = useWalletClient({ chainId: CHAIN_ID as never });
  const { signing } = tx;
  const sign: Sign = useCallback((t) => signing(t.primaryType === "Permit" ? ASK.signNft : ASK.sign, () => signData(t)), [signing, signData]);

  /** A hidden plan as two: what everyone sees, and the levels, encrypted here before any money moves. */
  const hiding = useCallback(
    async <T extends Target>(o: T): Promise<{ o: T; sealed: Sealed | null }> => {
      if (!o.rules?.hidden) return { o, sealed: null };
      const { shell, levels } = hide(o.pool, o.rules, o.range);
      tx.say("Encrypting your conditions on this device…");
      return { o: { ...o, rules: shell }, sealed: await seal(client, wallet!, PRIVATE!.plans, levels, "euint32") };
    },
    [client, tx, wallet],
  );

  /** The strategy, on a position that was just opened. */
  const attachShown = useCallback(
    async (id: bigint, o: Target, sealed: Sealed | null) => {
      const owner = address!;
      // the node that answers may be a block behind the one that confirmed the position
      for (let i = 0; i < 10; i++) {
        if (await client.readContract({ address: CORE.positionManager, abi: positionManagerAbi, functionName: "ownerOf", args: [id] }).then(() => true, () => false)) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (sealed) await tx.sendStep(sealPlan(id, sealed));
      // it can be on already: opened with its plan, and only the hidden part was missing
      const subscriber = await client.readContract({ address: CORE.positionManager, abi: positionManagerAbi, functionName: "subscriber", args: [id] });
      if (sealed && subscriber.toLowerCase() === CORE.autopilot.toLowerCase()) return;
      const adv = await withMaxCost(client, o.adv, o.rules!);
      for (const s of await attachCalls(client, { id, pool: o.pool, range: o.range, rules: o.rules!, adv, owner, chainId: CHAIN_ID, subscriber }, await deadline(client), sign)) await tx.sendStep(s);
    },
    [address, client, sign, tx],
  );
  const attach = useCallback(
    async (id: bigint, target: Target) => {
      const { o, sealed } = await hiding(target);
      await attachShown(id, o, sealed);
    },
    [attachShown, hiding],
  );

  const open = useCallback(
    async (order: OpenOrder): Promise<bigint> => {
      const { o, sealed } = await hiding(order);
      /** The hidden part of the plan, once the position has a number. Trying again after a failure must not open another one. */
      const finish = async (id: bigint) => {
        if (!sealed) return id;
        o.onOpened?.(id);
        await tx.sendStep(sealPlan(id, sealed));
        return id;
      };
      const owner = address!;
      const { pool, range } = o;
      tx.say("Finding the best way in…");
      // at the price of this moment, not of when the page was filled in
      const mix = o.swap === false ? await remix(client, pool, range, o.have0, o.have1) : await planMix(client, pool, range, o.have0, o.have1);
      if (mix.liquidity === 0n) throw new Error("These amounts are too small to open a position with.");
      const adv = o.rules ? await withMaxCost(client, o.adv, o.rules) : o.adv;
      const input = { pool, range, mix, rules: o.rules, adv, owner, chainId: CHAIN_ID, have0: o.have0, have1: o.have1 };

      const batch = await tx.canBatch();
      tx.plan([...(await openAsks(client, input, batch)), ...(sealed ? [SEAL_PLAN] : [])]);
      if (batch) {
        const steps = [...(await beforeOpen(client, input, await deadline(client), true)), ...(await openCalls(client, input, await deadline(client), sign, true))];
        const receipts = await tx.sendBatch(o.rules ? ASK.openWithStrategy.label : ASK.open.label, steps);
        return await finish(mintedId(receipts.flatMap((r) => r.logs as unknown as Log[]), owner));
      }

      if (mix.swap && HAS_ROUTER) {
        for (const s of (await swapOpenNeeds(client, owner, pool, o.have0, o.have1)).steps) await tx.sendStep(s);
        const { logs } = await tx.sendStep(await swapOpenCall(client, input, await deadline(client), sign));
        const id = mintedId(logs, owner);
        if (o.rules) {
          o.onOpened?.(id); // trying again after a failure below must not open another one
          await attachShown(id, { ...o, adv }, sealed);
        }
        return id;
      }

      const held = (t: Pool["token0"]) => (t.native ? client.getBalance({ address: owner }) : client.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [owner] }));
      const before = mix.swap ? await Promise.all([held(pool.token0), held(pool.token1)]) : null;
      for (const s of await beforeOpen(client, input, await deadline(client))) await tx.sendStep(s);
      if (before) {
        // the swap was a transaction of its own: open with what it gave (the coin that pays for gas: with what was planned)
        const now = await Promise.all([held(pool.token0), held(pool.token1)]);
        const got = (i: 0 | 1, had: bigint, planned: bigint, native?: boolean) => (native ? planned : had + now[i] - before[i]);
        input.mix = await remix(client, pool, range, got(0, o.have0, mix.max0, pool.token0.native), got(1, o.have1, mix.max1, pool.token1.native));
      }
      const logs: Log[] = [];
      for (const s of await openCalls(client, input, await deadline(client), sign)) logs.push(...(await tx.sendStep(s)).logs);
      return await finish(mintedId(logs, owner));
    },
    [address, attachShown, client, hiding, sign, tx],
  );

  return { open, attach };
}
