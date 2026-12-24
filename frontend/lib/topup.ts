// The coins a backup can be paid in through NEAR Intents, and an address of each, only to ask for a price (app/api/topup).
export const COINS = {
  ZEC: { asset: "nep141:zec.omft.near", name: "Zcash", example: "t1VmmGiyjVNeCjxDZzg7vZmd99WyzVby9yC" },
  BTC: { asset: "nep141:btc.omft.near", name: "Bitcoin", example: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" },
  NEAR: { asset: "nep141:wrap.near", name: "NEAR", example: "wrap.near" },
} as const;
export type Coin = keyof typeof COINS;
