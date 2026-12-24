// Small hand-written ABIs for Uniswap contracts the app calls directly.

import { CHAIN_ID, DEPLOYMENT } from "./chain";

/** Uniswap v4 Quoter on the active chain (same PoolManager as our pools). Called with eth_call; it is not a view function. */
export const QUOTER = (DEPLOYMENT.core.quoter ?? (CHAIN_ID === 1301 ? "0x56DCD40A3F2d466F48e7F48bDBE5Cc9B92Ae4472" : "0x61b3f2011a92d183c7dbadbda940a7555ccf9227")) as `0x${string}`;

/** Uniswap's Universal Router on the active chain (wired to the same PositionManager as ours): it swaps and opens a
 * position in one transaction. */
export const UNIVERSAL_ROUTER = (CHAIN_ID === 1301 ? "0xf70536B3bcC1bD1a972dc186A2cf84cC6da6Be5D" : "0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b") as `0x${string}`;

/** BNB Chain's testnet has none: there a deposit that needs a swap is two transactions. */
export const HAS_ROUTER = CHAIN_ID !== 97;

export const universalRouterAbi = [
  {
    type: "function",
    name: "execute",
    stateMutability: "payable",
    inputs: [
      { name: "commands", type: "bytes" },
      { name: "inputs", type: "bytes[]" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [],
  },
  { type: "error", name: "ExecutionFailed", inputs: [{ type: "uint256" }, { type: "bytes" }] },
  { type: "error", name: "TransactionDeadlinePassed", inputs: [] },
  { type: "error", name: "V4TooLittleReceived", inputs: [{ type: "uint256" }, { type: "uint256" }] },
] as const;

const poolKey = {
  type: "tuple",
  name: "poolKey",
  components: [
    { name: "currency0", type: "address" },
    { name: "currency1", type: "address" },
    { name: "fee", type: "uint24" },
    { name: "tickSpacing", type: "int24" },
    { name: "hooks", type: "address" },
  ],
} as const;

export const quoterAbi = [
  {
    type: "function",
    name: "quoteExactInputSingle",
    stateMutability: "nonpayable",
    inputs: [
      {
        type: "tuple",
        name: "params",
        components: [poolKey, { name: "zeroForOne", type: "bool" }, { name: "exactAmount", type: "uint128" }, { name: "hookData", type: "bytes" }],
      },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const;

/** Uniswap's PositionManager: positions are its NFTs, and a rule is attached with its own `subscribe`. */
export const positionManagerAbi = [
  {
    type: "function",
    name: "modifyLiquidities",
    stateMutability: "payable",
    inputs: [
      { name: "unlockData", type: "bytes" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [],
  },
  { type: "function", name: "multicall", stateMutability: "payable", inputs: [{ name: "data", type: "bytes[]" }], outputs: [{ name: "results", type: "bytes[]" }] },
  {
    type: "function",
    name: "getPoolAndPositionInfo",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [poolKey, { name: "info", type: "uint256" }],
  },
  { type: "function", name: "getPositionLiquidity", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ name: "liquidity", type: "uint128" }] },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ name: "id", type: "uint256" }], outputs: [{ name: "owner", type: "address" }] },
  { type: "function", name: "nextTokenId", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "subscriber", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "getApproved", stateMutability: "view", inputs: [{ name: "id", type: "uint256" }], outputs: [{ name: "", type: "address" }] },
  {
    type: "function",
    name: "isApprovedForAll",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "operator", type: "address" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "id", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "setApprovalForAll",
    stateMutability: "nonpayable",
    inputs: [
      { name: "operator", type: "address" },
      { name: "approved", type: "bool" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "permit",
    stateMutability: "payable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "tokenId", type: "uint256" },
      { name: "deadline", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "subscribe",
    stateMutability: "payable",
    inputs: [
      { name: "tokenId", type: "uint256" },
      { name: "newSubscriber", type: "address" },
      { name: "data", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "permitBatch",
    stateMutability: "payable",
    inputs: [
      { name: "owner", type: "address" },
      {
        name: "permitBatch",
        type: "tuple",
        components: [
          {
            name: "details",
            type: "tuple[]",
            components: [
              { name: "token", type: "address" },
              { name: "amount", type: "uint160" },
              { name: "expiration", type: "uint48" },
              { name: "nonce", type: "uint48" },
            ],
          },
          { name: "spender", type: "address" },
          { name: "sigDeadline", type: "uint256" },
        ],
      },
      { name: "signature", type: "bytes" },
    ],
    outputs: [{ name: "err", type: "bytes" }],
  },
  { type: "function", name: "unsubscribe", stateMutability: "payable", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [] },
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "id", type: "uint256", indexed: true },
    ],
  },
  ...["AlreadySubscribed", "NotSubscribed", "SubscriptionReverted", "NotApproved", "MaximumAmountExceeded", "MinimumAmountInsufficient"].map(
    (name) => ({ type: "error", name, inputs: name.startsWith("M") ? [{ type: "uint128" }, { type: "uint128" }] : name[0] === "N" && name !== "NotSubscribed" ? [{ type: "address" }] : [] }) as const,
  ),
  { type: "error", name: "DeadlinePassed", inputs: [{ type: "uint256" }] }, // the swap router's too, as the next one
  { type: "error", name: "SlippageExceeded", inputs: [] },
] as const;

/** The PoolManager's own token balances (ERC-6909), where a rule waits in plain tokens in the owner's name. */
export const poolManagerAbi = [
  { type: "function", name: "extsload", stateMutability: "view", inputs: [{ name: "slot", type: "bytes32" }], outputs: [{ name: "", type: "bytes32" }] },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
      { name: "id", type: "uint256" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "id", type: "uint256" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "id", type: "uint256" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

export const permit2Abi = [
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "user", type: "address" },
      { name: "token", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [
      { name: "amount", type: "uint160" },
      { name: "expiration", type: "uint48" },
      { name: "nonce", type: "uint48" },
    ],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" },
      { name: "spender", type: "address" },
      { name: "amount", type: "uint160" },
      { name: "expiration", type: "uint48" },
    ],
    outputs: [],
  },
] as const;

/** Action codes of the PositionManager and of the router's v4 swaps (v4-periphery Actions.sol). */
export const ACTIONS = { DECREASE_LIQUIDITY: 0x01, MINT_POSITION: 0x02, BURN_POSITION: 0x03, SWAP_EXACT_IN_SINGLE: 0x06, SWAP_EXACT_IN: 0x07, SETTLE: 0x0b, TAKE: 0x0e, TAKE_PAIR: 0x11, CLOSE_CURRENCY: 0x12, SWEEP: 0x14 } as const;
