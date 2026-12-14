"use client";

import { Check, ChevronDown, Copy, Droplets, LogOut, Wallet } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { APP_NAME } from "@/lib/brand";
import { Mark } from "@/components/Mark";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type Abi } from "viem";
import { useAccount, useDisconnect, useSwitchChain } from "wagmi";
import { CHAIN_ID, CHAINS, type ChainId, SUPPORTED, setChain } from "@/lib/chain";
import { useConnectWallet } from "@/lib/connect";
import { faucetAbi } from "@/lib/generated/abis";
import { CORE } from "@/lib/pools";
import { useTx } from "@/lib/tx";

const NAV = [
  { href: "/swap", label: "Swap" },
  { href: "/pool", label: "Pool" },
  { href: "/keeper", label: "Keeper" },
  { href: "/study", label: "Study" },
  { href: "/docs", label: "Docs" },
];

export default function Header() {
  const path = usePathname();
  const { address, chainId, isConnected } = useAccount();
  const connectWallet = useConnectWallet();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const tx = useTx();
  // the network and the wallet are only known in the browser
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // the app follows the wallet onto any network we are deployed on; anywhere else, it asks to switch
  const walletSupported = !!chainId && SUPPORTED.includes(chainId as ChainId);
  const wrongChain = isConnected && !walletSupported;
  useEffect(() => {
    if (isConnected && walletSupported && chainId !== CHAIN_ID) setChain(chainId as ChainId);
  }, [isConnected, walletSupported, chainId]);

  // the landing page and the pitch deck have their own navigation
  if (path === "/") return null;

  // One transaction: the faucet contract mints every test token to the caller.
  const faucet = () =>
    tx.run(async () => {
      await tx.send("Get test tokens", { address: CORE.faucet, abi: faucetAbi as Abi, functionName: "drip", args: [] });
    }, "Added 100 tWETH, 5 tWBTC, 500k tUSDC/tUSDT/tDAI, 20k tLINK");

  return (
    <header className="sticky top-0 z-30 px-2 pt-2 sm:px-3 sm:pt-3">
      <div className="mx-auto flex h-14 max-w-[1200px] items-center gap-1 rounded-full border border-white/10 bg-[rgba(8,10,32,0.78)] pl-3 pr-1.5 sm:pl-4 sm:pr-2 shadow-[0_20px_50px_-30px_rgba(0,0,0,0.9)] backdrop-blur-md sm:gap-5">
        <Link href="/" className="flex shrink-0 items-center gap-2.5 max-[359px]:hidden" aria-label="Alucard home">
          <Mark size={26} />
          <span className="hidden text-[15px] font-semibold tracking-tight sm:inline">{APP_NAME}</span>
        </Link>
        <nav className="flex gap-0.5">
          {NAV.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={path.startsWith(n.href) ? "page" : undefined}
              className={`rounded-full px-2 py-1.5 text-[13px] transition-colors sm:px-3.5 sm:py-2 sm:text-sm ${n.href === "/docs" || n.href === "/study" ? "max-sm:hidden " : ""}${path.startsWith(n.href) ? "bg-white/10 text-white" : "text-[var(--muted)] hover:bg-white/5 hover:text-white"}`}
            >
              {n.label}
            </Link>
          ))}
        </nav>
        {mounted && (
        <div className="ml-auto flex items-center gap-1 sm:gap-2">
          <span className="hidden lg:contents">
            {tx.state.busy && <span className="text-xs text-[var(--muted)]">{tx.state.message}</span>}
            {!tx.state.busy && tx.state.message && <span className="text-xs text-[var(--sage)]">{tx.state.message}</span>}
            {tx.state.error && <span className="max-w-[240px] truncate text-xs text-[var(--rose)]">{tx.state.error}</span>}
          </span>
          <NetworkMenu
            onPick={(id) => {
              if (isConnected) switchChain({ chainId: id }); // the wallet moves, then the app follows it
              else setChain(id);
            }}
          />
          {isConnected && !wrongChain && (
            <button className="btn btn-light !rounded-full max-sm:!hidden" disabled={tx.state.busy} onClick={faucet} title="Mint free test tokens: one transaction">
              <Droplets className="h-4 w-4" /> Faucet
            </button>
          )}
          {wrongChain ? (
            <button className="btn btn-dark !rounded-full max-sm:!px-3 max-sm:!text-[13px]" onClick={() => switchChain({ chainId: CHAIN_ID })}>
              <span className="hidden sm:inline">Switch to</span> {CHAINS[CHAIN_ID].short}
            </button>
          ) : isConnected ? (
            <WalletMenu address={address!} onFaucet={faucet} busy={tx.state.busy} onDisconnect={() => disconnect()} />
          ) : (
            <button className="btn btn-dark !rounded-full !py-2 max-sm:!px-3 max-sm:!text-[13px]" onClick={connectWallet}>
              Connect
            </button>
          )}
        </div>
        )}
      </div>
    </header>
  );
}

