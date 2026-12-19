"use client";

import { Analytics } from "@vercel/analytics/next";
import { vercelBeforeSend } from "@/lib/analytics-vercel";

/** Vercel Web Analytics. Cookieless. URLs are redacted in beforeSend. */
export function VercelWebAnalytics() {
  return <Analytics beforeSend={vercelBeforeSend} />;
}
