import { type AppKitNetwork } from "@reown/appkit/networks";
import { createAppKit } from "@reown/appkit/react";
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { http } from "wagmi";
import { CHAIN_ID, CHAINS, SUPPORTED, rpcUrl } from "./chain";

// The active chain first: with no wallet (or a wallet on an unsupported network) reads go to it. The others are
// listed so the wallet can be switched to them; the Header follows the wallet onto any of them.
const networks = [CHAIN_ID, ...SUPPORTED.filter((id) => id !== CHAIN_ID)].map((id) => CHAINS[id].chain) as unknown as [AppKitNetwork, ...AppKitNetwork[]];

// Not a secret: every visitor's browser sends it. dashboard.reown.com decides which sites may use it.
const projectId = "bc430302ede5bc41d7708a1a0f5f230a";
const SITE = "https://www.alucard.finance";

const adapter = new WagmiAdapter({
  networks,
  projectId,
  transports: Object.fromEntries(SUPPORTED.map((id) => [id, http(rpcUrl(id), { timeout: 10_000, retryCount: 2 })])),
  ssr: true,
});
export const wagmiConfig = adapter.wagmiConfig;

// WalletConnect's own window connects every wallet: in this browser, on a phone, or by QR code. Nothing else of it is used.
createAppKit({
  adapters: [adapter],
  networks,
  projectId,
  metadata: { name: "Alucard", description: "Strategies for Uniswap v4 positions", url: typeof window === "undefined" ? SITE : window.location.origin, icons: [`${SITE}/icon.svg`] },
  themeMode: "dark",
  themeVariables: { "--w3m-accent": "#9277f5", "--w3m-font-family": "var(--font-geist), system-ui, sans-serif" },
  allowUnsupportedChain: true,
  features: { analytics: false, email: false, socials: false, swaps: false, onramp: false, send: false, receive: false, history: false },
});
