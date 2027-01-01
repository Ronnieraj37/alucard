"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { WagmiProvider } from "wagmi";
import { wagmiConfig } from "@/lib/wagmi";
import { Toaster } from "@/components/Toasts";

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { refetchInterval: 12_000, retry: 1 } } }));
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={client}>
        {children}
        {mounted && <Toaster />}
      </QueryClientProvider>
    </WagmiProvider>
  );
}

const never = () => () => {};

/**
 * The app pages draw the chosen network's deployment, which lives in the browser (localStorage), so they render there
 * only. The server sends `title` and `text` instead: what the page is for, for search engines and reading tools.
 */
export function InBrowser({ title, text, narrow = false, children }: { title?: string; text?: string; narrow?: boolean; children: React.ReactNode }) {
  // false on the server and while its page is taken over, true from then on (so moving between pages shows no heading first)
  const here = useSyncExternalStore(never, () => true, () => false);
  if (here) return children;
  if (!title) return null;
  return (
    <div className={`mx-auto px-4 py-8 ${narrow ? "max-w-[760px]" : "max-w-[1240px]"}`}>
      <h1 className={narrow ? "page-h" : "page-h sm"}>{title}</h1>
      <p className="mt-2 max-w-[62ch] text-[15px] leading-relaxed text-[var(--muted)]">{text}</p>
    </div>
  );
}
