import type { FlowOfFunds } from "@/lib/schema/flow";
import { drawnContradictions, fxDrawn } from "@/lib/flows/coherence";

export { fxDrawn };

/**
 * "What this simplifies" notes per rail (PRODUCT.md principle 6). Curated, not
 * generated: the model never writes these, so the hedging is itself reliable.
 *
 * STATUS: drafted 2026-09-23 from the repo knowledge base and templates. All
 * bullets that relied on general knowledge were source-verified against primary
 * sources on 2026-09-24 (19 keep, 9 edit, 0 cut; also fixed the ACSS "USD
 * stream" bullet: USD items clear via the US Bulk Exchange). Report:
 * ~/agent/claude/2026-09-24/fof-qa/rail-cards-verified.md. The prepaid card's
 * program-split bullet is vendor-sourced only. OWNER APPROVAL STILL PENDING
 * before this ships to main.
 *
 * Lookup: a curated template matches by its seed id; any other flow matches the
 * FIRST card whose `match` hits its title or primary rails (specific rails are
 * listed before generic ones like ACH and Visa).
 *
 * 2026-09-24 beta: an AI-drawn flow borrowed a card written for its curated
 * example, so the panel said things were "not drawn" that were drawn (Stripe,
 * a Visa assessment), claimed "R01 and R10 returns are drawn" on a payroll
 * flow with no returns, and leaked a library note ("no domestic example
 * exists"). A bullet that describes what the diagram shows is now a function
 * of the flow actually on screen: it returns its sentence only when it is
 * true of that flow (or a truthful variant), and null to drop out.
 */
export type SimplifyCard = {
  title: string;
  seeds: string[];
  match: RegExp | null;
  bullets: string[];
};

/** A bullet is fixed copy, or a check against the drawn flow. */
type Bullet = string | ((flow: FlowOfFunds) => string | null);
type SimplifyCardDef = Omit<SimplifyCard, "bullets" | "title"> & {
  /** Fixed, or chosen from the drawn flow ("Cross-border wire" when no FX is drawn). */
  title: string | ((flow: FlowOfFunds) => string);
  bullets: Bullet[];
};

const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" ");
const nodeText = (f: FlowOfFunds) => f.nodes.map((n) => join(n.label, n.subtype, n.description)).join(" \n ");
const edgeText = (f: FlowOfFunds) =>
  f.edges.map((e) => join(e.label, e.description, e.rail, e.timing)).join(" \n ");
const allText = (f: FlowOfFunds) =>
  join(nodeText(f), edgeText(f), ...(f.annotations ?? []).map((a) => a.text));
/** What is DRAWN: parties and legs only. Annotations are excluded on purpose:
    an assumption saying "no CAD conversion is shown" must not count as FX
    being drawn (beta round 2, 2026-09-25). */
const drawnText = (f: FlowOfFunds) => join(nodeText(f), edgeText(f));
const FX = /\bFX\b|foreign exchange|currency (conversion|exchange)|conver(t|ts|ted|sion)\b|exchange rate/i;
const hasEdge = (f: FlowOfFunds, ...types: string[]) => f.edges.some((e) => types.includes(e.type));
const settlementEdges = (f: FlowOfFunds) =>
  f.edges.filter((e) => e.type === "settlement" || e.layers?.includes("settlement"));
const exceptionEdges = (f: FlowOfFunds) =>
  f.edges.filter((e) => ["refund", "chargeback"].includes(e.type) || e.layers?.includes("exception"));
/** "a, b and c" */
const list = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Which card the flow is about, from its title, rails and party names (not
    leg labels: "Credit merchant account" is on every card flow). A debit flow
    never reads "credit" (2026-09-27 polish review: a UK Visa debit flow was
    titled "Visa four-party credit"); both or neither gives the neutral word. */
function cardKind(f: FlowOfFunds): "credit" | "debit" | "card model" {
  const t = join(f.metadata.title, ...f.metadata.primaryRails, ...f.nodes.map((n) => join(n.label, n.subtype)));
  const credit = /\bcredit\b(?! unions?\b)/i.test(t);
  const debit = /\bdebit\b|\bmaestro\b|\binterlink\b/i.test(t);
  return credit && !debit ? "credit" : debit && !credit ? "debit" : "card model";
}

