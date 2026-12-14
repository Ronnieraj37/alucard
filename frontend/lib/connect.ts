"use client";

// Connecting a wallet, for every button that needs one first: the wallets in this browser, or WalletConnect for all the
// others (a phone wallet by QR code, or the wallet app itself when the page is open on the phone).
import { useCallback, useMemo } from "react";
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

export const isWalletConnect = (c: Connector) => c.id === "walletConnect";

/** The wallets to offer: those that announce themselves (EIP-6963), or else the one behind `window.ethereum`; then WalletConnect. */
function usable(connectors: readonly Connector[]): Connector[] {
  const announced = connectors.filter((c) => c.id !== "injected" && !isWalletConnect(c));
  const plain = typeof window !== "undefined" && "ethereum" in window && window.ethereum ? connectors.filter((c) => c.id === "injected") : [];
  return [...(announced.length ? announced : plain), ...connectors.filter(isWalletConnect)];
}

/** Why connecting failed, in words; null when the user closed or refused it, which needs no explanation. */
function connectProblem(e: unknown): string | null {
  for (let x = e as { code?: number; name?: string; cause?: unknown } | undefined, i = 0; x && i < 5; x = x.cause as typeof x, i++) {
    if (x.code === 4001 || x.name === "UserRejectedRequestError") return null;
    if (x.code === -32002 || x.name === "ResourceUnavailableRpcError") return "Your wallet is already asking. Open it to continue.";
  }
  return "Your wallet did not answer. Open it, unlock it, and try again.";
}

export function useWallets() {
  const connectors = useConnectors(); // a wallet that announces itself late appears by itself
  const wallets = useMemo(() => usable(connectors), [connectors]);
  const { connect } = useConnect();
  const pick = useCallback(
    (connector: Connector) => {
      dialogStore.set({ open: false }); // WalletConnect opens its own window, which would lie under ours
      connect(
        { connector },
        {
          onError: (e) => {
            const problem = connectProblem(e);
            if (problem) dialogStore.set({ open: true, problem });
          },
        },
      );
    },
    [connect],
  );
  return { wallets, pick };
}

/** Choose a wallet; with no wallet in this browser, straight to WalletConnect. */
export function useConnectWallet() {
  const { wallets, pick } = useWallets();
  return useCallback(() => (wallets.length === 1 ? pick(wallets[0]) : dialogStore.set({ open: true })), [pick, wallets]);
}
