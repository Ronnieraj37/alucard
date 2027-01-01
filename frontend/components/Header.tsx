"use client";

import { useAppKit } from "@reown/appkit/react";
import { Check, ChevronDown, Copy, Droplets, LogOut, Wallet } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { APP_NAME } from "@/lib/brand";
import { Mark } from "@/components/Mark";
import { useMenu } from "@/components/ui";
import { useConnected } from "@/components/WalletCheck";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAccount, useDisconnect, useSwitchChain } from "wagmi";
import { CHAIN_ID, CHAINS, type ChainId, SUPPORTED, setChain } from "@/lib/chain";
import { useTx } from "@/lib/tx";

const NAV = [
  { href: "/wallet", label: "Check" },
  { href: "/pool", label: "Pool" },
  { href: "/docs", label: "Docs" },
];

/** The same bar on every page, in three fixed columns: nothing in it moves when a page or the wallet changes. */
export default function Header() {
  const path = usePathname();
  const { address, chainId, isConnected } = useAccount();
  const { open: connect } = useAppKit();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const tx = useTx();
  // the wallet is only known in the browser
  const mine = useConnected();
  // the app follows the wallet onto any network we are deployed on; on the pages that send transactions it asks to switch
  const walletSupported = !!chainId && SUPPORTED.includes(chainId as ChainId);
  const wrongChain = !!mine && !walletSupported && /^\/(pool|keeper)/.test(path);
  useEffect(() => {
    if (isConnected && walletSupported && chainId !== CHAIN_ID) setChain(chainId as ChainId);
  }, [isConnected, walletSupported, chainId]);

  return (
    <header className={`${path === "/" ? "fixed" : "sticky"} inset-x-0 top-0 z-40 px-2 pt-2 sm:px-3 sm:pt-3`}>
      <div className="mx-auto grid h-14 max-w-[1200px] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1 rounded-full border border-white/10 bg-[rgba(8,10,32,0.94)] pl-3 pr-1.5 shadow-[0_20px_50px_-30px_rgba(0,0,0,0.9)] sm:pl-4 sm:pr-2">
        <Link href="/" className="flex items-center gap-2.5 justify-self-start" aria-label="Alucard home">
          <Mark size={26} />
          <span className="hidden text-[15px] font-semibold tracking-tight sm:inline">{APP_NAME}</span>
        </Link>
        <nav className="flex gap-0.5">
          {NAV.map((n) => {
            const on = path.startsWith(n.href);
            return (
              <Link
                key={n.href}
                // a connected wallet's own report opens at once, not through the empty box
                href={n.href === "/wallet" && mine ? `/wallet/${mine}` : n.href}
                aria-current={on ? "page" : undefined}
                className={`rounded-full px-2.5 py-2 text-sm transition-colors md:px-4 ${on ? "bg-white/10 text-white" : "text-[var(--muted)] hover:bg-white/5 hover:text-white"}`}
              >
                {n.label}
              </Link>
            );
          })}
        </nav>
        <div className="flex items-center gap-2 justify-self-end">
          {SUPPORTED.length > 1 && (
            <NetworkMenu
              onPick={(id) => {
                if (isConnected) switchChain({ chainId: id }); // the wallet moves, then the app follows it
                else setChain(id);
              }}
            />
          )}
          {wrongChain ? (
            <button className={WALLET_BTN} onClick={() => switchChain({ chainId: CHAIN_ID })}>
              Switch<span className="max-sm:hidden"> to {CHAINS[CHAIN_ID].short}</span>
            </button>
          ) : mine ? (
            <WalletMenu address={address!} onFaucet={tx.faucet} busy={tx.state.busy} onDisconnect={() => disconnect()} />
          ) : (
            <button className={WALLET_BTN} onClick={() => connect()}>
              <Wallet className="h-4 w-4 max-sm:hidden" /> Connect
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
/** As wide with an address in it as without one. */
const WALLET_BTN = "btn btn-light !h-10 !rounded-full !py-0 max-sm:min-w-[84px] max-sm:!px-3 max-sm:!text-[13px] sm:min-w-[156px]";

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
      <button className={WALLET_BTN} onClick={() => (setOpen((o) => !o), setCopied(false))} aria-haspopup="menu" aria-expanded={open} aria-label={`Your wallet, ${address.slice(0, 6)}…${address.slice(-4)}`}>
        <Wallet className="h-4 w-4 max-sm:hidden" />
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
      <button className="net-btn" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} title="Network" aria-label={`Network: ${CHAINS[CHAIN_ID].label}`}>
        <NetDot id={CHAIN_ID} />
        <span className="hidden sm:inline">{CHAINS[CHAIN_ID].short}</span>
        <ChevronDown className="h-3.5 w-3.5 opacity-60 max-sm:hidden" />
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
          <p className="net-menu-f">A testnet: test tokens only.</p>
        </div>
      )}
    </div>
  );
}

function NetDot({ id }: { id: ChainId }) {
  return <span className="net-dot" style={{ background: id === 1301 ? "#f50db4" : "#627eea" }} aria-hidden="true" />;
}
