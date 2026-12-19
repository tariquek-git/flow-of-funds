// Vercel Web Analytics filter. Cookieless by design (the script sets no cookies).
// beforeSend drops excluded browsers and runs every URL through redactUrl, the
// same scrubber Google Analytics uses for page_location.

import { isTrackingExcluded } from "./analytics-context";
import { redactUrl } from "./analytics-scrub";

export type VercelAnalyticsEvent = { type: "pageview" | "event"; url: string };

export function vercelBeforeSend(event: VercelAnalyticsEvent): VercelAnalyticsEvent | null {
  if (isTrackingExcluded()) return null;
  return { ...event, url: redactUrl(event.url) };
}
