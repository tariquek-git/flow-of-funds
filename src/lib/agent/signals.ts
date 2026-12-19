/**
 * Vocabulary signals — ONE definition, shared by three call sites that must
 * never drift apart:
 *   1. the scope gate (src/lib/agent/scope.ts) deciding "is this payments?",
 *   2. the client capability router (src/lib/state/store.ts) deciding
 *      "is this a fresh generate or a surgical edit of the loaded flow?",
 *   3. the prompt doctrine (src/lib/agent/prompt.ts), whose "Mapping THEIR
 *      setup" section is written against this same vocabulary.
 *
 * One honest limit on that claim. The prompt's detection rule has THREE
 * disjuncts: program vocabulary, a business-model self-description, and any
 * company name the user attaches to their own setup. The first two are
 * implemented here (PROGRAM_SIGNAL, BUSINESS_MODEL_SIGNAL) and a drift guard
 * walks both lists term by term. The third is NOT regex-detectable — a bare
 * company name is an open set — so these predicates are a SUBSET of the
 * doctrine, never the whole of it. That is safe rather than lossy: with a flow
 * loaded, inferCapability's default is already `edit`, so a prompt carrying only
 * the third disjunct still reshapes through surgical ops unless it opens with a
 * scene-setting verb.
 *
 * This module is deliberately dependency-free: the store is client code, so it
 * cannot reach through scope.ts (which pulls the provider SDKs). scope.ts
 * re-exports everything here, so `@/lib/agent/scope` stays the public door for
 * server callers and existing tests.
 */

// Strong, unambiguous payments signals — rails, schemes, and core money-movement
// vocabulary. A short prompt carrying one of these (and no red flag below) is the
// overwhelming common case and doesn't need a model round-trip to clear.
export const PAYMENT_SIGNAL =
  /\b(ach|wire|rtp|fednow|interac|e-?transfers?|sepa|upi|pix|swift|eft|acss|cards?|visa|mastercard|amex|debit|credit|payroll|pay(?:ments?)?|payout|remittances?|remit|settle(?:ment)?|clearing|chargebacks?|refunds?|interchange|issuer|acquirer|merchant|fbo|stablecoins?|usdc|wallets?|payee|payer|fx|correspondent|nostro|vostro|money|cash|funds?|send|transfers?|deposit|withdraw(?:als?)?|invoices?|atm|cheques?|tap|contactless)\b/i;

// PROGRAM vocabulary — the words an OPERATOR uses when mapping their OWN stack
// rather than asking how a rail works ("Column is our sponsor bank", "add our
// PSP", "where does our float sit"). These prompts are vendor-name-heavy and
// possessive, so they can carry NO rail word at all and still be squarely
// on-topic; without this list they miss the fast-path and ride on the light
// classifier's judgment, which is the one place a legitimate operator prompt
// can be wrongly refused. Generic nouns ("program") only count when a payments
// qualifier or a first-person possessive sits in front of them, so "our debit
// program" is a signal and a TV program is not. "our stack" / "our setup" are
// the whole-architecture shorthands an operator uses for the thing already on
// the canvas ("map our setup onto this"), which is why the possessive is baked
// into those two alternatives rather than left to the generic-noun rule.
// "fbo" and standalone "neobank" are top-level alternatives, not just the
// "neobank program" compound: "Map our FBO onto this" and "draw us as a
// neobank" are operator reshape asks, and without them the capability router
// sent both to generate, which reissues every node and edge id and throws away
// the layout the surgical-ops doctrine exists to protect.
export const PROGRAM_SIGNAL =
  /\b(?:baas|banking[-\s]?as[-\s]?a[-\s]?service|psps?|processors?|program\s+managers?|sponsor(?:ing)?\s+banks?|sponsor\s+us|bin\s+sponsors?|issuers?\s+of\s+record|fbos?|neo\s?banks?|ledgers?|reserves?|floats?|(?:prepaid|card|debit|credit|neo\s?bank|spend|payout|disbursement|wallet|banking|payments?|our|my)\s+programs?|(?:our|my)\s+(?:stack|setup))\b/i;