/** "Visa four-party credit", "Mastercard four-party debit", "Visa four-party
    card model", or the neutral title when both or neither scheme is named on
    the drawn flow. */
function cardSchemeTitle(f: FlowOfFunds): string {
  const t = join(f.metadata.title, ...f.metadata.primaryRails, drawnText(f));
  const visa = /\bVisa\b|VisaNet|\bVSS\b/i.test(t);
  const mc = /Mastercard|Banknet/i.test(t);
  const threeParty = /American Express|\bAmex\b|Discover/i.test(t);
  const kind = cardKind(f);
  if (visa && !mc && !threeParty) return `Visa four-party ${kind}`;
  if (mc && !visa && !threeParty) return `Mastercard four-party ${kind}`;
  if (threeParty && !visa && !mc) return kind === "card model" ? "Card network model" : `Card network ${kind}`;
  return `Four-party card ${kind === "card model" ? "model" : kind}`;
}

const PROCESSOR = /processor|gateway|\bPSP\b|payfac|payment facilitator|stripe|adyen|square|moneris|fiserv|tsys|worldpay|global payments|elavon|chase paymentech|checkout\.com|braintree/i;

const SIMPLIFY_CARD_DEFS: SimplifyCardDef[] = [
  {
    title: "Interac e-Transfer",
    seeds: ["interac-etransfer"],
    match: /e-?Transfer/i,
    bullets: [
      "Security-question and Autodeposit deliveries share one drawn path; recipient acceptance timing differs between them.",
      "Recipient credit is usually near-real-time, but some transfers take longer or are held for review.",
      (f) =>
        settlementEdges(f).length
          ? "Interbank settlement is drawn as one deferred bilateral settlement over Lynx; daily cycle times and settlement agents are not shown."
          : "Interbank settlement between the two banks is not drawn; they settle later, bilaterally over Lynx, by the next business day.",
      "Per-transfer limits and any fees are set by each financial institution and are not shown.",
    ],
  },
  {
    title: "Interac Debit",
    seeds: ["interac-debit"],
    match: /Interac (Debit|Flash)/i,
    bullets: [
      "Authorization is drawn as one real-time path; tap, chip and PIN entry are not distinguished.",
      "Interbank settlement is drawn as one next-business-day net leg through the Bank of Canada; ACSS cycle times and settlement agents are not shown, and merchant payout timing depends on the acquirer contract.",
      "Merchant fees are netted into the funding leg rather than drawn as separate flows.",
      (f) =>
        hasEdge(f, "refund", "chargeback")
          ? "Interac Debit has no network chargeback right comparable to credit cards; disputes go to the issuer."
          : "Refunds and disputes are not drawn; Interac Debit has no network chargeback right comparable to credit cards.",
    ],
  },
  {
    title: "ACSS / EFT",
    seeds: ["acss-eft-aft-ca"],
    match: /\bACSS\b|\bAFT\b|\bEFT\b/i,
    bullets: [
      "One originator and one receiving institution are shown; real AFT files carry many items to many institutions.",
      "Recipient posting is shown as next business day; actual availability depends on the receiving institution.",
      "ACSS also clears cheques, bill payments and Interac Debit items; USD items clear separately through the US Bulk Exchange.",
      "Indirect clearers that settle through a direct clearer are not shown.",
    ],
  },
  {
    title: "Pre-authorized debit",
    seeds: ["pad-debit-ca"],
    match: /\bPAD\b|pre-?authori[sz]ed debit/i,
    bullets: [
      "Dishonour is drawn as a single NSF return; other return reasons and their windows are not shown.",
      "Biller funding timing is illustrative and depends on the sponsoring member's arrangement.",
      "One PAD agreement and one debit are shown; personal and business PADs carry different rules.",
      "Payment service providers that process PADs on the biller's behalf are omitted.",
    ],
  },
  {
    title: "Lynx",
    seeds: ["lynx-wire-ca"],
    match: /\bLynx\b/i,
    bullets: [
      "SWIFT submission to Lynx is drawn as a single leg; message types and routing are not shown.",
      "Beneficiary credit is shown as same day; posting depends on the receiving bank's cutoffs and checks.",
      "Liquidity management, intraday collateral and payment queuing are not drawn.",
      "Institutions that reach Lynx through a direct participant are not shown.",
    ],
  },
  {
    title: "Real-Time Rail",
    seeds: ["rtr-instant-ca"],
    match: /\bRTR\b|Real-Time Rail/i,
    bullets: [
      // OWNER: update this bullet on RTR launch day (see the rtr-instant-ca
      // template in catalog.ts). Source (2026-09-24):
      // https://www.payments.ca/critical-milestone-achieved-law-and-rules-approved-canadas-real-time-rail
      "As of September 2026 the RTR is not live; Payments Canada states a Q4 2026 launch with phased access into 2027. This is the published design and may change.",
      "The exchange and the clearing and settlement components are collapsed into one RTR node.",
      "Funding and defunding of RTR settlement accounts through Lynx is not drawn.",
      "Request-to-pay and data-rich remittance are expected features but are not drawn.",
    ],
  },
  {
    title: "Canadian prepaid card via a federally regulated sponsor issuer",
    seeds: ["prepaid-sponsor-ca"],
    match: null,
    bullets: [
      "Loads are drawn via EFT only; other load methods are not shown.",
      "Card settlement cover from the FBO is shown at end of day; actual cover timing is program-specific.",
      "Interchange, program fees and breakage are not drawn.",
      "One fintech, one processor and one sponsor bank are shown; how duties are split varies by program.",
    ],
  },
  {
    title: "FedNow",
    seeds: ["fednow-b2b", "fednow-p2p"],
    match: /FedNow/i,
    bullets: [
      "Transaction limits vary by rail and participant and change over time; none are shown.",
      "Request for payment, return requests and fraud screening are not drawn.",
      "Liquidity transfers that fund master accounts for FedNow are not drawn.",
      "Correspondents that settle for other banks, and service providers that connect them, are not shown.",
    ],
  },
  {
    title: "RTP",
    seeds: ["rtp-b2b"],
    match: /\bRTP\b/,
    bullets: [
      "Prefunding and intraday top-ups of the joint account are not drawn as legs.",
      "Transaction limits and network reach differ from FedNow and change over time; none are shown.",
      "Request for payment and return requests are not drawn.",
      "Funding agents or correspondents acting for smaller banks are not shown.",
    ],
  },
  {
    title: (f) => (fxDrawn(f) ? "Cross-border wire with FX" : "Cross-border wire"),
    seeds: ["wire-fx"],
    match: /\bSWIFT\b|correspondent|cross-border wire|international wire/i,
    bullets: [
      "Sanctions and AML screening on each leg are not drawn.",
      (f) => {
        const correspondents = f.nodes.filter((n) => /correspondent|intermediary bank/i.test(join(n.label, n.subtype, n.description))).length;
        if (correspondents === 0) return null;
        return correspondents === 1
          ? "One correspondent is shown; real chains can include several intermediaries, each possibly deducting fees."
          : "Real correspondent chains can include more intermediaries than drawn, each possibly deducting fees.";
      },
      (f) =>
        /\bserial\b/i.test(drawnText(f))
          ? "Drawn as the serial method; the cover method (pacs.009 COV through the correspondents) routes the funds differently."
          : /nostro|vostro|\bcover\b/i.test(drawnText(f))
            ? "Serial versus cover routing methods are not distinguished."
            : null,
      (f) =>
        fxDrawn(f)
          ? "FX is drawn at one bank; conversion can happen elsewhere in the chain."
          : null,
    ],
  },
  {
    title: "Fedwire Funds Service",
    seeds: ["wire-fx"],
    match: /Fedwire/i,
    bullets: [
      (f) =>
        /\bSWIFT\b|correspondent|cross-border/i.test(allText(f))
          ? "Fedwire is shown only as the US leg of a cross-border payment; a domestic Fedwire transfer has fewer parties."
          : null,
      "Beneficiary posting depends on bank cutoffs, sanctions review and account status; it is not drawn in detail.",
      "Operating hours, daylight overdrafts and intraday credit are not drawn.",
    ],
  },
  {
    title: "US neobank debit via sponsor bank",
    seeds: ["neobank-sponsor-us"],
    match: null,
    bullets: [
      "One BaaS processor and one sponsor bank are shown; middleware and multi-bank setups are omitted.",
      "The reserve is one transfer; its sizing and triggers are set by the program agreement.",
      "FDIC pass-through coverage is noted, but its titling and recordkeeping conditions are not drawn.",
      "Debit runs on one drawn network; the second unaffiliated network required by Regulation II and merchant routing are omitted.",
    ],
  },
  {
    title: "US debit card dispute",
    seeds: ["card-dispute-rege"],
    match: null,
    bullets: [
      "Models an established account; new-account, point-of-sale and foreign timelines and exceptions differ.",
      "Chargeback and re-presentment windows shown are typical; limits vary by network and reason code.",
      "Loss allocation is shown as a reserve debit; the actual split is set by the program agreement.",
      "Pre-arbitration and arbitration after re-presentment are not drawn.",
    ],
  },
  {
    title: "Payment facilitator",
    seeds: ["payfac-us"],
    match: /payfac|payment facilitator/i,
    bullets: [
      "One sub-merchant is shown; onboarding, underwriting and sub-merchant KYC are not drawn.",
      "Sub-merchant payout is drawn via ACH; timing and schedule are set by the payfac.",
      "Reserves held against sub-merchant portfolios are noted but not drawn as money legs.",
      "Whether payouts count as money transmission depends on structure and state law; this is not resolved here.",
    ],
  },
  {
    title: "Cross-border card payment",
    seeds: ["cross-border-card"],
    match: null,
    bullets: [
      "Uses one corridor and Visa only; other corridors and networks differ in detail.",
      "The network FX rate and cross-border fees are summarised, not itemised.",
      "The interchange caps cited are the 2019 European Commission commitments for this corridor and channel; check their current status, and note in-person and other regions differ.",
      "Dynamic currency conversion is mentioned but not drawn as an alternate path.",
    ],
  },
  {
    title: "SEPA Instant Credit Transfer",
    seeds: ["sepa-instant-eu"],
    match: /SCT Inst|SEPA Instant|\bTIPS\b|\bRT1\b/i,
    bullets: [
      "RT1 and TIPS are drawn as one CSM node; their participation and liquidity models differ.",
      "Verification of Payee, now mandatory, is noted but not drawn as a leg.",
      "Funding and defunding of TIPS accounts from T2 are not drawn.",
      "PSPs reaching a CSM through another participant are not shown.",
    ],
  },
  {
    title: "UK Faster Payments",
    seeds: ["uk-faster-payments"],
    match: /Faster Payments|\bFPS\b/i,
    bullets: [
      "Settlement is shown as roughly three cycles per business day; exact cycle times are not given.",
      "Only single immediate payments are drawn; standing orders and forward-dated payments are omitted.",
      "Indirect participants reaching FPS through a sponsor bank are not drawn.",
      "Each bank sets its own payment limits, below the Faster Payments system maximum; neither is shown.",
    ],
  },
  {
    title: "India UPI",
    seeds: ["india-upi"],
    match: /\bUPI\b/,
    bullets: [
      "App providers and their PSP or sponsor banks are collapsed into one app node per side.",
      "Settlement cycles are summarised; exact cycle times and dispute cycles are not shown.",
      "The Settlement Guarantee Fund backstop is noted but not drawn.",
      "Shows a person-to-merchant payment; P2P, collect requests, mandates and UPI Lite are omitted.",
    ],
  },
  {
    title: "Brazil Pix",
    seeds: ["brazil-pix", "brazil-pix-merchant-checkout"],
    match: /\bPix\b/i,
    bullets: [
      "Checkout assumes the gateway is the licensed receiving PSP; separate technology-gateway setups differ.",
      "Direct participants are shown; indirect participants settling through a direct participant's PI account are not drawn.",
      "Fraud checks and the special return mechanism (MED) are not drawn.",
      "Scheduled, recurring (Pix Automático) and cash-out variants are omitted.",
    ],
  },
  {
    title: "USDC stablecoin on-chain payment",
    seeds: ["usdc-onchain-payment", "usdc-cross-border-payout", "stablecoin-merchant-accept"],
    match: /USDC|stablecoin/i,
    bullets: [
      "The chain is generic; confirmation counts, fees and finality rules differ by blockchain.",
      // 2026-09-25 live probe: a wallet-to-wallet payout with no issuer or ramp
      // drawn got "mint and redeem are shown". Only say it when drawn.
      (f) =>
        /\bCircle\b|\bissuer\b|\bmint|\bredeem|\bburn/i.test(drawnText(f))
          ? "Mint and redeem are shown at the margin; only approved institutions redeem directly, on the issuer's terms."
          : "Minting and redemption with the issuer are not drawn; only approved institutions redeem directly.",
      (f) =>
        /\bramp|exchange|processor|\bVASP\b|\bCASP\b|\bPSP\b/i.test(drawnText(f))
          ? "Travel Rule, AML and licensing obligations of the ramps are summarised, not drawn in full."
          : "The fiat on-ramp and off-ramp (and any FX there) are not drawn; those ends run on bank rails with cut-offs.",
      "Risk allocation for depeg, counterparty and conversion is contractual and varies by provider.",
    ],
  },
  {
    title: "Custodial crypto exchange on-ramp",
    seeds: ["crypto-exchange-onramp"],
    match: /crypto exchange|on-?ramp/i,
    bullets: [
      "Funding is drawn via ACH; card and wire funding paths and their timing differ.",
      "Liquidity sourcing and treasury rebalancing behind the exchange's inventory are not drawn.",
      "State licensing and the partner-bank FBO structure are noted, not drawn.",
      "Withdrawal is one on-chain transfer; withdrawal holds and address screening are omitted.",
    ],
  },
  {
    title: "ACH",
    seeds: ["ach-payroll", "ach-debit-web"],
    match: /\bACH\b|Nacha/i,
    bullets: [
      (f) => {
        const legs = settlementEdges(f);
        if (!legs.length) return "Interbank settlement over Federal Reserve accounts is not drawn.";
        return legs.some((e) => /\bnet\b|netted/i.test(join(e.label, e.description, e.timing)))
          ? null
          : "Settlement is drawn for this payment alone, but ACH actually settles each bank's net position per settlement window.";
      },
      "Standard and Same Day ACH share one path; settlement windows, cutoffs and the Same Day cap differ.",
      (f) =>
        f.nodes.some((n) => /FedACH|\bEPN\b|ACH operator|operator/i.test(join(n.label, n.subtype)))
          ? "One ACH operator is shown; exchange between FedACH and EPN is not drawn."
          : null,
      (f) => {
        const legs = exceptionEdges(f);
        if (!legs.length) return "Returns and notifications of change are not drawn.";
        const codes = [...new Set(legs.flatMap((e) => join(e.label, e.description).match(/\bR\d\d\b/g) ?? []))].sort();
        return codes.length
          ? `Only ${list(codes)} returns are drawn; notifications of change and other return codes are omitted.`
          : "One generic return path is drawn; specific return codes and notifications of change are not shown.";
      },
    ],
  },
  {
    // 2026-09-25: the card named on the canvas titles the card, so a
    // Mastercard flow never reads "Visa" (Fable review, step 3).
    title: cardSchemeTitle,
    seeds: ["visa-four-party"],
    match: /\bVisa\b|Mastercard|VisaNet|Banknet|American Express|\bAmex\b|Discover/i,
    bullets: [
      (f) =>
        f.nodes.some((n) => n.type === "intermediary" || PROCESSOR.test(n.label))
          ? null
          : "Gateways and issuer or acquirer processors are folded into the acquirer and issuer.",
      (f) =>
        hasEdge(f, "interchange")
          ? "Interchange is drawn as a separate illustrative edge; in practice it is netted within settlement."
          : null,
      (f) => {
        const missing: string[] = [];
        if (!hasEdge(f, "refund")) missing.push("refunds");
        if (!hasEdge(f, "chargeback")) missing.push("chargebacks");
        // Drawn means a party or leg, not a mention in an annotation.
        if (!/assessment|scheme fee|network fee/i.test(join(nodeText(f), edgeText(f)))) missing.push("scheme fees");
        // Every item is a plural noun ("scheme fees"), so the verb is always "are".
        return missing.length ? `${cap(list(missing))} are not drawn in this view.` : null;
      },
      "Settlement timing is shown as typical; actual timing varies by settlement service and currency.",
    ],
  },
];

