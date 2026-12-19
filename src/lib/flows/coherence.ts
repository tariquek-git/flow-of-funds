import type { FlowOfFunds } from "@/lib/schema/flow";

/**
 * Prose / diagram coherence (2026-09-25 expert review, step 4).
 *
 * Words about the diagram must be true of the diagram. A curated "What this
 * simplifies" bullet, or an assumption note the model wrote, must not say a
 * refund path is "not drawn" when a refund leg is on the canvas, or that "FX
 * is drawn" when no conversion is. PR #120 made the risky simplifies bullets
 * functions of the flow; this is the general backstop for every note.
 *
 * CONSERVATIVE on purpose: a clause is only read as a claim when it uses a
 * drawn/shown verb ("are not drawn", "is shown", "omitted") AND names one of a
 * few well-defined topics near its start (the clause's subject). Anything
 * else is silent. Pure and DOM-free.
 */

const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" ");

const FX = /\bFX\b|foreign exchange|currency (conversion|exchange)|conver(t|ts|ted|sion)\b|exchange rate/i;
const NEGATED_FX = /\b(no|not|without|never|none)\b[^.;]{0,40}(\bFX\b|foreign exchange|conver|exchange rate)/i;

/** FX is drawn when legs carry more than one currency, or a party or leg
    itself (not a note) names a conversion without negating it. */
export function fxDrawn(f: FlowOfFunds): boolean {
  if (new Set(f.edges.map((e) => e.currency).filter(Boolean)).size > 1) return true;
  const parts = [
    ...f.nodes.map((n) => join(n.label, n.subtype, n.description)),
    ...f.edges.map((e) => join(e.label, e.description)),
  ];
  return parts.some((t) => FX.test(t) && !NEGATED_FX.test(t));
}

const PROCESSOR_NODE =
  /processor|gateway|\bPSP\b|payfac|payment facilitator|stripe|adyen|square|moneris|fiserv|tsys|worldpay|global payments|elavon|chase paymentech|checkout\.com|braintree/i;

type Topic = { name: string; mention: RegExp; drawn: (f: FlowOfFunds) => boolean };

const TOPICS: Topic[] = [
  { name: "refunds", mention: /\brefunds?\b/i, drawn: (f) => f.edges.some((e) => e.type === "refund") },
  { name: "chargebacks", mention: /\bchargebacks?\b/i, drawn: (f) => f.edges.some((e) => e.type === "chargeback") },
  {
    name: "returns",
    mention: /\b(R\d\d )?returns?\b(?!\s+(windows?|codes?|requests?|mechanisms?|reasons?))/i,
    drawn: (f) => f.edges.some((e) => /\breturn/i.test(join(e.label, e.description)) && e.type !== "notification"),
  },
  { name: "interchange", mention: /\binterchange\b/i, drawn: (f) => f.edges.some((e) => e.type === "interchange") },
  { name: "FX", mention: /\bFX\b|foreign exchange|currency conversion/i, drawn: fxDrawn },
  {
    name: "interbank settlement",
    mention: /\binterbank settlement\b|\bsettlement legs?\b/i,
    drawn: (f) => f.edges.some((e) => e.type === "settlement" || !!e.layers?.includes("settlement")),
  },
  {
    name: "processors",
    mention: /\b(processors?|gateways?)\b/i,
    drawn: (f) => f.nodes.some((n) => n.type === "intermediary" || PROCESSOR_NODE.test(n.label)),
  },
];

const NEG = /\b(is|are)\s+not\s+(drawn|shown)\b|\bnot\s+(drawn|shown)\b|\b(omitted|left out)\b|\b(folded|collapsed)\s+into\b|^\s*no\b[^.;]{0,60}\b(is|are)\s+(drawn|shown)\b/i;
const POS = /\b(is|are)\s+(drawn|shown)\b|\bwe\s+(drew|draw|show)\b/i;
/** Clauses about a named variant that is not the topic itself. */
const SKIP_CLAUSE = /dynamic currency conversion|\bDCC\b/i;
/** The topic must be the clause's subject: its mention starts within this many chars. */
const SUBJECT_WINDOW = 40;

function clauses(text: string): string[] {
  return text
    .split(/[.;:!?]\s+|[.;:!?]$|,\s*(?:but|while)\s+|\s+but\s+/i)
    .map((c) => c.trim().replace(/^(only|the|a|an|also|here,?)\s+/i, ""))
    .filter(Boolean);
}

export type Contradiction = { topic: string; says: "drawn" | "not drawn"; clause: string };

/** Claims in `text` about what the flow draws that the flow contradicts. */
export function drawnContradictions(flow: FlowOfFunds, text: string): Contradiction[] {
  const out: Contradiction[] = [];
  for (const clause of clauses(text)) {
    if (SKIP_CLAUSE.test(clause)) continue;
    const neg = NEG.test(clause);
    const pos = !neg && POS.test(clause);
    if (!neg && !pos) continue;
    for (const t of TOPICS) {
      const m = t.mention.exec(clause);
      if (!m || m.index > SUBJECT_WINDOW) continue;
      const drawn = t.drawn(flow);
      if (neg && drawn) out.push({ topic: t.name, says: "not drawn", clause });
      if (pos && !drawn) out.push({ topic: t.name, says: "drawn", clause });
    }
  }
  return out;
}

/**
 * A reply that says the diagram changed ("We've corrected the settlement
 * leg", "we updated the diagram") on a turn that applied no ops.
 */
const CLAIMS_CHANGE =
  /\bwe(?:'ve| have)?\s+(?:now\s+|also\s+|just\s+)?(?:corrected|updated|fixed|changed|redrawn|redrew|adjusted|added|removed|moved|relabell?ed|renamed|rerouted|replaced|swapped)\b[^.!?\n]{0,80}\b(diagram|flow|canvas|edges?|legs?|nodes?|labels?|part(?:y|ies)|arrows?|lines?|boxes?)\b/i;

export function claimsDiagramChange(text: string): boolean {
  return CLAIMS_CHANGE.test(text);
}

/** Plain-English line appended when a reply claims a change no op made. */
export const NO_CHANGE_NOTE = "Note: the diagram was not changed on this turn.";
