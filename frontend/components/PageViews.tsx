"use client";

import { Analytics } from "@vercel/analytics/next";

/** Counts page views on Vercel (no cookies). Queries and hashes are cut off first: links can carry a strategy or a wallet address. */
export default function PageViews() {
  return <Analytics beforeSend={(event) => ({ ...event, url: event.url.split(/[?#]/)[0] })} />;
}