/** A menu under a header button: closes on a click elsewhere and on Escape. */
function useMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  return { open, setOpen, ref };
}

/** The connected wallet: its address, test tokens, and disconnecting (never by accident with the first tap). */
function WalletMenu({ address, busy, onFaucet, onDisconnect }: { address: string; busy: boolean; onFaucet: () => void; onDisconnect: () => void }) {
  const { open, setOpen, ref } = useMenu();
  const [copied, setCopied] = useState(false);
  const item = (icon: ReactNode, label: string, go: () => void, off = false) => (
    <button role="menuitem" className="net-item" disabled={off} onClick={go}>
      {icon}
      <span className="flex-1 text-left">{label}</span>
    </button>
  );
  return (
    <div ref={ref} className="relative">
      <button className="btn btn-light !rounded-full max-sm:!px-3" onClick={() => (setOpen((o) => !o), setCopied(false))} aria-haspopup="menu" aria-expanded={open} aria-label={`Your wallet, ${address.slice(0, 6)}…${address.slice(-4)}`}>
        <Wallet className="h-4 w-4" />
        <span>
          <span className="max-sm:hidden">{address.slice(0, 6)}…</span>
          {address.slice(-4)}
        </span>
      </button>
      {open && (
        <div className="net-menu" role="menu">
          <p className="net-menu-h">
            {address.slice(0, 8)}…{address.slice(-6)}
          </p>
          {item(copied ? <Check className="h-4 w-4 text-[var(--sage)]" /> : <Copy className="h-4 w-4" />, copied ? "Copied" : "Copy address", () => void navigator.clipboard.writeText(address).then(() => setCopied(true)))}
          {item(<Droplets className="h-4 w-4" />, "Get test tokens", () => (setOpen(false), onFaucet()), busy)}
          {item(<LogOut className="h-4 w-4" />, "Disconnect", () => (setOpen(false), onDisconnect()))}
        </div>
      )}
    </div>
  );
}

/** The network the app is on, and the others it is deployed on. */
function NetworkMenu({ onPick }: { onPick: (id: ChainId) => void }) {
  const { open, setOpen, ref } = useMenu();
  return (
    <div ref={ref} className="relative">
      <button className="net-btn" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} title="Network">
        <NetDot id={CHAIN_ID} />
        <span className="hidden sm:inline">{CHAINS[CHAIN_ID].short}</span>
        <ChevronDown className="h-3.5 w-3.5 opacity-60" />
      </button>
      {open && (
        <div className="net-menu" role="menu">
          <p className="net-menu-h">Network</p>
          {SUPPORTED.map((id) => (
            <button
              key={id}
              role="menuitem"
              className="net-item"
              onClick={() => {
                setOpen(false);
                if (id !== CHAIN_ID) onPick(id);
              }}
            >
              <NetDot id={id} />
              <span className="flex-1 text-left">{CHAINS[id].label}</span>
              {id === CHAIN_ID && <Check className="h-4 w-4 text-[var(--glow)]" />}
            </button>
          ))}
          <p className="net-menu-f">Testnets. Each has its own pools and test tokens.</p>
        </div>
      )}
    </div>
  );
}

function NetDot({ id }: { id: ChainId }) {
  return <span className="net-dot" style={{ background: id === 1301 ? "#f50db4" : "#627eea" }} aria-hidden="true" />;
}
