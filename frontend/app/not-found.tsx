import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

export default function NotFound() {
  return (
    <div className="mx-auto flex max-w-[760px] flex-col items-start gap-4 px-4 py-16">
      <h1 className="page-h">This page does not exist.</h1>
      <p className="text-[14px] text-[var(--ink2)]">The link may be old or mistyped.</p>
      <div className="flex flex-wrap gap-2">
        <Link href="/pool" className="btn btn-dark !rounded-full">
          Your positions
        </Link>
        <Link href="/docs" className="btn btn-light !rounded-full">
          Docs
        </Link>
      </div>
    </div>
  );
}
