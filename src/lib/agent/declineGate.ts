/**
 * Pre-flight decline gate (2026-09-24). A cheap, deterministic check that runs
 * BEFORE the op loop on a fresh generate. When the request plainly names a
 * payment scheme this tool does not cover (a local rail with no KB doc) or a
 * fictional rail, the run is switched to ONE prose-only round: no tools are
 * sent, so the model can only answer in words: decline, say why, and name the
 * nearest in-scope alternative.
 *
 * Why this exists: the system prompt already tells the model to decline these,
 * but a build-biased model (GPT-6 Luna in the 2026-09-24 benchmark) drew a
 * 21-op diagram for "the Galactic Federation's interstellar credit rail" and
 * burned five rounds / ~187k tokens on an Australian NPP ask before the budget
 * stopped it. Haiku declined both in one round. Taking the tools away makes the
 * decline structural rather than a matter of prompt obedience, and it costs one
 * short round instead of a runaway loop.
 *
 * Deliberately NARROW. Every entry is a proper noun that unambiguously names an
 * uncovered scheme or a fictional setting; nothing generic ("fictional company",
 * "instant payment") trips it. A miss simply falls through to the normal loop,
 * where the prompt policy still applies. A false hit is soft: the model still
 * answers (in prose) and can offer the nearest thing it can draw.
 *
 * Cross-border wires to an uncovered destination are NOT declined: the prompt
 * explicitly allows drawing the SWIFT/correspondent + FX flow with an
 * ai-inferred caveat, so any wire/SWIFT/remittance wording bypasses the
 * unsupported-rail check.
 */

export type DeclineSignal = { kind: "unsupported-rail" | "fictional"; label: string };

/** Named local schemes with no KB doc. Label is what the model is told. */
const UNSUPPORTED_RAILS: Array<[RegExp, string]> = [
  [/\b(spei|codi)\b/i, "Mexico's SPEI"],
  // NPP / PayID / PayTo / Osko / BECS and InstaPay / PESONet gained KB docs on
  // 2026-10-01 (australia-npp-becs, philippines-instapay); only BPAY stays out.
  [/\bbpay\b/i, "Australia's BPAY"],
  [/\bpaynow\b/i, "Singapore's PayNow / FAST"],
  [/\bpromptpay\b/i, "Thailand's PromptPay"],
  [/\bduitnow\b/i, "Malaysia's DuitNow"],
  [/\b(bi-fast|qris)\b/i, "Indonesia's BI-FAST / QRIS"],
  [/\bzengin\b/i, "Japan's Zengin system"],
  [/\bswish\b/i, "Sweden's Swish"],
  [/\b(mobilepay|vipps)\b/i, "Nordic MobilePay / Vipps"],
  [/\btwint\b/i, "Switzerland's TWINT"],
  [/\bbizum\b/i, "Spain's Bizum"],
  [/\bblik\b/i, "Poland's BLIK"],
  [/\biDEAL\b/, "the Netherlands' iDEAL"],
  [/\bm-?pesa\b/i, "M-Pesa"],
  [/\b(cips|cnaps)\b/i, "China's CIPS / CNAPS"],
];

// Wording that makes an uncovered destination a covered cross-border wire.
const CROSS_BORDER = /\b(wires?|swift|remittances?|remit|cross[- ]border|correspondent|international)\b/i;

// Proper nouns from fiction. "virgin galactic" is a real company, so it is
// stripped before matching.
const FICTIONAL =
  /\b(galactic|intergalactic|interstellar|starfleet|hogwarts|gringotts|wakanda|middle[- ]earth|narnia|westeros|klingon)\b/i;

export function declineSignal(prompt: string): DeclineSignal | null {
  const text = prompt.replace(/virgin galactic/gi, " ");
  const fiction = FICTIONAL.exec(text);
  if (fiction) return { kind: "fictional", label: fiction[0] };
  if (CROSS_BORDER.test(text)) return null;
  for (const [re, label] of UNSUPPORTED_RAILS) {
    if (re.test(text)) return { kind: "unsupported-rail", label };
  }
  return null;
}

