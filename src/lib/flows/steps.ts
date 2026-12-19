import { legendCategory, visibleEdges } from "@/lib/diagram/layout";
import { EDGE_KIND_STYLE, edgeMoves, edgeStyle, type EdgeKind, type StepMoves } from "@/lib/diagram/edgeStyle";
import { elementProvenance, type ElementProvenance } from "@/lib/export/exhibit";
import type { FlowOfFunds, FoFEdge, FoFNode } from "@/lib/schema/flow";
import { countryTag, partyRole, roleCaption } from "@/lib/diagram/roles";
import type { DetailLevel } from "@/lib/state/store";

/**
 * The flow as ordered text: the single data source for every text rendering of
 * a diagram (the mobile StepView and the desktop Steps panel), so the two text
 * views and the canvas never disagree about which legs exist or their order.
 *
 * Pure and DOM-free so scripts/check-a11y.ts can assert on it directly.
 */

/** What a leg carries: defined with the drawing in lib/diagram/edgeStyle.ts
    so the Steps list and the canvas can never disagree. */
export type { StepMoves };

export const MOVES_LABEL: Record<StepMoves, string> = {
  money: "Money moves",
  message: "Message only, no money moves",
  both: "Money moves, with its instruction",
  netted: "Fee netted inside settlement, no separate payment",
};

/** Short, honest provenance words for text, in plain product voice (beta
    2026-09-24: "KB-grounded rail" and "AI-inferred" read as internals). Two
    visible tiers: a curated example, or drawn by AI. Never claims human
    verification. The internal three-tier wording lives in
    internalProvenanceLabel for the owner's debug view. */
export function provenanceLabel(p: ElementProvenance): string {
  if (p.userEdited) return "Changed by you";
  if (p.kind === "verified") return "From a curated example";
  return "Drawn by AI, check details";
}

/** The provenance worth saying beside ONE step or party: a hand edit or a
    curated example. An AI-drawn element says nothing here (2026-10-02 QA:
    "Drawn by AI, check details" on every step told the reader nothing the
    chat footer, notes and exports do not already say once). The per-element
    tier and confidence stay one click away in the element editor, and
    material assumptions keep their own pinned notes. */
export function provenanceNote(p: ElementProvenance): string | null {
  return p.userEdited || p.kind === "verified" ? provenanceLabel(p) : null;
}

/** Owner QA wording (?debug=1 with the admin cookie only). */
export function internalProvenanceLabel(p: ElementProvenance): string {
  if (p.userEdited) return "Manually edited";
  if (p.kind === "verified") return "Curated example";
  // Plain words for readers; the tiers themselves are unchanged (2026-09-24
  // beta flagged "KB-grounded rail" as internal jargon).
  if (p.kind === "kb-grounded") return "Typical for this rail";
  return "AI draft";
}

/** Money vs message for a leg. The same function decides the canvas stroke. */
export function stepMoves(edge: Pick<FoFEdge, "type" | "layers" | "label">): StepMoves {
  return edgeMoves(edge);
}

export type StepRow = {
  id: string;
  type: FoFEdge["type"];
  /** How the leg is drawn (edgeKind): the canvas, legend and this row agree. */
  kind: EdgeKind;
  color: string;
  dashed: boolean;
  /** Display number: the authored ordinal, else the 1-based list position. */
  number: number;
  from: string;
  to: string;
  label?: string;
  description?: string;
  moves: StepMoves;
  category: string;
  categoryLabel: string;
  rail?: string;
  timing?: string;
  provenance: ElementProvenance;
  provenanceLabel: string;
};

export type PartyRow = {
  id: string;
  label: string;
  role: string;
  jurisdiction?: string;
  description?: string;
  provenance: ElementProvenance;
  provenanceLabel: string;
};

export const ROLE_LABEL: Record<FoFNode["type"], string> = {
  endpoint: "End party",
  institution: "Institution",
  intermediary: "Intermediary",
  treasury: "Where funds settle or sit",
};

/** A party's role in the reader's words, the same ones the canvas card shows
    ("Commercial bank" style captions from lib/diagram/roles.ts, capitalised for
    a sentence). The schema words in ROLE_LABEL stay only as the fallback when
    no caption can be worked out. */
export function roleLabelFor(node: Pick<FoFNode, "type" | "subtype" | "label" | "custody">): string {
  const caption = roleCaption(node, partyRole(node)).trim();
  if (!caption) return ROLE_LABEL[node.type] ?? node.type;
  return caption.charAt(0).toUpperCase() + caption.slice(1);
}

