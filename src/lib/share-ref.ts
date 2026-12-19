// Share attribution: did a shared diagram bring someone new into the studio?
//
// Every share link gets a `share_id`: 10 lowercase hex characters derived from
// the link's own key with SHA-256. It is stable (the same link always gives the
// same id, so views, clicks and the diagrams they lead to join up) and
// content-free. It is deliberately NOT the raw /s/<id>: that id is the key that
// opens the stored diagram, which is why redactUrl keeps it out of Google
// Analytics page paths. The derived id cannot open anything. To find the link
// behind a share_id in /admin data, see docs/analytics.md ("Share attribution").
//
// The id travels from the share page into the studio as `?ref=<share_id>`; the
// studio stashes it in sessionStorage for the tab, so the visit's later
// prompt_submitted (from_share) and diagram_rendered (ref_share_id) carry it.
//
// Dependency-free and runtime-neutral: Web Crypto works in the browser, in
// Node (server components, the check scripts) and on the edge.

export const SHARE_REF_PARAM = "ref";
export const SHARE_REF_KEY = "fof-native-share-ref-v1";
const SHARE_ID_RE = /^[0-9a-f]{10}$/;
const SHORT_ID_RE = /^[A-Za-z0-9]{10}$/;

/** Which kind of link the key came from: a short /s/<id> or a /share/<hash>. */
export type ShareKind = "s" | "h";

/** True for a well-formed share_id (10 lowercase hex). */
export function isShareId(value: unknown): value is string {
  return typeof value === "string" && SHARE_ID_RE.test(value);
}

/** The content-free share_id for a link key. */
export async function shareIdFor(kind: ShareKind, key: string): Promise<string> {
  const bytes = new TextEncoder().encode(`fof-share:${kind}:${key}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest.slice(0, 5), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The link kind and key for a share URL or path: /s/<id> or /share/<hash>.
 * Null for anything else.
 */
export function shareKeyOf(url: string): { kind: ShareKind; key: string } | null {
  let path = url;
  try {
    path = new URL(url, "https://x.invalid").pathname;
  } catch {
    return null;
  }
  const short = path.match(/^\/s\/([^/?#]+)$/);
  if (short && SHORT_ID_RE.test(short[1])) return { kind: "s", key: short[1] };
  const long = path.match(/^\/share\/([^/?#]+)$/);
  if (long && long[1].length > 0) return { kind: "h", key: long[1] };
  return null;
}

/** share_id for a share URL, or null when it is not a share link. */
export async function shareIdForUrl(url: string): Promise<string | null> {
  const k = shareKeyOf(url);
  return k ? shareIdFor(k.kind, k.key) : null;
}

/** "short" for /s/<id>, "long" for the self-contained /share/<hash>. */
export function shareLinkMethod(url: string): "short" | "long" {
  return shareKeyOf(url)?.kind === "s" ? "short" : "long";
}

/** Append ?ref=<share_id> to a studio href, keeping any #fragment last. */
export function withShareRef(href: string, shareId: string | null | undefined): string {
  if (!isShareId(shareId)) return href;
  const hashAt = href.indexOf("#");
  const base = hashAt === -1 ? href : href.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : href.slice(hashAt);
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}${SHARE_REF_PARAM}=${shareId}${hash}`;
}

/** Read a share_id back out of an href (the ?ref param), or null. */
export function shareRefFromHref(href: string): string | null {
  try {
    const v = new URL(href, "https://x.invalid").searchParams.get(SHARE_REF_PARAM);
    return isShareId(v) ? v : null;
  } catch {
    return null;
  }
}

/** The share this tab arrived from, if any (sessionStorage, per tab). */
export function currentShareRef(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const v = window.sessionStorage.getItem(SHARE_REF_KEY);
    return isShareId(v) ? v : null;
  } catch {
    return null;
  }
}

/** Remember the share this tab came from. Ignores anything malformed. */
export function rememberShareRef(shareId: string | null | undefined): boolean {
  if (typeof window === "undefined" || !isShareId(shareId)) return false;
  try {
    window.sessionStorage.setItem(SHARE_REF_KEY, shareId);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read `?ref=<share_id>` from the current URL, remember it for the tab, and
 * strip it from the address bar so it never rides into a copied link. Returns
 * the share_id when one arrived.
 */
export function consumeShareRefFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(SHARE_REF_PARAM)) return null;
    const v = url.searchParams.get(SHARE_REF_PARAM);
    url.searchParams.delete(SHARE_REF_PARAM);
    const qs = url.searchParams.toString();
    window.history.replaceState(null, "", url.pathname + (qs ? `?${qs}` : "") + url.hash);
    if (!isShareId(v)) return null;
    rememberShareRef(v);
    return v;
  } catch {
    return null;
  }
}