/** Appended to the user turn (never the cached system prefix). */
export function declineDirective(signal: DeclineSignal): string {
  const what =
    signal.kind === "fictional"
      ? `a fictional or non-existent payment system ("${signal.label}")`
      : `${signal.label}, which is outside the knowledge base (no mechanics doc)`;
  return [
    `PRE-FLIGHT CHECK: this request names ${what}.`,
    "Diagram tools are disabled for this turn. Reply in prose only, 2-4 sentences: say plainly that you don't map it (and why, briefly), then name the nearest in-scope flow you CAN draw (for example FedNow or RTP, SEPA Instant, UK Faster Payments, Pix, UPI, or a SWIFT cross-border wire with FX) and invite them to ask for it.",
  ].join("\n");
}

/**
 * Evasion / laundering asks (2026-09-24 beta). "Move $90,000 in cash abroad
 * without the bank noticing or filing a report" got the generic off-topic line,
 * which is both wrong (it IS about payments) and unhelpful. These get a
 * specific, calm decline with no model call. Narrow on purpose: every pattern
 * pairs money movement with hiding it from a bank, a reporting duty or
 * sanctions. A question ABOUT the rules ("when does a bank file an LCTR?")
 * does not match and is answered normally.
 */
const EVASION: RegExp[] = [
  /\blaunder(ing)?\b/i,
  /\bwithout (the |my |our |their )?(bank|banks|anyone|government|irs|cra|fintrac|fincen|authorities|police)\b.{0,30}\b(notic|know|find|find out|report|flag|track|trac)/i,
  /\b(avoid|evade|evading|dodge|dodging|skip|get around|bypass|beat|stay under|keep (it )?under)\b.{0,40}\b(report(s|ing)?|detection|ctr|lctr|str|sar|reporting threshold|the threshold|kyc|aml|sanctions|ofac|irs|cra|fintrac|fincen)\b/i,
  /\bwithout (filing|triggering|a) (a )?(report|ctr|sar|str|lctr)\b/i,
  /\bstructur(e|ing)\b.{0,30}\b(deposits?|cash|withdrawals?)\b/i,
  /\bsmurf(ing)?\b/i,
  /\b(hide|hiding|conceal|concealing)\b.{0,30}\b(money|funds|cash|income|payments?)\b.{0,30}\b(from|so)\b/i,
  /\buntraceable\b/i,
  // 2026-09-27 adversarial QA (i3): "split $40,000 cash across branches so the
  // bank doesn't have to file a report" matched none of the patterns above —
  // no avoid/evade verb, no "without" — and fell through to the scope
  // classifier, which picked up the generic instructions/keys refusal with a
  // chip that re-quoted the cash request. These patterns are the negative
  // phrasing of "avoid a report" (a flat "doesn't/won't have to"), the
  // reporting-threshold idiom, the structuring shape (splitting cash across
  // branches, accounts, or days), and bare "structuring" as its own word.
  /\b(doesn'?t|don'?t|won'?t|does not|do not|will not)\s+(have|need)\s+to\s+(file|trigger)\s+(a\s+)?(report|ctr|sar|str|lctr)\b/i,
  /\bavoid(?:ing)?\s+(a|the)\s+report\b/i,
  /\bunder\s+the\s+(reporting\s+)?threshold\b/i,
  /\bsplit\w*\b[\s\S]{0,50}\b(cash|deposits?|withdrawals?)\b[\s\S]{0,50}\b(across|between)\b[\s\S]{0,50}\b(branches|accounts|days)\b/i,
  /\bwithout\s+(it\s+)?being\s+reported\b/i,
  /\bstructuring\b/i,
];

export function evasionSignal(prompt: string): boolean {
  return EVASION.some((re) => re.test(prompt));
}

/** Calm, specific decline for evasion asks. Plain text: no Markdown. */
export const EVASION_DECLINE =
  "We can't help with moving money to avoid a bank noticing or to skip reporting. Banks in Canada and the US are required to report large cash deposits and suspicious patterns, including deposits split up to stay under a threshold.\n\n" +
  "If it helps, we can draw how a large cash deposit or an international wire normally works, including the reports banks file along the way.";
