import { ArrowLeftRight, Banknote, Coins, DollarSign, Mail, MessageSquare, Percent, Undo2, type LucideIcon } from "lucide-react";
import { edgeKind, type EdgeKind } from "@/lib/diagram/edgeStyle";
import type { FoFEdge } from "@/lib/schema/flow";

/**
 * One glyph per drawn kind: a non-colour, greyscale-legible channel that says
 * WHAT a leg does (money moves / settles / fee / refund / message only),
 * redundant with the stroke colour and dash so the meaning survives mono
 * print, low vision and colour-blindness. Keyed by edgeKind() so it stays in
 * lockstep with the canvas, the legend and the Steps list.
 */
export const EDGE_GLYPH: Record<EdgeKind, LucideIcon> = {
  money: Banknote, // value moves
  settlement: Coins, // settlement / funding: value landing
  fee: Percent, // a fee paid on its own
  netted: Percent, // a fee netted inside settlement
  exception: Undo2, // refund / chargeback: money going back
  message: MessageSquare, // instruction or notice: information, not value
};

/** The glyph for a leg, resolved through its drawn kind. */
export function edgeGlyphFor(edge: Pick<FoFEdge, "type" | "layers" | "label">): LucideIcon {
  return EDGE_GLYPH[edgeKind(edge)];
}

/**
 * The small type cue on a step number (pill on the canvas, row in the Steps
 * list): "$" money, an envelope for a message only, left-right arrows for
 * settlement or funding, "%" for a fee, a return arrow for a refund. Same
 * kinds as EDGE_GLYPH and the line colours, drawn as plain strokes in the
 * number's own colour, so it adds no colour of its own. Decorative: the words
 * ("money step 2") are carried by stepCueText().
 */
export const STEP_CUE_ICON: Record<EdgeKind, LucideIcon> = {
  money: DollarSign,
  settlement: ArrowLeftRight,
  fee: Percent,
  netted: Percent,
  exception: Undo2,
  message: Mail,
};

export function StepCue({ kind, size = 9 }: { kind: EdgeKind; size?: number }) {
  const Icon = STEP_CUE_ICON[kind];
  return <Icon size={size} strokeWidth={2.6} aria-hidden focusable="false" className="shrink-0" data-step-cue={kind} />;
}