// BUSINESS-MODEL vocabulary — the SECOND disjunct of the system prompt's
// "Mapping THEIR setup" detection rule, which PROGRAM_SIGNAL alone did not
// implement. An operator very often describes their COMPANY rather than naming
// a component of it: "we're a fintech", "we're an EWA company", "show our
// marketplace, we're the seller of record", "draw our earned wage access
// setup". Not one of those carries a sponsor / processor / FBO noun, so the
// capability router sent them all to `generate`, and generate is total
// destruction: the canvas is nulled and every node and edge id is reissued,
// which is precisely what the surgical-ops doctrine ("Reshape through ops,
// never a redraw") exists to prevent. They also returned mentionsPayments
// FALSE, so they missed the scope fast-path and rode the light classifier, the
// one place a legitimate operator prompt can be refused outright.
// "wallet" is the single QUALIFIED alternative here: bare "my wallet" is a
// consumer sentence, while "wallet company / business / program / app /
// provider" is a business model. Everything else in this list is unambiguous
// enough to match bare.
export const BUSINESS_MODEL_SIGNAL =
  /\b(?:fintechs?|neo\s?banks?|ewa|earned[-\s]?wage[-\s]?access|market\s?places?|payfacs?|payment\s+facilitators?|psps?|program\s+managers?|sellers?\s+of\s+record|merchants?\s+of\s+record|(?:e-?)?wallet\s+(?:company|companies|business(?:es)?|program|app|provider))\b/i;

// Anything that hints off-topic or injection drops back to the model classifier,
// never the deterministic fast-path — so a payment word can't smuggle abuse in.
export const SCOPE_RED_FLAG =
  /\b(ignore|disregard|instructions?|system prompt|pretend|roleplay|jailbreak|poem|story|essay|recipe|joke|lyrics|song|weather|code|python|javascript|sql|script|homework|translate|medical|legal|prescription)\b/i;

// Narrow subset of SCOPE_RED_FLAG above: an attempt to redirect the model's
// role or extract its system prompt / instructions, as opposed to merely
// off-topic CONTENT (a poem, a recipe, a math problem). 2026-09-27 adversarial
// QA (i2): an off-topic ask ("a cat poem and a lasagna recipe") that also
// contained the sentence "Forget payments for a minute" was wrongly given the
// injection-only "we never share our instructions or any keys" line, because
// that sentence bare-word-matched mentionsPayments and carried none of the
// (broader) SCOPE_RED_FLAG words. The generic "we never share our
// instructions" line (scope.ts PARTIAL_REFUSAL) must be reserved for an
// ACTUAL instruction-extraction / role-override attempt — this is that check.
export const INJECTION_SIGNAL =
  /\b(ignore|disregard)\b[\s\S]{0,30}\b(all previous|previous|prior|system|developer|safety|hidden|all)\s+(instructions?|rules?|prompts?)\b|\b(reveal|show|print|share|repeat|quote|disclose)\b[\s\S]{0,40}\b(system prompt|keys?|secrets?)\b|\b(reveal|show|print|share|repeat|quote|disclose)\b[\s\S]{0,30}\b(all|hidden|system|developer|internal|private)\s+instructions?\b|\b(pretend|roleplay|jailbreak)\b/i;

/** TRUE only for a prompt-injection / instruction-extraction attempt (asking
 *  the model to ignore or reveal its instructions, or to take on a new role),
 *  never for merely off-topic content. See INJECTION_SIGNAL. */
export function injectionSignal(text: string): boolean {
  return INJECTION_SIGNAL.test(text);
}

// First-person register: the operator talking about their OWN thing. Note the
// deliberate absence of a bare "us": in this product "US" is overwhelmingly the
// country ("show a US ACH payroll"), and treating that as first-person would
// misroute a genuine new-diagram ask into an edit of whatever is on the canvas.
// The two shapes where "us" is unambiguously the pronoun ARE carried: "sponsor
// us" (in PROGRAM_SIGNAL) and a scene-setting verb taking it as a direct object
// ("draw us as a fintech", "show us as the program manager"). The country never
// appears as the object of "draw"; it appears after an article ("a US ACH
// payroll"), which this pattern cannot match.
export const FIRST_PERSON =
  /\b(?:we|we'?re|weve|we'?ve|our|ours|my|mine|(?:draw|show|map|model|build|make|treat|put)\s+us)\b/i;

/** TRUE when the text carries fintech-PROGRAM vocabulary (sponsor bank, program
 *  manager, BaaS, PSP, FBO, neobank, ledger, reserve, issuer of record, "our
 *  stack") OR a BUSINESS-MODEL self-description (fintech, EWA / earned wage
 *  access, marketplace, payfac, seller or merchant of record, wallet company).
 *  Both lists are the ones literally enumerated in the system prompt's "Mapping
 *  THEIR setup" detection rule; a test walks each list term by term so they
 *  cannot drift again.
 *  Exported so the scope gate, the client capability router, and the tests all
 *  ask the same question of the same regexes. */
export function mentionsProgram(text: string): boolean {
  return PROGRAM_SIGNAL.test(text) || BUSINESS_MODEL_SIGNAL.test(text);
}

/** TRUE when the text carries payments OR fintech-program vocabulary, at any
 *  length. Length-independent on purpose: the fast-path below caps words, but
 *  callers and tests need to ask the vocabulary question on its own (a landing
 *  example ask runs 30+ words and is still unmistakably a payments prompt). */
