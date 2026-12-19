import type { FlowOfFunds } from "@/lib/schema/flow";

/**
 * Short time tags for the Timing layer: the edge's own `timing` text, folded
 * to a few words that fit under a step dot ("~2s", "end-of-day batch", "next
 * business day", "T+1 net"). Pure and deterministic; never invents a time the
 * flow does not state. Unknown phrasing keeps its first clause.
 */
const MAX = 22;

/** Lower-case the first letter unless it starts an acronym or "T+". */
function tidy(s: string): string {
  const t = s.trim().replace(/\s+/g, " ");
  return /^[A-Z][A-Z+]/.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1);
}

export function shortTiming(raw: string | undefined): string | null {
  const text = (raw ?? "").replace(/\u2013|\u2014/g, "–").trim();
  if (!text) return null;
  const t = text.toLowerCase();
  // An explicit approximate time wins: "real-time (response within ~15s)".
  const approx = t.match(/~\s?(\d+(?:\.\d+)?)\s?s(?:ec(?:ond)?s?)?\b/);
  if (approx) return `~${approx[1]}s`;
  const paren = text.match(/\(([^)]*)\)/)?.[1]?.trim();
  const main = text.replace(/\([^)]*\)/g, "").split(/[;,]/)[0].trim();
  // "Settlement date (T+1 or Same Day ACH)": the useful part is in brackets.
  const vague = !/\d|real|instant|second|minute|day|batch|net|block|final/i.test(main);
  if (vague && paren && paren.length <= MAX + 4 && /T\+|day|second|instant/i.test(paren)) return tidy(paren);
  if (main && main.length <= MAX) return tidy(main);
  const under = t.match(/(?:under|within|<)\s?(\d+)\s?(?:s|sec|seconds)\b/);
  if (under) return `<${under[1]}s`;
  if (/end[- ]of[- ]day/.test(t)) return "end-of-day batch";
  const tPlus = text.match(/T\+\d(?:\s?–\s?T\+\d)?/);
  if (tPlus) {
    const range = tPlus[0].replace(/\s/g, "");
    return /\bnet\b/.test(t) && !range.includes("–") ? `${range} net` : range;
  }
  if (/next business day|next-day|next day/.test(t)) return "next business day";
  if (/same[- ]day/.test(t)) return "same day";
  const days = t.match(/(?:≤|up to|within)\s?(\d+)\s?(?:calendar |business )?days?/);
  if (days) return `up to ${days[1]} days`;
  if (/real[- ]?time/.test(t)) return "real-time";
  if (/\binstant/.test(t)) return "instant";
  if (/\bseconds?\b/.test(t)) return "seconds";
  const first = main || text;
  return tidy(first.length > MAX ? wordCut(first, MAX) : first);
}

/** Words a cut tag must not end on ("after the…", "on receipt of…"). */
const DANGLING = /\s+(?:the|a|an|of|to|on|in|at|by|for|from|with|and|or|as|before|after|under|within|until|per|via|into)$/i;

/** Cut to at most `max` characters (ellipsis included) at a word boundary,
    never mid-word, and never ending on a dangling little word. A first word
    too long to fit is the only case that is sliced. */
function wordCut(s: string, max: number): string {
  const room = max - 1; // leave a character for the ellipsis
  const sp = s.slice(0, room + 1).lastIndexOf(" ");
  let cut = sp > 0 ? s.slice(0, sp) : s.slice(0, room);
  while (DANGLING.test(cut)) cut = cut.replace(DANGLING, "");
  return `${cut.replace(/[\s,;:–-]+$/, "")}…`;
}

/** True when timing text mentions a cut-off. */
export function mentionsCutoff(raw: string | undefined): boolean {
  return /\bcut[- ]?off\b/i.test(raw ?? "");
}

/**
 * Cut-off flags per node: the SOURCE party of any leg whose timing mentions a
 * cut-off (the party that has to get the instruction in before it). The label
 * carries a clock time only when the text states one.
 */
export function cutoffFlags(flow: FlowOfFunds | null): Map<string, string> {
  const m = new Map<string, string>();
  if (!flow) return m;
  for (const e of flow.edges) {
    if (!mentionsCutoff(e.timing)) continue;
    const time = e.timing!.match(/\b(\d{1,2}:\d{2}(?:\s?(?:am|pm|AM|PM|ET|PT|CT|MT|UTC)\b)?)/);
    if (!m.has(e.source)) m.set(e.source, time ? `Cut-off ${time[1]}` : "Cut-off");
  }
  return m;
}
