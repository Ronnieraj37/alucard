"use client";

// Shown on the pool pages while runs are stopped (Prices.stop), and never otherwise.
import { useStopped } from "@/lib/positions";

export default function StopNote() {
  const [stopped, exitsToo] = useStopped() ?? [];
  if (!stopped) return null;
  return (
    <p role="status" className="mx-auto mt-4 max-w-[1200px] rounded-[12px] bg-[var(--amber-lt)] px-4 py-3 text-[13.5px] text-[var(--amber)]">
      We have stopped new plans{exitsToo ? " and every step of the ones that run" : " and the steps that put money in"} while we look at a problem. {exitsToo ? "No stop loss runs now. " : "Exits still run. "}
      Your positions are in your wallet: you can take a plan off or withdraw at any time.
    </p>
  );
}
