/**
 * Landing -> studio `?q=` handoff policy (security review M1).
 *
 * `/studio?q=<prompt>` used to auto-run a paid generation for ANY visitor from
 * ANY referrer, so a third-party page could navigate its visitors there and
 * spend the daily AI budget from their own IPs (per-IP limits don't bind).
 *
 * Now a `?q` only auto-runs when there is same-origin proof that the visitor
 * typed it on our own landing page. Either:
 *  1. A one-shot token in sessionStorage under HANDOFF_TOKEN_KEY, written by the
 *     landing on submit via `markLandingHandoff(q)` (sessionStorage is
 *     per-origin, so a foreign site cannot write it). Consumed on first read.
 *  2. The existing handoff mechanism (`window.__fofHandoff.q`, parked by the
 *     layout's URL sanitizer, or the raw `?q`) accompanied by a SAME-ORIGIN
 *     `document.referrer`. The site's Referrer-Policy is
 *     strict-origin-when-cross-origin, so a cross-site navigation carries only
 *     the foreign origin (or nothing) and can never pass this check.
 * Anything else prefills the composer and waits for a click. That includes the
 * fixed prompts old example links redirect to (lib/flows/legacyLinks.ts): they
 * used to draw on arrival, but crawlers and proxy fleets followed them and each
 * visit was a paid generation nobody watched (9 of 15 draws, Oct 21 2026).
 */

export const HANDOFF_TOKEN_KEY = "fof-handoff-token-v1";
/** A token older than this is stale (e.g. a tab restored hours later). */
export const HANDOFF_TOKEN_TTL_MS = 2 * 60 * 1000;

type Token = { q: string; ts: number };

/** Called by the landing page right before navigating to /studio?q=…. */
export function markLandingHandoff(q: string, now = Date.now()): void {
  try {
    sessionStorage.setItem(HANDOFF_TOKEN_KEY, JSON.stringify({ q: q.trim(), ts: now } satisfies Token));
  } catch {
    // storage unavailable: the same-origin referrer path still works
  }
}

/** Read and REMOVE the token (one-shot). Returns null if absent/malformed. */
export function consumeHandoffToken(): Token | null {
  try {
    const raw = sessionStorage.getItem(HANDOFF_TOKEN_KEY);
    sessionStorage.removeItem(HANDOFF_TOKEN_KEY);
    if (!raw) return null;
    const t = JSON.parse(raw) as Partial<Token>;
    return typeof t.q === "string" && typeof t.ts === "number" ? { q: t.q, ts: t.ts } : null;
  } catch {
    return null;
  }
}

export function isSameOriginReferrer(referrer: string, origin: string): boolean {
  if (!referrer) return false;
  try {
    return new URL(referrer).origin === origin;
  } catch {
    return false;
  }
}

/** Pure decision: "run" the prompt automatically, or only "prefill" it. */
export function handoffAction(input: {
  q: string;
  token: Token | null;
  referrer: string;
  origin: string;
  now?: number;
}): "run" | "prefill" {
  const now = input.now ?? Date.now();
  const q = input.q.trim();
  if (
    input.token &&
    input.token.q.trim() === q &&
    now - input.token.ts >= 0 &&
    now - input.token.ts <= HANDOFF_TOKEN_TTL_MS
  ) {
    return "run";
  }
  if (isSameOriginReferrer(input.referrer, input.origin)) return "run";
  return "prefill";
}