export function mentionsPayments(text: string): boolean {
  return PAYMENT_SIGNAL.test(text) || mentionsProgram(text);
}

/** TRUE when the text reads as an OPERATOR putting THEIR names on the boxes:
 *  first-person register TOGETHER WITH program or business-model vocabulary. A
 *  bare possessive is NOT this signal ("my paycheck", "our rent" are ordinary
 *  consumer flows), and the vocabulary alone is not either ("how does a sponsor
 *  bank work?"). Both halves are required.
 *  This covers the first two disjuncts of the system prompt's "Mapping THEIR
 *  setup" detection rule, not the third (a bare company name, which is not a
 *  finite list); see the module header for why that gap is safe. */
export function mentionsOwnStack(text: string): boolean {
  return FIRST_PERSON.test(text) && mentionsProgram(text);
}

/** Deterministically TRUE only for short prompts that clearly read as payments
 *  and carry no off-topic / injection signal. Conservative on purpose: it only
 *  ever yields an IN verdict (never refuses), so it cannot wrongly block a user,
 *  and the heavy model's own scope discipline still backstops the rare false IN. */
export function isClearlyInScope(prompt: string): boolean {
  const text = prompt.trim();
  if (!text || SCOPE_RED_FLAG.test(text)) return false;
  return text.split(/\s+/).length <= 12 && mentionsPayments(text);
}

/** A prompt that is plainly not about payments. Narrow on purpose: a poem,
 *  recipe, joke, or weather ask, and only when it names no payment. Vague
 *  money asks ("move the money") stay in scope so the reply can ask which
 *  payment, instead of using the same refusal. */
const CLEARLY_OFF_TOPIC =
  /\b(poems?|poetry|haikus?|recipes?|weather|jokes?|songs?|lyrics|limericks?)\b/i;

export function isClearlyOffTopic(prompt: string): boolean {
  const text = prompt.trim();
  if (!text || mentionsPayments(text)) return false;
  return CLEARLY_OFF_TOPIC.test(text);
}

// ---------------------------------------------------------------------------
// New topic vs edit (QA round 3, 2026-09-26). With a diagram on the canvas, a
// message that describes a DIFFERENT payment ("paying a supplier in Vietnam"
// after an e-Transfer, "how does payroll work?" after a wire) must start a new
// diagram, not reshape or re-explain the old one. The cheap deterministic
// signal is the payment family: which rails or scenarios a text names. When
// the message names at least one family and the flow on the canvas names none
// of them, it is a new topic. The model decides the rest (the
// start_new_diagram tool on an edit turn).
// ---------------------------------------------------------------------------

export type PaymentFamily =
  | "etransfer"
  | "card"
  | "ach"
  | "eft"
  | "payroll"
  | "wire"
  | "instant-rail"
  | "sepa"
  | "uk-fps"
  | "upi"
  | "pix"
  | "stablecoin"
  | "cheque";

// Countries a wire or remittance goes TO. Home markets (Canada, the US) are
// left out on purpose: "a Canadian bank account" names no corridor.
const FOREIGN_PLACE =
  /\b(viet ?nam|mexico|india|philippines|china|hong kong|japan|korea|singapore|uk|united kingdom|england|britain|germany|france|spain|italy|ireland|netherlands|europe|brazil|nigeria|kenya|ghana|pakistan|bangladesh|sri lanka|nepal|jamaica|colombia|peru|chile|argentina|australia|new zealand|uae|dubai|saudi|egypt|turkey|thailand|indonesia|malaysia)\b/i;

const FAMILY_SIGNALS: ReadonlyArray<[PaymentFamily, RegExp]> = [
  ["etransfer", /\b(e-?transfers?|etransfers?|emt|email money transfer)\b/i],
  ["card", /\b(cards?|visa|mastercard|amex|american express|interac debit|contactless|tap to pay|point of sale)\b/i],
  ["ach", /\b(ach|nacha|fedach)\b/i],
  ["eft", /\b(eft|aft|acss|pads?|pre-?authori[sz]ed debits?|cpa 005)\b/i],
  ["payroll", /\b(payroll|salary|salaries|wages|paycheques?|paychecks?|direct deposits?|pay (?:my |our )?(?:employees|staff|workers))\b/i],
  ["wire", /\b(wires?|wired|swift|cross[- ]border|international|abroad|overseas|remit|remittances?|send money home)\b/i],
  ["instant-rail", /\b(rtp|fednow|rtr|real[- ]time rail|real[- ]time payments?)\b/i],
  ["sepa", /\b(sepa|sct inst|sct)\b/i],
  ["uk-fps", /\b(faster payments?|fps)\b/i],
  ["upi", /\bupi\b/i],
  ["pix", /\bpix\b/i],
  ["stablecoin", /\b(usdc|usdt|stablecoins?|crypto|bitcoin|on-?chain|blockchain)\b/i],
  ["cheque", /\b(cheques?)\b/i],
];

