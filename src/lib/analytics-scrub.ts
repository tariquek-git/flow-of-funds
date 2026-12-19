// Content scrubbers for analytics. Dependency-free so the check script can
// exercise them under Node, and shared by every sink:
//   - sanitizeEventProps: applied in track() before props fan out to Google
//     Analytics and the first-party /api/event store.
//   - redactUrl / analyticsPageLocation / analyticsPageTitle: every URL and
//     page title sent to Google Analytics.
//
// The contract (see docs/analytics.md and /privacy): analytics carries event
// names, enums, counts, booleans and rounded timings. Never what someone typed
// (prompt text), never diagram content (node/edge labels, titles, notes).

/**
 * Property keys that could carry user or diagram content. Any event property
 * with one of these names (case-insensitive) is dropped, whatever its value.
 * Call sites should never send them; this is the backstop.
 */
export const CONTENT_KEYS: ReadonlySet<string> = new Set([
  "prompt",
  "text",
  "query",
  "q",
  "d",
  "input",
  "message",
  "content",
  "label",
  "labels",
  "title",
  "description",
  "narrative",
  "note",
  "notes",
  "comment",
  "feedback",
  "body",
  "email",
  "name",
  "flow",
  "diagram",
]);

/** Longest string value allowed on a domain-event property (enums and ids fit). */
export const MAX_PROP_STRING = 64;

type PropValue = string | number | boolean | null | undefined;
export type EventProps = Record<string, PropValue>;

/**
 * Drop content-bearing keys, over-long strings, and non-primitive values from a
 * domain event's props. Returns a new object; never throws.
 */
export function sanitizeEventProps(props: Record<string, unknown> | undefined): EventProps {
  const out: EventProps = {};
  if (!props || typeof props !== "object") return out;
  for (const [key, value] of Object.entries(props)) {
    if (CONTENT_KEYS.has(key.toLowerCase())) continue;
    if (typeof value === "string") {
      if (value.length > MAX_PROP_STRING) continue;
      out[key] = value;
    } else if (typeof value === "number") {
      if (Number.isFinite(value)) out[key] = value;
    } else if (typeof value === "boolean" || value === null || value === undefined) {
      out[key] = value;
    }
    // objects / arrays / functions: dropped (nothing nested rides along)
  }
  return out;
}

/**
 * Make a URL (or path) safe for analytics: drop the query string and fragment
 * (a handed-off scenario rides in ?q= / ?d=, a shared flow in #f=), and collapse
 * the /share/<hash> path segment, because that hash IS the whole diagram
 * (compressed, not encrypted: labels and all), and the /s/<id> short-link id,
 * because the id is the key that opens a stored diagram.
 */
export function redactUrl(url: string): string {
  return url
    .split(/[?#]/)[0]
    .replace(/\/share\/[^/]+/, "/share/[hash]")
    .replace(/\/s\/[^/]+/, "/s/[id]");
}

/**
 * The page_location sent to Google Analytics:
 * origin + path only, via redactUrl. No query string (?q=, ?d=, ?seed=), no
 * fragment (#f=), and /share/<hash> collapsed to /share/[hash]. Returns
 * undefined for anything that is not an absolute URL.
 */
export function analyticsPageLocation(href: string): string | undefined {
  try {
    const u = new URL(href);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    return u.origin + redactUrl(u.pathname);
  } catch {
    return undefined;
  }
}

/**
 * The page_title sent to Google Analytics. A shared flow's document title is
 * the diagram's own title (content), so /share/* pages report a fixed title.
 */
export function analyticsPageTitle(pathname: string, documentTitle: string): string {
  return /^\/(share|s)(\/|$)/.test(pathname) ? "Shared flow" : documentTitle.slice(0, 100);
}
