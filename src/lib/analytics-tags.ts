// Dependency-free analytics tags: slug and enum checks shared by the client,
// the /api/event store and the offline check script. No browser, no network.

export const LANDING_SRC_MAX = 32;

/** A campaign slug: lowercase letters, digits and single hyphens. */
export function landingSrcSlug(raw: string | null | undefined): string | undefined {
  if (raw == null) return undefined;
  const value = raw.trim().toLowerCase();
  if (value.length < 1 || value.length > LANDING_SRC_MAX) return undefined;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) return undefined;
  return value;
}

export const OUTBOUND_DESTINATIONS = ["cal", "linkedin", "luma", "whatsapp", "money2020", "other"] as const;
export type OutboundDestination = (typeof OUTBOUND_DESTINATIONS)[number];

const OUTBOUND_DESTINATION_SET: ReadonlySet<string> = new Set(OUTBOUND_DESTINATIONS);

export function isOutboundDestination(value: string): value is OutboundDestination {
  return OUTBOUND_DESTINATION_SET.has(value);
}

/** header, footer, menu, page, or a short section id. */
export function isPlacement(value: string): boolean {
  return /^(header|footer|menu|page|[a-z][a-z0-9_-]{0,31})$/.test(value);
}

type HostMatch = (host: string) => boolean;

const DESTINATION_HOSTS: ReadonlyArray<readonly [OutboundDestination, HostMatch]> = [
  ["cal", (h) => h === "cal.com" || h.endsWith(".cal.com")],
  ["linkedin", (h) => h === "linkedin.com" || h.endsWith(".linkedin.com")],
  ["luma", (h) => h === "lu.ma" || h.endsWith(".lu.ma") || h === "luma.com" || h.endsWith(".luma.com")],
  ["whatsapp", (h) => h === "wa.me" || h === "whatsapp.com" || h.endsWith(".whatsapp.com")],
  ["money2020", (h) => h === "money2020.com" || h.endsWith(".money2020.com")],
];

/**
 * Enum for an outbound http(s) link, or null when the link stays on this page's
 * host (or is not http(s)). The URL itself is never returned.
 */
export function outboundDestination(href: string, pageHost: string): OutboundDestination | null {
  let url: URL;
  try {
    url = new URL(href, `https://${pageHost || "flows.fintechnorth.ca"}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const page = pageHost.toLowerCase().replace(/\.$/, "");
  if (host === page) return null;
  const bare = host.startsWith("www.") ? host.slice(4) : host;
  for (const [destination, match] of DESTINATION_HOSTS) {
    if (match(bare)) return destination;
  }
  return "other";
}

type PlacementEl = {
  id?: string;
  closest(selector: string): { id?: string } | null;
  getAttribute(name: string): string | null;
};

/** Where an outbound link sat. Explicit data-placement wins, then footer, header, menu, section id. */
export function outboundPlacement(el: PlacementEl): string {
  const explicit = el.getAttribute("data-placement");
  if (explicit && isPlacement(explicit)) return explicit;
  if (el.closest("footer")) return "footer";
  if (el.closest("header")) return "header";
  if (el.closest("[role='menu']")) return "menu";
  const section = el.closest("section[id]");
  if (section?.id && isPlacement(section.id)) return section.id;
  return "page";
}
