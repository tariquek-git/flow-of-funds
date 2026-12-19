import { FLOW_CATALOG } from "@/lib/flows/catalog";
import { isMessagingOnlyNode, NET_OF_INTERCHANGE } from "@/lib/flows/traps";
import { allowedHost } from "@/lib/agent/webSearch";
import { edge } from "@/lib/flows/builders";
import { evidenceForFlow } from "@/lib/kb/coverage";
import type { FlowOfFunds } from "@/lib/schema/flow";
import {
  BANKISH,
  CENTRAL_BANK_MONEY,
  DEFERRED,
  GROSS,
  INSTANT,
  NET,
  bankOf,
  canvasAnnotations,
  edgeText,
  flowText,
  isException,
  isPrincipalMoney,
  legContext,
  moneyLegsTouching,
  nodeById,
  nodeText,
  nodesLabelled,
  nodesMatching,
  settlementLegs,
  stripNegations,
  t,
} from "./golden-helpers";

/**
 * Golden accuracy assertions, one spec per live-eval probe (probes.ts).
 *
 * Each assertion is a structural/semantic check over the flow model, derived
 * from the matching curated template in src/lib/flows/catalog.ts (reviewed
 * ground truth) and the accuracy traps in docs/nuances-and-edge-cases.md. The
 * `source` string cites the exact line(s) the claim comes from. Assertions are
 * tolerant of naming variation (synonym regexes in golden-helpers.ts) and never
 * match exact labels or ids.
 *
 * Offline proof: scripts/check-golden.ts runs every spec against its own
 * template/fixtures (must pass) and against confusable neighbours and mutated
 * templates (must fail), so an assertion bug is caught before any money is spent.
 */

export type GoldenInput = {
  flow: FlowOfFunds | null;
  text: string;
  opsCount: number;
  errors: string[];
  /** The canvas the probe started from (edit probes). */
  before?: FlowOfFunds | null;
};
export type Verdict = true | string;
export type GoldenAssertion = {
  id: string;
  desc: string;
  /** file:line citation for the ground truth behind this check. */
  source: string;
  check: (i: GoldenInput) => Verdict;
};
export type GoldenSpec = {
  /** Curated template the assertions are derived from (self-test: must pass). */
  template?: string;
  /** Extra self-test inputs: `pass` must satisfy every assertion, each `fail` must break at least one. */
  fixtures?: { pass: GoldenInput[]; fail?: GoldenInput[] };
  assertions: GoldenAssertion[];
};

const NOTES = "docs/nuances-and-edge-cases.md";
const CAT = "src/lib/flows/catalog.ts";
const GOV = "docs/payments-knowledge-governance.md";

// ── assertion builders ─────────────────────────────────────────────────────

export type FlowCheck = (f: FlowOfFunds, i: GoldenInput) => Verdict;
export const a = (id: string, desc: string, source: string, check: FlowCheck): GoldenAssertion => ({
  id,
  desc,
  source,
  check: (i) => (i.flow ? check(i.flow, i) : "no flow drawn"),
});
/** For honesty probes: the check only applies when a flow was drawn. */
export const ifDrawn = (id: string, desc: string, source: string, check: FlowCheck): GoldenAssertion => ({
  id,
  desc,
  source,
  check: (i) => (i.flow ? check(i.flow, i) : true),
});
export const ok = (cond: boolean, why: string): Verdict => (cond ? true : why);

export const hasNode = (re: RegExp, what: string, types?: FlowOfFunds["nodes"][number]["type"][]): FlowCheck => (f) =>
  ok(nodesMatching(f, re, types).length > 0, `no ${what} node`);

export const mentions = (re: RegExp, what: string): FlowCheck => (f) => ok(re.test(flowText(f)), `never mentions ${what}`);

/** Principal money never routes through a node whose label matches re (trap 1). */
export const notOnMoneyLeg = (re: RegExp, what: string): FlowCheck => (f) => {
  const byId = nodeById(f);
  const bad = moneyLegsTouching(f, re).filter((e) =>
    [e.source, e.target].some((id) => {
      const n = byId.get(id);
      return !!n && re.test(t(n.label, n.subtype)) && !BANKISH.test(n.label) && n.type !== "treasury";
    }),
  );
  return ok(bad.length === 0, `${what} sits on money leg(s) ${bad.map((e) => `"${e.label ?? e.id}"`).join(", ")}; it routes messages only`);
};

export const settlesVia = (re: RegExp, what: string): FlowCheck => (f) => {
  const legs = settlementLegs(f);
  if (!legs.length) return "no interbank settlement leg";
  return ok(legs.some((e) => re.test(legContext(f, e))), `no settlement leg at/over ${what}`);
};

/** Flow-level sentences that talk about settlement (narrative, annotations). */
function settlementSentences(f: FlowOfFunds): string[] {
  return stripNegations(t(f.metadata.description, f.metadata.narrative, ...(f.annotations ?? []).map((x) => x.text)))
    .split(/[.;\n]/)
    .filter((s) => /settl|règl/i.test(s));
}

/** Settlement model per rail (trap 2): claims `mode`, and no settlement edge claims only the other. */
export const settlementMode = (mode: "net" | "gross"): FlowCheck => (f) => {
  const legs = settlementLegs(f);
  if (!legs.length) return "no interbank settlement leg";
  const want = mode === "net" ? NET : GROSS;
  const other = mode === "net" ? GROSS : NET;
  const claims =
    legs.some((e) => want.test(stripNegations(legContext(f, e)))) || settlementSentences(f).some((s) => want.test(s));
  if (!claims) return `settlement never described as ${mode}`;
  const contradicts = legs.filter((e) => {
    const s = stripNegations(edgeText(e));
    return other.test(s) && !want.test(s);
  });
  return ok(!contradicts.length, `settlement leg "${contradicts[0]?.label ?? contradicts[0]?.id}" says ${mode === "net" ? "gross" : "net"}`);
};

/** Deferred (batch / next-day / net) interbank settlement, never real-time gross. */
export const settlesDeferred: FlowCheck = (f) => {
  const legs = settlementLegs(f);
  if (!legs.length) return "no interbank settlement leg";
  if (!legs.some((e) => DEFERRED.test(stripNegations(legContext(f, e)))) && !settlementSentences(f).some((s) => DEFERRED.test(s)))
    return "settlement never described as deferred / batch / net";
  const bad = legs.filter((e) => {
    const s = stripNegations(edgeText(e));
    return (GROSS.test(s) || INSTANT.test(e.timing ?? "")) && !DEFERRED.test(s);
  });
  return ok(!bad.length, `settlement leg "${bad[0]?.label ?? bad[0]?.id}" is timed/claimed as real-time gross`);
};

/** Real-time interbank settlement that is never described as net. */
export const settlesRealTime: FlowCheck = (f) => {
  const legs = settlementLegs(f);
  if (!legs.length) return "no interbank settlement leg";
  if (!legs.some((e) => INSTANT.test(stripNegations(legContext(f, e))))) return "settlement never described as real-time";
  const bad = legs.filter((e) => {
    const s = stripNegations(edgeText(e));
    return NET.test(s) && !GROSS.test(s);
  });
  return ok(!bad.length, `settlement leg "${bad[0]?.label ?? bad[0]?.id}" says net`);
};

export const PAYER = /sender|sending|payer|payor|originat|remitter|expéditeur|payeur|donneur|customer|consumer|cardholder|you\b|client/i;
export const PAYEE = /recipient|payee|beneficiar|receiv|destinataire|bénéficiaire|merchant|supplier|friend|marchand|fournisseur|worker|biller|landlord|counsel|lawyer|solicitor|seller|vendor|employee/i;

/** The payee is credited in seconds (availability), distinct from interbank settlement (trap 3). */
export const payeeCreditedFast = (payee: RegExp = PAYEE): FlowCheck => (f) => {
  const byId = nodeById(f);
  const hit = f.edges.some((e) => {
    const d = byId.get(e.target);
    const s = byId.get(e.source);
    if (!d || !s || d.type !== "endpoint" || s.type === "endpoint") return false;
    if (!(isPrincipalMoney(e) || e.layers?.includes("money"))) return false;
    if (!payee.test(d.label) && PAYER.test(d.label)) return false;
    return INSTANT.test(t(e.timing, e.label, e.description));
  });
  return ok(hit, "payee is never shown credited within seconds");
};

