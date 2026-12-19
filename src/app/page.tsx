import type { Metadata } from "next";
import { Landing } from "@/components/Landing";
import { DEFAULT_OG_IMAGE } from "./_og/brand";
import { AUTHOR_NAME, AUTHOR_URL, COMMUNITY_NAME } from "@/lib/site";
import "./landing.css";

// `/` is now the PUBLIC, ungated front door (FinTechNorth consolidation Stage 2).
// It is reachable without the passphrase (see middleware PUBLIC list), so its
// metadata is the honest public face of the product — and unlike the gated
// studio/legal pages, it SHOULD be indexable. This overrides the root layout's
// metadata for the `/` route only.
// One locked name everywhere (title tag + OG + Twitter). The on-page H1 stays
// lowercase "flow of funds" by design; that's a visual choice, not the name.
const TITLE = "Flow of Funds, by Fintech North";
const DESCRIPTION =
  "How money moves, drawn. Describe a payment and get an editable diagram that keeps approval, money movement and settlement apart. Typical flows, simplified, drawn by AI: check the details. An independent project by Fintech North.";
const SHARE_DESCRIPTION =
  "How money moves. Describe a payment and see who pays whom, and when it settles.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "https://flows.fintechnorth.ca" },
  // Whose thinking it is: repeated from the root layout so the front door
  // states it outright. Fintech North publishes it.
  authors: [{ name: AUTHOR_NAME, url: AUTHOR_URL }],
  creator: AUTHOR_NAME,
  publisher: COMMUNITY_NAME,
  openGraph: {
    title: TITLE,
    description: SHARE_DESCRIPTION,
    type: "website",
    url: "https://flows.fintechnorth.ca",
    siteName: "Flow of Funds, by Fintech North",
    // This page's own openGraph stops inheriting the file-based default card,
    // so point at the same dynamic /opengraph-image explicitly.
    images: [DEFAULT_OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: SHARE_DESCRIPTION,
    images: [DEFAULT_OG_IMAGE],
  },
  // This page sets its own metadata, which replaces (not merges with) the root
  // layout's — so repeat the full brand icon set + manifest here, or the public
  // front door would lose the SVG favicon and PWA manifest. Mirrors layout.tsx:
  // constellation SVG favicon (favicon.ico file-convention is the auto-linked
  // .ico fallback) + apple-touch tile.
  icons: {
    icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
    apple: "/apple-touch-icon.png",
  },
  manifest: "/manifest.webmanifest",
  robots: { index: true, follow: true },
};

// The front door is its own page again (not the studio's launch screen): one
// prompt that hands off to /studio?q=, with rotating placeholder hints and no
// example chips. Legacy /?seed= links are redirected by the middleware.
export default function HomePage() {
  return <Landing />;
}
