import { createConfig, http } from "wagmi";
import { injected, walletConnect } from "wagmi/connectors";
import { CHAIN_ID, CHAINS, SUPPORTED, rpcUrl } from "./chain";

export const RPC_URL = rpcUrl();

// The active chain first: with no wallet (or a wallet on an unsupported network) reads go to it. The others are
// listed so the wallet can be switched to them; the Header follows the wallet onto any of them.
const chains = [CHAIN_ID, ...SUPPORTED.filter((id) => id !== CHAIN_ID)].map((id) => CHAINS[id].chain);

// Not a secret: every visitor's browser sends it. dashboard.reown.com decides which sites may use it.
const WALLETCONNECT_ID = "bc430302ede5bc41d7708a1a0f5f230a";
const SITE = "https://www.alucard.finance";

export const wagmiConfig = createConfig({
  chains: chains as [(typeof chains)[number], ...(typeof chains)[number][]],
  connectors: [
    injected(),
    walletConnect({
      projectId: WALLETCONNECT_ID,
      metadata: { name: "Alucard", description: "Strategies for Uniswap v4 positions", url: typeof window === "undefined" ? SITE : window.location.origin, icons: [`${SITE}/icon.svg`] },
      qrModalOptions: { themeMode: "dark" },
    }),
  ],
  transports: Object.fromEntries(SUPPORTED.map((id) => [id, http(rpcUrl(id), { timeout: 10_000, retryCount: 2 })])),
  ssr: true,
});