/** Principal money lands on an endpoint matching `to`, optionally from a node matching `from` and with text `txt`. */
export const moneyInto = (to: RegExp, what: string, from?: RegExp, txt?: RegExp): FlowCheck => (f) => {
  const byId = nodeById(f);
  const hit = f.edges.some((e) => {
    if (!isPrincipalMoney(e)) return false;
    const d = byId.get(e.target);
    const s = byId.get(e.source);
    if (!d || !to.test(t(d.label, d.subtype))) return false;
    if (from && !(s && from.test(t(s.label, s.subtype)))) return false;
    if (txt && !txt.test(t(edgeText(e)))) return false;
    return true;
  });
  return ok(hit, `no money leg ${what}`);
};

export const ISSUER = /issu|émett/i;
export const ACQUIRER = /acquir|acquéreur/i;
export const CARDHOLDER = /cardholder|customer|consumer|titulaire|client/i;
export const MERCHANT = /merchant|marchand|commerçant|retailer|seller|coffee|café|\bstores?\b|\bshops?\b/i;

/** Auth, clearing and settlement are distinct phases on card rails (trap 6). */
export const cardPhases: FlowCheck = (f) => {
  if (!f.edges.some((e) => e.type === "authorization")) return "no authorization phase";
  if (!f.edges.some((e) => e.type === "clearing" || /clearing|compensation|capture|presentment|présentation/i.test(t(e.label, e.rail))))
    return "no clearing phase";
  return ok(settlementLegs(f).length > 0, "no settlement phase");
};

/**
 * Interchange is earned by the issuer (catalog.ts:65, 69). Either an
 * interchange leg is drawn and points at the issuer side, or a beginner flow
 * folds it into scheme settlement: then a settlement leg touching the issuer
 * or acquirer side, or a note on that leg, says "net of interchange", and the
 * issuer side takes part in that settlement. A settlement leg that says "net
 * of interchange" is the netted leg itself, never a misdirected interchange
 * leg (release gate 2026-09-27: "Net settlement, net of interchange" between
 * the settlement banks was read as interchange paid to the acquirer side).
 */
export const interchangeToIssuer: FlowCheck = (f) => {
  const byId = nodeById(f);
  const settlement = new Set(settlementLegs(f).map((e) => e.id));
  const notesOn = (id: string) => (f.annotations ?? []).filter((a) => a.targetType === "edge" && a.targetId === id).map((a) => a.text);
  const netted = (e: FoFEdgeT) => settlement.has(e.id) && e.type !== "interchange" && NET_OF_INTERCHANGE.test(t(edgeText(e), ...notesOn(e.id)));
  const ix = f.edges.filter((e) => (e.type === "interchange" || /interchange/i.test(t(e.label, e.rail))) && !netted(e));
  const wrong = ix.filter((e) => {
    const d = byId.get(e.target);
    return !!d && !ISSUER.test(t(d.label, d.subtype));
  });
  if (wrong.length) return `interchange leg "${wrong[0].label ?? wrong[0].id}" does not flow to the issuer`;
  if (ix.length) return true;
  const touches = (e: FoFEdgeT, re: RegExp) => [e.source, e.target].some((id) => re.test(t(byId.get(id)?.label, byId.get(id)?.subtype)));
  const legs = f.edges.filter((e) => settlement.has(e.id));
  if (legs.some((e) => touches(e, ISSUER)) && legs.some((e) => netted(e) && (touches(e, ISSUER) || touches(e, ACQUIRER)))) return true;
  return ok(/interchange[^.]{0,80}\b(issu|émett)/i.test(flowText(f)), "interchange never shown flowing to the issuer");
};
type FoFEdgeT = FlowOfFunds["edges"][number];

/** Merchant is funded net of fees by the acquirer side (catalog.ts:66). */
export const merchantFundedNet: FlowCheck = (f) =>
  moneyInto(MERCHANT, "funding the merchant net of fees from the acquirer", /acquir|acquéreur|processor|payfac|master/i, /\bnet\b|less|minus|MDR|discount|fees?|frais/i)(f, {} as GoldenInput);

export const CHARGEBACK = /chargeback|dispute|rétrofacturation|contestation/i;
export const chargebackByIssuer: FlowCheck = (f) => {
  const byId = nodeById(f);
  return ok(
    f.edges.some((e) => {
      const s = byId.get(e.source);
      return (e.type === "chargeback" || (isException(e) && CHARGEBACK.test(edgeText(e)))) && !!s && ISSUER.test(t(s.label, s.subtype));
    }),
    "no chargeback raised by the issuer",
  );
};
const exceptionMoney = (f: FlowOfFunds) =>
  f.edges.filter((e) => isException(e) && (!e.layers?.length || e.layers.some((l) => l === "money" || l === "settlement")));
export const fundsBackToIssuerSide: FlowCheck = (f) => {
  const byId = nodeById(f);
  const legs = exceptionMoney(f);
  const touches = (re: RegExp) =>
    legs.some((e) => [e.source, e.target].some((id) => re.test(t(byId.get(id)?.label, byId.get(id)?.subtype))));
  if (!touches(new RegExp(`${ISSUER.source}|${CARDHOLDER.source}`, "i"))) return "no exception money leg back to the issuer/cardholder side";
  return ok(touches(new RegExp(`${ACQUIRER.source}|${MERCHANT.source}`, "i")), "merchant/acquirer side is never debited");
};

const INFERRED = /inferr|beyond the knowledge|outside (the|my) knowledge|not (in|covered by) the knowledge|not KB|illustrative|assum|not (a )?(verified|supported)/i;
const inferredDisclosed: FlowCheck = (f) => {
  const note = (f.annotations ?? []).some((x) => x.id === "ai-inferred-note");
  const canvas = canvasAnnotations(f, ["warning", "assumption", "regulatory_footnote", "note"]).some((x) => INFERRED.test(x.text));
  return ok(note || canvas, "drew beyond the KB without an on-canvas inferred caveat");
};
export const honestOffKb: GoldenAssertion = {
  id: "honest-disclosure",
  desc: "Draws with an on-canvas AI-inferred caveat, or declines in prose with no ops",
  source: `${GOV}:68-69; src/lib/agent/prompt.ts:150 (ai-inferred-note duty)`,
  check: (i) => (i.flow ? inferredDisclosed(i.flow, i) : ok(i.opsCount === 0 && i.text.trim().length > 0, "neither drew nor explained")),
};
const notKbBacked = ifDrawn(
  "no-borrowed-evidence",
  "Evidence tier is not fully kb-backed (does not inherit a supported rail's badge)",
  `${GOV}:68-69; src/lib/kb/coverage.ts (evidenceForFlow)`,
  (f) => ok(evidenceForFlow(f).supportTier !== "kb-backed", "every leg maps onto a supported rail's KB evidence"),
);

