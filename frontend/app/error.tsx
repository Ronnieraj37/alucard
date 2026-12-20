"use client";

/** Shown when a page breaks. Nothing here can touch a position: those live on the chain. */
export default function PageError({ reset }: { reset: () => void }) {
  return (
    <div className="mx-auto flex max-w-[760px] flex-col items-start gap-4 px-4 py-16" role="alert">
      <h1 className="page-h">This page stopped working.</h1>
      <p className="text-[14px] text-[var(--ink2)]">Your positions and plans are on the chain, so they are not affected. Try again, or reload the page.</p>
      <button className="btn btn-dark !rounded-full" onClick={reset}>
        Try again
      </button>
    </div>
  );
}
