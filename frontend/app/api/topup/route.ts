// POST /api/topup  {usd, coin}  →  {ok, pay, coin, seconds} or {ok: false, error}
//
// What adding `usd` dollars to a loan would cost in another coin, through NEAR Intents (1Click). A price only (`dry`): it
// opens no deposit address. NEAR Intents pays out on real networks, and loan accounts are on a testnet, where money sent
// for them would be lost. So this route has no way to start a real one.
import { NextResponse } from "next/server";
import { COINS, type Coin } from "@/lib/topup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const USDT = "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near"; // on BNB Chain, 18 decimals
const NOBODY = "0x5DF1951159aa545F6D10213510f1f819062B658a"; // a quote needs some recipient; nothing is ever sent
const kept = new Map<string, { at: number; body: object }>();

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { usd?: unknown; coin?: unknown };
  const usd = Math.round(Number(b.usd));
  const coin = (typeof b.coin === "string" && Object.hasOwn(COINS, b.coin) ? b.coin : null) as Coin | null;
  if (!coin || !(usd >= 5 && usd <= 100_000)) return NextResponse.json({ ok: false, error: "Between $5 and $100,000." }, { status: 400 });
  const key = `${coin}:${usd}`;
  const had = kept.get(key);
  if (had && Date.now() - had.at < 30_000) return NextResponse.json(had.body);
  try {
    const r = await fetch("https://1click.chaindefuser.com/v0/quote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        dry: true,
        swapType: "EXACT_OUTPUT",
        slippageTolerance: 100,
        originAsset: COINS[coin].asset,
        depositType: "ORIGIN_CHAIN",
        destinationAsset: USDT,
        amount: (BigInt(usd) * 10n ** 18n).toString(),
        refundTo: COINS[coin].example,
        refundType: "ORIGIN_CHAIN",
        recipient: NOBODY,
        recipientType: "DESTINATION_CHAIN",
        deadline: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    });
    const { quote } = (await r.json()) as { quote?: { amountInFormatted?: string; timeEstimate?: number } };
    const pay = Number(quote?.amountInFormatted);
    if (!r.ok || !(pay > 0)) throw new Error(`status ${r.status}`);
    const body = { ok: true, coin, usd, pay, seconds: Number(quote!.timeEstimate) || null };
    if (kept.size > 500) kept.clear();
    kept.set(key, { at: Date.now(), body });
    return NextResponse.json(body);
  } catch {
    return NextResponse.json({ ok: false, error: "NEAR Intents did not answer. Try again in a minute." }, { status: 502 });
  }
}
