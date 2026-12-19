/**
 * Content model for the glossary data the studio uses for in-context
 * definitions (GlossaryChips) and "See it move" deep links.
 *
 * Design intent: a typed, hand-curated, source-aware editorial layer, NOT a CMS,
 * and NOT auto-generated from user prompts. Every word here is manually
 * authored and reviewed. Raw user prompts never reach it.
 */

/** Soft rail taxonomy — drives related-content surfacing and the content-feedback
 *  loop. Not exhaustive; add families as the catalog grows. */
export type RailFamily =
  | "card"
  | "interac"
  | "ach"
  | "wire"
  | "rtp"
  | "sepa"
  | "pix"
  | "upi"
  | "eft" // Canadian batch rails: EFT/AFT files, PADs, ACSS clearing
  | "stablecoin"
  | "bank" // generic deposit / sponsor banking
  | "cross-border";

export type Jurisdiction = "CA" | "US" | "EU" | "GB" | "BR" | "IN" | "global";

/**
 * A citation. We distinguish neutral authorities from operator/vendor docs on
 * purpose: a network's own page is an *implementation example*, not independent
 * confirmation. URLs are stable, top-level publisher links — never fabricated deep
 * paths (a 404 reads worse than a homepage link).
 */
export type SourceLink = {
  label: string; // e.g. "NACHA Operating Rules (overview)"
  url: string; // stable publisher URL
  publisher: string; // e.g. "Payments Canada", "NACHA", "Federal Reserve"
  kind?: "authority" | "operator" | "vendor" | "explainer";
  note?: string; // what this source backs up
};

/** A "people get this wrong" pair — the single most useful thing a payments
 *  glossary can carry, where the folk model and the real model diverge. */
export type Misconception = {
  claim: string; // the common but wrong belief
  reality: string; // the correction
};

/** Which layer of a diagram the term lives in — ties the glossary to the studio's
 *  money-vs-message distinction. "party" = a node (who), not a leg. */
export type FlowLayer = "money" | "message" | "party" | "both";

export type GlossaryTerm = {
  slug: string; // url segment, kebab-case, unique
  term: string; // display name
  aka?: string[]; // synonyms / abbreviations (also fuel search)
  short: string; // one-line definition (~<=140 chars)
  plain: string; // 2–4 sentence plain-English explanation
  inAFlow: string; // where/how it shows up in a flow-of-funds diagram
  flowLayer?: FlowLayer;
  misconceptions?: Misconception[];
  related?: string[]; // other glossary slugs
  sources?: SourceLink[];
  railFamily?: RailFamily;
  jurisdiction?: Jurisdiction[];
};
