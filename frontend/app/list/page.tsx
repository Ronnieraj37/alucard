import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import Waitlist from "@/components/Waitlist";
import { addContact, emailOf } from "@/lib/waitlist";

export const metadata: Metadata = {
  title: "The list · Alucard",
  description: "Leave your email to hear when there is something new to try on testnet, or a new result from the study. No token, no airdrop.",
};

// The confirmation link lands here and asks for one more click, so a mail scanner that opens links does not add anyone.
async function confirm(form: FormData) {
  "use server";
  const email = emailOf(String(form.get("t") ?? ""));
  redirect(email && (await addContact(email).catch(() => false)) ? "/list?done=1" : "/list?done=0");
}

export default async function Page({ searchParams }: { searchParams: Promise<{ t?: string; done?: string }> }) {
  const { t, done } = await searchParams;
  const email = t ? emailOf(t) : null;
  return (
    <div className="mx-auto flex max-w-[760px] flex-col items-start gap-4 px-4 py-16">
      {done === "1" ? (
        <>
          <h1 className="page-h">You are on the list.</h1>
          <p className="text-[14px] text-[var(--ink2)]">Every email has a link to leave the list.</p>
          <Link href="/wallet" className="btn btn-light !rounded-full">
            Check a wallet meanwhile
          </Link>
        </>
      ) : email ? (
        <form action={confirm} className="flex flex-col items-start gap-4">
          <h1 className="page-h">Join the list?</h1>
          <p className="break-all text-[14px] text-[var(--ink2)]">{email}</p>
          <input type="hidden" name="t" value={t} />
          <button type="submit" className="btn btn-dark !rounded-full">
            Join the list
          </button>
        </form>
      ) : (
        <>
          <h1 className="page-h">{t ? "This link is old or broken." : done === "0" ? "That did not work." : "The list"}</h1>
          <p className="text-[14px] text-[var(--ink2)]">{t || done === "0" ? "Ask for a new one:" : "Leave your email and we write when there is something worth trying."}</p>
          <div className="w-full">
            <Waitlist />
          </div>
        </>
      )}
    </div>
  );
}
