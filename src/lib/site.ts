/**
 * Who is behind Flow of Funds, and the one way to reach him. One module so the
 * landing byline, the /about page, the site footers and the share page footer
 * can't drift apart.
 *
 * Keep one visitor contact across About, privacy, terms, feedback, and
 * rate-limit messages.
 *
 * External links open in the same tab and carry no tracking parameters.
 */

export const AUTHOR_NAME = "Tarique Khan";
/** The quiet byline uses the first name only ("Built by Tarique"). */
export const AUTHOR_FIRST_NAME = "Tarique";
export const AUTHOR_URL = "https://tariquekhan.ca";
export const AUTHOR_LINKEDIN_URL = "https://www.linkedin.com/in/tariquekhan1/";
export const COMMUNITY_NAME = "Fintech North";
export const COMMUNITY_URL = "https://fintechnorth.ca";

export const CONTACT_EMAIL = "hello@fintechnorth.ca";
export const CONTACT_HREF = `mailto:${CONTACT_EMAIL}?subject=Flow%20of%20Funds`;

/** The app's canonical public host and URL (the link back on every export). */
export const PRODUCT_NAME = "Flow of Funds";
export const SITE_HOST = "flows.fintechnorth.ca";
export const SITE_URL = `https://${SITE_HOST}`;

/**
 * Export and share colophon (owner requirement, 2026-10-01). Every surface a
 * diagram leaves the studio on (PDF, PNG, email draft, share page, print)
 * carries the Fintech North mark, the byline, the one-line why, the contact,
 * the link back and the provenance stamp. The strings live here once;
 * src/lib/colophon.ts assembles them per surface.
 */
export const AUTHOR_HOST = new URL(AUTHOR_URL).host;
export const BUILT_BY = `Built by ${AUTHOR_FIRST_NAME}`;
export const COLOPHON_WHY = "I've spent years explaining how payments move on whiteboards. This is the whiteboard.";
/** The contact printed on exports and share pages, and their clean-copy requests. */
export const COLOPHON_CONTACT_EMAIL = CONTACT_EMAIL;
export const COLOPHON_CONTACT_HREF = `mailto:${COLOPHON_CONTACT_EMAIL}?subject=Flow%20of%20Funds`;
export const COLOPHON_CLEAN_COPY_HREF = `mailto:${COLOPHON_CONTACT_EMAIL}?subject=Flow%20of%20Funds%3A%20clean%20copy%20request`;

/** Provenance stamps (the same words as the studio's provenance labels). */
export const STAMP_AI = "Drawn by AI, check details";
export const STAMP_EDITED = "Edited, check details";
export const STAMP_CURATED = "Curated example";

export type FooterLink = { key: string; label: string; href: string; internal: boolean };

/** The footer set on the landing and the standalone pages; Contact is the one email. */
export const FOOTER_LINKS: readonly FooterLink[] = [
  { key: "about", label: "About", href: "/about", internal: true },
  { key: "contact", label: "Contact", href: CONTACT_HREF, internal: false },
  { key: "privacy", label: "Privacy", href: "/privacy", internal: true },
  { key: "terms", label: "Terms", href: "/terms", internal: true },
];