/** Topics a curated bullet and an assumption can both cover. When the flow's
    own notes already make the point, the curated bullet is dropped so the
    panel never says the same thing twice (beta round 2: "no second
    correspondent is shown" followed by "chains can include more
    intermediaries than drawn"). */
const TOPICS: RegExp[] = [
  /\bcorrespondent|intermediar(y|ies) bank|intermediaries/i,
  FX,
  /\bcover\b|\bserial\b/i,
  /sanction|\bAML\b/i,
  /\blimits?\b/i,
  /\breturns?\b|R-?codes?|\bR\d\d\b/i,
];
const WORD = /[a-z]{4,}/g;
function repeatsNote(bullet: string, notes: string[]): boolean {
  const words = new Set(bullet.toLowerCase().match(WORD) ?? []);
  return notes.some((note) => {
    if (TOPICS.some((t) => t.test(bullet) && t.test(note))) return true;
    const other = new Set(note.toLowerCase().match(WORD) ?? []);
    const shared = [...words].filter((w) => other.has(w)).length;
    return words.size > 0 && shared / Math.min(words.size, other.size || 1) >= 0.6;
  });
}

/** Resolve a card's bullets against the flow on screen. */
function resolve(card: SimplifyCardDef, flow: FlowOfFunds, coherence = true): SimplifyCard {
  const notes = (flow.annotations ?? []).filter((a) => a.type === "assumption").map((a) => a.text ?? "").filter(Boolean);
  const bullets = card.bullets
    .map((b) => (typeof b === "string" ? b : b(flow)))
    .filter((b): b is string => typeof b === "string" && b.trim().length > 0)
    .filter((b) => !repeatsNote(b, notes))
    // Backstop (2026-09-25): a bullet never claims something is drawn or not
    // drawn contrary to the flow on screen (see coherence.ts).
    .filter((b) => !coherence || drawnContradictions(flow, b).length === 0);
  const title = typeof card.title === "string" ? card.title : card.title(flow);
  return { title, seeds: card.seeds, match: card.match, bullets };
}

