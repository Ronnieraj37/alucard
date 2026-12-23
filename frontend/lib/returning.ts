"use client";

import { useEffect, useState } from "react";
import { useAccount } from "wagmi";

const PATIENCE = 5_000;

/**
 * True while the wallet of the last visit is on its way back, so a page does not ask to connect one first. AppKit calls
 * this "disconnected" and then "connecting", as for a new wallet, but it remembers in the browser that one was connected.
 * Only for the first seconds of a visit: a wallet that does not answer must not keep the page waiting.
 */
export function useReturning(): boolean {
  const { isConnected } = useAccount();
  const [waiting, setWaiting] = useState(() => {
    try {
      return performance.now() < PATIENCE && localStorage.getItem("@appkit/connection_status") === "connected";
    } catch {
      return false; // no storage in this browser
    }
  });
  useEffect(() => {
    if (!waiting) return;
    if (isConnected) return setWaiting(false);
    const t = setTimeout(() => setWaiting(false), PATIENCE - performance.now());
    return () => clearTimeout(t);
  }, [waiting, isConnected]);
  return waiting && !isConnected;
}
