import { analyticsContext, isTrackingExcluded } from "./analytics-context";
import {
  analyticsPageLocation,
  analyticsPageTitle,
  redactUrl,
  sanitizeEventProps,
} from "./analytics-scrub";
import { isPlacement, outboundDestination } from "./analytics-tags";
import { forwardToVercel } from "./analytics-vercel-events";

// Product-analytics bridge. Google Analytics 4 (full measurement: analytics
// storage granted, ads denied) plus Vercel Web Analytics, both driven from
// here and AnalyticsProvider. Named events are also mirrored to our own store.
// GA is a no-op unless NEXT_PUBLIC_GA_MEASUREMENT_ID is set.

export const GA_MEASUREMENT_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || undefined;

export const gaEnabled = Boolean(GA_MEASUREMENT_ID);

// Domain events worth a named capture: the high-signal product moments. The
// list lives in the
// dependency-free analytics-events module so the server /api/event allow-list can
// share it (re-exported here for back-compat with existing import sites).
import type { AnalyticsEvent } from "./analytics-events";
export { ANALYTICS_EVENTS } from "./analytics-events";
export type { AnalyticsEvent };

type Props = Record<string, string | number | boolean | null | undefined>;

let gaReady = false;

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

// Google Analytics 4 with measurement cookies so returning visits and sessions
// can be counted. The gtag.js file itself is loaded by the root layout
// (next/script, afterInteractive) only when NEXT_PUBLIC_GA_MEASUREMENT_ID is
// set; this queues commands on dataLayer, which gtag.js drains in order when
// it arrives. Consent Mode v2 defaults are pushed FIRST: analytics_storage
// granted, ad storage, ad user data and ad personalization denied. No Google
// signals, no ad personalization. Enhanced measurement stays at the GA4
// property default (this file does not turn it off). Automatic page_view is
// off so page_location can be sanitized: pageviews are sent by
// captureGaPageview with no query, no fragment and no share hash, and a
// content-free page_title.
function initGa() {
  if (!gaEnabled || gaReady || isTrackingExcluded()) return;
  window.dataLayer = window.dataLayer || [];
  // gtag.js expects the Arguments object on dataLayer, not an array.
  window.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer!.push(arguments);
  };
  window.gtag("consent", "default", {
    analytics_storage: "granted",
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
  });
  window.gtag("js", new Date());
  window.gtag("config", GA_MEASUREMENT_ID, {
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    page_location: analyticsPageLocation(window.location.href),
    page_referrer: document.referrer ? redactUrl(document.referrer) : undefined,
    page_title: analyticsPageTitle(window.location.pathname, document.title),
    ...analyticsContext(),
  });
  gaReady = true;
}

function captureGaPageview(url: string) {
  if (!gaReady || isTrackingExcluded() || typeof window.gtag !== "function") return;
  const pageLocation = analyticsPageLocation(url);
  if (!pageLocation) return;
  const pageTitle = analyticsPageTitle(new URL(pageLocation).pathname, document.title);
  // `set` so later events on this page carry the sanitized location too (gtag
  // would otherwise read document.location, query string and all).
  window.gtag("set", { page_location: pageLocation, page_title: pageTitle });
  window.gtag("event", "page_view", { page_location: pageLocation, page_title: pageTitle });
}

// Privacy scrubbers live in the dependency-free analytics-scrub module so the
// check script can test them under Node. sanitizeEventProps runs in track()
// before props reach any sink; analyticsPageLocation / redactUrl sanitize every
// URL sent to GA. There is no third-party error reporter: runtime errors go to
// the browser console and Vercel runtime logs (see app/error.tsx and
// app/global-error.tsx), where no visitor content leaves our own stack.

export function initAnalytics() {
  if (typeof window === "undefined") return;
  // Excluded browser: never init GA. The kill switch covers a script that
  // loaded anyway (localhost, preview, webdriver, ?notrack=1).
  if (isTrackingExcluded()) {
    if (GA_MEASUREMENT_ID) {
      (window as unknown as Record<string, boolean>)[`ga-disable-${GA_MEASUREMENT_ID}`] = true;
    }
    return;
  }
  initGa();
}

export function capturePageview(url?: string) {
  if (isTrackingExcluded()) return;
  // Never send a query string to analytics — a handed-off payment scenario can
  // ride in ?q= / ?next= / ?d=, a shared flow in #f= or /share/<hash>. Send
  // origin + redacted path only (analyticsPageLocation).
  if (url) captureGaPageview(url);
}

// Per-tab anonymous session id. Mint it on the first analytics event, which is
// normally landing_view, so the public journey can be joined end to end. The
// store uses the same key for AI conversations. It is never tied to a name,
// email, prompt, or account and disappears when the tab session ends.
const SESSION_ID_KEY = "fof-native-session-id-v1";
const FIRST_ACTION_KEY = "fof-native-first-post-flow-action-v1";
function readSessionId(): string | undefined {
  try {
    const existing = sessionStorage.getItem(SESSION_ID_KEY);
    if (existing) return existing;
    const fresh = `s_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    sessionStorage.setItem(SESSION_ID_KEY, fresh);
    return fresh;
  } catch {
    return undefined;
  }
}

// Mirror named events into our OWN store (Neon Postgres) so interactions show in
// /admin without a third-party dashboard. Content-free by contract: event name +
// small structured props only, never raw prompt text. Fire-and-forget with
// keepalive so an event fired during navigation still lands; never throws.
function logEventToStore(event: AnalyticsEvent, props?: Props) {
  try {
    void fetch("/api/event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, props: props ?? {}, sessionId: readSessionId() }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // swallow — analytics must never affect the app
  }
}

// Fan a domain event out to Google Analytics and our own store.
// Every event carries environment + is_internal (context first, so the store's
// 12-key cap can never drop them), and props pass the content scrubber.
export function track(event: AnalyticsEvent, props?: Props) {
  if (typeof window === "undefined" || isTrackingExcluded()) return;
  if (event === "flow_completed") {
    try {
      sessionStorage.removeItem(FIRST_ACTION_KEY);
    } catch {}
  }
  // ctx spread twice: first so its keys lead (store key cap), last so a call
  // site can never overwrite environment / is_internal.
  const ctx = analyticsContext();
  const payload = { ...ctx, ...sanitizeEventProps(props), ...ctx };
  if (gaReady && typeof window.gtag === "function") window.gtag("event", event, payload);
  logEventToStore(event, payload);
  forwardToVercel(event, payload);
}

/**
 * An outbound link click. destination and placement are enums; the URL is not
 * sent. Cal.com links also fire booking_click.
 */
export function trackOutbound(href: string, placement: string, pageHost?: string): void {
  const host = pageHost ?? (typeof window === "undefined" ? "" : window.location.hostname);
  const destination = outboundDestination(href, host);
  if (!destination) return;
  const place = isPlacement(placement) ? placement : "page";
  track("outbound_click", { destination, placement: place });
  if (destination === "cal") track("booking_click", { placement: place });
}
