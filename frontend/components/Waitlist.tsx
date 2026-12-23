"use client";
// The interest list form: one email field. The server emails a link, and only a click on it adds the address.
import { useState } from "react";

export const LIST_NOTE = "We email you when there is something new to try on testnet, or a new result from the study. No token. No airdrop. The app is on a testnet and is not audited. We don't sell this list.";

export default function Waitlist({ home = false }: { home?: boolean }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<{ busy?: boolean; sent?: boolean; error?: string }>({});
  const join = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setState({ busy: true });
    const site = new FormData(e.currentTarget).get("site");
    const r = await fetch("/api/waitlist", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, site }) })
      .then((r) => r.json() as Promise<{ ok: boolean; error?: string }>)
      .catch(() => ({ ok: false, error: "We could not reach the server. Try again in a minute." }));
    setState(r.ok ? { sent: true } : { error: r.error ?? "Something went wrong." });
  };
  const note = state.sent ? `Check ${email} for a link: you are added once you click it.` : (state.error ?? LIST_NOTE);
  return (
    <form onSubmit={join} className={home ? "lo-check" : "flex max-w-[640px] flex-wrap gap-2"} noValidate>
      <label htmlFor={home ? "list-home" : "list"} className="sr-only">
        Email
      </label>
      <input
        id={home ? "list-home" : "list"}
        type="email"
        value={email}
        onChange={(e) => {
          setEmail(e.target.value);
          setState({});
        }}
        placeholder="you@example.com"
        autoComplete="email"
        required
        aria-describedby={home ? "list-home-note" : "list-note"}
        className={home ? undefined : "input min-w-0 flex-1 basis-[240px]"}
      />
      <input name="site" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
      <button type="submit" disabled={state.busy || state.sent || !email.trim()} className={home ? "lo-btn lo-btn-primary" : "btn btn-dark !rounded-full"}>
        {state.sent ? "Email sent" : "Join the list"}
      </button>
      <p id={home ? "list-home-note" : "list-note"} className={home ? (state.error ? "bad" : undefined) : `basis-full text-[12.5px] leading-relaxed ${state.error ? "text-[var(--amber)]" : "text-[var(--muted)]"}`}>
        {note}
      </p>
    </form>
  );
}
