import type { MetadataRoute } from "next";

/**
 * Crawl policy for the public site.
 *  - Allowed: the landing, /studio and /share/*. The studio and share pages
 *    opt out of search results with their own meta robots (noindex, follow),
 *    but crawlers must be able to FETCH them: link unfurlers such as
 *    LinkedInBot and Twitterbot honour robots.txt, and a disallowed /studio or
 *    /share/<hash> link would post with no preview card. (Old /examples and
 *    ?seed= links 308 to /studio, so they unfurl as the studio.)
 *  - Disallowed: /admin (owner tools) and /api/ (never content). The admin
 *    surface still enforces its own cookie; this is the belt-and-suspenders
 *    signal for well-behaved bots. /unlock is not listed: in public mode it
 *    redirects to /studio (see middleware.ts).
 *
 * Host is pinned to the canonical domain in production (never the *.vercel.app
 * host), matching app/layout.tsx and app/sitemap.ts.
 */
const SITE_URL =
  process.env.NODE_ENV === "production"
    ? "https://flows.fintechnorth.ca"
    : "http://localhost:3000";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/admin", "/api/"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
