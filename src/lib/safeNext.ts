/**
 * Post-unlock redirect target (security review L1). Only a same-origin path is
 * honoured. Prefix checks on the raw string are not enough: browsers strip
 * tabs/newlines and treat "\\" as "/" when parsing, so "/%09/evil.com" (decoded
 * to "/\t/evil.com") passed `startsWith("/") && !startsWith("//")` and then
 * navigated to //evil.com. Parse with the real URL parser against our origin
 * and keep only path + query + hash when the origin is unchanged.
 */
export function safeNextPath(next: string | null | undefined, origin: string, fallback = "/studio"): string {
  if (!next) return fallback;
  try {
    const u = new URL(next, origin);
    if (u.origin !== origin) return fallback;
    const path = u.pathname + u.search + u.hash;
    // Belt and braces: the result must itself be a single-slash relative path.
    return path.startsWith("/") && !path.startsWith("//") ? path : fallback;
  } catch {
    return fallback;
  }
}
