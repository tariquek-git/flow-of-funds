import type { MetadataRoute } from "next";

/**
 * The public discovery surface is the homepage and About page. Studio, shares
 * and legal pages are not promoted to search. (Old /examples links redirect to
 * the studio; see src/lib/flows/legacyLinks.ts.)
 *
 * Canonical host is the real domain in production (flows.fintechnorth.ca) — never
 * the *.vercel.app preview host — matching the canonical pin in app/layout.tsx.
 */
const SITE_URL =
  process.env.NODE_ENV === "production"
    ? "https://flows.fintechnorth.ca"
    : "http://localhost:3000";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE_URL}/`, changeFrequency: "monthly", priority: 1 },
    { url: `${SITE_URL}/about`, changeFrequency: "yearly", priority: 0.5 },
  ];
}
