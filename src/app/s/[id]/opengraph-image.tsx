import { OG_SIZE, loadBrandFonts } from "../../_og/brand";
import { renderFlowCard } from "../../_og/flowCard";
import { loadShared } from "./load";

/**
 * Social card for a short share link (/s/<id>): the same per-diagram card as
 * /share/<hash> (title, money-path schematic, origin label,
 * "Typical flow, simplified."). Unknown or expired ids get the neutral card.
 */

export const runtime = "nodejs";
export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "A flow-of-funds diagram from Flow of Funds by Fintech North. Typical flow, simplified.";

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [flow, fonts] = await Promise.all([loadShared(id), loadBrandFonts()]);
  return renderFlowCard(flow, fonts);
}