export function nodeLabelFor(flow: FlowOfFunds, id: string): string {
  return flow.nodes.find((n) => n.id === id)?.label ?? id;
}

/** Legs in reading order for a detail level. Shares visibleEdges() with the
    canvas, so the text lists exactly the legs the diagram draws. */
export function orderedLegs(flow: FlowOfFunds, detail: DetailLevel): FoFEdge[] {
  return [...visibleEdges(flow, detail, null)].sort(
    (a, b) => (a.ordinal ?? 999) - (b.ordinal ?? 999),
  );
}

/** A customer's own account being debited or credited by their bank is not
    interbank "settlement / funding" (2026-09-24 beta: an e-Transfer sender's
    own debit was tagged "Settlement / funding"). Text label only: the legend
    colour bucket is unchanged. */
function accountLegLabel(flow: FlowOfFunds, e: FoFEdge): string | null {
  if (!["funding", "transfer"].includes(e.type)) return null;
  const type = (id: string) => flow.nodes.find((n) => n.id === id)?.type;
  const src = type(e.source);
  const dst = type(e.target);
  // Exactly one end is the customer; the other is their bank or provider.
  if ((src === "endpoint") === (dst === "endpoint")) return null;
  const words = `${e.label ?? ""} ${e.description ?? ""}`;
  if (/\b(debit|debits|debited|hold|holds|held|withdraw)/i.test(words)) return "Customer account debit";
  if (/\b(credit|credits|credited|deposit|deposited)/i.test(words)) return "Customer account credit";
  return null;
}

export function buildStepRows(flow: FlowOfFunds, detail: DetailLevel): StepRow[] {
  return orderedLegs(flow, detail).map((e, i) => {
    const provenance = elementProvenance(flow, { kind: "edge", id: e.id });
    const category = legendCategory(e.type);
    const look = edgeStyle(e);
    return {
      id: e.id,
      type: e.type,
      kind: look.kind,
      color: look.color,
      dashed: look.dashed,
      number: e.ordinal ?? i + 1,
      from: nodeLabelFor(flow, e.source),
      to: nodeLabelFor(flow, e.target),
      label: e.label,
      description: e.description,
      moves: stepMoves(e),
      category,
      categoryLabel:
        (look.kind === "message" ? null : accountLegLabel(flow, e)) ?? EDGE_KIND_STYLE[look.kind].short,
      rail: e.rail || undefined,
      timing: e.timing,
      provenance,
      provenanceLabel: provenanceLabel(provenance),
    };
  });
}

export function buildPartyRows(flow: FlowOfFunds): PartyRow[] {
  return flow.nodes.map((n) => {
    const provenance = elementProvenance(flow, { kind: "node", id: n.id });
    return {
      id: n.id,
      label: n.label,
      role: roleLabelFor(n),
      jurisdiction: countryTag(n),
      description: n.description,
      provenance,
      provenanceLabel: provenanceLabel(provenance),
    };
  });
}

/** One sentence per step for assistive tech: the whole row, in reading order. */
export function stepSentence(row: StepRow): string {
  const parts = [`Step ${row.number}: ${row.from} to ${row.to}`];
  if (row.label) parts.push(row.label);
  parts.push(MOVES_LABEL[row.moves]);
  if (row.rail) parts.push(`rail ${row.rail}`);
  if (row.timing) parts.push(`timing ${row.timing}`);
  const note = provenanceNote(row.provenance);
  if (note) parts.push(note);
  return parts.join(". ") + ".";
}

/** The canvas's accessible description: parties + step count, and where the
    text version lives. Kept short: the Steps panel carries the detail. */
export function canvasSummary(flow: FlowOfFunds, detail: DetailLevel): string {
  const steps = orderedLegs(flow, detail).length;
  const total = flow.edges.length;
  const parties = flow.nodes.map((n) => n.label);
  const partyText =
    parties.length === 0
      ? "No parties yet."
      : `${parties.length} ${parties.length === 1 ? "party" : "parties"}: ${parties.join(", ")}.`;
  const stepText =
    steps === total
      ? `${steps} ${steps === 1 ? "step" : "steps"}.`
      : `${steps} of ${total} steps shown at the current Labels setting.`;
  return `${partyText} ${stepText} For a text version, open the Steps list (Alt+Shift+S).`;
}