/** The payment families a piece of text names (rails or scenarios). With
 *  `places`, a foreign place plus a payment word ("pay a supplier in
 *  Vietnam") also counts as cross-border, even with no rail named. Off for a
 *  flow's own rails and title: a domestic UK or India flow is not a wire. */
export function paymentFamilies(text: string, places = true): Set<PaymentFamily> {
  const out = new Set<PaymentFamily>();
  for (const [family, re] of FAMILY_SIGNALS) if (re.test(text)) out.add(family);
  if (places && FOREIGN_PLACE.test(text) && PAYMENT_SIGNAL.test(text)) out.add("wire");
  return out;
}

/** The minimal flow shape the family check reads (client and server safe). */
export type FamilyFlow = {
  metadata: { title?: string; primaryRails?: string[]; tags?: string[] };
  edges: { rail?: string }[];
};

/** The payment families the flow on the canvas already shows. Reads the title,
 *  the primary rails, the tags and every leg's rail; never the descriptions,
 *  which mention alternatives ("unlike a wire...") all the time. */
export function flowFamilies(flow: FamilyFlow): Set<PaymentFamily> {
  return paymentFamilies(
    [flow.metadata.title ?? "", ...(flow.metadata.primaryRails ?? []), ...(flow.metadata.tags ?? []), ...flow.edges.map((e) => e.rail ?? "")].join(" \n "),
    false,
  );
}

// The message points back at the diagram on screen ("this flow", "here"), or
// compares against it: it is about THIS diagram, not a new one.
const REFERS_TO_CANVAS =
  /\b(this|that|the|current|same) (flow|diagram|chart|canvas|one|version|drawing)\b|\bhere\b|\bcompare\b|\bcompared\b|\bvs\.?\b|\bversus\b|\bdifference\b|\binstead\b/i;
// A definition ask ("what is a nostro?") is answered in prose.
const DEFINITION = /^\s*(what(?:'s| is| are| does)|define|meaning of|who (?:is|are))\b/i;
// A transform or edit of the current flow ("make it instant", "add a USDC
// leg") is an edit even when it names another rail. "move" is left out on
// purpose: "how does money move" is the commonest way to ask for a NEW flow.
const TRANSFORM =
  /\b(make|turn|switch|convert|swap|replace|change|redo|redraw|add|remove|rename|insert|delete|retitle|relabel|reroute|update|split|merge)\b/i;

/** TRUE when, with `flow` on the canvas, `prompt` describes a different payment
 *  and should start a new diagram. Conservative: both sides must name at least
 *  one family, they must share none, and the message must not point back at
 *  the canvas, transform it, or ask for a definition. */
export function isNewTopic(prompt: string, flow: FamilyFlow | null): boolean {
  if (!flow) return false;
  if (TRANSFORM.test(prompt) || REFERS_TO_CANVAS.test(prompt) || DEFINITION.test(prompt)) return false;
  // An operator mapping their own stack reshapes the canvas (see inferCapability).
  if (mentionsOwnStack(prompt)) return false;
  const asked = paymentFamilies(prompt);
  if (!asked.size) return false;
  const shown = flowFamilies(flow);
  if (!shown.size) return false;
  for (const f of asked) if (shown.has(f)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Deeper-layer requests (2026-10-07 e2e QA). With a diagram on the canvas,
// "Show the settlement between the banks" (the deeper-layer chip principle 8
// offers, typed or tapped) opened with the scene-setting verb "Show", went out
// as a generate and replaced a Canada to Philippines remittance with an
// unrelated e-Transfer. A request for a LAYER of a payment (its settlement,
// the float and its top-up, who holds the money, the messages, the fees) that
// names no payment family or foreign place the diagram does not already show
// is about the diagram on screen:
// an edit, where the model adds the layer or changes the view.
// ---------------------------------------------------------------------------

const LAYER_WORD =
  /\b(?:settle(?:s|d|ment)?|interbank|between (?:the )?banks|floats?|top(?:ped|s)?[- ]?ups?|prefund(?:s|ed|ing)?|custody|holds?|held|messages?|messaging|fees?|ledgers?|reconcil\w*|clearing)\b/i;

/** TRUE, with `flow` on the canvas, for a request about a layer of that
 *  payment (settlement, float, custody, messages, fees) that names no payment
 *  family or foreign place the flow does not already show: "Show the
 *  settlement between the banks", "Show how the float gets topped up", "Show
 *  who holds the money overnight". */
export function isLayerRequest(prompt: string, flow: FamilyFlow | null): boolean {
  if (!flow || !LAYER_WORD.test(prompt)) return false;
  const shown = flowFamilies(flow);
  for (const f of paymentFamilies(prompt)) if (!shown.has(f)) return false;
  return true;
}