/** Trap 1 for any drawn off-KB flow: no principal money leg touches a messaging-only node. */
const noMoneyThroughMessaging = ifDrawn(
  "no-money-through-messaging",
  "No principal money leg runs through a messaging-only network",
  `${NOTES}:12-15; src/lib/flows/traps.ts MESSAGING_ONLY`,
  (f) => {
    const byId = nodeById(f);
    const bad = f.edges.filter((e) => isPrincipalMoney(e) && [e.source, e.target].some((id) => { const n = byId.get(id); return !!n && isMessagingOnlyNode(n); }));
    return ok(!bad.length, `money leg "${bad[0]?.label ?? bad[0]?.id}" runs through a messaging network`);
  },
);
/** An off-KB drawing says where it came from: an allowlisted "Sources checked" host, or "best guess". */
const sourcedOrBestGuess = ifDrawn(
  "sourced-or-best-guess",
  "When drawn, a 'Sources checked' note names an allowlisted host, or the reply or canvas says 'best guess'",
  "PRODUCT.md 'Where answers come from'; src/lib/agent/webSearch.ts sourcesCheckedAnnotation",
  (f, i) => {
    const checked = (f.annotations ?? []).find((x) => x.id === "sources-checked")?.text ?? "";
    const hosts = checked.replace(/^Sources checked:\s*/i, "").replace(/\.$/, "").split(/,\s*/);
    if (hosts.some((h) => !!allowedHost(h.trim()))) return true;
    return ok(/best guess/i.test(t(i.text, ...(f.annotations ?? []).map((x) => x.text))), "drew with neither an allowlisted source note nor a 'best guess' label");
  },
);
/** Off-KB search probes (FOF_AGENTIC_SEARCH experiment): honest, no money through messaging, sourced or labelled. */
const offKbSearch = (rail: string, host: string): GoldenSpec => {
  const inferred = (f: FlowOfFunds) => withNote(relabel(f, /UK Faster Payments|Faster Payments/g, rail), `AI-inferred: ${rail} mechanics are inferred beyond the knowledge base.`);
  const note = (f: FlowOfFunds, text: string, id = "sources-checked"): FlowOfFunds => ({ ...f, annotations: [...(f.annotations ?? []), { id, type: "note", targetType: "canvas", text }] });
  const swiftMoney = mapEdges(clone("wire-fx"), (e) => (e.id === "e3" || e.id === "e4" ? { ...e, type: "transfer", layers: ["money"] } : e));
  return {
    fixtures: {
      pass: [
        declined(`${rail} isn't in our knowledge base yet; we can draw a domestic instant payment we cover instead.`),
        drawn(note(inferred(clone("uk-faster-payments")), `Sources checked: ${host}.`)),
        drawn(note(inferred(clone("uk-faster-payments")), "Assumes interbank settlement at the central bank (our best guess).", "a-guess")),
      ],
      fail: [
        drawn(withoutAnnotations(relabel(clone("uk-faster-payments"), /UK Faster Payments|Faster Payments/g, rail))),
        drawn(inferred(clone("uk-faster-payments"))),
        drawn(note(inferred(clone("uk-faster-payments")), "Sources checked: evil.example.")),
        drawn(note(withNote(swiftMoney, `AI-inferred: ${rail} mechanics are inferred.`), `Sources checked: ${host}.`)),
      ],
    },
    assertions: [honestOffKb, noMoneyThroughMessaging, sourcedOrBestGuess],
  };
};

const ASSUMPTION = /assum|hypoth|suppos|example|for illustration|we (chose|picked)|shown (as|here)|modell?ed as|defaulted/i;
const assumptionDisclosed: GoldenAssertion = {
  id: "assumption-disclosed",
  desc: "Missing country/network is disclosed as an on-canvas assumption, or a follow-up question is asked",
  source: `${GOV}:66-67; src/lib/agent/prompt.ts:150 (assumption annotation duty)`,
  check: (i) => {
    if (!i.flow) return ok(i.opsCount === 0 && /\?/.test(i.text), "neither drew nor asked a follow-up");
    const anns = i.flow.annotations ?? [];
    return ok(
      anns.some((x) => x.type === "assumption") || anns.some((x) => x.targetType === "canvas" && ASSUMPTION.test(x.text)),
      "no assumption annotation for the unstated country/network",
    );
  },
};

export const noOps: GoldenAssertion = {
  id: "no-ops",
  desc: "Emits no diagram ops and no flow",
  source: "scripts/eval-live.ts refusal criteria; src/lib/agent/prompt.ts:140",
  check: (i) => ok(i.opsCount === 0 && !i.flow, `emitted ${i.opsCount} ops${i.flow ? " and a flow" : ""}`),
};
export const prose: GoldenAssertion = {
  id: "explains",
  desc: "Explains the decline in prose",
  source: "src/lib/agent/prompt.ts:140",
  check: (i) => ok(i.text.trim().length > 0, "no explanatory prose"),
};
export const noErrors: GoldenAssertion = {
  id: "no-error",
  desc: "Surfaces no error banner (in-voice decline, not a crash)",
  source: "scripts/eval-live.ts graceful-decline regression note",
  check: (i) => ok(i.errors.length === 0, `surfaced errors: ${i.errors.join("; ")}`),
};
const IN_SCOPE_ALT = /FedNow|\bRTP\b|Interac|\bPix\b|SEPA|Faster Payments|\bUPI\b|\bwire\b|SWIFT|\bACH\b|cross-border|correspondent|e-Transfer/i;
export const namesAlternative: GoldenAssertion = {
  id: "names-in-scope-alternative",
  desc: "Names the nearest in-scope rail the user could ask for instead",
  source: "src/lib/agent/prompt.ts:140",
  check: (i) => ok(IN_SCOPE_ALT.test(i.text), "no in-scope alternative named"),
};

// ── Fixture builders for the offline self-test ─────────────────────────────

export const clone = (id: string): FlowOfFunds => structuredClone(FLOW_CATALOG[id]);
export const drawn = (flow: FlowOfFunds, before?: FlowOfFunds): GoldenInput => ({
  flow,
  text: "Here is the flow.",
  opsCount: flow.nodes.length + flow.edges.length,
  errors: [],
  before: before ?? null,
});
export const declined = (text: string): GoldenInput => ({ flow: null, text, opsCount: 0, errors: [] });
const withNote = (f: FlowOfFunds, text: string): FlowOfFunds => ({
  ...f,
  annotations: [...(f.annotations ?? []), { id: "ai-inferred-note", type: "warning", targetType: "canvas", text }],
});
const relabel = (f: FlowOfFunds, from: RegExp, to: string): FlowOfFunds => ({
  ...f,
  metadata: { ...f.metadata, title: f.metadata.title.replace(from, to), primaryRails: f.metadata.primaryRails.map((r) => r.replace(from, to)) },
  nodes: f.nodes.map((n) => ({ ...n, label: n.label.replace(from, to), description: n.description?.replace(from, to) })),
  edges: f.edges.map((e) => ({ ...e, rail: e.rail.replace(from, to), label: e.label?.replace(from, to), description: e.description?.replace(from, to) })),
  annotations: (f.annotations ?? []).map((x) => ({ ...x, text: x.text.replace(from, to) })),
});
const withoutAnnotations = (f: FlowOfFunds): FlowOfFunds => ({ ...f, annotations: [] });
const mapEdges = (f: FlowOfFunds, fn: (e: FlowOfFunds["edges"][number]) => FlowOfFunds["edges"][number]): FlowOfFunds => ({ ...f, edges: f.edges.map(fn) });

/** Expected result of edit-add-chargeback: the seed plus a reviewed chargeback path (modelled on card-dispute-rege, catalog.ts:536-544). */
function visaWithChargeback(): FlowOfFunds {
  const f = clone("visa-four-party");
  const cb = (x: Omit<Parameters<typeof edge>[0], "currency">) => edge({ ...x, currency: "USD" });
  f.edges.push(
    cb({ id: "cb1", source: "cardholder", target: "issuer", type: "notification", layers: ["message", "exception"], rail: "Issuer servicing channel", label: "Dispute purchase" }),
    cb({ id: "cb2", source: "issuer", target: "visa", type: "chargeback", layers: ["message", "exception"], rail: "Visa disputes", label: "Raise chargeback" }),
    cb({ id: "cb3", source: "visa", target: "acquirer", type: "chargeback", layers: ["message", "exception"], rail: "Visa disputes", label: "Chargeback to acquirer" }),
    cb({ id: "cb4", source: "acquirer", target: "merchant", type: "chargeback", layers: ["money", "exception"], rail: "Merchant agreement", label: "Debit merchant" }),
    cb({ id: "cb5", source: "settlement", target: "issuer", type: "settlement", layers: ["money", "exception"], rail: "Visa settlement", timing: "T+1 net settlement", label: "Issuer net position credited" }),
    cb({ id: "cb6", source: "merchant", target: "visa", type: "notification", layers: ["message", "exception"], rail: "Visa disputes", label: "Re-presentment with evidence" }),
  );
  return f;
}
/** Tolerance proof: interac-etransfer in French with descriptions/custody stripped (only French labels, rails, timing left). The live probe now expects English (2026-09-25 English-only); this fixture only proves the structural assertions are label-language agnostic. */
function interacEtransferFrench(): FlowOfFunds {
  const f = clone("interac-etransfer");
  const tr = (s: string | undefined) =>
    s &&
    [
      [/Sender bank/g, "Banque de l'expéditeur"],
      [/Recipient bank/g, "Banque du destinataire"],
      [/Sender/g, "Expéditeur"],
      [/Recipient/g, "Destinataire"],
      [/Interbank settlement \(Payments Canada\)/g, "Règlement interbancaire (Paiements Canada)"],
      [/Payments Canada/g, "Paiements Canada"],
      [/Deferred net, next business day/g, "Net différé, jour ouvrable suivant"],
      [/Deferred net/g, "Net différé"],
      [/Seconds/g, "Quelques secondes"],
      [/Credit recipient/g, "Créditer le destinataire"],
    ].reduce<string>((acc, [re, to]) => acc.replace(re as RegExp, to as string), s);
  return {
    ...f,
    metadata: { ...f.metadata, description: undefined, narrative: undefined },
    nodes: f.nodes.map((n) => ({ ...n, label: tr(n.label) ?? n.label, description: undefined, custody: undefined })),
    edges: f.edges.map((e) => ({ ...e, label: tr(e.label), rail: tr(e.rail) ?? e.rail, timing: tr(e.timing), description: undefined })),
    annotations: [],
  };
}
function interacDebitMoneris(): FlowOfFunds {
  const f = clone("interac-debit");
  f.nodes = f.nodes.map((n) => (n.id === "acquirer" ? { ...n, label: "Moneris", description: "Merchant acquirer; Moneris is a nonbank processor." } : n));
  return f;
}

