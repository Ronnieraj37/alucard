// The interest list, on Resend. Nothing is stored until the person clicks the link in the confirmation email: the link
// carries their address and an expiry, signed with a key derived from RESEND_API_KEY, so no database is needed. A
// confirmed address becomes a Resend contact (in RESEND_SEGMENT_ID if set). No wallet is ever stored with it.
import { createHmac, timingSafeEqual } from "node:crypto";

const KEY = process.env.RESEND_API_KEY ?? "";
const FROM = process.env.WAITLIST_FROM ?? "Alucard <list@alucard.finance>";
const SEGMENT = process.env.RESEND_SEGMENT_ID ?? "";
const DAYS = 3;

export const listOpen = () => KEY !== "";
export const looksLikeEmail = (s: string) => s.length <= 254 && /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i.test(s);

const sign = (body: string) => createHmac("sha256", createHmac("sha256", KEY).update("alucard-list").digest()).update(body).digest("base64url");

export function tokenFor(email: string) {
  const body = Buffer.from(`${email}|${Date.now() + DAYS * 86_400_000}`).toString("base64url");
  return `${body}.${sign(body)}`;
}

/** The address in a confirmation token, or null if the token is forged, broken or older than three days. */
export function emailOf(token: string): string | null {
  const [body, mac] = token.split(".");
  if (!body || !mac || !KEY) return null;
  const want = Buffer.from(sign(body)), got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const [email, until] = Buffer.from(body, "base64url").toString().split("|");
  return Number(until) > Date.now() && looksLikeEmail(email) ? email : null;
}

const resend = (path: string, body: object) =>
  fetch(`https://api.resend.com${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });

export async function sendConfirmation(email: string, origin: string) {
  const link = `${origin}/list?t=${tokenFor(email)}`;
  const text = [
    "Click to join the Alucard list:",
    link,
    "",
    "We email you when there is something new to try on testnet, or a new result from the study. No token. No airdrop. The app is on a testnet and is not audited. We don't sell this list.",
    "",
    `If you did not ask for this, ignore this email: without a click you are not added. The link works for ${DAYS} days.`,
  ].join("\n");
  const html = `<p>Click to join the Alucard list:</p><p><a href="${link}">Join the list</a></p><p>We email you when there is something new to try on testnet, or a new result from the study. No token. No airdrop. The app is on a testnet and is not audited. We don't sell this list.</p><p style="color:#777">If you did not ask for this, ignore this email: without a click you are not added. The link works for ${DAYS} days.</p>`;
  const res = await resend("/emails", { from: FROM, to: [email], subject: "Confirm: join the Alucard list", text, html });
  return res.ok;
}

/** Adds a confirmed address. An address already on the list counts as added. */
export async function addContact(email: string) {
  const res = await resend("/contacts", { email, unsubscribed: false, ...(SEGMENT ? { segments: [{ id: SEGMENT }] } : {}) });
  return res.ok || res.status === 409 || (await res.text()).toLowerCase().includes("already exist");
}
