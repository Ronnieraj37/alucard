"use client";

import { ArrowUpRight, Check, Copy, RotateCw, Wallet, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type Connector, useConnect, useConnectors } from "wagmi";
import { connectProblem, dialogStore, usable } from "@/lib/connect";

const closed = { open: false, problem: null };
const isPhone = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)); // an iPad says it is a Mac

/** Which wallet to use, or how to get one. Opened by useConnectWallet (lib/connect.ts). */
export default function ConnectDialog() {
  const { open, problem } = useSyncExternalStore(dialogStore.subscribe, dialogStore.get, () => closed);
  const ref = useRef<HTMLDialogElement>(null);
  const wallets = usable(useConnectors()); // a wallet that announces itself late appears by itself
  const { connect, isPending } = useConnect();
  const [copied, setCopied] = useState(false);
  const close = () => dialogStore.set({ open: false });

  useEffect(() => {
    const d = ref.current;
    if (open && !d?.open) d?.showModal();
    if (!open && d?.open) d.close(); // also gives the focus back to the button that opened it
    if (!open) setCopied(false);
  }, [open]);

  const pick = (connector: Connector) => connect({ connector }, { onSuccess: close, onError: (e) => dialogStore.set({ open: true, problem: connectProblem(e) }) });
  const copy = () => navigator.clipboard.writeText(window.location.href).then(() => setCopied(true), () => {});
  const phone = open && isPhone();

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="connect-h" onClose={close} onClick={(e) => e.target === ref.current && close()}>
      {open && (
        <div className="flex flex-col gap-3 p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 id="connect-h" className="text-[18px] font-semibold">
              {wallets.length > 1 ? "Choose a wallet" : wallets.length ? "Connect your wallet" : phone ? "Open Alucard in your wallet app" : "You need a wallet first"}
            </h2>
            <button className="-mr-2 grid h-11 w-11 shrink-0 place-items-center rounded-full text-[var(--muted)] hover:text-[var(--ink)]" onClick={close} aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
          {problem && (
            <p role="alert" className="rounded-[12px] bg-[var(--amber-lt)] px-3 py-2.5 text-[13.5px] text-[var(--amber)]">
              {problem}
            </p>
          )}

          {wallets.length > 0 ? (
            wallets.map((c) => (
              <button key={c.uid} className="btn btn-light min-h-12 w-full !justify-start gap-3 !text-[15px]" disabled={isPending} onClick={() => pick(c)}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a data: image the wallet itself provides */}
                {c.icon ? <img src={c.icon.trim()} alt="" className="h-6 w-6 rounded-md" /> : <Wallet className="h-5 w-5" />}
                {c.id === "injected" ? "The wallet in this browser" : c.name}
              </button>
            ))
          ) : phone ? (
            <>
              <p className="text-[14px] leading-relaxed text-[var(--ink2)]">On a phone, a wallet app opens websites inside itself. Open this page there and connect.</p>
              <a className="btn btn-dark min-h-12 w-full !text-[15px]" href={`https://link.metamask.io/dapp/${window.location.host}${window.location.pathname}`}>
                Open in MetaMask <ArrowUpRight className="h-4 w-4" />
              </a>
              <button className="btn btn-light min-h-12 w-full !text-[15px]" onClick={copy}>
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? "Copied. Paste it in your wallet's browser" : "Copy the link for another wallet"}
              </button>
            </>
          ) : (
            <>
              <p className="text-[14px] leading-relaxed text-[var(--ink2)]">A wallet is a free browser extension that holds your tokens. Install one, then come back to this page.</p>
              <div className="grid grid-cols-2 gap-2">
                <a className="btn btn-light min-h-12 !text-[15px]" href="https://metamask.io/download" target="_blank" rel="noreferrer">
                  MetaMask <ArrowUpRight className="h-4 w-4" />
                </a>
                <a className="btn btn-light min-h-12 !text-[15px]" href="https://rabby.io" target="_blank" rel="noreferrer">
                  Rabby <ArrowUpRight className="h-4 w-4" />
                </a>
              </div>
              <button className="btn btn-dark min-h-12 w-full !text-[15px]" onClick={() => window.location.reload()}>
                <RotateCw className="h-4 w-4" /> I installed it
              </button>
            </>
          )}
          {!wallets.length && (
            <Link href="/study" onClick={close} className="grid min-h-11 place-items-center text-[13.5px] text-[var(--muted)] hover:text-[var(--ink)]">
              Just look around first
            </Link>
          )}
        </div>
      )}
    </dialog>
  );
}
