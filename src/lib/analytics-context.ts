// Two context properties stamped on EVERY analytics event (Google Analytics and the
// first-party /api/event store) so the owner can answer "what did real people
// do?" with one filter: `environment = production AND is_internal = false`.
//
//   environment  production | preview | development
//                From Vercel's NEXT_PUBLIC_VERCEL_ENV (auto-exposed to Next.js
//                builds on Vercel). Off Vercel it falls back to development for
//                `next dev` or a localhost host, else production.
//   is_internal  true when ANY of:
//                  - the browser was opened with ?internal=1 once (the
//                    owner/tester flag; stored in localStorage, so it sticks
//                    for that browser until ?internal=0 clears it),
//                  - environment is not production (preview deploys, local dev),
//                  - the browser is automation-driven (navigator.webdriver:
//                    Playwright, Puppeteer, Selenium smoke tests).
//   internal_reason  flag | environment | automation (only when is_internal).
//
// This is DIFFERENT from the exclusions in isTrackingExcluded(): an opted-out
// browser (?notrack=1), localhost, a *.vercel.app host, a non-production
// deploy, or an automated browser (navigator.webdriver) sends nothing at all.
// ?internal=1 on production still sends events, but labelled, so the owner can
// watch their own test session arrive and then filter it out.
//
// ?src=<slug> is a landing source tag. It is validated, stored for the tab, and
// stripped from the address bar. It rides on events as landing_src.
//
// Dependency-free and SSR-safe so the check script can import it under Node.

import { INTERNAL_HEADER } from "./internalTraffic";
import { isOptedOut } from "./analytics-optout";
import { landingSrcSlug } from "./analytics-tags";

export type AnalyticsEnvironment = "production" | "preview" | "development";

export const INTERNAL_FLAG_KEY = "fof-native-internal-v1";
export const LANDING_SRC_KEY = "fof-native-landing-src-v1";

/** localhost, loopback and *.local. These hosts never count as production traffic. */
export function isLocalHost(hostname: string | undefined): boolean {
  if (!hostname) return false;
  return /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$|\.local$/.test(hostname);
}

/** The Vercel preview and project hosts (*.vercel.app), including the apex. */
export function isVercelAppHost(hostname: string | undefined): boolean {
  if (!hostname) return false;
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "vercel.app" || host.endsWith(".vercel.app");
}

type Env = Record<string, string | undefined>;

/**
 * Resolve the deploy environment. `env` and `hostname` are injectable for tests;
 * at runtime they default to the inlined build env and window.location.
 */
export function resolveEnvironment(
  env: Env = {
    NEXT_PUBLIC_VERCEL_ENV: process.env.NEXT_PUBLIC_VERCEL_ENV,
    NODE_ENV: process.env.NODE_ENV,
  },
  hostname: string | undefined = typeof window === "undefined" ? undefined : window.location.hostname,
): AnalyticsEnvironment {
  const v = env.NEXT_PUBLIC_VERCEL_ENV;
  if (v === "production" || v === "preview" || v === "development") return v;
  if (env.NODE_ENV !== "production") return "development";
  if (isLocalHost(hostname)) return "development";
  return "production";
}

function readInternalFlag(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.localStorage.getItem(INTERNAL_FLAG_KEY) === "1") return true;
  } catch {
    // localStorage blocked: fall through to the tab-only copy.
  }
  try {
    // Tab-only copy: written alongside localStorage, and the only copy when
    // localStorage is blocked. Also honours flags set before it became sticky.
    return window.sessionStorage.getItem(INTERNAL_FLAG_KEY) === "1";
  } catch {
    return false;
  }
}

function writeInternalFlag(on: boolean) {
  for (const store of ["localStorage", "sessionStorage"] as const) {
    try {
      if (on) window[store].setItem(INTERNAL_FLAG_KEY, "1");
      else window[store].removeItem(INTERNAL_FLAG_KEY);
    } catch {
      // that store is blocked; the other one still holds the flag
    }
  }
}

/**
 * Read `?internal` from the URL, persist it for this browser (localStorage, so
 * it sticks across tabs and visits until ?internal=0), and strip it from the
 * address bar so it never lands in a copied share link. Call once on the client
 * before analytics initialises (AnalyticsProvider).
 */