/** A remittance through a transfer service is about the corridor. A rail card
    it matches (the e-Transfer or card that funds it) describes only the pay-in
    leg, which does not bear on the question, so an AI-drawn remittance borrows
    no card (2026-10-02: "e-transfer to Bangladesh" listed Autodeposit, Lynx
    settlement and per-transfer limits). Its own notes carry the nuances. */
const REMITTANCE = /\bremittances?\b|money transfer operator|\bMTO\b/i;
const isRemittance = (f: FlowOfFunds) =>
  REMITTANCE.test(join(f.metadata.title, ...f.nodes.map((n) => join(n.label, n.subtype))));

/** `coherence: false` is for tests only: it shows what the backstop would drop. */
export function simplificationsFor(flow: FlowOfFunds, opts: { coherence?: boolean } = {}): SimplifyCard[] {
  const coherence = opts.coherence ?? true;
  const bySeed = SIMPLIFY_CARD_DEFS.filter((c) => c.seeds.includes(flow.id));
  if (bySeed.length) return bySeed.map((c) => resolve(c, flow, coherence)).filter((c) => c.bullets.length > 0);
  if (isRemittance(flow)) return [];
  // The flow's own emphasis decides: a card matching the title or the FIRST
  // primary rail beats one matching a secondary rail ("Visa net settlement
  // (Fedwire-funded)" is a Visa flow, not a Fedwire one). Ties keep card order.
  const hay = [flow.metadata.title, ...flow.metadata.primaryRails];
  const ranked = SIMPLIFY_CARD_DEFS.map((c, order) => ({ c, order, at: c.match ? hay.findIndex((h) => c.match!.test(h)) : -1 }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at || a.order - b.order);
  for (const { c } of ranked) {
    const card = resolve(c, flow, coherence);
    if (card.bullets.length) return [card];
  }
  return [];
}
