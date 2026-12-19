// Internal traffic: the owner's own checks and release smoke runs must not
// count as real usage in /admin.
//
// Two signals, both content-free in what they store:
//  1. The browser said so. `?internal=1` sets a sticky per-browser flag
//     (analytics-context.ts); the studio then sends `x-fof-internal: <reason>`
//     with every AI request and `isInternal` with feedback, and every analytics
//     event already carries is_internal.
//  2. The prompt said so. Release checks use fixed, fictional wording; the
//     server recognises it even when the flag was not set (a fresh CI browser).
//
// Stored rows get `isInternal: true` and an `internalReason`; the /admin stats
// functions (db/migrations/0007) leave them out. Nothing is dropped: internal
// rows stay readable in the conversation list for debugging.
//
// Dependency-free so the route, the client and the check scripts share it.

export const INTERNAL_HEADER = "x-fof-internal";

export type InternalReason = "flag" | "environment" | "automation" | "release_check";

const RELEASE_OPENERS = /^\s*(?:fictional release test|release check|live release check|final release verification)\b/i;

/** QA phrasings seen in production traffic: the release-check wording anywhere
    in the prompt ("Live release check, fictional scenario: ...", "Release
    check with fictional parties: ..."), and the two fixed openers the smoke
    runs use for a made-up flow ("Show a fictional ...", "Draw a new diagram:
    a fictional ..."). */
const RELEASE_PHRASES = /\b(?:fictional release|release (?:check|test|verification))\b/i;
const FICTIONAL_OPENERS = /^\s*(?:show a fictional|draw a new diagram:?\s+a fictional)\b/i;

/**
 * True for an obvious release-check prompt: one that opens with "Fictional
 * release test", "Release check", "Live release check", "Final release
 * verification", "Show a fictional" or "Draw a new diagram: a fictional", that
 * contains "fictional release", "release check", "release test" or "release
 * verification", or that mentions both "fictional" and "release" anywhere.
 */
export function isReleaseCheckPrompt(prompt: unknown): boolean {
  if (typeof prompt !== "string") return false;
  const text = prompt.slice(0, 4_000);
  if (RELEASE_OPENERS.test(text) || FICTIONAL_OPENERS.test(text) || RELEASE_PHRASES.test(text)) return true;
  return /\bfictional\b/i.test(text) && /\brelease\b/i.test(text);
}

const HEADER_REASONS = new Set<InternalReason>(["flag", "environment", "automation"]);

/** The client's claim, read from the request header. Unknown values are ignored. */
export function internalReasonFromHeader(value: string | null | undefined): InternalReason | null {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "1" || v === "true") return "flag";
  return HEADER_REASONS.has(v as InternalReason) ? (v as InternalReason) : null;
}

/** The server's decision for one stored row. Release-check wording wins over a missing flag. */
export function internalVerdict(input: {
  header?: string | null;
  prompt?: unknown;
  bodyFlag?: unknown;
}): { isInternal: boolean; internalReason: InternalReason | null } {
  const fromHeader = internalReasonFromHeader(input.header);
  if (fromHeader) return { isInternal: true, internalReason: fromHeader };
  if (input.bodyFlag === true) return { isInternal: true, internalReason: "flag" };
  if (isReleaseCheckPrompt(input.prompt)) return { isInternal: true, internalReason: "release_check" };
  return { isInternal: false, internalReason: null };
}