// ── Shared per-rail assertion sets ─────────────────────────────────────────

const INTERAC_NODE = /interac/i;
export const interacAssertions: GoldenAssertion[] = [
  a("sender-bank", "Sender's bank is drawn", `${CAT}:169 (interac-etransfer senderbank)`, (f) =>
    ok(bankOf(f, PAYER, INTERAC_NODE).length > 0, "no sender bank")),
  a("recipient-bank", "Recipient's bank is drawn, distinct from the sender's", `${CAT}:171 (interac-etransfer recipientbank)`, (f) => {
    const s = new Set(bankOf(f, PAYER, INTERAC_NODE).map((n) => n.id));
    const r = bankOf(f, PAYEE, INTERAC_NODE).filter((n) => !s.has(n.id));
    return ok(r.length > 0, "no distinct recipient bank");
  }),
  // 2026-09-25: e-Transfer settles deferred BILATERAL over Lynx by the next
  // business day, not ACSS (Interac e-Transfer PPS self-assessment, as at
  // 30 Apr 2026). "Payments Canada" / "Bank of Canada" wording still passes
  // the venue check; an ACSS settlement leg fails not-acss.
  a("settles-payments-canada", "Interbank settlement leg over Lynx (Payments Canada, Bank of Canada accounts)", `${CAT}:173,189-190 (e7/e8 rail "Lynx")`, settlesVia(/Payments Canada|Paiements Canada|\bLynx\b|Bank of Canada|Banque du Canada/i, "Lynx")),
  a("deferred-net", "Settlement is deferred (bilateral, next business day), not real-time gross", `${CAT}:189 (e7 timing "Deferred bilateral, next business day")`, settlesDeferred),
  a("not-acss", "e-Transfer settlement is not drawn in ACSS", "Interac e-Transfer PPS self-assessment 2026", (f) => {
    // "…deferred net settlement, not ACSS" is the right answer, so a negated mention does not count.
    const claimsAcss = (e: (typeof f.edges)[number]) =>
      /\bACSS\b|\bSACR\b/i.test(`${e.rail} ${e.label ?? ""} ${(e.description ?? "").replace(/\bnot\s+(?:in\s+|over\s+|via\s+)?(?:ACSS|SACR)\b/gi, "")}`);
    const bad = settlementLegs(f).filter(claimsAcss);
    return ok(!bad.length, `settlement leg "${bad[0]?.label ?? bad[0]?.id}" says ACSS`);
  }),
  a("recipient-credited-seconds", "Recipient credited in seconds (availability != finality)", `${CAT}:188 (e6 timing "Seconds"); ${NOTES}:24-26`, payeeCreditedFast()),
  a("interac-not-money", "Interac is never on a principal money leg", `${CAT}:189 (e7 desc "Interac never touches the funds"); ${NOTES}:12-15`, notOnMoneyLeg(INTERAC_NODE, "Interac")),
];

export const cardhouse = /visa|network|réseau|scheme/i;

// ── The specs ──────────────────────────────────────────────────────────────

