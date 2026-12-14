"use client";

// Connecting a wallet, for every button that needs one first. One wallet in the browser: straight to it. Several: pick
// one. None: say what to do (components/ConnectDialog.tsx) instead of doing nothing.
import { useCallback } from "react";
import { type Connector, useConnect, useConnectors } from "wagmi";

let shown: { open: boolean; problem: string | null } = { open: false, problem: null };
const subs = new Set<() => void>();
export const dialogStore = {
  subscribe: (f: () => void) => (subs.add(f), () => void subs.delete(f)),
  get: () => shown,
  set: (next: { open: boolean; problem?: string | null }) => {
    shown = { open: next.open, problem: next.problem ?? null };
    subs.forEach((f) => f());
  },
};

/** The wallets in this browser: those that announce themselves (EIP-6963), or else the one behind `window.ethereum`. */
export function usable(connectors: readonly Connector[]): Connector[] {
  const announced = connectors.filter((c) => c.id !== "injected");
  if (announced.length) return announced;
  return typeof window !== "undefined" && "ethereum" in window && window.ethereum ? connectors.slice(0, 1) : [];
}

/** Why connecting failed, in words. */
export function connectProblem(e: unknown): string {
  for (let x = e as { code?: number; name?: string; cause?: unknown } | undefined, i = 0; x && i < 5; x = x.cause as typeof x, i++) {
    if (x.code === 4001 || x.name === "UserRejectedRequestError") return "You cancelled in your wallet. Try again when you are ready.";
    if (x.code === -32002 || x.name === "ResourceUnavailableRpcError") return "Your wallet is already asking. Open it to continue.";
  }
  return "Your wallet did not answer. Open it, unlock it, and try again.";
}

export function useConnectWallet() {
  const connectors = useConnectors();
  const { connect } = useConnect();
  return useCallback(() => {
    const wallets = usable(connectors);
    if (wallets.length !== 1) return dialogStore.set({ open: true });
    connect({ connector: wallets[0] }, { onSuccess: () => dialogStore.set({ open: false }), onError: (e) => dialogStore.set({ open: true, problem: connectProblem(e) }) });
  }, [connect, connectors]);
}
