/**
 * The model often writes annotation text that already starts with its own type
 * label ("Assumption: The recipient manually accepts..."), while the UI renders
 * a separate type badge. Rendering both reads "Assumption Assumption: ...".
 *
 * `stripTypeLabel` removes a leading "<label>:" (case-insensitive) when it
 * matches the badge being shown, or any alias for that annotation type. Pure,
 * so it is unit tested in scripts/test.ts.
 */

/** Words the model uses to self-label each annotation type. */
const TYPE_ALIASES: Record<string, string[]> = {
  assumption: ["assumption", "assumptions"],
  warning: ["warning", "caution"],
  note: ["note"],
  callout: ["callout", "note"],
  regulatory_footnote: [
    "regulatory footnote",
    "regulatory note",
    "rule note",
    "footnote",
    "regulatory",
  ],
  fee_breakdown: ["fee breakdown", "fees", "fee"],
};

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strip a leading type label from `text`.
 * @param text   raw annotation text
 * @param type   annotation type (e.g. "assumption", "regulatory_footnote")
 * @param badge  the label the UI renders next to the text (e.g. "Rule note")
 */
export function stripTypeLabel(text: string, type: string, badge?: string): string {
  const labels = new Set<string>(TYPE_ALIASES[type] ?? []);
  labels.add(type.replace(/_/g, " "));
  if (badge && /[a-z]/i.test(badge)) labels.add(badge);
  // Longest first so "Regulatory footnote:" wins over "Regulatory".
  const alts = [...labels]
    .map((l) => l.trim().toLowerCase())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((l) => escapeRe(l).replace(/\s+/g, "\\s+"));
  if (!alts.length) return text;
  const re = new RegExp(`^\\s*(?:\\*\\*)?(?:${alts.join("|")})(?:\\*\\*)?\\s*:(?:\\*\\*)?\\s*`, "i");
  const stripped = text.replace(re, "");
  // Never blank out a note that was only a label.
  return stripped.trim() ? stripped : text;
}

/** True for the model's "AI-inferred: …" caveat (prompt id `ai-inferred-note`). */
export function isAiInferredNote(a: { id?: string; text: string }): boolean {
  return a.id === "ai-inferred-note" || /^\s*(?:\*\*)?ai[- ]inferred(?:\*\*)?\s*:/i.test(a.text);
}

/**
 * Studio display text for a canvas callout, in product voice (beta 2026-09-24).
 * The model's AI-inferred caveat is written for the export ("AI-inferred: Zelle
 * mechanics are inferred beyond the knowledge base"); on screen we drop the
 * internal label and the "knowledge base" wording and let the badge say
 * "Drawn by AI, check details". Other callouts only lose a repeated type label.
 */
export function calloutDisplayText(a: { id?: string; text: string; type: string }, badge?: string): string {
  if (!isAiInferredNote(a)) return stripTypeLabel(a.text, a.type, badge);
  const body = a.text
    .replace(/^\s*(?:\*\*)?ai[- ]inferred(?:\*\*)?\s*:\s*/i, "")
    .replace(/\s*\((?:[^)]*\breviewed\b[^)]*)\)/gi, "")
    .replace(/\b(?:are |is )?inferred beyond (?:the|our) knowledge base\b/gi, "come from the AI, not a curated source")
    .replace(/\bbeyond (?:the|our) knowledge base\b/gi, "without a curated source")
    .replace(/\s{2,}/g, " ")
    .trim();
  return body || a.text;
}