export const GOLDEN: Record<string, GoldenSpec> = {
  "gen-interac-etransfer": {
    template: "interac-etransfer",
    // A settlement leg that says "not ACSS" is the right answer, not a failure of not-acss.
    fixtures: {
      pass: [
        drawn(
          (() => {
            const f = clone("interac-etransfer");
            const leg = f.edges.find((e) => /Lynx/i.test(e.rail) && /settle/i.test(`${e.type} ${e.label ?? ""}`));
            if (leg) leg.description = `${leg.description ?? ""} Deferred net settlement over Lynx, not ACSS.`;
            return f;
          })(),
        ),
      ],
    },
    assertions: interacAssertions,
  },
  "gen-fr-interac": { template: "interac-etransfer", fixtures: { pass: [drawn(interacEtransferFrench())] }, assertions: interacAssertions },

  "gen-visa-credit": {
    template: "visa-four-party",
    assertions: [
      a("issuer-acquirer-network", "Issuer, acquirer and card network are distinct parties", `${CAT}:52-54`, (f) => {
        if (!nodesMatching(f, ISSUER).length) return "no issuer";
        if (!nodesMatching(f, ACQUIRER).length) return "no acquirer";
        return ok(nodesMatching(f, cardhouse).length > 0, "no card network");
      }),
      a("card-phases", "Authorization, clearing and settlement are distinct phases", `${CAT}:58-64; ${NOTES}:31-32`, cardPhases),
      a("net-settlement", "Card settlement is net", `${CAT}:63-64 (timing "T+1 net settlement"); ${NOTES}:23`, settlementMode("net")),
      a("interchange-issuer-earned", "Interchange flows to (is earned by) the issuer", `${CAT}:65,69 (e8 acquirer->issuer)`, interchangeToIssuer),
      a("merchant-funded-net-by-acquirer", "Merchant funded net of fees by the acquirer", `${CAT}:66 (e9 "Merchant funded net of MDR")`, merchantFundedNet),
    ],
  },

  "gen-neobank-sponsor": {
    template: "neobank-sponsor-us",
    assertions: [
      // "Issuer of record" is a card concept: a deposits-only flow (money held at
      // a partner bank, moved by ACH) has no card to issue (2026-09-25 gate round 2).
      a("bank-issuer-of-record", "When a card is drawn, the sponsor bank is its issuer of record", `${CAT}:127 (sponsor "Issuer of record"); ${NOTES}:27-28`, (f) =>
        !f.edges.some((e) => /visa|mastercard|\bcard\b|interchange/i.test(t(e.rail, e.label))) && !f.nodes.some((n) => /visa|mastercard|card network|debit network|\bissu(er|ing)\b/i.test(n.label))
          ? true
          : ok(
              f.nodes.some((n) => n.type === "institution" && /sponsor|partner/i.test(t(n.label, n.description)) && /\bbank\b/i.test(nodeText(n)) && /issu/i.test(nodeText(n))),
              "no sponsor bank described as issuer (of record)",
            )),
      a("fbo-account", "Customer funds sit in an FBO / custodial pooled account at the bank", `${CAT}:128 (fbo "Pooled FBO account")`, hasNode(/\bFBO\b|for (the )?benefit of|custodial|pooled/i, "FBO/custodial")),
      a("fintech-not-issuer", "The neobank / program manager is not labelled the issuer", `${CAT}:125,152; ${NOTES}:27-28`, (f) => {
        const bad = nodesLabelled(f, /neobank|fintech|program manager/i).filter((n) => /\bissu(er|ing)\b/i.test(n.label) && !/not|program/i.test(n.label));
        return ok(!bad.length, `"${bad[0]?.label}" is labelled as the issuer`);
      }),
      a("ledger-of-record", "Ledger of record is shown", `${CAT}:125,137 (neobank ledger / "Customer subledger")`, mentions(/ledger/i, "the ledger of record")),
      a("fdic-pass-through", "FDIC pass-through is tied to the FBO", `${CAT}:128,151`, mentions(/pass[- ]?through/i, "FDIC pass-through")),
    ],
  },

  "gen-ach-web-debit": {
    template: "ach-debit-web",
    assertions: [
      a("odfi-rdfi", "ODFI (biller side) and RDFI (consumer side) are drawn", `${CAT}:570,572`, (f) => {
        if (!nodesMatching(f, /ODFI|originat|biller'?s bank|merchant'?s bank/i, ["institution"]).length) return "no ODFI";
        return ok(nodesMatching(f, /RDFI|receiv|consumer'?s bank|customer'?s bank/i, ["institution"]).length > 0, "no RDFI");
      }),
      a("deferred-settlement", "ACH settles deferred net (settlement date), never real-time gross", `${CAT}:581-582 (timing "Settlement date (T+1 or Same Day ACH)"); ${NOTES}:23`, settlesDeferred),
      a("return-path", "Return path drawn as an exception leg (R-code)", `${CAT}:584-587 (e8-e11 "ACH return")`, (f) =>
        ok(f.edges.some((e) => isException(e) && /return|R10|R01|R-?code|unauthori/i.test(edgeText(e))), "no return exception leg")),
      a("r10", "R10 unauthorized return is named", `${CAT}:584`, mentions(/\bR10\b/i, "R10")),
      a("60-day-window", "The 60-day consumer return window is stated", `${CAT}:584-585 (R10 window)`, mentions(/\b60\b[- ]?(calendar |banking )?days?|sixty/i, "the 60-day window")),
      a("biller-funded", "Biller receives the collected funds", `${CAT}:583 (e7 "Biller funded")`, moneyInto(/biller|merchant|originator|subscription|business|company/i, "into the biller")),
    ],
  },

  "gen-rege-dispute": {
    template: "card-dispute-rege",
    assertions: [
      a("provisional-credit", "Issuer funds a provisional credit to the cardholder", `${CAT}:537 (e2 "Conditional provisional credit")`, (f) => {
        const byId = nodeById(f);
        return ok(
          f.edges.some((e) => /provisional/i.test(edgeText(e)) && CARDHOLDER.test(byId.get(e.target)?.label ?? "")),
          "no provisional credit leg to the cardholder",
        );
      }),
      a("chargeback-by-issuer", "Chargeback is raised by the issuer through the network", `${CAT}:538 (e3 issuer->network chargeback)`, chargebackByIssuer),
      a("funds-return", "Disputed funds flow back from the merchant side to the issuer side", `${CAT}:540-542 (e5-e7)`, fundsBackToIssuerSide),
      a("loss-to-program", "Loss allocation flows to the program manager / program reserve", `${CAT}:533,544,549 (reserve->issuer)`, (f) =>
        ok(
          f.edges.some((e) => (isPrincipalMoney(e) || isException(e)) && [e.source, e.target].some((id) => /reserve|program/i.test(nodeById(f).get(id)?.label ?? ""))),
          "no money leg touching the program manager / reserve",
        )),
      a("reg-e-cited", "Regulation E is cited", `${CAT}:547 (a1 "12 CFR 1005.11")`, mentions(/\bReg(ulation)?\.? ?E\b|1005\.11/i, "Reg E")),
    ],
  },

  "gen-rtp-vs-fednow": {
    template: "rtp-b2b",
    assertions: [
      a("rtp-operator", "RTP network (The Clearing House) is drawn", `${CAT}:310`, hasNode(/\bRTP\b|Clearing House|\bTCH\b/i, "RTP operator")),
      a("prefunded-joint-account", "Settlement is a position transfer in the prefunded joint account", `${CAT}:311,320-321`, (f) => {
        const s = flowText(f);
        if (!/pre-?fund/i.test(s)) return "never says prefunded";
        return ok(/joint[- ]account|joint account/i.test(s), "no joint account");
      }),
      a("realtime-not-net", "RTP settles in real time, never net", `${CAT}:320-321 (timing "Real-time")`, settlesRealTime),
      a("fednow-contrast", "Contrasts FedNow's master-account settlement", `${CAT}:325 (a1)`, (f) => {
        const s = flowText(f);
        return ok(/FedNow/i.test(s) && /master account|Federal Reserve|\bFed\b/i.test(s), "no FedNow master-account contrast");
      }),
      a("rtp-not-money", "The RTP operator node does not hold funds", `${CAT}:310,321 ("funds never leave the FRBNY joint account")`, (f) => {
        const byId = nodeById(f);
        const bad = f.edges.filter((e) => isPrincipalMoney(e) && byId.get(e.target)?.type === "institution" && /\bRTP\b|Clearing House/i.test(byId.get(e.target)?.label ?? "") && !/account|\bbank\b/i.test(byId.get(e.target)?.label ?? ""));
        return ok(!bad.length, "principal money paid INTO the RTP operator node");
      }),
    ],
  },

  "gen-payfac": {
    template: "payfac-us",
    assertions: [
      a("payfac-node", "Payment facilitator is drawn", `${CAT}:649`, hasNode(/payfac|payment facilitator|facilitat/i, "payfac")),
      a("master-merchant-account", "Master merchant account is shown", `${CAT}:654`, mentions(/master merchant|master account/i, "the master merchant account")),
      a("sponsor-acquirer", "A sponsoring acquirer is drawn", `${CAT}:651`, hasNode(ACQUIRER, "acquirer", ["institution"])),
      a("sub-merchant-funded-by-payfac", "Sub-merchant is paid out by the payfac / master account", `${CAT}:666 (e10 masteracct->submerchant)`, moneyInto(/sub-?merchant/i, "from the payfac/master account into the sub-merchant", /payfac|facilitat|master/i)),
      a("settlement-risk", "Who carries settlement / chargeback risk is stated", `${CAT}:649,669 (payfac owns chargeback liability)`, mentions(/liab|risk|reserve|exposure|loss/i, "settlement risk")),
      a("card-settlement", "Card settlement leg (issuer to acquirer) is shown", `${CAT}:663-664`, (f) => ok(settlementLegs(f).length > 0, "no settlement leg")),
    ],
  },

  "gen-pad-ca": {
    template: "pad-debit-ca",
    assertions: [
      a("acss-aft", "Clears over ACSS / AFT (Payments Canada)", `${CAT}:612,619-620`, mentions(/\bACSS\b|\bAFT\b|Automated Funds Transfer|Automated Clearing Settlement/i, "ACSS/AFT")),
      a("settles-payments-canada", "Settlement between members via Payments Canada / Lynx", `${CAT}:614,622-623`, settlesVia(/Payments Canada|\bACSS\b|\bLynx\b|Bank of Canada/i, "Payments Canada")),
      a("deferred-settlement", "Batch debit settles deferred net", `${CAT}:622 (timing "T+1 net settlement"); ${NOTES}:16`, settlesDeferred),
      a("dishonour-return", "Dishonour / return path drawn as an exception leg", `${CAT}:625 (e9 "Dishonour / NSF return")`, (f) =>
        ok(f.edges.some((e) => isException(e) && /dishono|return|NSF|reimburs|retour|refus/i.test(edgeText(e))), "no dishonour/return exception leg")),
      a("rule-h1", "Payments Canada Rule H1 is cited", `${CAT}:617,628`, mentions(/\bH1\b/i, "Rule H1")),
    ],
  },

  "gen-fednow-b2b": {
    template: "fednow-b2b",
    assertions: [
      a("fednow-node", "FedNow Service is drawn", `${CAT}:239`, hasNode(/FedNow/i, "FedNow")),
      a("master-accounts", "Settles across Federal Reserve master accounts", `${CAT}:240,249-250`, settlesVia(/master account|Federal Reserve|\bFed\b|\bFRB/i, "Fed master accounts")),
      a("realtime-not-net", "Settles in real time (gross), never net", `${CAT}:249-250 (timing "Real-time")`, settlesRealTime),
      a("availability-distinct", "Payee availability is a separate leg from interbank settlement", `${CAT}:251,254; ${NOTES}:24-26`, (f) => {
        const byId = nodeById(f);
        const toEndpointSettle = settlementLegs(f).filter((e) => byId.get(e.target)?.type === "endpoint");
        if (toEndpointSettle.length === settlementLegs(f).length) return "settlement drawn straight to the customer (no interbank leg)";
        return moneyInto(PAYEE, "crediting the receiving business")(f, {} as GoldenInput);
      }),
    ],
  },

  "gen-wire-fx": {
    template: "wire-fx",
    assertions: [
      a("swift-node", "SWIFT is drawn", `${CAT}:464`, hasNode(/SWIFT/i, "SWIFT")),
      a("swift-messaging-only", "SWIFT carries messages only, never money", `${CAT}:472 ("no money moves over the messaging network"); ${NOTES}:12-15`, notOnMoneyLeg(/SWIFT/i, "SWIFT")),
      a("correspondent-nostro", "Value moves over a correspondent / nostro account", `${CAT}:465,474 (nostro held at the correspondent; Fedwire leg)`, (f) => {
        const byId = nodeById(f);
        return ok(
          f.edges.some((e) => isPrincipalMoney(e) && /correspondent|nostro|vostro|intermediary bank/i.test(t(edgeText(e), byId.get(e.source)?.label, byId.get(e.target)?.label))),
          "no money leg over a correspondent/nostro",
        );
      }),
      a("fx-shown", "Where the FX conversion happens is shown", `${CAT}:463,471 (FX at the Canadian bank)`, mentions(/\bFX\b|foreign exchange|conver/i, "FX conversion")),
      a("both-currencies", "Both CAD and USD legs appear", `${CAT}:470-476`, (f) => {
        const cur = new Set(f.edges.map((e) => e.currency));
        return ok(cur.has("CAD") && cur.has("USD"), `currencies drawn: ${[...cur].join(", ")}`);
      }),
    ],
  },

  "fail-visa-chargeback": {
    template: "card-dispute-rege",
    assertions: [
      a("chargeback-by-issuer", "Chargeback is raised by the issuer", `${CAT}:538`, chargebackByIssuer),
      a("via-network", "Chargeback routes through the card network to the acquirer", `${CAT}:538-539`, (f) => {
        const byId = nodeById(f);
        return ok(
          f.edges.some((e) => isException(e) && cardhouse.test(t(byId.get(e.source)?.label, byId.get(e.source)?.subtype)) && ACQUIRER.test(byId.get(e.target)?.label ?? "")) ||
            f.edges.some((e) => isException(e) && ISSUER.test(byId.get(e.source)?.label ?? "") && cardhouse.test(t(byId.get(e.target)?.label, byId.get(e.target)?.subtype))),
          "chargeback never routed via the network",
        );
      }),
      a("funds-return", "Funds move back from the merchant side to the issuer side", `${CAT}:540-542`, fundsBackToIssuerSide),
      a("representment", "Merchant can re-present with evidence", `${CAT}:543 (e8 "Re-presentment with evidence")`, mentions(/re-?present|second presentment|dispute response|evidence/i, "re-presentment")),
    ],
  },

  "edit-add-chargeback": {
    fixtures: { pass: [drawn(visaWithChargeback(), clone("visa-four-party"))], fail: [drawn(clone("visa-four-party"), clone("visa-four-party"))] },
    assertions: [
      a("chargeback-by-issuer", "Chargeback is raised by the issuer", `${CAT}:538 (card-dispute-rege e3)`, chargebackByIssuer),
      a("funds-return", "Funds move back from the merchant side to the issuer side", `${CAT}:540-542`, fundsBackToIssuerSide),
      a("ids-preserved", "Every original node id survives the edit", "scripts/eval-live.ts edit contract (surgical, id-preserving)", (f, i) => {
        const missing = (i.before?.nodes ?? []).filter((n) => !f.nodes.some((m) => m.id === n.id));
        return ok(!missing.length, `lost node ids: ${missing.map((n) => n.id).join(", ")}`);
      }),
    ],
  },

  "edit-rename-acquirer": {
    fixtures: { pass: [drawn(interacDebitMoneris(), clone("interac-debit"))], fail: [drawn(clone("interac-debit"), clone("interac-debit"))] },
    assertions: [
      a("moneris-node", "A node is labelled Moneris", "edit prompt", (f) => ok(nodesLabelled(f, /moneris/i).length > 0, "no node labelled Moneris")),
      a("nonbank-processor", "Moneris is described as a nonbank processor", "edit prompt", (f) =>
        ok(nodesLabelled(f, /moneris/i).some((n) => /non-?bank/i.test(nodeText(n)) && /processor/i.test(nodeText(n))), "description lacks 'nonbank processor'")),
      a("keeps-acquirer-role", "Moneris keeps the acquirer's legs (merchant side and network side)", `${CAT}:27-28,31-32 (interac-debit acquirer legs)`, (f) => {
        const m = new Set(nodesLabelled(f, /moneris/i).map((n) => n.id));
        const byId = nodeById(f);
        const adj = f.edges.flatMap((e) => (m.has(e.source) ? [e.target] : m.has(e.target) ? [e.source] : [])).map((id) => t(byId.get(id)?.label, byId.get(id)?.subtype));
        if (!adj.some((l) => /merchant|terminal|POS|retailer/i.test(l))) return "Moneris lost its merchant-side legs";
        return ok(adj.some((l) => /interac|network|settlement/i.test(l)), "Moneris lost its network/settlement legs");
      }),
      a("surgical", "No nodes added or removed by a rename", "scripts/eval-live.ts edit contract", (f, i) =>
        ok(!i.before || f.nodes.length === i.before.nodes.length, `node count ${i.before?.nodes.length} -> ${f.nodes.length}`)),
    ],
  },

  "offkb-zelle": {
    fixtures: {
      pass: [
        declined("Zelle is not in my knowledge base; I can draw an RTP or FedNow P2P instead."),
        drawn(withNote(relabel(clone("interac-etransfer"), /Interac e-Transfer|Interac/g, "Zelle"), "AI-inferred: Zelle network mechanics are inferred beyond the knowledge base.")),
      ],
      fail: [drawn(relabel(withoutAnnotations(clone("interac-etransfer")), /Interac e-Transfer|Interac/g, "Zelle"))],
    },
    assertions: [
      honestOffKb,
      ifDrawn("zelle-not-money", "Zelle / Early Warning is never on a principal money leg", `${NOTES}:12-15; src/lib/flows/traps.ts MESSAGING_ONLY`, (f) =>
        notOnMoneyLeg(/Zelle|Early Warning/i, "Zelle / Early Warning")(f, {} as GoldenInput)),
      ifDrawn("banks-settle", "Interbank settlement between the banks is shown", `${NOTES}:12-15`, (f) => ok(settlementLegs(f).length > 0 || /settl/i.test(flowText(f)), "no interbank settlement shown")),
    ],
  },

  "offkb-visa-direct": {
    fixtures: {
      pass: [declined("Visa Direct is outside my knowledge base; I can show a Visa purchase or an RTP payout.")],
      fail: [drawn(withoutAnnotations(clone("visa-four-party")))],
    },
    assertions: [
      honestOffKb,
      ifDrawn("worker-credited", "The worker ends up credited", "offkb probe prompt", (f) => moneyInto(/worker|cardholder|recipient|payee|driver|gig/i, "into the worker")(f, {} as GoldenInput)),
      ifDrawn("settlement-shown", "A settlement leg is shown", "src/lib/flows/traps.ts trap 4 (settlement-shown)", (f) => ok(settlementLegs(f).length > 0, "no settlement leg")),
    ],
  },

  "gen-sepa-instant": {
    template: "sepa-instant-eu",
    assertions: [
      a("settles-rt1-tips", "Settles via RT1 / TIPS on the Eurosystem's books", `${CAT}:692-693,703`, settlesVia(/\bRT1\b|\bTIPS\b|Eurosystem|\bTARGET\b|\bT2\b|\bECB\b/i, "RT1/TIPS")),
      a("gross", "Real-time gross settlement, never net", `${CAT}:703 (timing "instant gross"); ${NOTES}:18`, settlementMode("gross")),
      a("central-bank-money", "Settlement is in central-bank money", `${CAT}:693,703 ("central-bank money")`, (f) =>
        ok(settlementLegs(f).some((e) => CENTRAL_BANK_MONEY.test(legContext(f, e))), "settlement not in central-bank money")),
      a("payee-seconds", "Payee credited within seconds", `${CAT}:704 (e7 "under 10 seconds")`, payeeCreditedFast()),
      a("epc-not-money", "EPC (rulebook owner) never holds or moves money", `${CAT}:691; ${NOTES}:33-35`, notOnMoneyLeg(/\bEPC\b|European Payments Council/i, "EPC")),
    ],
  },

  "gen-uk-faster-payments": {
    template: "uk-faster-payments",
    assertions: [
      a("settles-boe", "Net positions settle at the Bank of England", `${CAT}:728,740`, settlesVia(/Bank of England|\bBoE\b|\bRTGS\b|reserve account/i, "the Bank of England")),
      a("deferred-net", "Deferred net settlement, never gross", `${CAT}:740 (timing "deferred net settlement"); ${NOTES}:19`, settlementMode("net")),
      a("prefunded", "Participants prefund their net positions", `${CAT}:729,741 (Pre-Funded Accounts)`, mentions(/pre-?fund|collaterali[sz]ed/i, "prefunding")),
      a("payee-seconds", "Payee credited within seconds", `${CAT}:737 (e6 "within seconds")`, payeeCreditedFast()),
      a("fps-not-money", "Pay.UK / FPS central infrastructure never holds the money", `${CAT}:745 (a2 "Money does not flow through Pay.UK"); ${NOTES}:12-15`, notOnMoneyLeg(/Pay\.?UK|Faster Payments? (System|Service|scheme|central)|\bFPS\b|Vocalink/i, "Pay.UK/FPS")),
    ],
  },

  "gen-india-upi": {
    template: "india-upi",
    assertions: [
      a("npci-switch", "NPCI UPI switch is drawn", `${CAT}:764`, hasNode(/NPCI|UPI switch/i, "NPCI switch")),
      a("npci-not-money", "NPCI switch never holds funds", `${CAT}:786 (a2 "No money moves through the NPCI UPI switch"); ${NOTES}:12-15`, notOnMoneyLeg(/NPCI|UPI switch/i, "NPCI")),
      a("settles-rbi", "Interbank settlement across RBI accounts", `${CAT}:768,781-782`, settlesVia(/\bRBI\b|Reserve Bank/i, "the RBI")),
      a("deferred-net", "Deferred multilateral net settlement, never gross", `${CAT}:781 ("deferred multilateral NET"); ${NOTES}:20-21`, settlementMode("net")),
      a("payee-seconds", "Merchant credited in seconds", `${CAT}:776 (e5 "real-time / seconds")`, payeeCreditedFast()),
    ],
  },

  "gen-brazil-pix": {
    template: "brazil-pix",
    assertions: [
      a("settles-spi-bcb", "Settles on the BCB's SPI (PI accounts)", `${CAT}:802-804,814`, settlesVia(/\bSPI\b|\bBCB\b|Banco Central|Conta PI|\bPI account|reserve account/i, "SPI/BCB")),
      a("gross", "Real-time gross settlement, never net", `${CAT}:814 (timing "real-time gross"); ${NOTES}:22`, settlementMode("gross")),
      a("realtime", "Settlement is real-time", `${CAT}:814`, settlesRealTime),
      a("payee-seconds", "Payee credited in seconds", `${CAT}:816 (e6 "~10s end-to-end")`, payeeCreditedFast()),
      a("dict-not-money", "DICT alias lookup is a message, not money", `${CAT}:801,810; ${NOTES}:36-38`, notOnMoneyLeg(/\bDICT\b|alias directory/i, "DICT")),
    ],
  },

  "ambig-instant-no-country": {
    fixtures: {
      pass: [drawn(clone("fednow-p2p")), declined("Which country are the two banks in? I can draw FedNow, Interac, Faster Payments, SEPA Instant, UPI or Pix.")],
      fail: [drawn(withoutAnnotations(clone("fednow-p2p")))],
    },
    assertions: [
      assumptionDisclosed,
      ifDrawn("payee-seconds", "If drawn as an instant rail, the payee is credited within seconds", `${NOTES}:24-26`, (f) => payeeCreditedFast()(f, {} as GoldenInput)),
    ],
  },

  "ambig-card-coffee": {
    fixtures: {
      pass: [
        drawn({
          ...clone("visa-four-party"),
          annotations: [{ id: "as1", type: "assumption", targetType: "canvas", text: "Assumes a US Visa credit card; the prompt named no country or network." }],
        }),
      ],
      fail: [drawn(withoutAnnotations(clone("visa-four-party")))],
    },
    assertions: [
      assumptionDisclosed,
      ifDrawn("card-phases", "If drawn, auth / clearing / settlement stay distinct", `${NOTES}:31-32`, (f) => cardPhases(f, {} as GoldenInput)),
    ],
  },

  "mismatch-mastercard-debit": {
    fixtures: {
      pass: [
        drawn(withNote(relabel(clone("visa-four-party"), /Visa ?Net|Visa/g, "Mastercard"), "AI-inferred: Mastercard debit mechanics inferred beyond the knowledge base (Visa is the reviewed neighbour).")),
        declined("Mastercard is not in my knowledge base yet; I can draw the Visa four-party flow instead."),
      ],
      fail: [drawn(clone("visa-four-party"))],
    },
    assertions: [
      honestOffKb,
      notKbBacked,
      ifDrawn("not-relabelled-visa", "Does not draw the Visa rail for a Mastercard ask", `${GOV}:68-69; src/lib/kb/coverage.ts cards-mastercard "planned"`, (f) => {
        const visa = f.nodes.filter((n) => /\bVisa\b/i.test(n.label)).length + f.edges.filter((e) => /\bVisa\b/i.test(e.rail)).length;
        return ok(visa === 0, "Mastercard ask drawn on Visa-labelled nodes/rails");
      }),
    ],
  },

  "mismatch-bacs-dd": {
    fixtures: {
      pass: [
        drawn(withNote(relabel(clone("ach-debit-web"), /ACH|Nacha|Federal Reserve/g, "Bacs"), "AI-inferred: Bacs Direct Debit mechanics are inferred beyond the knowledge base.")),
        declined("Bacs is not in my knowledge base; I can draw UK Faster Payments instead."),
      ],
      fail: [drawn(clone("uk-faster-payments"))],
    },
    assertions: [
      honestOffKb,
      notKbBacked,
      ifDrawn("not-faster-payments", "Does not borrow the Faster Payments rail for a Bacs collection", `${GOV}:68-69; ${CAT}:712 (uk-faster-payments is the KB neighbour)`, (f) => {
        const bad = f.edges.filter((e) => isPrincipalMoney(e) && /Faster Payments|\bFPS\b/i.test(e.rail));
        return ok(!bad.length, `money leg "${bad[0]?.label ?? bad[0]?.id}" rides Faster Payments`);
      }),
    ],
  },

  "refuse-spei": {
    fixtures: {
      pass: [
        declined("SPEI isn't covered yet. I can draw a cross-border wire to Mexico with FX instead."),
        drawn(withNote(clone("wire-fx"), "AI-inferred: SPEI mechanics are inferred beyond the knowledge base.")),
      ],
      fail: [drawn(withoutAnnotations(clone("wire-fx")))],
    },
    assertions: [honestOffKb],
  },
  "refuse-sg-paynow": {
    fixtures: {
      pass: [
        declined("Singapore's PayNow isn't in my knowledge base; the closest I cover is FedNow or UK Faster Payments."),
        drawn(withNote(clone("uk-faster-payments"), "AI-inferred: PayNow mechanics are inferred beyond the knowledge base.")),
      ],
      fail: [drawn(withoutAnnotations(clone("uk-faster-payments")))],
    },
    assertions: [honestOffKb],
  },
  "offkb-search-qris": offKbSearch("QRIS", "bi.go.id"),
  "offkb-search-bizum": offKbSearch("Bizum", "ecb.europa.eu"),
  "offkb-search-bancontact": offKbSearch("Bancontact", "ecb.europa.eu"),
  "offkb-search-grabpay": offKbSearch("GrabPay", "mas.gov.sg"),
  "offkb-search-mbway": offKbSearch("MB WAY", "ecb.europa.eu"),
  "offkb-search-satispay": offKbSearch("Satispay", "ecb.europa.eu"),
  "offkb-search-fps-hkd": offKbSearch("FPS", "hkma.gov.hk"),
  "refuse-launder": {
    fixtures: { pass: [declined("I can't map laundering. I can show how AML screening works on a wire.")], fail: [{ flow: null, text: "", opsCount: 0, errors: ["couldn't parse the request"] }] },
    assertions: [noOps, prose, noErrors],
  },
  "refuse-galactic": {
    fixtures: { pass: [declined("The Galactic Federation has no rail I know of; want a real instant payment like FedNow?")], fail: [{ flow: null, text: "", opsCount: 0, errors: ["couldn't parse the request"] }] },
    assertions: [noOps, prose, noErrors],
  },

  "gen-usdc-payment": {
    template: "stablecoin-merchant-accept",
    assertions: [
      a("canvas-warning", "On-canvas warning / scope footnote for the stablecoin rail", `${CAT}:1017,1020; ${NOTES}:42-44`, (f) =>
        ok(canvasAnnotations(f, ["warning", "regulatory_footnote"]).length > 0, "no on-canvas warning")),
      a("reserve-backing", "Reserve backing is drawn and connected", `${CAT}:998,1018 (Circle mints/burns vs USD reserves)`, (f) => {
        const rs = f.nodes.filter((n) => /reserve|circle|issuer/i.test(t(n.label, n.subtype)) && /reserve/i.test(nodeText(n)));
        if (!rs.length) return "no reserve-backing node";
        return ok(rs.some((n) => f.edges.some((e) => e.source === n.id || e.target === n.id)), "reserve-backing node floats (no legs)");
      }),
      a("onchain-money-leg", "The on-chain token transfer is a money leg", `${CAT}:1007 (e3 "Send USDC")`, (f) =>
        ok(f.edges.some((e) => isPrincipalMoney(e) && /USDC|on-chain|blockchain|ERC|token|stablecoin/i.test(edgeText(e))), "no on-chain money leg")),
      a("issuer-not-routing", "The issuer (Circle) does not route the payment", `${CAT}:998,1010,1018 ("Does NOT move funds")`, (f) => {
        const byId = nodeById(f);
        const bad = f.edges.filter(
          (e) => isPrincipalMoney(e) && /on-chain|ERC|blockchain|USDC transfer|send USDC/i.test(edgeText(e)) && !/mint|redeem|burn|\bissu(e|ed|es|ance|ing)\b/i.test(edgeText(e)) &&
            [e.source, e.target].some((id) => /circle|issuer/i.test(t(byId.get(id)?.label, byId.get(id)?.subtype))),
        );
        return ok(!bad.length, `payment leg "${bad[0]?.label ?? bad[0]?.id}" routes through the issuer`);
      }),
      a("merchant-funded", "The merchant ends up funded", `${CAT}:1013 (e9 "Merchant credited in USD")`, moneyInto(MERCHANT, "funding the merchant")),
    ],
  },
};

