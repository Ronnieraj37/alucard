// POST /api/waitlist  {email, site?}  →  {ok} or {ok: false, error}
//
// Sends the confirmation email (see lib/waitlist.ts). The answer is the same whether or not the address is already on
// the list. Addresses are never logged. "site" is a field people cannot see: a form that fills it is a bot.
import { NextResponse } from "next/server";
import { listOpen, looksLikeEmail, sendConfirmation } from "@/lib/waitlist";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// per server instance: 5 a minute per visitor, and one email to the same address every 10 minutes
const hits = new Map<string, number[]>();
const sent = new Map<string, number>();
function limited(ip: string, email: string) {
  const now = Date.now();
  if (hits.size > 5_000) hits.clear();
  if (sent.size > 5_000) sent.clear();
  const h = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (h.length >= 5 || now - (sent.get(email) ?? 0) < 600_000) return true;
  hits.set(ip, [...h, now]);
  sent.set(email, now);
  return false;
}

export async function POST(req: Request) {
  if (!listOpen()) return NextResponse.json({ ok: false, error: "The list is not open yet." }, { status: 503 });
  const body = (await req.json().catch(() => ({}))) as { email?: unknown; site?: unknown };
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (body.site) return NextResponse.json({ ok: true });
  if (!looksLikeEmail(email)) return NextResponse.json({ ok: false, error: "That does not look like an email address." }, { status: 400 });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "?";
  if (limited(ip, email)) return NextResponse.json({ ok: true }); // a repeat gets the same answer, and no second email
  const origin = process.env.VERCEL_ENV === "production" ? "https://www.alucard.finance" : new URL(req.url).origin;
  if (!(await sendConfirmation(email, origin).catch(() => false))) return NextResponse.json({ ok: false, error: "We could not send the email. Try again in a minute." }, { status: 502 });
  return NextResponse.json({ ok: true });
}
