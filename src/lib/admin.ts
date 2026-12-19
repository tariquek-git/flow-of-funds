/**
 * Server-side admin-cookie verification, shared by the admin page and the admin
 * data route. Kept separate from the tester gate so the owner-only review
 * surface is gated by its OWN secret + cookie.
 *
 * Fail-closed: if `FOF_ADMIN_SECRET` is unset, admin is DISABLED — no cookie can
 * ever be valid, so the review surface stays dark rather than open.
 */

import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { ADMIN_COOKIE, adminTokensAccepted, constantTimeEqual } from "@/lib/gate";
import { clientIp, ipRateKey, rateLimit } from "@/lib/ratelimit";

/**
 * The admin secret exactly as EVERY consumer must use it: trimmed.
 *
 * A secret pasted into a host's env dashboard (Vercel) often carries a trailing
 * newline/space. The cookie check, /api/admin-unlock, AND the SECURITY DEFINER
 * data RPCs all compare against the CLEAN password — the RPC's stored hash is
 * `sha256(trim(password))` (see db/README.md). So any consumer that sends
 * the raw env value would mismatch and the RPC would silently return empty
 * (login still works, but the panel shows no data). Routing every read through
 * this one accessor keeps them in lockstep and stops that drift from recurring.
 *
 * Returns undefined when unset so callers fail closed.
 */
export function adminSecret(): string | undefined {
  return process.env.FOF_ADMIN_SECRET?.trim() || undefined;
}

/** True only when an `fof_admin` cookie matching the configured secret is
 *  present. Returns false (locked) whenever `FOF_ADMIN_SECRET` is unset. */
export async function isAdmin(): Promise<boolean> {
  const secret = adminSecret();
  if (!secret) return false; // admin disabled — fail closed
  const cookie = (await cookies()).get(ADMIN_COOKIE)?.value;
  if (!cookie) return false;
  // Current or previous ISO week (UTC); see adminTokensAccepted. Check both
  // without short-circuiting so timing doesn't reveal which week matched.
  const accepted = await adminTokensAccepted(secret);
  let ok = false;
  for (const t of accepted) ok = constantTimeEqual(cookie, t) || ok;
  return ok;
}

/** True when the admin gate is configured at all (secret present). Lets the
 *  page distinguish "wrong/no cookie" from "admin not set up on this deploy". */
export function adminConfigured(): boolean {
  return !!adminSecret();
}

/**
 * Gate for every /api/admin/* data route: returns null when the request carries
 * a valid admin cookie, otherwise a 401, or a 429 once the caller (keyed on
 * IPv4 / IPv6 /64) has made too many unauthenticated attempts. Only FAILED
 * attempts consume tokens, so the owner's own panel polling is never throttled.
 *
 * Why: the admin data functions compare an unsalted sha256 of the admin secret.
 * Password guesses over HTTP are throttled at /api/admin-unlock (same /64 key);
 * this caps cookie-forging / probing on the data routes. The real defense is a
 * long random FOF_ADMIN_SECRET (>= 128 bits, e.g. `openssl rand -base64 24`).
 */
export async function adminApiGuard(req: Request): Promise<NextResponse | null> {
  if (await isAdmin()) return null;
  const gate = await rateLimit("admin-api-fail", ipRateKey(clientIp(req)), 20, 300); // 20 / 5 min
  if (!gate.ok) {
    return NextResponse.json(
      { error: "Too many attempts. Wait a bit and try again." },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSec) } },
    );
  }
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}