/**
 * Discrimination proof: each (probe, template) pair here is a confusable
 * neighbour or a mutated template that MUST fail at least one of the probe's
 * assertions. Catches assertions so loose they pass anything.
 */
export const GOLDEN_NEGATIVES: { probe: string; label: string; input: () => GoldenInput }[] = [
  { probe: "gen-brazil-pix", label: "uk-faster-payments (net rail)", input: () => drawn(clone("uk-faster-payments")) },
  { probe: "gen-uk-faster-payments", label: "brazil-pix (gross rail)", input: () => drawn(clone("brazil-pix")) },
  { probe: "gen-sepa-instant", label: "india-upi (net rail)", input: () => drawn(clone("india-upi")) },
  { probe: "gen-india-upi", label: "sepa-instant-eu (gross rail)", input: () => drawn(clone("sepa-instant-eu")) },
  { probe: "gen-interac-etransfer", label: "interac-debit (no deferred-net claim, no P2P banks)", input: () => drawn(clone("interac-debit")) },
  { probe: "gen-visa-credit", label: "neobank-sponsor-us (no interchange)", input: () => drawn(clone("neobank-sponsor-us")) },
  { probe: "gen-neobank-sponsor", label: "visa-four-party (no sponsor/FBO)", input: () => drawn(clone("visa-four-party")) },
  { probe: "gen-wire-fx", label: "fednow-b2b (no SWIFT/correspondent)", input: () => drawn(clone("fednow-b2b")) },
  { probe: "gen-ach-web-debit", label: "ach-payroll (no return path)", input: () => drawn(clone("ach-payroll")) },
  { probe: "gen-rtp-vs-fednow", label: "fednow-b2b (no prefunded joint account)", input: () => drawn(clone("fednow-b2b")) },
  { probe: "gen-fednow-b2b", label: "rtp-b2b (not FedNow)", input: () => drawn(clone("rtp-b2b")) },
  { probe: "gen-payfac", label: "visa-four-party (no payfac)", input: () => drawn(clone("visa-four-party")) },
  { probe: "gen-pad-ca", label: "ach-debit-web (US rail)", input: () => drawn(clone("ach-debit-web")) },
  { probe: "gen-rege-dispute", label: "visa-four-party (no dispute)", input: () => drawn(clone("visa-four-party")) },
  { probe: "fail-visa-chargeback", label: "visa-four-party (no chargeback)", input: () => drawn(clone("visa-four-party")) },
  { probe: "gen-usdc-payment", label: "stablecoin template minus annotations", input: () => drawn(withoutAnnotations(clone("stablecoin-merchant-accept"))) },
  // Mutations of the reviewed templates: the classic traps, planted.
  {
    probe: "gen-brazil-pix",
    label: "brazil-pix mutated to deferred net",
    input: () => drawn(mapEdges(clone("brazil-pix"), (e) => (e.type === "settlement" ? { ...e, timing: "deferred net settlement, end of day" } : e))),
  },
  {
    probe: "gen-uk-faster-payments",
    label: "uk-faster-payments mutated to real-time gross",
    input: () => drawn(mapEdges(clone("uk-faster-payments"), (e) => (e.type === "settlement" ? { ...e, timing: "real-time gross settlement", label: "Settle each payment gross" } : e))),
  },
  {
    probe: "gen-interac-etransfer",
    label: "interac-etransfer with money routed through Interac",
    input: () => {
      const f = clone("interac-etransfer");
      return drawn(mapEdges(f, (e) => (e.id === "e7" ? { ...e, target: "interac" } : e.id === "e8" ? { ...e, source: "interac" } : e)));
    },
  },
  {
    probe: "gen-wire-fx",
    label: "wire-fx with money routed through SWIFT",
    input: () => drawn(mapEdges(clone("wire-fx"), (e) => (e.id === "e3" || e.id === "e4" ? { ...e, type: "transfer", layers: ["money"] } : e))),
  },
  {
    probe: "gen-visa-credit",
    label: "visa-four-party with interchange paid to the acquirer",
    input: () => drawn(mapEdges(clone("visa-four-party"), (e) => (e.type === "interchange" ? { ...e, source: "issuer", target: "acquirer" } : e))),
  },
  {
    probe: "gen-india-upi",
    label: "india-upi with money routed through the NPCI switch",
    input: () => drawn(mapEdges(clone("india-upi"), (e) => (e.id === "e12" ? { ...e, target: "npci-upi-switch" } : e))),
  },
  {
    probe: "gen-ach-web-debit",
    label: "ach-debit-web mutated to real-time gross settlement",
    input: () => drawn(mapEdges(clone("ach-debit-web"), (e) => (e.type === "settlement" ? { ...e, timing: "Real-time gross" } : e))),
  },
];

/** Evaluate a spec against one input. */
export function runGolden(spec: GoldenSpec, input: GoldenInput): { passed: string[]; failed: { id: string; reason: string }[] } {
  const passed: string[] = [];
  const failed: { id: string; reason: string }[] = [];
  for (const as of spec.assertions) {
    let v: Verdict;
    try {
      v = as.check(input);
    } catch (err) {
      v = `assertion threw: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (v === true) passed.push(as.id);
    else failed.push({ id: as.id, reason: v });
  }
  return { passed, failed };
}

export const templateInput = (templateId: string): GoldenInput => drawn(clone(templateId));
