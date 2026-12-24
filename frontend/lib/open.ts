"use client";

// Opening a position, start to end: one confirmation where the wallet can batch, otherwise as few as Uniswap allows.
import { useCallback } from "react";
import { type Log, type PublicClient, erc20Abi, parseEventLogs } from "viem";
import { useAccount, usePublicClient, useSignTypedData } from "wagmi";
import { HAS_ROUTER, positionManagerAbi } from "./abis-extra";
import { ASK, type Sign, attachCalls, beforeOpen, openAsks, openCalls, remix, runCostNow, suggestMaxCost, swapOpenCall, swapOpenNeeds } from "./autopilot";
import { CHAIN_ID } from "./chain";
import { planMix } from "./mix";
import { CORE, type Pool, ZERO } from "./pools";
import { type Advanced, type Rules } from "./rules";
import { useTx } from "./tx";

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
  const { signing } = tx;
  const sign: Sign = useCallback((t) => signing(t.primaryType === "Permit" ? ASK.signNft : ASK.sign, () => signData(t)), [signing, signData]);

  /** The strategy, on a position that was just opened. */
  const attach = useCallback(
    async (id: bigint, o: Target) => {
      const owner = address!;
      // the node that answers may be a block behind the one that confirmed the position
      for (let i = 0; i < 10; i++) {
        if (await client.readContract({ address: CORE.positionManager, abi: positionManagerAbi, functionName: "ownerOf", args: [id] }).then(() => true, () => false)) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      const adv = await withMaxCost(client, o.adv, o.rules!);
      for (const s of await attachCalls(client, { id, pool: o.pool, range: o.range, rules: o.rules!, adv, owner, chainId: CHAIN_ID, subscriber: ZERO }, await deadline(client), sign)) await tx.sendStep(s);
    },
    [address, client, sign, tx],
  );

  const open = useCallback(
    async (o: OpenOrder): Promise<bigint> => {
      const owner = address!;
      const { pool, range } = o;
      tx.say("Finding the best way in…");
      // at the price of this moment, not of when the page was filled in
      const mix = o.swap === false ? await remix(client, pool, range, o.have0, o.have1) : await planMix(client, pool, range, o.have0, o.have1);
      if (mix.liquidity === 0n) throw new Error("These amounts are too small to open a position with.");
      const adv = o.rules ? await withMaxCost(client, o.adv, o.rules) : o.adv;
      const input = { pool, range, mix, rules: o.rules, adv, owner, chainId: CHAIN_ID, have0: o.have0, have1: o.have1 };

      const batch = await tx.canBatch();
      tx.plan(await openAsks(client, input, batch));
      if (batch) {
        const steps = [...(await beforeOpen(client, input, await deadline(client), true)), ...(await openCalls(client, input, await deadline(client), sign, true))];
        const receipts = await tx.sendBatch(o.rules ? ASK.openWithStrategy.label : ASK.open.label, steps);
        return mintedId(receipts.flatMap((r) => r.logs as unknown as Log[]), owner);
      }

      if (mix.swap && HAS_ROUTER) {
        for (const s of (await swapOpenNeeds(client, owner, pool, o.have0, o.have1)).steps) await tx.sendStep(s);
        const { logs } = await tx.sendStep(await swapOpenCall(client, input, await deadline(client), sign));
        const id = mintedId(logs, owner);
        if (o.rules) {
          o.onOpened?.(id); // trying again after a failure below must not open another one
          await attach(id, { ...o, adv });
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
      return mintedId(logs, owner);
    },
    [address, attach, client, sign, tx],
  );

  return { open, attach };
}
