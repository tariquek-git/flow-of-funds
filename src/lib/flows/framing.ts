/**
 * Scope framing shared by the studio and every export, so the canvas and the
 * PNG can never disagree about what a diagram claims to be.
 *
 * Product stance (PRODUCT.md, "Illustrative by default"): a diagram shows how a
 * payment TYPICALLY works, simplified. It does not certify any specific
 * institution's program. Depth is opt-in (lenses, element detail, map-your-setup).
 */
export const ILLUSTRATIVE_NOTE =
  "Typical flow, simplified. Real programs vary by institution, scheme rules and agreements.";

/** Phone-width variant: the header overlays the canvas, so one short line. */
export const ILLUSTRATIVE_NOTE_SHORT = "Typical flow, simplified.";

/** One stamp, in one place per surface (popover + export footer), never per edge. */
export { FACTS_CHECKED_NOTE } from "@/lib/kb/factsChecked";

export const ILLUSTRATIVE_EXPORT_NOTE =
  "Illustrative: a typical flow, simplified. Confirm details against scheme rules and your own agreements.";
