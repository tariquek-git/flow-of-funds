import { KB_CORE_DOC_IDS, KB_DOCS, formatKbBlock, selectKbDocs, type KbSelection } from "@/lib/kb/knowledge";
import { SYSTEM_PROMPT, SYSTEM_PROMPT_BASE } from "./prompt";
import type { AgentRequest, RunAccounting } from "./types";

/**
 * Scenario-scoped system prompt.
 *
 * The system prompt is [static base][KB]. The base (role, rules, op protocol,
 * coverage manifest, accuracy rules) is identical on every request and stays
 * the prompt-cache prefix. Only the KB tail varies: the full corpus when the
 * request is ambiguous or names an off-KB rail (byte-identical to the
 * pre-scoping SYSTEM_PROMPT), otherwise just the docs the request needs plus a
 * one-line index of the rest, so the model never mistakes an omitted-but-covered
 * rail for "beyond the knowledge base" and adds a spurious ai-inferred caveat.
 *
 * Kill switch: FOF_KB_SCOPE=0 always sends the full KB (instant rollback, no
 * deploy of code needed).
 */

export type ComposedSystemPrompt = {
  /** Static, cacheable prefix (always SYSTEM_PROMPT_BASE). */
  base: string;
  /** The KB tail appended after `base`. */
  kb: string;
  /** base + kb — what single-string providers (OpenAI-compatible) send. */
  text: string;
  selection: KbSelection;
};

export function kbScopeEnabled(): boolean {
  return process.env.FOF_KB_SCOPE !== "0";
}

/** Titles of the docs NOT loaded, so the model knows they are still covered. */
function omittedIndex(included: Set<string>): string {
  const omitted = KB_DOCS.filter((d) => !included.has(d.id)).map((d) => d.title);
  if (!omitted.length) return "";
  return (
    `\n\n### Other knowledge-base docs (not loaded for this request)\n` +
    `Only the docs relevant to this request are included in full above. These docs are also in the knowledge base: ` +
    `${omitted.join("; ")}. A rail or scheme they cover is NOT beyond the knowledge base, so it never needs the ai-inferred-note; ` +
    `if the request turns out to need one of them, keep to the coverage manifest and accuracy rules above.`
  );
}

// Composed KB tails are pure functions of the doc set; memoize by id-set so a
// hot scenario doesn't re-render (and so equal selections are the SAME string).
const tailCache = new Map<string, string>();

export function composeSystemPrompt(req: Pick<AgentRequest, "prompt" | "currentFlow" | "history" | "viewerRegion">): ComposedSystemPrompt {
  const selection: KbSelection = kbScopeEnabled()
    ? selectKbDocs({
        prompt: req.prompt,
        currentFlow: req.currentFlow ?? null,
        history: req.history,
        viewerRegion: req.viewerRegion,
      })
    : { docs: KB_DOCS, scoped: false, reason: "disabled" };

  if (!selection.scoped) {
    return { base: SYSTEM_PROMPT_BASE, kb: SYSTEM_PROMPT.slice(SYSTEM_PROMPT_BASE.length), text: SYSTEM_PROMPT, selection };
  }
  const key = selection.docs.map((d) => d.id).join(",");
  let kb = tailCache.get(key);
  if (kb === undefined) {
    kb = formatKbBlock(selection.docs) + omittedIndex(new Set(selection.docs.map((d) => d.id)));
    if (tailCache.size > 256) tailCache.clear();
    tailCache.set(key, kb);
  }
  return { base: SYSTEM_PROMPT_BASE, kb, text: SYSTEM_PROMPT_BASE + kb, selection };
}

/** composeSystemPrompt + record the KB stage on the run's timer. */
export function composeSystemPromptTimed(req: AgentRequest, acct: RunAccounting): ComposedSystemPrompt {
  const start = performance.now();
  const composed = composeSystemPrompt(req);
  acct.timing.setKb({
    ms: performance.now() - start,
    docs: composed.selection.docs.length,
    totalDocs: KB_DOCS.length,
    scoped: composed.selection.scoped ? 1 : 0,
    systemChars: composed.text.length,
  });
  return composed;
}

// ─── what the client may say about the selection ───────────────────────────

/** Names for the few docs whose title does not shorten cleanly (a country
 *  before a dot, a long list). Everything else is derived. */
const SHORT_NAME_OVERRIDES: Record<string, string> = {
  "philippines-instapay": "Philippines InstaPay",
  "australia-npp-becs": "Australia NPP",
  "south-africa-rtc-payshap": "South Africa PayShap",
  "disputes-refunds": "Refunds and chargebacks",
  "stablecoin-usdc": "USD stablecoins and on-chain settlement",
};

/** A doc title as a short rail name: parentheticals, and everything after a
 *  colon, a middle dot or a semicolon, dropped ("Interac Debit (in-person,
 *  Canada)" is "Interac Debit"). Static corpus text, never user text. */
export function kbShortName(doc: { id: string; title: string }): string {
  const override = SHORT_NAME_OVERRIDES[doc.id];
  if (override) return override;
  const t = doc.title
    .replace(/\([^)]*\)/g, " ")
    .split(/\s[\u00b7;]\s|:|;/)[0]
    .replace(/\s+/g, " ")
    .trim();
  return t || doc.title;
}

/** The `kb` stream event for a selection. The always-loaded core docs are
 *  left out of the names (they were not picked for this request). */
export function kbStreamEvent(selection: KbSelection): { type: "kb"; scoped: boolean; notes: string[] } {
  if (!selection.scoped) return { type: "kb", scoped: false, notes: [] };
  const core = new Set<string>(KB_CORE_DOC_IDS);
  const notes = selection.docs.filter((d) => !core.has(d.id)).map(kbShortName);
  return { type: "kb", scoped: true, notes: [...new Set(notes)] };
}
