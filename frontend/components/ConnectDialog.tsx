"use client";

import { QrCode, Wallet, X } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { dialogStore, isWalletConnect, useWallets } from "@/lib/connect";

const closed = { open: false, problem: null };

/** Which wallet to use. Opened by useConnectWallet (lib/connect.ts). */
export default function ConnectDialog() {
  const { open, problem } = useSyncExternalStore(dialogStore.subscribe, dialogStore.get, () => closed);
  const ref = useRef<HTMLDialogElement>(null);
  const { wallets, pick } = useWallets();
  const close = () => dialogStore.set({ open: false });

  useEffect(() => {
    const d = ref.current;
    if (open && !d?.open) d?.showModal();
    if (!open && d?.open) d.close(); // also gives the focus back to the button that opened it
  }, [open]);

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="connect-h" onClose={close} onClick={(e) => e.target === ref.current && close()}>
      {open && (
        <div className="flex flex-col gap-3 p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 id="connect-h" className="text-[18px] font-semibold">
              Connect a wallet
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
          {wallets.map((c) => (
            <button key={c.uid} className="btn btn-light min-h-12 w-full !justify-start gap-3 !text-[15px]" onClick={() => pick(c)}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a data: image the wallet itself provides */}
              {c.icon ? <img src={c.icon.trim()} alt="" className="h-6 w-6 rounded-md" /> : isWalletConnect(c) ? <QrCode className="h-5 w-5" /> : <Wallet className="h-5 w-5" />}
              {c.id === "injected" ? "The wallet in this browser" : c.name}
              {isWalletConnect(c) && <span className="ml-auto text-[12.5px] font-normal text-[var(--muted)]">Phone or any other wallet</span>}
            </button>
          ))}
        </div>
      )}
    </dialog>
  );
}
