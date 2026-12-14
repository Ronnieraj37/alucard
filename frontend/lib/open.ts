"use client";

// Opening a position, start to end: one confirmation where the wallet can batch, otherwise step by step.
import { useCallback } from "react";
import { type PublicClient, erc20Abi } from "viem";
import { useAccount, usePublicClient, useSignTypedData } from "wagmi";
import { type Sign, beforeOpen, openCalls, remix, runCostNow, suggestMaxCost } from "./autopilot";
import { CHAIN_ID } from "./chain";
import { planMix } from "./mix";
import { type Pool, type Token } from "./pools";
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
  return useCallback((t) => signTypedDataAsync(t as never), [signTypedDataAsync]);
}

export function useOpenPosition(tx: ReturnType<typeof useTx>) {
  const client = usePublicClient() as PublicClient;
  const { address } = useAccount();
  const sign = useSign();
  return useCallback(
    async (o: { pool: Pool; range: [number, number]; have0: bigint; have1: bigint; rules?: Rules; adv: Advanced; swap?: boolean; onSwapped?: (have0: bigint, have1: bigint) => void }) => {
      const owner = address!;
      const { pool, range } = o;
      tx.say("Finding the best way in…");
      // at the price of this moment, not of when the page was filled in
      const mix = o.swap === false ? await remix(client, pool, range, o.have0, o.have1) : await planMix(client, pool, range, o.have0, o.have1);
      if (mix.liquidity === 0n) throw new Error("These amounts are too small to open a position with.");
      const adv = o.rules ? await withMaxCost(client, o.adv, o.rules) : o.adv;
      const input = { pool, range, mix, rules: o.rules, adv, owner, chainId: CHAIN_ID };
      const what = o.rules ? "Open the position with its rule" : "Open the position";

      if (await tx.canBatch()) {
        const steps = [...(await beforeOpen(client, input, await deadline(client), true)), ...(await openCalls(client, input, await deadline(client), sign, true))];
        return tx.sendBatch(what, steps);
      }
      const balance = (t: Token) => client.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
      const start = new Map<Token, bigint>();
      for (const t of [pool.token0, pool.token1]) if (!t.native) start.set(t, await balance(t));
      for (const s of await beforeOpen(client, input, await deadline(client))) await tx.sendStep(s);
      if (mix.swap) {
        // use what the swap really gave, at the price there is now
        const now = async (t: Token, had: bigint, planned: bigint) => (t.native ? planned : had + (await balance(t)) - start.get(t)!);
        const [have0, have1] = [await now(pool.token0, o.have0, mix.max0), await now(pool.token1, o.have1, mix.max1)];
        o.onSwapped?.(have0, have1); // trying again after a failure below must not swap again
        input.mix = await remix(client, pool, range, have0, have1);
      }
      tx.say("One signature may be asked for, then the position itself…");
      for (const s of await openCalls(client, input, await deadline(client), sign)) await tx.sendStep(s);
    },
    [address, client, sign, tx],
  );
}
