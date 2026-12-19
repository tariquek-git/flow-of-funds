// "Don't track this browser" — lets the owner (and any dev/test session) keep
// their own visits out of EVERY analytics sink: Google Analytics
// (never init; GA's ga-disable kill switch is also set), the first-party /api/event store (the track() bridge short-circuits), and the server conversation log (an
// `x-fof-notrack` header on the agent request).
//
// Toggle it by visiting any page with `?notrack=1` (opt out) or `?notrack=0`
// (opt back in). The choice persists per-browser in localStorage, so you set it
// once on each device/browser you use. SSR-safe — always false on the server.

export const OPTOUT_KEY = "fof-native-notrack";

/**
 * The browser's own "don't track me" signals: Global Privacy Control
 * (navigator.globalPrivacyControl) and the older Do Not Track header value.
 * Either one opts the visitor out, and ?notrack=0 cannot override it.
 */
export function hasPrivacySignal(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (typeof navigator === "undefined") return false;
    const nav = navigator as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
    if (nav.globalPrivacyControl === true) return true;
    const dnt = nav.doNotTrack ?? (window as Window & { doNotTrack?: string }).doNotTrack ?? nav.msDoNotTrack;
    return dnt === "1" || dnt === "yes";
  } catch {
    return false;
  }
}

export function isOptedOut(): boolean {
  if (typeof window === "undefined") return false;
  if (hasPrivacySignal()) return true;
  // The query wins over storage for this load. ?notrack=1 must drop the first
  // page view, before React writes localStorage and strips the address.
  try {
    const v = new URL(window.location.href).searchParams.get("notrack");
    if (v === "1" || v === "true") return true;
    if (v === "0" || v === "false") return false;
  } catch {
    // unreadable URL: fall through to the stored choice
  }
  try {
    return window.localStorage.getItem(OPTOUT_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Read `?notrack` from the URL, persist the choice, strip the param from the
 * address bar, and return the resulting opt-out state. Call once on the client
 * (AnalyticsProvider). Idempotent and safe when the param is absent.
 */
/**
 * Inline script that stores ?notrack and sets GA's kill switch before gtag.js
 * loads. Covers the same exclusions as isTrackingExcluded (localhost,
 * *.vercel.app, webdriver, GPC/DNT, ?notrack, and a non-production Vercel env) for the
 * gap before React hydrates. Returns null when the measurement id is not a
 * GA4 id, so it is never interpolated into the page from an unexpected value.
 */
export function gaDisableBootstrap(measurementId: string): string | null {
  if (!/^G-[A-Z0-9]+$/.test(measurementId)) return null;
  const key = JSON.stringify(OPTOUT_KEY);
  const env = JSON.stringify(process.env.NEXT_PUBLIC_VERCEL_ENV ?? "");
  return `(function(){try{var h=location.hostname||"";var local=/^(localhost|127\\.0\\.0\\.1|\\[::1\\]|0\\.0\\.0\\.0)$|\\.local$/.test(h);var preview=h==="vercel.app"||/\\.vercel\\.app$/.test(h);var auto=false;try{auto=navigator.webdriver===true;}catch(e){}var sig=false;try{var d=navigator.doNotTrack||window.doNotTrack||navigator.msDoNotTrack;sig=navigator.globalPrivacyControl===true||d==="1"||d==="yes";}catch(e){}try{var q=new URLSearchParams(location.search).get("notrack");if(q==="1"||q==="true"){localStorage.setItem(${key},"1");}else if(q==="0"||q==="false"){localStorage.removeItem(${key});}}catch(e){}var off=false;try{off=localStorage.getItem(${key})==="1";}catch(e){}var env=${env};if(local||preview||auto||sig||off||(env&&env!=="production")){window["ga-disable-${measurementId}"]=true;}}catch(e){}})();`;
}

export function syncOptOutFromUrl(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const url = new URL(window.location.href);
    const v = url.searchParams.get("notrack");
    if (v === "1" || v === "true") {
      window.localStorage.setItem(OPTOUT_KEY, "1");
      console.info("[Flow of Funds] Analytics opt-out is ON for this browser.");
    } else if (v === "0" || v === "false") {
      window.localStorage.removeItem(OPTOUT_KEY);
      console.info("[Flow of Funds] Analytics opt-out is OFF for this browser.");
    }
    // Don't leave ?notrack lingering in the URL / history / share links.
    if (url.searchParams.has("notrack")) {
      url.searchParams.delete("notrack");
      const qs = url.searchParams.toString();
      window.history.replaceState(null, "", url.pathname + (qs ? `?${qs}` : "") + url.hash);
    }
  } catch {
    // ignore — URL or localStorage unavailable
  }
  return isOptedOut();
}