export function syncInternalFromUrl(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const url = new URL(window.location.href);
    const v = url.searchParams.get("internal");
    if (v === "1" || v === "true") {
      writeInternalFlag(true);
      console.info("[Flow of Funds] This browser is marked internal (is_internal=true) until ?internal=0.");
    } else if (v === "0" || v === "false") {
      writeInternalFlag(false);
      console.info("[Flow of Funds] This browser is no longer marked internal.");
    }
    if (url.searchParams.has("internal")) {
      url.searchParams.delete("internal");
      const qs = url.searchParams.toString();
      window.history.replaceState(null, "", url.pathname + (qs ? `?${qs}` : "") + url.hash);
    }
  } catch {
    // URL or storage unavailable: fall through to the stored state.
  }
  return readInternalFlag();
}

let sourceNoteLogged = false;

/**
 * One friendly line in the browser console for every visitor (the internal
 * notices above only show for owner/tester browsers). Once per page load,
 * plain console.log, no styling. Not tied to analytics or the opt-out: it
 * sends nothing anywhere.
 */
export function logSourceNote(): void {
  if (typeof window === "undefined" || sourceNoteLogged) return;
  sourceNoteLogged = true;
  console.log("Reading the source? The settlement file is in the other folder.");
}

export function isAutomated(): boolean {
  try {
    return typeof navigator !== "undefined" && navigator.webdriver === true;
  } catch {
    return false;
  }
}

/**
 * True when this browser must not send analytics anywhere: the ?notrack=1
 * opt-out, an automated browser, localhost, a *.vercel.app host, or any
 * deploy that is not production.
 */
export function isTrackingExcluded(
  environment: AnalyticsEnvironment = resolveEnvironment(),
  hostname: string | undefined = typeof window === "undefined" ? undefined : window.location.hostname,
  automated: boolean = isAutomated(),
  optedOut: boolean = isOptedOut(),
): boolean {
  if (optedOut || automated) return true;
  if (isLocalHost(hostname) || isVercelAppHost(hostname)) return true;
  return environment !== "production";
}

export function readLandingSrc(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return landingSrcSlug(window.sessionStorage.getItem(LANDING_SRC_KEY));
  } catch {
    return undefined;
  }
}

/**
 * Read `?src=` from the URL, keep it for this tab when it is a slug, and strip
 * it from the address bar either way so it never lands in a copied link.
 */
export function syncLandingSrcFromUrl(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has("src")) {
      const slug = landingSrcSlug(url.searchParams.get("src"));
      if (slug) window.sessionStorage.setItem(LANDING_SRC_KEY, slug);
      url.searchParams.delete("src");
      const qs = url.searchParams.toString();
      window.history.replaceState(null, "", url.pathname + (qs ? `?${qs}` : "") + url.hash);
    }
  } catch {
    // URL or storage unavailable: fall through to the stored slug.
  }
  return readLandingSrc();
}

export type AnalyticsContext = {
  environment: AnalyticsEnvironment;
  is_internal: boolean;
  internal_reason?: "flag" | "environment" | "automation";
  landing_src?: string;
};

export function analyticsContext(
  environment: AnalyticsEnvironment = resolveEnvironment(),
  flagged: boolean = readInternalFlag(),
  automated: boolean = isAutomated(),
  landingSrc: string | undefined = readLandingSrc(),
): AnalyticsContext {
  const internal_reason: AnalyticsContext["internal_reason"] = flagged
    ? "flag"
    : environment !== "production"
      ? "environment"
      : automated
        ? "automation"
        : undefined;
  const src = landingSrcSlug(landingSrc);
  const base: AnalyticsContext = internal_reason
    ? { environment, is_internal: true, internal_reason }
    : { environment, is_internal: false };
  return src ? { ...base, landing_src: src } : base;
}

/**
 * Header for our own API calls (AI requests, feedback) so the server can tag
 * the stored row as internal: `x-fof-internal: flag | environment | automation`.
 * Empty for real visitors.
 */
export function internalRequestHeaders(ctx: AnalyticsContext = analyticsContext()): Record<string, string> {
  return ctx.is_internal && ctx.internal_reason ? { [INTERNAL_HEADER]: ctx.internal_reason } : {};
}
