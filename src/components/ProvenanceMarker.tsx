"use client";

import { BookMarked, CircleHelp, Library } from "lucide-react";
import type { ElementProvenance } from "@/lib/export/exhibit";

/**
 * On-canvas provenance glyph — the product's headline differentiator made
 * tappable. Drives off elementProvenance(): a LIBRARY mark for an element from
 * a curated template, a KB BOOK (BookMarked) for an AI leg whose rail is
 * documented in our knowledge base, or a QUESTION MARK (CircleHelp) for a leg
 * inferred beyond it.
 *
 * Three origin/support tiers: curated template > KB-grounded rail > AI-inferred.
 * None of the glyphs implies claim verification or human review.
 *
 * Brand + a11y: WARM palette only (gold library / amber-gold book / maple question mark),
 * and meaning is carried by SHAPE + an aria-label, never colour alone. The exact
 * tones come from the warm de-blue sweep:
 *   verified    → gold #c9962f library mark (internal enum kept for compatibility)
 *   kb-grounded → amber-gold #b8791f book (documented rail, give it a look)
 *   inferred    → maple/amber #b45309 question mark (verify before use)
 */

// Rebrand 2026-09-26: neutral graphite for the curated-template mark and the
// kb-grounded book, the caution amber token for the AI-inferred mark. The glyph
// SHAPE carries the tier; colour only separates "check this" from the rest.
// Theme tokens, so all three hold AA contrast in light and dark.
const VERIFIED_COLOR = "var(--ink-2)";
const KB_GROUNDED_COLOR = "var(--mute)";
const INFERRED_COLOR = "var(--warn-text)";

const CONFIDENCE_LABEL: Record<NonNullable<ElementProvenance["confidence"]>, string> = {
  high: "high confidence",
  medium: "medium confidence",
  low: "low confidence",
};

/** Spoken label for a marker: shape-independent meaning + optional confidence. */
export function provenanceAria(p: ElementProvenance): string {
  // Plain product voice (docs/voice.md): no "claim verification", no tiers
  // named after our knowledge base. The glyph SHAPE still separates the three.
  if (p.userEdited) return "Changed by you, check the details";
  const base =
    p.kind === "verified"
      ? p.source
        ? "From a curated example, with a source link"
        : "From a curated example"
      : p.kind === "kb-grounded"
        ? "Drawn by AI on a payment system we have notes on, check the details"
        : "Drawn by AI, check the details";
  return p.confidence ? `${base}, ${CONFIDENCE_LABEL[p.confidence]}` : base;
}

/**
 * A single inline glyph. `size` is the icon px. `withConfidence` appends the
 * confidence word as text (used only at detail==="full", per spec). On nodes the
 * glyph is a ~10px corner mark; on edge chips it sits next to the ordinal.
 */
export function ProvenanceMarker({
  provenance,
  size = 12,
  withConfidence = false,
  className = "",
}: {
  provenance: ElementProvenance;
  size?: number;
  withConfidence?: boolean;
  className?: string;
}) {
  const { kind } = provenance;
  const color =
    kind === "verified"
      ? VERIFIED_COLOR
      : kind === "kb-grounded"
        ? KB_GROUNDED_COLOR
        : INFERRED_COLOR;
  const Icon =
    kind === "verified" ? Library : kind === "kb-grounded" ? BookMarked : CircleHelp;
  return (
    <span
      role="img"
      aria-label={provenanceAria(provenance)}
      title={provenanceAria(provenance)}
      className={`inline-flex items-center gap-0.5 leading-none ${className}`}
      style={{ color }}
    >
      <Icon size={size} strokeWidth={2} aria-hidden />
      {withConfidence && provenance.confidence && (
        <span className="text-[8.5px] font-semibold uppercase tracking-wide">
          {provenance.confidence}
        </span>
      )}
    </span>
  );
}
