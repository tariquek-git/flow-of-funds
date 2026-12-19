/**
 * The colophon every exported or shared diagram carries (owner requirement,
 * 2026-10-01): the Fintech North mark, "Built by Tarique" linking to
 * tariquekhan.ca, the one-line why, the contact, the link back to
 * flows.fintechnorth.ca and the provenance stamp. Strings come from
 * src/lib/site.ts; this module only assembles them per surface, so the PNG,
 * PDF, email draft, share page and print can't drift apart.
 *
 * Pure and DOM-free: scripts/check-colophon.ts tests it directly.
 */
import {
  AUTHOR_HOST,
  AUTHOR_URL,
  BUILT_BY,
  COLOPHON_CLEAN_COPY_HREF,
  COLOPHON_CONTACT_EMAIL,
  COLOPHON_CONTACT_HREF,
  COLOPHON_WHY,
  COMMUNITY_NAME,
  COMMUNITY_URL,
  PRODUCT_NAME,
  SITE_HOST,
  SITE_URL,
  STAMP_AI,
  STAMP_CURATED,
  STAMP_EDITED,
} from "@/lib/site";

/** The flow's own metadata.source: "seed" (curated), "user-edited", or AI. */
export type FlowSource = string | null | undefined;

/**
 * The provenance stamp. AI and edited diagrams always say "check details";
 * a curated example is labelled as one rather than claimed as AI output, so
 * the stamp stays true on every surface.
 */
export function provenanceStamp(source: FlowSource): string {
  if (source === "seed") return STAMP_CURATED;
  if (source === "user-edited") return STAMP_EDITED;
  return STAMP_AI;
}

export type Colophon = {
  product: string;
  community: string;
  communityUrl: string;
  builtBy: string;
  authorUrl: string;
  authorHost: string;
  why: string;
  contactEmail: string;
  contactHref: string;
  cleanCopyHref: string;
  siteUrl: string;
  siteHost: string;
  /** Null on a page with no diagram (a broken share link). */
  stamp: string | null;
};

/** The colophon for a diagram (pass its metadata.source), or for a page without one. */
export function colophon(source: FlowSource, opts: { hasFlow?: boolean } = {}): Colophon {
  return {
    product: PRODUCT_NAME,
    community: COMMUNITY_NAME,
    communityUrl: COMMUNITY_URL,
    builtBy: BUILT_BY,
    authorUrl: AUTHOR_URL,
    authorHost: AUTHOR_HOST,
    why: COLOPHON_WHY,
    contactEmail: COLOPHON_CONTACT_EMAIL,
    contactHref: COLOPHON_CONTACT_HREF,
    cleanCopyHref: COLOPHON_CLEAN_COPY_HREF,
    siteUrl: SITE_URL,
    siteHost: SITE_HOST,
    stamp: opts.hasFlow === false ? null : provenanceStamp(source),
  };
}

/** Plain-text colophon, one fact per line (email body; PDF text). */
export function colophonText(c: Colophon): string {
  return [
    ...(c.stamp ? [`${c.stamp}.`] : []),
    `${c.product} by ${c.community}: ${c.siteUrl}`,
    `${c.builtBy}: ${c.authorUrl}`,
    c.why,
    `Questions or a clean copy: ${c.contactEmail}`,
  ].join("\n");
}

/** The "Email link" draft: subject and body, colophon included. */
export function shareEmailDraft(title: string, url: string, source: FlowSource): { subject: string; body: string } {
  return {
    subject: `${PRODUCT_NAME}: ${title}`,
    body: `Here's the payment flow I mentioned:\n\n${url}\n\nOpen the link to explore it.\n\n${colophonText(colophon(source))}`,
  };
}

/** A run of footer text; `url` makes it a link in the PDF. */
export type ColophonSegment = { text: string; url?: string };

/**
 * The PNG/PDF exhibit footer band, as text. Row 1: the stamp and scope line
 * (left), the mark plus product, community, host and date (right). Row 2:
 * the why (left), the byline, author site and contact (right).
 */
export function exhibitColophonRows(
  source: FlowSource,
  scopeNote: string,
  date: string,
): { left1: string; right1: ColophonSegment[]; left2: string; right2: ColophonSegment[] } {
  const c = colophon(source);
  return {
    left1: `${c.stamp}. ${scopeNote}`,
    right1: [
      { text: `${c.product} · ${c.community} · ` },
      { text: c.siteHost, url: c.siteUrl },
      { text: ` · ${date}` },
    ],
    left2: c.why,
    right2: [
      { text: `${c.builtBy} · ` },
      { text: c.authorHost, url: c.authorUrl },
      { text: " · " },
      { text: c.contactEmail, url: c.contactHref },
    ],
  };
}
