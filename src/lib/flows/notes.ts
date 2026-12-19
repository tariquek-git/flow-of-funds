import type { Annotation, FlowOfFunds } from "@/lib/schema/flow";
import { calloutDisplayText, isAiInferredNote } from "@/lib/schema/annotationText";
import { simplificationsFor } from "@/lib/flows/simplifies";

/**
 * One numbered note for the studio: an annotation (assumption, warning, fee
 * breakdown, rule note) or a curated "What this simplifies" bullet.
 *
 * Placement rule (the fix for stacked banners over the canvas): a note whose
 * annotation targets a real node or edge becomes a small numbered pin on that
 * element. Everything else (canvas-wide notes, curated bullets, notes whose
 * target no longer exists) lives only in the "What this simplifies" popover.
 * Nothing is ever drawn as a banner over the diagram.
 *
 * One hedge, said once (owner feedback 2026-10-02, "it still looks a little
 * busy"): at most MAX_NOTES notes, the ones closest to the user's question
 * first. The flow's own assumptions and warnings (written about THIS ask) lead,
 * then its other notes, then curated rail notes only if room is left.
 *
 * The model's "AI-inferred" caveat is not a note: the popover shows it once
 * on its closing line (see aiDrawnNote). Nor is the gated web search's
 * "Sources checked: ..." record (see sourcesCheckedLine), so it never takes
 * one of the three places or falls off the end.
 */
export type FlowNote = {
  n: number;
  id: string;
  /** Short reader heading ("Assumption", "Rule note", a curated card title). */
  title: string;
  text: string;
  target: { kind: "node" | "edge"; id: string } | null;
};

const TYPE_TITLE: Record<Annotation["type"], string> = {
  assumption: "Assumption",
  warning: "Watch for",
  note: "Note",
  callout: "Note",
  regulatory_footnote: "Rule note",
  fee_breakdown: "Fees",
};

/** "What this simplifies" shows at most this many notes. */
export const MAX_NOTES = 3;

/** Lower ranks first: the flow's own read on this ask, then its other notes. */
const TYPE_RANK: Record<Annotation["type"], number> = {
  assumption: 0,
  warning: 0,
  regulatory_footnote: 1,
  fee_breakdown: 1,
  note: 1,
  callout: 1,
};

export function flowNotes(flow: FlowOfFunds | null): FlowNote[] {
  if (!flow) return [];
  const nodeIds = new Set(flow.nodes.map((n) => n.id));
  const edgeIds = new Set(flow.edges.map((e) => e.id));
  const own: { rank: number; note: Omit<FlowNote, "n"> }[] = [];
  const curated: Omit<FlowNote, "n">[] = [];
  for (const a of flow.annotations ?? []) {
    if (isAiInferredNote(a) || isSourcesChecked(a)) continue;
    const title = TYPE_TITLE[a.type] ?? "Note";
    const text = calloutDisplayText(a, title);
    const target =
      a.targetType === "node" && a.targetId && nodeIds.has(a.targetId)
        ? ({ kind: "node", id: a.targetId } as const)
        : a.targetType === "edge" && a.targetId && edgeIds.has(a.targetId)
          ? ({ kind: "edge", id: a.targetId } as const)
          : null;
    own.push({ rank: TYPE_RANK[a.type] ?? 1, note: { id: a.id, title, text, target } });
  }
  for (const card of simplificationsFor(flow)) {
    card.bullets.forEach((b, i) => curated.push({ id: `simplify:${card.title}:${i}`, title: card.title, text: b, target: null }));
  }
  // Stable sort: within a rank the model's own order (most relevant first) holds.
  const ranked = own.sort((a, b) => a.rank - b.rank).map((x) => x.note);
  return [...ranked, ...curated].slice(0, MAX_NOTES).map((note, i) => ({ ...note, n: i + 1 }));
}

/** Note numbers pinned to each element, keyed "node:<id>" / "edge:<id>". */
export function notePins(notes: FlowNote[]): Map<string, number[]> {
  const m = new Map<string, number[]>();
  for (const note of notes) {
    if (!note.target) continue;
    const key = `${note.target.kind}:${note.target.id}`;
    m.set(key, [...(m.get(key) ?? []), note.n]);
  }
  return m;
}

/** The model's AI-inferred caveat for this flow, if any (display text). The
    trailing "check these details" line is dropped: the page footer says it. */
export function aiDrawnNote(flow: FlowOfFunds | null): string | null {
  const a = flow?.annotations?.find((x) => isAiInferredNote(x));
  if (!a) return null;
  const text = calloutDisplayText(a, "Drawn by AI, check details.");
  return text.replace(/\s*Check (?:these|the) details before (?:relying|you rely) on (?:them|it)\.?\s*$/i, "").trim() || text;
}

/** The gated web search's record of the official hosts it used (webSearch.ts
    sourcesCheckedAnnotation, id "sources-checked"). */
function isSourcesChecked(a: { id?: string; text: string }): boolean {
  return a.id === "sources-checked" || /^\s*sources checked\s*:/i.test(a.text);
}

/** "Sources checked: centralbank.go.ke." for this flow, if a search ran. */
export function sourcesCheckedLine(flow: FlowOfFunds | null): string | null {
  const a = flow?.annotations?.find((x) => isSourcesChecked(x));
  return a ? a.text.trim() : null;
}
