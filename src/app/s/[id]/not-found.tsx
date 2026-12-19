import type { Metadata } from "next";
import { SharedFlowPage } from "@/components/share/SharedFlowPage";

export const metadata: Metadata = {
  title: "Shared diagram · Flow of Funds",
  description: "This shared diagram could not be opened. The link may be incomplete or older than 90 days.",
  robots: { index: false, follow: true },
};

/** 404 for a share link that can't be opened: the same friendly page, now with a real 404 status. */
export default function SharedFlowNotFound() {
  return <SharedFlowPage flow={null} studioHref="/studio" />;
}
