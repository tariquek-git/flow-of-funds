import type { FlowOfFunds, FoFEdge, FoFNode } from "@/lib/schema/flow";

/**
 * Semantic query helpers for the golden accuracy assertions (golden.ts).
 *
 * Everything here reads ONLY the flow model (node roles, edge types / layers /
 * rails, timing text, annotations) and is deliberately tolerant of naming
 * variation: roles are synonym regexes (English + the French the language-
 * follow probe needs), never exact labels or ids. A generated flow that says
 * "Payer's bank" instead of "Sender bank", or puts "deferred net" in the
 * settlement node's description instead of the edge timing, still passes.
 */

export const t = (...parts: (string | undefined | null)[]) => parts.filter(Boolean).join(" ");

export function nodeText(n: FoFNode): string {
  const c = n.custody;
  return t(
    n.label,
    n.subtype,
    n.description,
    n.license,
    c && t(c.holder, c.beneficiary, c.kind, c.moneyKind, c.atRisk, c.finality, c.protection),
  );
}

export const edgeText = (e: FoFEdge) => t(e.rail, e.label, e.description, e.timing, e.messageStandard);

/** Every claim the flow makes (not follow-up suggestions, which are questions). */
export function flowText(f: FlowOfFunds): string {
  return t(
    f.metadata.title,
    f.metadata.description,
    f.metadata.narrative,
    f.metadata.primaryRails.join(" "),
    ...f.nodes.map(nodeText),
    ...f.edges.map(edgeText),
    ...(f.annotations ?? []).map((a) => a.text),
  );
}

