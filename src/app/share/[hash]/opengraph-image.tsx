import { decodeHashToFlow } from "@/lib/share";
import { OG_SIZE, loadBrandFonts } from "../../_og/brand";
import { renderFlowCard } from "../../_og/flowCard";

/**
 * Per-diagram social card. A shared /share/<hash> link unfurls (LinkedIn, Slack,
 * iMessage, WhatsApp, X) with THIS diagram's title, a small schematic of its
 * money path, its origin label (Curated template / AI draft / Edited flow) and
 * the illustrative stance ("Typical flow, simplified."), not a generic logo.
 *
 * The hash lives in the PATH (server-readable), unlike the studio's #f=<hash>
 * fragment which crawlers never see; we decode it server-side (share.ts is
 * Web-API only). A share hash is UNTRUSTED: decodeHashToFlow never throws and
 * returns null on anything malformed, which renders a neutral fallback card.
 * The card itself is drawn by _og/flowCard.tsx (shared with /s/<id>).
 */

export const runtime = "nodejs";
export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "A flow-of-funds diagram from Flow of Funds by Fintech North. Typical flow, simplified.";

export default async function Image({ params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  const [flow, fonts] = await Promise.all([
    decodeHashToFlow(hash).catch(() => null),
    loadBrandFonts(),
  ]);
  return renderFlowCard(flow, fonts);
}
