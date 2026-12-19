import type { NextConfig } from "next";
import { legacyExampleRedirect } from "./src/lib/flows/legacyLinks";

const isDev = process.env.NODE_ENV !== "production";

// Content-Security-Policy. Allows the app's real dependencies only:
//  - Google Analytics 4, only used when NEXT_PUBLIC_GA_MEASUREMENT_ID is set:
//    gtag.js from googletagmanager (script) + GA collection hosts (connect,
//    and img for gtag's pixel fallback)
//  - Vercel Web Analytics: same-origin /_vercel/insights in production, and
//    va.vercel-scripts.com for the development script
//  - inline styles/scripts Next emits (no nonce pipeline here)
//  - data:/blob: images so the html-to-image PNG export works
//  - Cloudflare Turnstile (challenges.cloudflare.com) in script/frame/connect —
//    pre-amended so arming the dormant bot check later (see turnstile-client)
//    can't silently kill generation behind a CSP block.
// 'unsafe-eval' is added ONLY in dev (React Fast Refresh needs it); production
// never ships it.
const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://www.googletagmanager.com https://va.vercel-scripts.com https://challenges.cloudflare.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.google-analytics.com https://*.googletagmanager.com",
  "font-src 'self' data:",
  "connect-src 'self' https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com https://va.vercel-scripts.com https://challenges.cloudflare.com",
  "frame-src 'self' https://challenges.cloudflare.com",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "upgrade-insecure-requests",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-site" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  },
];

// Link unfurlers (LinkedIn, WhatsApp, Slack, X) fetch share-card images
// cross-site, and `Cross-Origin-Resource-Policy: same-site` would block them.
// These routes are public, inert images, so they send `cross-origin` instead.
// Listed after the catch-all in headers(): when two rules set the same header,
// the later one wins. Covers the file-convention cards at any depth
// (/opengraph-image, /share/<hash>/..., /s/<id>/...) and any /og* or
// /api/og* route added later.
const ogImageSources = [
  "/:path*/opengraph-image",
  "/(og.*)",
  "/api/(og.*)",
];

const nextConfig: NextConfig = {
  // Do not advertise the framework: drops the `X-Powered-By: Next.js` header.
  poweredByHeader: false,
  // Next 16 `next dev` auto-writes AGENTS.md/CLAUDE.md at the repo root when it
  // detects an AI coding agent. Those untracked files kept dirtying the tree, so
  // opt out (top-level option, see NextConfig["agentRules"]).
  agentRules: false,
  // Pin the workspace root to THIS directory. A stray package.json/lockfile in a
  // parent dir (e.g. ~/package.json) makes Next infer the wrong monorepo root,
  // which can mislocate output file tracing and break the Turbopack build. This
  // anchors both to the app dir explicitly.
  turbopack: {
    root: __dirname,
  },
  outputFileTracingRoot: __dirname,
  // The OG image routes read the self-hosted brand fonts from disk at request
  // time (src/app/_og/brand.tsx); make sure the serverless bundles carry them.
  outputFileTracingIncludes: {
    "/opengraph-image": ["./src/app/fonts/*.woff"],
    "/share/[hash]/opengraph-image": ["./src/app/fonts/*.woff"],
    "/s/[id]/opengraph-image": ["./src/app/fonts/*.woff"],
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      ...ogImageSources.map((source) => ({
        source,
        headers: [{ key: "Cross-Origin-Resource-Policy", value: "cross-origin" }],
      })),
    ];
  },
  // The /learn guides, glossary pages and /compare were replaced by an Examples
  // gallery (2026-09-24), which was itself retired (2026-10-02: no library or
  // templates, the tool draws every flow). Permanent (308) so search engines
  // move their signals across, straight to the final destination: the five
  // annotated flows open the studio with that payment's prompt (drawn live,
  // see src/lib/flows/legacyLinks.ts); anything else lands on the studio.
  // /examples and ?seed= links are redirected by the middleware.
  async redirects() {
    const flowSlugToSeed: Record<string, string> = {
      "interac-e-transfer": "interac-etransfer",
      "card-tap-to-settlement": "visa-four-party",
      "ach-payroll": "ach-payroll",
      "cross-border-wire": "wire-fx",
      "stablecoin-on-off-ramp": "usdc-cross-border-payout",
    };
    const studioFor = (seed: string) =>
      legacyExampleRedirect(`/examples/${seed}`, new URLSearchParams()) ?? "/studio";
    return [
      { source: "/learn", destination: "/studio", permanent: true },
      ...Object.entries(flowSlugToSeed).map(([slug, seed]) => ({
        source: `/learn/flows/${slug}`,
        destination: studioFor(seed),
        permanent: true,
      })),
      { source: "/learn/flows/:slug", destination: "/examples/:slug", permanent: true },
      { source: "/learn/:path*", destination: "/studio", permanent: true },
      { source: "/compare/:path*", destination: "/studio", permanent: true },
    ];
  },
};

export default nextConfig;