/** Strip negated settlement-mode phrases ("NOT itself an RTGS", "never gross"). */
export function stripNegations(s: string): string {
  return s.replace(
    /\b(not|never|isn't|is not|rather than|instead of|no)\b[^.;:()]{0,40}?\b(gross|net|RTGS|real[- ]time|instant)\b/gi,
    " ",
  );
}

// ── Vocabulary (synonym lists) ───────────────────────────────────────────────
// "net" but not "net of fees" / "network"; French "nette" / "compensation nette".
export const NET = /\bnet(?:ted|ting|te)?\b(?!\s+(?:of|de)\b)|\bmultilateral\b|\bDNS\b|\bMNSB\b|\bnet[- ](?:debit|credit|position|obligation)/i;
export const GROSS = /\bgross\b|\bbrut(?:e|es)?\b/i;
export const DEFERRED =
  /defer|différ|next[- ]business[- ]day|next[- ]day|jour ouvrable suivant|\bT\s*\+\s*[1-3]\b|settlement date|end[- ]of[- ]day|\bbatch|\bcycles?\b|same[- ]day ACH|\bnet\b(?!\s+of\b)/i;
export const INSTANT = /\binstant|\bseconds?\b|\bsecondes?\b|real[- ]time|temps réel|immediat|immédiat|\b<\s*10\s*s\b|~?\d+(?:\.\d+)?\s*s\b/i;
export const CENTRAL_BANK_MONEY = /central[- ]bank money|monnaie de banque centrale|\bTIPS\b|Eurosystem|\bTARGET\b|\bT2\b|central-bank/i;

export const BANKISH = /\bbank\b|\bbanque\b|\bPSP\b|\bFI\b|credit union|caisse|institution|\bODFI\b|\bRDFI\b|remitter|beneficiary bank/i;

// ── Node / edge queries ──────────────────────────────────────────────────────

/** Nodes whose LABEL matches; falls back to full node text when no label hits. */
export function nodesMatching(f: FlowOfFunds, re: RegExp, types?: FoFNode["type"][]): FoFNode[] {
  const pool = types ? f.nodes.filter((n) => types.includes(n.type)) : f.nodes;
  const byLabel = pool.filter((n) => re.test(t(n.label, n.subtype)));
  return byLabel.length ? byLabel : pool.filter((n) => re.test(nodeText(n)));
}

/** Label-only match: used where a description mention must NOT count (e.g. "not the issuer"). */
export const nodesLabelled = (f: FlowOfFunds, re: RegExp) => f.nodes.filter((n) => re.test(n.label));

export const nodeById = (f: FlowOfFunds) => new Map(f.nodes.map((n) => [n.id, n]));

export const isException = (e: FoFEdge) =>
  e.type === "refund" || e.type === "chargeback" || !!e.layers?.includes("exception");

/**
 * A PRINCIPAL money leg: value moving (funding / settlement / transfer, or a leg
 * tagged money/settlement), excluding fees, interchange and the exception path.
 * Mirrors traps.ts's MONEY_TYPES reading, widened to the `layers` tag.
 */
export function isPrincipalMoney(e: FoFEdge): boolean {
  if (e.type === "fee" || e.type === "interchange" || isException(e)) return false;
  if (["funding", "settlement", "transfer"].includes(e.type)) {
    // A transfer/funding typed leg explicitly tagged message-only is an instruction.
    if (e.layers?.length && !e.layers.includes("money") && !e.layers.includes("settlement")) return false;
    return true;
  }
  return !!e.layers?.some((l) => l === "money" || l === "settlement");
}

/** Interbank settlement legs: typed settlement / tagged settlement, or money into/out of a treasury venue. */
export function settlementLegs(f: FlowOfFunds): FoFEdge[] {
  const byId = nodeById(f);
  return f.edges.filter((e) => {
    if (e.type === "settlement" || e.layers?.includes("settlement")) return true;
    if (!isPrincipalMoney(e)) return false;
    const s = byId.get(e.source);
    const d = byId.get(e.target);
    return s?.type === "treasury" || d?.type === "treasury";
  });
}

/** Edge text plus the text of any treasury / central-bank endpoint it touches. */
export function legContext(f: FlowOfFunds, e: FoFEdge): string {
  const byId = nodeById(f);
  const ends = [byId.get(e.source), byId.get(e.target)].filter(
    (n): n is FoFNode => !!n && (n.type === "treasury" || /central[- ]bank|settlement|RTGS/i.test(t(n.label, n.subtype))),
  );
  return t(edgeText(e), ...ends.map(nodeText));
}

/** Nodes adjacent (either direction) to any node in `ids`. */
export function neighbours(f: FlowOfFunds, ids: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const e of f.edges) {
    if (ids.has(e.source)) out.add(e.target);
    if (ids.has(e.target)) out.add(e.source);
  }
  return out;
}

/**
 * The bank serving a party: an institution whose label names the party role
 * ("Sender bank", "Banque du destinataire", "Payer PSP"), or failing that, a
 * bank-ish institution directly connected to the party's endpoint node.
 */
export function bankOf(f: FlowOfFunds, partyRe: RegExp, exclude?: RegExp): FoFNode[] {
  const banks = f.nodes.filter(
    (n) => n.type === "institution" && BANKISH.test(t(n.label, n.subtype, n.description)) && !(exclude && exclude.test(n.label)),
  );
  const named = banks.filter((n) => partyRe.test(n.label));
  if (named.length) return named;
  const party = new Set(f.nodes.filter((n) => n.type === "endpoint" && partyRe.test(n.label)).map((n) => n.id));
  const adj = neighbours(f, party);
  return banks.filter((n) => adj.has(n.id));
}

/** Principal money legs that touch any node matching `re` (by label/subtype). */
export function moneyLegsTouching(f: FlowOfFunds, re: RegExp): FoFEdge[] {
  const byId = nodeById(f);
  return f.edges.filter((e) => {
    if (!isPrincipalMoney(e)) return false;
    return [e.source, e.target].some((id) => {
      const n = byId.get(id);
      return !!n && re.test(t(n.label, n.subtype));
    });
  });
}

export function canvasAnnotations(f: FlowOfFunds, types: string[]) {
  return (f.annotations ?? []).filter((a) => a.targetType === "canvas" && types.includes(a.type));
}
