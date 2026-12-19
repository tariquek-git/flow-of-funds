/**
 * Access gate primitives, shared by the edge middleware and the unlock route.
 * The deployed app fronts a paid Anthropic key, so every page and API call
 * requires a cookie proving the shared secret was entered once at /unlock.
 *
 * Cookie value = hex(HMAC-SHA256(secret, TAG)): deterministic, so the edge
 * middleware can verify it statelessly, and rotating FOF_GATE_SECRET
 * invalidates every issued cookie at once. Web Crypto only — must stay
 * edge-runtime safe.
 */

export const GATE_COOKIE = "fof_gate";
const TAG = "fof-native-unlock-v1";

/**
 * Owner-only admin gate. Deliberately SEPARATE from the tester gate above:
 *  - its own cookie (`fof_admin`) so an admin session is distinct from a tester
 *    session and neither one grants the other,
 *  - its own HMAC tag so a `fof_gate` token can never be replayed as a valid
 *    `fof_admin` token (different domain-separation string ⇒ different digest),
 *  - keyed off `FOF_ADMIN_SECRET`, not `FOF_GATE_SECRET`.
 * The admin gate protects the conversation-review surface, which exposes logged
 * prompts/replies — a higher bar than the tester passphrase.
 */
export const ADMIN_COOKIE = "fof_admin";
const ADMIN_TAG = "fof-native-admin-v1";

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function gateToken(secret: string): Promise<string> {
  return hmacHex(secret, TAG);
}

/**
 * ISO 8601 week key in UTC, e.g. "2026-W40". Uses the ISO week-year (so the
 * last days of December can belong to week 1 of the next year), and always
 * includes the year so the same week number a year later is a different key.
 */
export function isoWeekKey(date: Date = new Date()): string {
  // Midnight UTC of the date's calendar day, then move to the Thursday of its
  // ISO week: the Thursday decides which year the week belongs to.
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Admin cookie token for the ISO week containing `at` (default: now). Same
 *  construction as `gateToken` but a distinct tag, so the two token spaces
 *  never overlap and one cookie can't authenticate as the other. The week is
 *  folded into the HMAC message, so a token stops verifying once it is more
 *  than one week old, with no server-side session store. */
export function adminToken(secret: string, at: Date = new Date()): Promise<string> {
  return hmacHex(secret, `${ADMIN_TAG}:${isoWeekKey(at)}`);
}

/** Tokens a cookie may carry right now: this week's and last week's, so a
 *  cookie issued just before a week rollover (UTC Monday 00:00) still works
 *  for the owner's next visit. Anything older is rejected. */
export function adminTokensAccepted(secret: string, now: Date = new Date()): Promise<string[]> {
  const lastWeek = new Date(now.getTime() - 7 * 86_400_000);
  return Promise.all([adminToken(secret, now), adminToken(secret, lastWeek)]);
}

export function constantTimeEqual(a: string, b: string): boolean {
  // Compare full length even on mismatch — no early exit for timing.
  const len = Math.max(a.length, b.length);
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}
