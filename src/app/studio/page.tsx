import type { Metadata } from "next";
import { DEFAULT_OG_IMAGE } from "../_og/brand";
import { Studio } from "@/components/Studio";

// The public landing now owns `/` and this route carries the studio. Access may
// still be guarded by middleware in preview deployments, but the user-facing
// posture is a community preview — keep metadata aligned with the front door.
// Studio links get shared (old example links now redirect here), so the page must
// unfurl with a proper card: robots.txt lets crawlers fetch it, and the meta
// robots keeps it out of search results (index: false) while still following
// links. The card image is the inherited default (app/opengraph-image.tsx).
const STUDIO_TITLE = "Studio · Flow of Funds";
const STUDIO_DESCRIPTION =
  "Describe a payment in plain English and get an editable flow-of-funds diagram. Typical flows, simplified.";

export const metadata: Metadata = {
  title: STUDIO_TITLE,
  description: STUDIO_DESCRIPTION,
  alternates: { canonical: "/studio" },
  openGraph: {
    title: STUDIO_TITLE,
    description: STUDIO_DESCRIPTION,
    type: "website",
    url: "/studio",
    siteName: "Flow of Funds, by Fintech North",
    locale: "en_CA",
    images: [DEFAULT_OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: STUDIO_TITLE,
    description: STUDIO_DESCRIPTION,
    images: [DEFAULT_OG_IMAGE],
  },
  robots: { index: false, follow: true },
};

export default function StudioPage() {
  return <Studio />;
}
