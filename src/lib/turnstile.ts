const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/**
 * Cloudflare Turnstile bot check for /api/agent. DORMANT + FAIL-OPEN by design:
 *
 * LAUNCH REQUIREMENT (security review H2): set NEXT_PUBLIC_TURNSTILE_SITE_KEY and
 * TURNSTILE_SECRET_KEY before a public launch. Without them the same-origin
 * Origin check is the only browser signal and any script can forge Origin, so
 * per-IP limits plus the daily cap are all that stand in front of the paid key.
 * Set TURNSTILE_ALLOWED_HOSTNAMES (e.g. flows.fintechnorth.ca) to pin the
 * hostname check; it otherwise defaults to the request Host.
 *
 * the feature only exists when BOTH the public site key and the server secret
 * are set. With either unset, `turnstileEnabled()` is false and the route skips
 * verification entirely — the tool behaves exactly as it did before Turnstile
 * shipped, so this code can deploy before the owner provisions keys.
 *
 * Server-safe: the secret is read from TURNSTILE_SECRET_KEY (no NEXT_PUBLIC_
 * prefix, so it is never bundled to the browser) and this module is only
 * imported by the server route.
 *
 * When enabled, a fresh single-use token (<=300s TTL) must accompany each POST
 * and is verified here BEFORE any model spend (right after the same-origin
 * guard). Re-sending a used token returns Cloudflare error `timeout-or-duplicate`.
 */
export function turnstileEnabled(): boolean {
  return (
    !!process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY && !!process.env.TURNSTILE_SECRET_KEY
  );
}

/** Successful siteverify response (only the fields we read). */
type SiteverifyResult = {
  success: boolean;
  "error-codes"?: string[];
  hostname?: string;
  challenge_ts?: string;
  action?: string;
};

/**
 * Verify a client token against Cloudflare siteverify.
 *
 *  - Returns { ok: true } when Turnstile is DORMANT (no-op) or the token is valid.
 *  - Returns { ok: false, reason } when enabled and the token is missing/invalid.
 *
 * NETWORK FAILURE POLICY: a *configured* Turnstile is a deliberate gate, so if
 * Cloudflare itself is unreachable we FAIL CLOSED (reject) rather than wave bot
 * traffic through onto a paid key. This is intentionally stricter than the
 * dormant fail-open above: dormant = "feature off"; enabled-but-down = "gate is
 * on, can't confirm, so deny". The existing rate limits + daily $ cap remain the
 * backstop either way. (To prefer availability on a Cloudflare outage, change
 * the catch below to `return { ok: true }`.)
 */
/**
 * Hostnames a Turnstile token may have been issued on (security review H2/L7).
 * TURNSTILE_ALLOWED_HOSTNAMES (comma-separated) wins; otherwise the request's
 * own Host header (port stripped). A token solved on another site that reuses
 * our public site key is refused. Returns [] when nothing is known, in which
 * case the check is skipped (only possible for a Host-less request).
 */
export function turnstileAllowedHostnames(requestHost?: string | null): string[] {
  const env = (process.env.TURNSTILE_ALLOWED_HOSTNAMES ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (env.length) return env;
  const h = (requestHost ?? "").trim().toLowerCase().replace(/:\d+$/, "");
  return h ? [h] : [];
}

export async function verifyTurnstile(
  token: unknown,
  remoteIp?: string | null,
  /** Request Host header, used for the siteverify hostname check. */
  requestHost?: string | null,
  /** Test seam: defaults to the global fetch. */
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  // Dormant: no keys → no-op, behave exactly as today.
  if (!turnstileEnabled()) return { ok: true };

  const secret = process.env.TURNSTILE_SECRET_KEY as string;

  // Cheap rejects before spending a network round-trip on an obviously bad call.
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) {
    return { ok: false, reason: "missing-token" };
  }

  // Don't let a slow/unreachable Cloudflare hang the request path.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5_000);
  try {
    const form = new URLSearchParams();
    form.set("secret", secret);
    form.set("response", token);
    if (remoteIp) form.set("remoteip", remoteIp);

    const res = await fetchImpl(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, reason: `siteverify-http-${res.status}` };

    const data = (await res.json()) as SiteverifyResult;
    if (data.success) {
      // Hostname binding: a valid token minted on some other site (our site key
      // is public) must not unlock this API.
      const allowed = turnstileAllowedHostnames(requestHost);
      const got = (data.hostname ?? "").toLowerCase();
      if (allowed.length && !allowed.includes(got)) return { ok: false, reason: "hostname-mismatch" };
      return { ok: true };
    }
    return { ok: false, reason: (data["error-codes"] ?? ["verify-failed"]).join(",") };
  } catch {
    // Enabled but Cloudflare unreachable/timed out → fail closed (see policy above).
    return { ok: false, reason: "siteverify-unreachable" };
  } finally {
    clearTimeout(timer);
  }
}
