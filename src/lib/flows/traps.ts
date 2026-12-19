import { CURRENCY_OPTIONS, type FlowOfFunds, type FoFEdge, type FoFNode } from "@/lib/schema/flow";
import { edgeLooks, edgeMoves, lookMismatches } from "@/lib/diagram/edgeStyle";
import { drawnContradictions } from "@/lib/flows/coherence";
import { placeFor } from "@/lib/flows/place";

/**
 * Deterministic checks for the core payments-accuracy traps
 * (docs/nuances-and-edge-cases.md). The product is "illustrative by default,
 * never wrong on the basics" (PRODUCT.md principle 6): hedging covers what a
 * diagram leaves out, these checks cover what it must never get wrong.
 *
 * Every check reads only the flow model, so it runs after every generation and
 * edit with no AI call. Checks are deliberately CONSERVATIVE: each one fires
 * only on an explicit, recognisable claim (a money leg into a messaging-only
 * operator, a settlement leg that says "gross" on a net rail, ...). Silence is
 * not proof of accuracy; a violation is a near-certain error.
 */

export type TrapId =
  | "money-through-messaging"
  | "gross-net"
  | "card-phases"
  | "settlement-shown"
  | "availability-vs-finality"
  | "emerging-rail-warning"
  | "fintech-not-issuer"
  | "etransfer-not-acss"
  // 2026-09-25 expert review, step 4:
  | "operator-overseer"
  | "instant-no-reversal"
  | "nostro-as-party"
  | "fx-in-network"
  | "processor-central-bank"
  | "claim-not-deposit"
  | "amounts"
  | "message-drawn-as-money"
  | "card-brand-mismatch"
  | "prose-contradicts-diagram"
  // 2026-09-25 release gate, round 2:
  | "orphan-node"
  | "onchain-path"
  // 2026-09-26 QA round 3:
  | "receiving-bank-unfunded"
  | "currency-mismatch"
  | "message-ends-at-network"
  | "account-as-party"
  | "merchant-unfunded"
  | "onramp-rail"
  // 2026-09-26 final review:
  | "foreign-bank-at-fed"
  // 2026-09-27 polish review:
  | "clearing-direction"
  | "card-settlement-roundtrip"
  | "card-settlement-service-money"
  // 2026-10-01 securities settlement (ETF purchases):
  | "securities-path";

/**
 * Traps the model is asked to fix in its one repair round (flowFixes.ts) and
 * that, if they survive it, are flagged to the reader in plain English. The
 * rest (card phases, settlement shown, availability vs finality, emerging-rail
 * warning) stay advisory in the Core mechanics check.
 */
export const REPAIRABLE_TRAPS: ReadonlySet<TrapId> = new Set<TrapId>([
  "money-through-messaging",
  "gross-net",
  "fintech-not-issuer",
  "etransfer-not-acss",
  "operator-overseer",
  "instant-no-reversal",
  "nostro-as-party",
  "fx-in-network",
  "processor-central-bank",
  "claim-not-deposit",
  "amounts",
  "message-drawn-as-money",
  "card-brand-mismatch",
  "prose-contradicts-diagram",
  "orphan-node",
  "onchain-path",
  "receiving-bank-unfunded",
  "currency-mismatch",
  "message-ends-at-network",
  "account-as-party",
  "merchant-unfunded",
  "onramp-rail",
  "foreign-bank-at-fed",
  "clearing-direction",
  "card-settlement-roundtrip",
  "card-settlement-service-money",
  "securities-path",
]);

export type TrapViolation = {
  trap: TrapId;
  /** Edge or node the violation is anchored to, when there is one. */
  targetId?: string;
  message: string;
};

const MONEY_TYPES = new Set(["funding", "settlement", "transfer"]);

function isMoneyEdge(e: FoFEdge): boolean {
  if (e.layers?.length) return e.layers.includes("money") || e.layers.includes("settlement");
  return MONEY_TYPES.has(e.type);
}

const text = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" ");
const edgeText = (e: FoFEdge) => text(e.rail, e.label, e.description, e.timing);
const flowRailText = (f: FlowOfFunds) =>
  text(
    f.metadata.title,
    f.metadata.primaryRails.join(" "),
    ...f.edges.map((e) => e.rail),
  );

/**
 * Trap 1: messaging / directory operators route instructions; banks and central
 * banks move the funds. Card networks are NOT listed: their settlement service
 * legitimately sits on the drawn issuer -> network -> acquirer money path.
 */
const MESSAGING_ONLY =
  /\bSWIFT\b|\bInterac\b|\bNPCI\b|\bUPI switch\b|\bDICT\b|\bNacha\b|Confirmation of Payee|Verification of Payee|\bEarly Warning\b|\bZelle network\b|\bInstaPay switch\b|\bBancNet\b|\bPNPI\b|\bPCHC\b|\bPayInc\b|\bBankservAfrica\b/i;

export function isMessagingOnlyNode(n: FoFNode): boolean {
  // Match on the name, not the node type: templates and the model both type
  // "SWIFT messaging" or "NPCI UPI Switch" as institutions. Endpoints, treasury
  // nodes and anything named as a bank are never messaging-only.
  if (n.type === "endpoint" || n.type === "treasury") return false;
  if (/\bbank\b|\bPSP\b/i.test(n.label)) return false;
  return MESSAGING_ONLY.test(n.label);
}

/**
 * Private operators and card-network switches (RTP / The Clearing House,
 * Pay.UK / Faster Payments, Visa / Mastercard). They run the ledger or the
 * switch; the money itself rests in a settlement account (a joint account at
 * the Fed, reserve accounts at the Bank of England, the scheme's settlement
 * account at a settlement bank). A node named as that account is fine.
 */
// 2026-10-01: NPP / NPP Australia (AP+): money settles in ESAs in the RBA FSS.
const PRIVATE_OPERATOR = /\bRTP\b|The Clearing House|\bTCH\b|\bPay\.?UK\b|\bFaster Payments?\b|\bFPS\b|Vocalink|\bVisa\b|VisaNet|\bMastercard\b|Banknet|\bcard (?:network|scheme)\b|\bNPP\b|Australian Payments Plus|\bOsko\b/i;
export function isPrivateOperatorNode(n: FoFNode): boolean {
  if (n.type === "endpoint" || n.type === "treasury") return false;
  if (/\baccounts?\b|settlement|\bVSS\b|\bbank\b|\bPSP\b|reserve/i.test(n.label)) return false;
  return PRIVATE_OPERATOR.test(n.label);
}

/** Trap 2: settlement model per rail. Patterns match the RAIL a leg is on. */
const NET_RAILS: { rail: RegExp; name: string }[] = [
  { rail: /Faster Payments|\bFPS\b/i, name: "UK Faster Payments" },
  { rail: /\bUPI\b/i, name: "UPI" },
  { rail: /\bACH\b|Nacha/i, name: "ACH" },
  // Interac Debit clears in ACSS (deferred net). Interac e-Transfer settles
  // deferred BILATERAL over Lynx (Interac e-Transfer PPS self-assessment,
  // 2026): neither is gross.
  { rail: /Interac|ACSS|\bAFT\b/i, name: "Interac / ACSS" },
  // 2026-10-01 (BSP InstaPay FAQ, PESONet FAQ; AusPayNet Direct Entry): net
  // positions settled in cycles in PhilPaSSplus / RITS.
  { rail: /InstaPay|PESONet/i, name: "InstaPay / PESONet" },
  { rail: /\bBECS\b|Direct Entry/i, name: "BECS" },
];
const GROSS_RAILS: { rail: RegExp; name: string }[] = [
  { rail: /\bPix\b|\bSPI\b/i, name: "Pix" },
  { rail: /SCT Inst|\bTIPS\b|\bRT1\b/i, name: "SEPA Instant" },
  { rail: /Fedwire/i, name: "Fedwire" },
  { rail: /\bLynx\b/i, name: "Lynx" },
  { rail: /FedNow/i, name: "FedNow" },
  // 2026-10-01 (RBA): each NPP payment settles gross in the Fast Settlement Service.
  { rail: /\bNPP\b|New Payments Platform|\bOsko\b|\bPayTo\b/i, name: "NPP" },
];
// Explicit settlement-mode claims only. "net of fees" / "network" never match.
const CLAIMS_GROSS = /\b(real[- ]time )?gross settlement\b|\bRTGS\b(?!.*\bnet\b)|\bsettles? gross\b|\bgross, /i;
const CLAIMS_NET = /\b(deferred )?(multilateral )?net settlement\b|\bnetted\b|\bsettles? net\b|\bnet positions?\b|\bDNS\b|\bMNSB\b/i;
const NEGATED = /\bnot (a )?(real[- ]time )?(gross|net)\b|\bnot RTGS\b|\bnever (gross|net)\b/i;
/** A Lynx leg that pays a position computed elsewhere says so in its text. */
const LYNX_PAYS_NET = /\b(deferred|bilateral(ly)?|ACSS|AFT|e-?Transfer|Interac|CDSX?|CDS|Visa|Mastercard|card)\b|\bnet (debit |credit |cash |settlement )?positions?\b|\bpositions? (settle|paid)/i;
/** Systems whose net positions are paid over Lynx. */
const NETTING_SYSTEM = /\b(ACSS|AFT|Interac|CDSX?|CDS|Visa|Mastercard|VisaNet|Banknet)\b/i;

/** Rails whose payee gets funds in seconds while interbank settlement is deferred. */
const INSTANT_ON_NET = /Faster Payments|\bUPI\b|Interac e-Transfer|InstaPay/i;
const INSTANT_TIMING = /\binstant|\bseconds?\b|real[- ]time|immediate/i;

const CARD_RAIL = /\bVisa\b|Mastercard|VisaNet|\bcard\b/i;
const CLOSED_LOOP = /closed[- ]loop|\bPLCC\b|private[- ]label|stored[- ]value/i;
// 2026-10-01: XRP / XRP Ledger (bridge-asset remittance) also needs the warning.
const EMERGING = /USDC|stablecoin|on-chain|blockchain|crypto|\bXRPL?\b|XRP Ledger|\bMir\b/i;

/** Any warning-type annotation (warning, regulatory footnote, assumption). */
export function hasRiskAnnotation(flow: FlowOfFunds): boolean {
  return (flow.annotations ?? []).some(
    (a) => a.type === "warning" || a.type === "regulatory_footnote" || a.type === "assumption",
  );
}

/** Stablecoin or other crypto rail in the flow (not the sanctions case). */
export function cryptoRailKind(flow: FlowOfFunds): "stablecoin" | "crypto" | null {
  const rails = flowRailText(flow);
  if (/USDC|USDT|PYUSD|stablecoin/i.test(rails)) return "stablecoin";
  if (/on-chain|blockchain|crypto|bitcoin|\bBTC\b|lightning/i.test(rails)) return "crypto";
  return null;
}

export function checkTraps(flow: FlowOfFunds): TrapViolation[] {
  const out: TrapViolation[] = [];
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  const settlementEdges = flow.edges.filter(
    (e) => e.type === "settlement" || e.layers?.includes("settlement"),
  );

  // 1. Money never routes THROUGH a messaging-only operator.
  // Principal legs only: fees paid TO an operator (Interac switch fee, SWIFT
  // charges) are real money to that operator, not funds routed through it.
  for (const e of flow.edges) {
    if (!MONEY_TYPES.has(e.type)) continue;
    for (const id of [e.source, e.target]) {
      const n = nodes.get(id);
      if (n && isMessagingOnlyNode(n)) {
        out.push({
          trap: "money-through-messaging",
          targetId: e.id,
          message: `Money leg "${e.label ?? e.id}" moves funds through ${n.label}, which routes messages; banks move the money.`,
        });
      }
    }
  }
  // 1b. A private operator or card-network switch is not where money comes to
  // rest (2026-09-25 gate round 4: prefunding paid INTO the RTP network node;
  // a "net settlement" money leg from Pay.UK to the Bank of England). Its
  // ledger only reflects balances held in a settlement account. The operator
  // may direct a leg INTO that account (the reviewed RTP template does); it
  // may not receive money, or pay a bank or person directly.
  for (const e of flow.edges) {
    if (!isMoneyEdge(e) || e.type === "fee" || e.type === "interchange") continue;
    const src = nodes.get(e.source);
    const dst = nodes.get(e.target);
    const intoOperator = dst && isPrivateOperatorNode(dst) ? dst : null;
    const outOfOperator =
      src && isPrivateOperatorNode(src) && dst && dst.type !== "treasury" && !/\baccounts?\b/i.test(dst.label) ? src : null;
    const op = intoOperator ?? outOfOperator;
    if (!op) continue;
    out.push({
      trap: "money-through-messaging",
      targetId: e.id,
      message: `Money leg "${e.label ?? e.id}" ${intoOperator ? "ends at" : "starts at"} ${op.label}, an operator whose ledger only reflects balances; the money rests in a settlement account (e.g. RTP's prefunded joint account at the NY Fed, reserve accounts at the Bank of England, the scheme's settlement account at a settlement bank). Route it there, or make this leg a message.`,
    });
  }

  // 2. Gross vs net, per rail. Only explicit claims on settlement legs.
  // Lynx also pays net positions computed elsewhere (ACSS for Interac Debit,
  // AFT and cheques; CDSX cash; Interac e-Transfer bilateral positions; card
  // network positions). On a flow that has one of those systems, or a leg
  // whose own text names the position, "net" on Lynx is right (2026-10-01
  // audit, live runs 147 ETF and 149 Interac Debit were flagged wrongly).
  const lynxPaysNet = NETTING_SYSTEM.test(text(flowRailText(flow), ...flow.nodes.map((n) => n.label)));
  for (const e of settlementEdges) {
    const t = text(edgeText(e), e.messageStandard);
    if (NEGATED.test(t)) continue;
    for (const r of NET_RAILS) {
      if (r.rail.test(e.rail) && CLAIMS_GROSS.test(t) && !CLAIMS_NET.test(t)) {
        out.push({ trap: "gross-net", targetId: e.id, message: `${r.name} settles deferred net, but "${e.label ?? e.id}" says gross.` });
      }
    }
    for (const r of GROSS_RAILS) {
      // Lynx also pays obligations computed elsewhere (ACSS net positions,
      // Interac e-Transfer bilateral positions): "deferred" says so.
      if (r.name === "Lynx" && (lynxPaysNet || LYNX_PAYS_NET.test(t))) continue;
      if (r.rail.test(e.rail) && CLAIMS_NET.test(t) && !CLAIMS_GROSS.test(t)) {
        out.push({ trap: "gross-net", targetId: e.id, message: `${r.name} settles gross, but "${e.label ?? e.id}" says net.` });
      }
    }
  }

  const rails = flowRailText(flow);
  const whole = text(rails, flow.metadata.description, (flow.metadata.tags ?? []).join(" "));
  const closedLoop = CLOSED_LOOP.test(whole);

  // 3. Open-loop card flows keep authorization and settlement as distinct phases.
  const hasAuth = flow.edges.some((e) => e.type === "authorization");
  if (!closedLoop && hasAuth && CARD_RAIL.test(rails) && settlementEdges.length === 0) {
    out.push({
      trap: "card-phases",
      message: "Card flow shows authorization but no separate settlement leg; authorization, clearing and settlement are distinct phases.",
    });
  }
  // 3b. Closed-loop programs carry no open-loop interchange.
  if (closedLoop) {
    for (const e of flow.edges.filter((x) => x.type === "interchange")) {
      out.push({ trap: "card-phases", targetId: e.id, message: "Closed-loop program shows open-loop interchange." });
    }
  }

  // A settlement service can direct member-bank payments or represent its
  // designated settlement account. Reusing one bank node on both sides of a
  // sale makes the funds appear to leave and return to the same counterparty.
  // Check principal card-settlement legs only; exception paths may reverse.
  if (CARD_RAIL.test(rails) && !closedLoop) {
    const principal = settlementEdges.filter(
      (e) => isMoneyEdge(e) && !e.layers?.includes("exception"),
    );
    for (const venue of flow.nodes) {
      if (
        venue.type !== "treasury" ||
        !/\b(Visa|Mastercard|card|network|scheme)\b/i.test(venue.label) ||
        !/\b(settlement|VSS)\b/i.test(venue.label)
      ) continue;
      const incoming = principal.filter((e) => e.target === venue.id);
      for (const outgoing of principal.filter((e) => e.source === venue.id)) {
        if (!incoming.some((e) => e.source === outgoing.target)) continue;
        const bank = nodes.get(outgoing.target);
        out.push({
          trap: "card-settlement-roundtrip",
          targetId: outgoing.id,
          message: `Card settlement is drawn from ${bank?.label ?? outgoing.target} into ${venue.label} and back to the same party. Identify the issuer-side and acquirer-side settlement banks or accounts separately, and show money at an actual account rather than a service-only box.`,
        });
      }
      // VSS is the settlement service. A money-routing treasury node must
      // identify the bank-held account, not merely relabel the service as one.
      const moneyLeg = principal.find((leg) => leg.source === venue.id || leg.target === venue.id);
      if (moneyLeg && /\b(?:Visa settlement|VSS|Mastercard settlement|(?:network|card) settlement service)\b/i.test(venue.label) && !/\baccount\b/i.test(venue.label)) {
        out.push({
          trap: "card-settlement-service-money",
          targetId: moneyLeg.id,
          message: `"${venue.label}" names a settlement service, not the bank-held account. Make this a message instruction and show money between distinct settlement banks, or name the actual account and its bank holder in the treasury node.`,
        });
      }
    }
  }

  // 4. A flow that moves money between different institutions shows where it settles.
  // "Between institutions" means money legs touch at least two institutions. Two
  // institutions merely being DRAWN is not enough: an on-us e-Transfer has one
  // bank plus the Interac platform (messages only), and its money legs are book
  // entries at that one bank, so there is nothing interbank to settle (2026-09-25
  // release gate, edit-on-us false alarm).
  // A fee paid TO a messaging operator (an Interac platform fee) is not the
  // payment moving between institutions (2026-09-27 gate, edit-on-us: the
  // fee leg to the Interac platform made one bank look like two).
  const institutions = new Set(
    flow.nodes.filter((n) => n.type === "institution" && !isMessagingOnlyNode(n)).map((n) => n.id),
  );
  const moneyInstitutions = new Set(
    flow.edges
      .filter((e) => isMoneyEdge(e) && e.source !== e.target && e.type !== "fee" && e.type !== "interchange")
      .flatMap((e) => [e.source, e.target])
      .filter((id) => institutions.has(id)),
  );
  const crossInstitution = moneyInstitutions.size >= 2;
  const hasTreasury = flow.nodes.some((n) => n.type === "treasury");
  if (crossInstitution && settlementEdges.length === 0 && !hasTreasury && !EMERGING.test(rails) && !onUsBookTransfer(flow)) {
    out.push({
      trap: "settlement-shown",
      message: "Money moves between institutions but no settlement leg or settlement venue is shown.",
    });
  }

  // 5. Instant for the payee is not instant interbank settlement on net rails.
  if (INSTANT_ON_NET.test(rails)) {
    for (const e of settlementEdges) {
      const onNetRail = NET_RAILS.some((r) => r.rail.test(e.rail));
      if (onNetRail && e.timing && INSTANT_TIMING.test(e.timing) && !CLAIMS_NET.test(edgeText(e))) {
        out.push({
          trap: "availability-vs-finality",
          targetId: e.id,
          message: `Interbank settlement "${e.label ?? e.id}" is timed as instant; on this rail the payee is credited instantly but banks settle later on a net basis.`,
        });
      }
    }
  }

  // 6. Stablecoin / crypto / sanctions-affected rails carry an on-canvas warning.
  if (EMERGING.test(rails)) {
    if (!hasRiskAnnotation(flow)) {
      out.push({
        trap: "emerging-rail-warning",
        message: "Stablecoin, crypto or sanctions-affected rail without an on-canvas warning.",
      });
    }
  }

  // 7. A fintech / program manager is not the issuer when a bank issues.
  const bankIssuer = flow.nodes.some(
    (n) => n.type === "institution" && /\b(sponsor|issuing) bank\b|issuer of record/i.test(text(n.label, n.description)),
  );
  if (bankIssuer) {
    for (const n of flow.nodes) {
      if (n.subtype !== "fintech") continue;
      if (/\bissuer\b/i.test(n.label) && !/program|manager|not the issuer/i.test(text(n.label, n.description))) {
        out.push({ trap: "fintech-not-issuer", targetId: n.id, message: `${n.label} is labelled issuer, but the sponsor bank is the issuer of record.` });
      }
    }
  }

  // 8. Interac e-Transfer does not settle in ACSS: Interac computes bilateral
  // positions and the banks settle them over Lynx by the next business day
  // (Interac e-Transfer PPS self-assessment, as at 30 Apr 2026). ACSS is
  // Interac Debit's, AFT's and cheques' clearing system.
  if (ETRANSFER.test(text(flow.metadata.title, ...flow.metadata.primaryRails, ...flow.edges.map((e) => e.rail)))) {
    for (const e of settlementEdges) {
      // affirms(): "deferred bilateral, not ACSS" is the correct claim, not
      // the error (2026-10-01 live run: that description was flagged).
      if (affirms(/\bACSS\b/i, text(e.rail, e.label, e.description))) {
        out.push({
          trap: "etransfer-not-acss",
          targetId: e.id,
          message: `Interac e-Transfer settles deferred bilateral over Lynx by the next business day, not in ACSS, but "${e.label ?? e.id}" says ACSS. Set its rail to "Lynx".`,
        });
      }
    }
  }

  // 9. No orphan parties. At the standard and full detail levels (the levels a
  // flow opens at) every leg is drawn, so a party with no leg at all reads as a
  // box floating on the canvas. Overview ghosts leg-less infrastructure on
  // purpose (layout.ts applyGhosting), so only the full edge set counts here.
  // Pure context (a regulator, rulebook owner, overseer) may stand alone.
  const touched = new Set(flow.edges.flatMap((e) => [e.source, e.target]));
  for (const n of flow.nodes) {
    if (touched.has(n.id)) continue;
    if (CONTEXT_ONLY_LABEL.test(n.label.trim()) || /regulat|overs(ee|ight)|rulebook/i.test(n.subtype ?? "")) continue;
    out.push({
      trap: "orphan-node",
      targetId: n.id,
      message: `"${n.label}" is drawn but no leg connects it to the flow.`,
    });
  }

  // 10. On-chain path. The chain is a shared ledger, not a stop: an on-chain
  // leg into a chain / validator node must continue to the receiving wallet
  // (an off-ramp, merchant or payee). And a stablecoin issuer mints and burns
  // against fiat; its leg is a mint or burn, never the payment itself.
  for (const n of flow.nodes) {
    if (!isChainNode(n)) continue;
    const moneyIn = flow.edges.some((e) => e.target === n.id && isMoneyEdge(e) && e.type !== "fee");
    const moneyOut = flow.edges.some((e) => e.source === n.id && isMoneyEdge(e) && e.type !== "fee");
    if (moneyIn && !moneyOut) {
      out.push({ trap: "onchain-path", targetId: n.id, message: `The on-chain transfer stops at "${n.label}"; draw it on to the receiving wallet (the off-ramp, merchant or payee).` });
    }
  }
  if (cryptoRailKind(flow) === "stablecoin") {
    for (const e of flow.edges) {
      const src = nodes.get(e.source);
      if (!src || !STABLECOIN_ISSUER.test(src.label) || !isMoneyEdge(e) || e.type === "fee") continue;
      if (/USDC|USDT|PYUSD|token|stablecoin|on-?chain|ERC/i.test(edgeText(e)) && !/\b(mint|burn|redeem|redemption|issu(e|ed|es|ance|ing))/i.test(text(e.label, e.description))) {
        out.push({ trap: "onchain-path", targetId: e.id, message: `"${e.label ?? e.id}" comes from the stablecoin issuer; label it as a mint (or a burn on redemption), not as the payment.` });
      }
    }
  }

  out.push(...checkReviewTraps(flow));
  out.push(...checkRound3Traps(flow));
  out.push(...checkForeignBankAtFed(flow));
  out.push(...checkClearingDirection(flow));
  out.push(...checkSecuritiesPath(flow));
  return out;
}

/**
 * Securities purchases (2026-10-01, ETF KB doc). An exchange or ATS matches
 * orders and reports trades; it never holds or moves the cash or the units
 * (the clearing house nets, the depository books the units, the banks settle
 * the cash). And a retail ETF buy is a secondary-market trade: the investor's
 * money never goes to the ETF manager, which deals only with designated
 * brokers / authorized participants. Fees paid to either are not principal.
 */
const SECURITIES_VENUE =
  /\b(TSXV?|Toronto Stock Exchange|NYSE|Nasdaq|Cboe|NEO Exchange|stock exchanges?|securities exchanges?|exchange or ATS|ATS|alternative trading systems?|trading venues?)\b/i;
const NOT_SECURITIES_VENUE = /crypto|digital[- ]asset|bitcoin|stablecoin|\bUSDC\b|foreign exchange|\bFX\b|currency exchange|settlement account|\bbank\b/i;
export const isSecuritiesVenue = (n: FoFNode) =>
  (n.type === "institution" || n.type === "intermediary") && SECURITIES_VENUE.test(n.label) && !NOT_SECURITIES_VENUE.test(n.label);
const ETF_MANAGER = /\b(ETF|fund)\s+(manager|sponsor|provider|issuer|company)\b|\basset manager\b/i;
const PRIMARY_DEALER = /authori[sz]ed participant|designated broker|market maker|\bAP\b|dealer|broker|custodian/i;
const RETAIL_PAYER = /\b(investor|client|customer|retail|individual|you)\b/i;

function checkSecuritiesPath(flow: FlowOfFunds): TrapViolation[] {
  const out: TrapViolation[] = [];
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  for (const e of flow.edges) {
    if (!isMoneyEdge(e) || e.type === "fee" || e.type === "interchange") continue;
    const src = nodes.get(e.source);
    const dst = nodes.get(e.target);
    const venue = [src, dst].find((n): n is FoFNode => !!n && isSecuritiesVenue(n));
    if (venue) {
      out.push({ trap: "securities-path", targetId: e.id, message: `Money leg "${e.label ?? e.id}" runs through ${venue.label}, but an exchange or ATS only matches orders and reports trades; the clearing house nets, the depository moves the units and the banks settle the cash.` });
      continue;
    }
    if (
      src && dst && ETF_MANAGER.test(dst.label) &&
      (src.type === "endpoint" || RETAIL_PAYER.test(src.label)) && !PRIMARY_DEALER.test(src.label)
    ) {
      out.push({ trap: "securities-path", targetId: e.id, message: `Money leg "${e.label ?? e.id}" pays ${dst.label} directly, but an investor buys ETF units from another investor through a dealer; only designated brokers / authorized participants create units with the manager.` });
    }
  }
  return out;
}

export const CHAIN_NODE = /\b(blockchain|ethereum|solana|polygon|base (network|chain)|(bitcoin|ethereum|solana|polygon|tron|stellar) (network|blockchain|chain|mainnet)|xrp ledger|xrpl|validators?|miners?|mining pool|on-?chain network)\b/i;
/** A chain or its validators/miners drawn as a node, not a wallet, exchange
 *  or ramp that merely names its chain ("Off-ramp wallet (Ethereum)"). */
export const isChainNode = (n: FoFNode) =>
  n.type !== "endpoint" && CHAIN_NODE.test(n.label) && !/\bwallets?\b|exchange|off-?ramp|on-?ramp|custod|\bPSP\b|processor/i.test(n.label);
const STABLECOIN_ISSUER = /\b(circle|paxos|tether)\b|stablecoin issuer|\bissuer\b.*\b(usdc|usdt|pyusd|stablecoin)|\b(usdc|usdt|pyusd|stablecoin)\b.*\bissuer\b/i;

/** Rulebook / oversight bodies that may stand alone as context. A settlement
 *  SYSTEM (ACSS, Lynx) or venue is not one: it must carry a leg. */
const CONTEXT_ONLY_LABEL =
  /^(the )?(bank of canada|federal reserve( board| system)?|bank of england|ecb|european central bank|rbi|reserve bank of india|banco central do brasil|bcb|nacha|osfi|fintrac|fcac|cfpb|occ|fdic|ofac|fincen|interac corp|visa rules|card network rules|epc|european payments council)( \([^)]*\))?$|\b(regulator|rulebook|oversight|overseer|supervisor|directory|confirmation of payee|verification of payee)\b/i;

const ETRANSFER = /e-?Transfer/i;

/** A leg that says it is a book transfer inside one bank. */
export const SAME_BANK_BOOK = /\bsame[- ](bank|institution)\b|\bon-us\b|\bintra-?bank\b|\binternal (book )?transfer\b/i;

/** Banks that hold a customer's account in this flow: institutions (not an
 *  operator, a messaging network, a card switch or a central-bank venue) with
 *  a principal money leg to or from an endpoint. */
export function depositBanks(flow: FlowOfFunds): FoFNode[] {
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  const principal = (e: FoFEdge) =>
    isMoneyEdge(e) && e.type !== "fee" && e.type !== "interchange" && e.type !== "refund" && e.type !== "chargeback" && !e.layers?.includes("exception");
  return flow.nodes.filter(
    (b) =>
      b.type === "institution" &&
      !isMessagingOnlyNode(b) &&
      !isPrivateOperatorNode(b) &&
      !isCentralBankVenue(b) &&
      !isCardSwitch(b) &&
      flow.edges.some((e) => principal(e) && ((e.source === b.id && nodes.get(e.target)?.type === "endpoint") || (e.target === b.id && nodes.get(e.source)?.type === "endpoint"))),
  );
}

/** On-us: one bank holds both parties' accounts and a money leg says it
 *  moves the money by book transfer on that bank's own ledger. That leg is
 *  where the payment settles; there is nothing interbank to draw. */
export function onUsBookTransfer(flow: FlowOfFunds): boolean {
  const banks = depositBanks(flow);
  if (banks.length !== 1) return false;
  const bank = banks[0].id;
  return flow.edges.some(
    (e) => isMoneyEdge(e) && (e.source === bank || e.target === bank) && SAME_BANK_BOOK.test(text(e.rail, e.label, e.description)),
  );
}

// ---------------------------------------------------------------------------
// 2026-09-25 expert review, step 4: nine more invariants. Same posture as the
// traps above: explicit, recognisable claims only; silence is not proof.
// ---------------------------------------------------------------------------

const nodeText = (n: FoFNode) => text(n.label, n.subtype, n.description);
const NEGATION = /\b(not|no|never|nor|without|isn't|aren't|neither)\b/i;
/** True when `re` matches `t` and the words just before the match do not negate it. */
function affirms(re: RegExp, t: string): boolean {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  for (const m of t.matchAll(g)) {
    const before = t.slice(Math.max(0, m.index - 50), m.index).split(/[.;]/).pop() ?? "";
    if (!NEGATION.test(before) && !NEGATION.test(m[0])) return true;
  }
  return false;
}

/** Operator vs overseer. `wrong` names a body that does NOT operate `system`. */
const OPERATORS: { system: string; operator: string; wrong: string; overseer?: string }[] = [
  { system: "Lynx|ACSS|RTR|Real-Time Rail", operator: "Payments Canada", wrong: "Bank of Canada|BoC", overseer: "the Bank of Canada oversees it and holds the settlement accounts" },
  { system: "FedNow|Fedwire|FedACH", operator: "the Federal Reserve", wrong: "The Clearing House|TCH|Nacha" },
  { system: "RTP|CHIPS", operator: "The Clearing House", wrong: "Federal Reserve|the Fed|Fed" },
  { system: "ACH", operator: "FedACH or EPN (Nacha writes the rules only)", wrong: "Nacha" },
  { system: "Faster Payments|FPS", operator: "Pay.UK", wrong: "Bank of England|BoE", overseer: "the Bank of England supervises it and provides settlement" },
  { system: "CHAPS", operator: "the Bank of England", wrong: "Pay\\.?UK" },
  { system: "UPI", operator: "NPCI", wrong: "RBI|Reserve Bank of India", overseer: "the RBI regulates it and holds the settlement accounts" },
  // 2026-10-01 country docs.
  { system: "NPP|New Payments Platform|Osko|PayTo", operator: "NPP Australia (part of Australian Payments Plus)", wrong: "Reserve Bank of Australia|RBA", overseer: "the RBA settles each payment in its Fast Settlement Service" },
  { system: "InstaPay", operator: "BancNet (now PNPI), under PPMI scheme rules", wrong: "Bangko Sentral ng Pilipinas|Bangko Sentral|BSP", overseer: "the BSP oversees it and settles positions in PhilPaSSplus" },
  { system: "PESONet", operator: "PCHC (now PNPI), under PPMI scheme rules", wrong: "Bangko Sentral ng Pilipinas|Bangko Sentral|BSP", overseer: "the BSP oversees it and settles positions in PhilPaSSplus" },
];
function operatorClaims(t: string, sys: string, wrong: string): boolean {
  const S = `(?:${sys})`;
  const W = `(?:${wrong})`;
  const patterns = [
    // "the Bank of Canada operates Lynx", "Nacha, which operates the ACH network"
    new RegExp(`\\b${W}\\b[^.;]{0,20}\\b(operates|runs|is the operator of)\\b[^.;,]{0,40}\\b${S}\\b`, "i"),
    // "Lynx, operated by the Bank of Canada"
    new RegExp(`\\b${S}\\b[^.;]{0,60}\\b(operated|run)\\s+by\\s+(the\\s+)?${W}\\b`, "i"),
    // "Lynx (Bank of Canada)", "ACH operator (Nacha)"
    new RegExp(`\\b${S}(\\s+(operator|network|service|system|switch|scheme))?\\s*\\(\\s*(the\\s+)?${W}\\s*\\)`, "i"),
    // "Bank of Canada Lynx", "Fed RTP", "Nacha ACH operator" (not "... settlement accounts")
    new RegExp(`\\b${W}(?:'s)?\\s+${S}\\b(?!\\s+(rules?|rulebook|settle\\w*|accounts?|reserves?|oversight|master))`, "i"),
  ];
  return patterns.some((re) => affirms(re, t));
}

/** Plain corrections for every wrong operator claim in `t` ("Payments Canada
    operates Lynx; the Bank of Canada oversees it and holds the settlement
    accounts."). Used on the canvas text and on the chat reply. */
export function operatorCorrections(t: string): string[] {
  return operatorCorrectionsWith(OPERATORS, t);
}

/** operatorCorrections over a given table (the KB fact-sheet equivalence gate
    compares the hand-kept OPERATORS with the sheet-generated one). */
export function operatorCorrectionsWith(table: ReadonlyArray<{ system: string; operator: string; wrong: string; overseer?: string }>, t: string): string[] {
  const out: string[] = [];
  for (const o of table) {
    if (!operatorClaims(t, o.system, o.wrong)) continue;
    const sys = new RegExp(`\\b(${o.system})\\b`, "i").exec(t)?.[1] ?? o.system.split("|")[0];
    const who = o.operator.charAt(0).toUpperCase() + o.operator.slice(1);
    out.push(`${who} operates ${sys}${o.overseer ? `; ${o.overseer}` : ""}.`);
  }
  return out;
}

/** Instant credit-push rails: no reversal or chargeback money leg. UPI is only
    held to "no chargeback" (it has deemed/auto reversals of failed debits). */
const INSTANT_PUSH = /FedNow|\bRTP\b|\bPix\b|\bSPI\b|SCT Inst|SEPA Instant|\bTIPS\b|\bRT1\b|Faster Payments|\bFPS\b|e-?Transfer/i;
const REVERSAL = /\b(revers(?:al|als|ed|es|e)|charge-?backs?|claw-?backs?|pull(?:ed|s)? back|debit(?:ed)? back)\b/i;
const NEW_PAYMENT = /\bnew (credit|payment|transfer|push)\b|pacs\.004|camt\.056|request(s|ed)? (for |to )?(a )?(return|refund)|\bno reversal|\bnot a reversal|irrevocable/i;

/** SWIFT, RTGS and settlement systems: FX never happens inside them. Card
    networks are deliberately NOT listed: Visa and Mastercard convert currency
    in clearing and settlement for cross-border card transactions. */
const NETWORK_SYSTEM = /\bSWIFT\b|\bgpi\b|Fedwire|\bCHIPS\b|\bLynx\b|\bACSS\b|\bRTR\b|\bCHAPS\b|\bRTGS\b|\bT2\b|TARGET2?|\bTIPS\b|\bRT1\b|FedNow|\bRTP\b|\bSPI\b|Faster Payment|\bNPCI\b|\bUPI switch\b|\bInterac\b/i;
const RTGS_OR_SWIFT = /\bSWIFT\b|\bRTGS\b|Fedwire|\bCHIPS\b|\bLynx\b|\bCHAPS\b|\bTIPS\b|\bT2\b|TARGET2?\b/i;
const FX_WORD = /\bFX\b|\bforeign exchange\b|\bconver(?:t|ts|ted|ting|sion)\b/i;
const FX_ELSEWHERE =
  /\b(after|before|already|following)\b[^.;]{0,25}\b(FX|conver\w*)|\b(FX|conver\w*|exchange)\b[^.;]{0,40}\b(at|by) (the|its|a|their|our)\b[^.;]{0,25}\b(bank|operator|MTO|desk|provider|off-?ramp|on-?ramp|correspondent)\b/i;
const FX_CLAIM = /\bFX (conversion|desk|rate|leg)\b|\bforeign exchange\b|\bcurrency conversion\b|\bconvert(s|ed|ing)?\b[^.;]{0,20}\b(to|into|from)\b|\b[A-Z]{3}\s?(->|→|to)\s?[A-Z]{3} conversion\b/i;

/** Central-bank settlement venues a processor cannot hold an account at.
    Excluded on purpose: Banco Central do Brasil (licensed payment institutions
    hold PI accounts directly) and the Bank of England (non-bank PSPs have held
    RTGS settlement accounts since 2018). */
const CB_VENUE = /bank of canada|federal reserve|\bfed\b|fed (master|settlement)|central bank|\becb\b|\brbi\b|reserve bank of india|\blynx\b|\bacss\b|payments canada/i;
const CB_EXEMPT = /banco central|\bbcb\b|\bspi\b|conta pi|\bPI account|bank of england|\bboe\b/i;
const NON_BANK = /processor|gateway|\bpsp\b|payfac|payment facilitator|fintech|program manager|money transmitter|\bMTO\b|remittance|exchange|wallet|neobank/i;

/** Balances that are claims on a non-bank, never insured deposits. */
const STORED_VALUE = /stablecoin|\bUSDC\b|\bUSDT\b|tether|PYUSD|\bXRP\b|\bwallet\b|stored[- ]value|e-?money|\bMTO\b|money transfer operator|remittance (provider|company|operator|app)|\bWise\b|Remitly|Western Union|crypto|exchange|\bGCash\b/i;
const INSURED = /\b(FDIC|CDIC|FSCS|PDIC)[- ](insured|protected|covered)\b|\binsured deposits?\b|\bdeposit[- ]insur(ed|ance)\b|\bcovered by (FDIC|CDIC|FSCS|PDIC)\b/i;

/** A settlement leg (or a note on it) saying its amount is net of interchange:
 *  a beginner flow may fold interchange into scheme settlement this way. */
export const NET_OF_INTERCHANGE =
  /\bnet of (the )?(cross-border |domestic )?interchange\b|\binterchange (is |was |gets )?(netted|deducted|retained)\b|\b(less|minus) (the )?interchange\b/i;
const PLACEHOLDER = /\$\s?X+\b|\bX{3,}\b|\[amount\]|\{amount\}|\bTBD\b|\$\s?\?+/i;
const NET_OF = /\bnet of (the )?(interchange|fees|MDR|merchant discount|the merchant discount)\b/i;
const RATE = /\b\d+(\.\d+)?\s?%/;
const ILLUSTRATIVE = /illustrative|example|e\.g\.|typical|approx|around|about|~|varies|average|\bavg\b|for instance/i;

/** The processor-central-bank pairs on one leg: a settlement leg between a
 *  non-bank (processor, PSP, fintech, MTO) and a central-bank venue it cannot
 *  hold an account at. Shared by the trap and its deterministic fix. */
export function processorAtCentralBank(e: FoFEdge, nodes: Map<string, FoFNode>): { party: FoFNode; venue: FoFNode }[] {
  if (!(e.type === "settlement" || e.layers?.includes("settlement"))) return [];
  const s = nodes.get(e.source);
  const t = nodes.get(e.target);
  if (!s || !t) return [];
  const out: { party: FoFNode; venue: FoFNode }[] = [];
  for (const [party, venue] of [[s, t], [t, s]] as const) {
    const nonBank = party.type === "intermediary" || NON_BANK.test(text(party.label, party.subtype));
    if (!nonBank || /\bbank\b/i.test(party.label) || party.type === "treasury") continue;
    if (CB_VENUE.test(venue.label) && !CB_EXEMPT.test(venue.label)) out.push({ party, venue });
  }
  return out;
}

/** A central-bank settlement venue (Bank of Canada, the Fed, Lynx, ACSS ...). */
export const isCentralBankVenue = (n: FoFNode) => CB_VENUE.test(n.label) && !CB_EXEMPT.test(n.label);

function checkReviewTraps(flow: FlowOfFunds): TrapViolation[] {
  const out: TrapViolation[] = [];
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));

  // R1. Operator vs overseer.
  for (const n of flow.nodes) {
    const t = nodeText(n);
    for (const o of OPERATORS) {
      if (operatorClaims(t, o.system, o.wrong)) {
        const sys = new RegExp(`\\b(${o.system})\\b`, "i").exec(t)?.[1] ?? o.system.split("|")[0];
        out.push({
          trap: "operator-overseer",
          targetId: n.id,
          message: `"${n.label}" names the wrong operator for ${sys}: ${o.operator} operates it${o.overseer ? `; ${o.overseer}` : ""}.`,
        });
        break;
      }
    }
  }

  // R1b. The same claim in a leg's words, a note, or the flow's own
  // description (release gate 2026-09-26: "the Bank of Canada operates Lynx"
  // in text, not a label).
  const claimsIn: Array<[string | undefined, string]> = [
    ...flow.edges.map((e) => [e.id, text(e.label, e.description)] as [string, string]),
    ...(flow.annotations ?? []).map((a) => [a.id, a.text ?? ""] as [string, string]),
    [undefined, text(flow.metadata.description, flow.metadata.narrative)],
  ];
  for (const [id, t] of claimsIn) {
    const fix = operatorCorrections(t)[0];
    if (fix) out.push({ trap: "operator-overseer", targetId: id, message: `The text names the wrong operator: ${fix}` });
  }

  // R2. Instant credit-push rails have no reversal or chargeback money leg.
  for (const e of flow.edges) {
    if (edgeMoves(e) === "message") continue;
    const t = text(e.label, e.description);
    const upi = /\bUPI\b/i.test(e.rail);
    if (!(INSTANT_PUSH.test(e.rail) || upi)) continue;
    const reversal = e.type === "chargeback" || (!upi && REVERSAL.test(t) && !NEW_PAYMENT.test(t));
    if (reversal) {
      out.push({
        trap: "instant-no-reversal",
        targetId: e.id,
        message: `"${e.label ?? e.id}" draws a reversal or chargeback on ${e.rail}, an instant credit-push rail: payments are irrevocable, and a return is a new payment back (or a request for one).`,
      });
    }
  }

  // R3. A nostro / vostro is an account, never a party.
  for (const n of flow.nodes) {
    const bare = n.label.replace(/\([^)]*\)/g, " ");
    if (/\b(nostro|vostro)\b/i.test(bare)) {
      out.push({
        trap: "nostro-as-party",
        targetId: n.id,
        message: `"${n.label}" is drawn as a party, but a nostro (vostro to the correspondent) is one account AT the correspondent bank. Fold it into the correspondent and say so in its description.`,
      });
    }
  }

  // R4. FX happens at a bank or a money transfer operator, never inside SWIFT or a settlement system.
  for (const n of flow.nodes) {
    if (n.type === "endpoint" || !NETWORK_SYSTEM.test(n.label) || /\bbank\b/i.test(n.label)) continue;
    if (affirms(FX_CLAIM, text(n.label, n.description))) {
      out.push({ trap: "fx-in-network", targetId: n.id, message: `"${n.label}" is described as converting currency, but FX happens at a bank or a money transfer operator, never inside SWIFT or a settlement system.` });
    }
  }
  for (const e of flow.edges) {
    if (!RTGS_OR_SWIFT.test(e.rail)) continue;
    const t = text(e.label, e.description);
    // 2026-09-26 final review (xb-mto-expert): an MTO rebalancing leg drawn as
    // "FX" on Fedwire. On an RTGS leg (one currency, bank to bank) any FX or
    // conversion word counts, unless the leg says the conversion happened
    // elsewhere ("after FX at the bank"). SWIFT legs keep the explicit claim
    // only: their text often names where the FX happens.
    const rtgs = RTGS_OR_SWIFT.test(e.rail.replace(/\bSWIFT\b/gi, ""));
    if (affirms(FX_CLAIM, t) || (rtgs && affirms(FX_WORD, t) && !FX_ELSEWHERE.test(t))) {
      out.push({ trap: "fx-in-network", targetId: e.id, message: `"${e.label ?? e.id}" converts currency on ${e.rail}, but FX happens at a bank or a money transfer operator, never inside SWIFT or a settlement system. Draw the conversion at the bank.` });
    }
  }

  // R5. A processor / PSP / fintech never settles directly at a central bank.
  for (const e of flow.edges) {
    for (const { party, venue } of processorAtCentralBank(e, nodes)) {
      out.push({
        trap: "processor-central-bank",
        targetId: e.id,
        message: `Edge "${e.id}" settles ${party.label} directly at ${venue.label}. A processor holds no central-bank settlement account: its acquiring, sponsor or settlement bank (a direct participant, its settlement agent) settles there and pays it. Route the settlement leg to that bank, adding the bank if none is drawn, and draw the bank paying ${party.label}.`,
      });
    }
  }

  // R6. Wallet / MTO / stablecoin balances are claims, not insured deposits.
  for (const n of flow.nodes) {
    const t = nodeText(n);
    const storedValue =
      (STORED_VALUE.test(t) || n.custody?.kind === "wallet" || n.custody?.moneyKind === "e-money" || n.custody?.moneyKind === "on-chain") &&
      !/\bbank\b|\bFBO\b|for[- ]benefit[- ]of/i.test(n.label);
    if (!storedValue) continue;
    const claim = text(n.description, n.custody?.protection);
    if (affirms(INSURED, claim) && !/pass-?through/i.test(claim)) {
      out.push({ trap: "claim-not-deposit", targetId: n.id, message: `"${n.label}" is described as an insured deposit, but a wallet, money-transfer or stablecoin balance is a claim on the provider or issuer, not a deposit-insured bank account.` });
    }
  }
  for (const a of flow.annotations ?? []) {
    for (const sentence of (a.text ?? "").split(/(?<=[.;])\s+/)) {
      if (STORED_VALUE.test(sentence) && affirms(INSURED, sentence) && !/pass-?through/i.test(sentence)) {
        out.push({ trap: "claim-not-deposit", targetId: a.id, message: `A note says a wallet, money-transfer or stablecoin balance is deposit-insured; it is a claim on the provider or issuer, not an insured deposit.` });
        break;
      }
    }
  }

  // R7. Amounts are consistent money.
  const gross = Math.max(
    0,
    ...flow.edges
      .filter((e) => e.amount?.unit === "fixed" && !["settlement", "fee", "interchange"].includes(e.type) && !e.layers?.includes("settlement"))
      .map((e) => e.amount!.value),
  );
  for (const e of flow.edges) {
    const t = text(e.label, e.description);
    const money = edgeMoves(e) !== "message";
    // Only check an explicit formula on the same edge. This avoids guessing
    // whether a scheme's daily net position covers more than this purchase.
    const interchangeClaim = /\b(CAD|USD)\s*(\d+(?:\.\d{1,2})?)\s+interchange\b.{0,40}?\b(\d+(?:\.\d+)?)\s*%\s+of\s+\1\s*(\d+(?:\.\d{1,2})?)\b/i.exec(t);
    if (interchangeClaim) {
      const stated = Number(interchangeClaim[2]);
      const rate = Number(interchangeClaim[3]);
      const purchase = Number(interchangeClaim[4]);
      const expected = Math.round(purchase * rate) / 100;
      if (Math.abs(stated - expected) > 0.01) {
        out.push({ trap: "amounts", targetId: e.id, message: `"${e.label ?? e.id}" says ${interchangeClaim[1]} ${stated.toFixed(2)} interchange is ${rate}% of ${interchangeClaim[1]} ${purchase.toFixed(2)}, but that rate gives ${interchangeClaim[1]} ${expected.toFixed(2)}. Recalculate the fee and any net settlement amount, or omit the illustrative numbers.` });
      }
    }
    if (money && e.amount?.unit === "fixed" && e.amount.value <= 0) {
      out.push({ trap: "amounts", targetId: e.id, message: `"${e.label ?? e.id}" carries an amount of ${e.amount.value}; a placeholder is not money. Give a real amount or leave it out.` });
    }
    if (money && PLACEHOLDER.test(t)) {
      out.push({ trap: "amounts", targetId: e.id, message: `"${e.label ?? e.id}" shows a placeholder amount; give a real (illustrative) amount or leave it out.` });
    }
    const isSettlement = e.type === "settlement" || !!e.layers?.includes("settlement");
    if (isSettlement && NET_OF.test(t) && e.amount?.unit === "fixed" && gross > 0 && e.amount.value >= gross) {
      out.push({ trap: "amounts", targetId: e.id, message: `"${e.label ?? e.id}" says it settles net of interchange but carries the full ${gross} purchase amount; the net figure is lower.` });
    }
    if ((e.type === "interchange" || (e.type === "fee" && /interchange/i.test(t))) && (RATE.test(t) || e.amount?.unit === "percent") && !ILLUSTRATIVE.test(text(t, e.timing))) {
      out.push({ trap: "amounts", targetId: e.id, message: `"${e.label ?? e.id}" shows an interchange rate without saying it is illustrative; real rates vary by card, merchant and region. Label it "illustrative".` });
    }
  }

  // R8. Presentation: a leg is drawn exactly as what it carries, and nothing
  // drawn as money touches a messaging-only operator (message edges are never
  // rendered as money). Fees paid TO an operator are real money and exempt.
  const looks = edgeLooks(flow.edges);
  const mismatched = new Set(lookMismatches(flow.edges, looks));
  for (const e of flow.edges) {
    const look = looks.get(e.id)!;
    if (mismatched.has(e.id)) {
      out.push({ trap: "message-drawn-as-money", targetId: e.id, message: `"${e.label ?? e.id}" is drawn in a style that disagrees with what it carries.` });
      continue;
    }
    if (look.message || MONEY_TYPES.has(e.type) || e.type === "fee" || e.type === "interchange") continue;
    const touches = [e.source, e.target].map((id) => nodes.get(id)).find((n) => n && isMessagingOnlyNode(n));
    if (touches) {
      out.push({
        trap: "message-drawn-as-money",
        targetId: e.id,
        message: `"${e.label ?? e.id}" to or from ${touches.label} is tagged and drawn as money, but ${touches.label} only carries messages. Tag it as a message.`,
      });
    }
  }

  // R9. A Mastercard flow never wears Visa's settlement labels.
  const railsText = flowRailText(flow);
  if (/Mastercard|Banknet/i.test(railsText) && !/\bVisa\b|VisaNet/i.test(railsText)) {
    for (const n of flow.nodes) {
      if (/\bVisa\b|VisaNet|\bVSS\b/i.test(n.label)) {
        out.push({ trap: "card-brand-mismatch", targetId: n.id, message: `"${n.label}" carries a Visa label on a Mastercard flow; Mastercard settles through its own settlement service and the members' settlement banks. Relabel it "Mastercard settlement".` });
      }
    }
  }

  // R10. Notes never claim something is drawn or not drawn contrary to the flow.
  for (const a of flow.annotations ?? []) {
    if (!["assumption", "note", "callout", "warning"].includes(a.type)) continue;
    const c = drawnContradictions(flow, a.text ?? "")[0];
    if (c) {
      out.push({
        trap: "prose-contradicts-diagram",
        targetId: a.id,
        message: `Note "${a.id}" says ${c.topic} ${c.says === "drawn" ? "are drawn, but none is" : "are not drawn, but the flow draws them"}. Make the note match the diagram.`,
      });
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// 2026-09-26 QA round 3: five more invariants, same posture (explicit,
// recognisable claims only).
// ---------------------------------------------------------------------------

/** The one currency each domestic rail moves. Cross-border and multi-currency
    rails (SWIFT, cards, stablecoins, book transfers) are deliberately absent. */
export const RAIL_CURRENCY: ReadonlyArray<[RegExp, string]> = [
  [/\bSPEI\b/i, "MXN"],
  // 2026-10-01 country docs. InstaPay is also Egypt's instant rail (below):
  // a rail string that says Egypt is EGP, not PHP.
  [/^(?!.*\b(Egypt|IPN)\b).*InstaPay|PESONet|PhilPaSS|\bGCash\b|\bMaya\b/i, "PHP"],
  // 2026-10-02 remittance corridors: the payout channels the corridors doc
  // names (a Bangladesh payout leg was tagged EUR).
  [/\bBEFTN\b|\bBD-?RTGS\b|\bNPSB\b|\bbKash\b|\bNagad\b/i, "BDT"],
  [/\bRaast\b|JazzCash|Easypaisa/i, "PKR"],
  [/\bNIP\b|\bNIBSS\b/i, "NGN"],
  [/\bNAPAS\b/i, "VND"],
  [/\bIPN\b|InstaPay\W*Egypt|Egypt\W*InstaPay/i, "EGP"],
  [/\bNPP\b|\bOsko\b|\bPayTo\b|\bBECS\b/i, "AUD"],
  [/PayShap|\bRTC\b|\bSAMOS\b/i, "ZAR"],
  [/\bPix\b|\bSPI\b/i, "BRL"],
  [/\bUPI\b|\bIMPS\b|\bNEFT\b/i, "INR"],
  [/e-?Transfer|\bInterac\b|\bEFT\b|\bAFT\b|\bLynx\b|\bPAD\b/i, "CAD"],
  [/\bSEPA\b|\bSCT\b|\bTIPS\b|\bT2\b|TARGET2?/i, "EUR"],
  [/Faster Payments|\bFPS\b|\bCHAPS\b|\bBacs\b/i, "GBP"],
  [/\bACH\b|FedNow|\bRTP\b|Fedwire|\bCHIPS\b/i, "USD"],
];
/** The currency a rail moves, or null when it is not a single domestic rail
    (a stablecoin or card leg, or "Pix, bank transfer, or NEFT"). */
export function railCurrency(rail: string, current?: string): string | null {
  return railCurrencyWith(RAIL_CURRENCY, rail, current);
}

/** railCurrency over a given table (used by the KB fact-sheet equivalence gate). */
export function railCurrencyWith(table: ReadonlyArray<readonly [RegExp, string]>, rail: string, current?: string): string | null {
  if (/USDC|USDT|stablecoin|on-?chain|crypto|\bcard\b|Visa|Mastercard/i.test(rail)) return null;
  // A bare "InstaPay" is the Philippine rail or Egypt's: a leg already in EGP
  // is the Egyptian one, never "repaired" to PHP.
  if (current === "EGP" && /InstaPay/i.test(rail) && !/PESONet|PhilPaSS|GCash|Maya/i.test(rail)) return "EGP";
  const hits = new Set(table.filter(([re]) => re.test(rail)).map(([, c]) => c));
  return hits.size === 1 ? [...hits][0] : null;
}
/** Every known currency code (CURRENCY_OPTIONS), as a word in a leg's label. Global:
    use with matchAll / match. */
export const CURRENCY_CODE = new RegExp(`\\b(${CURRENCY_OPTIONS.join("|")})\\b`, "g");

/** A money transfer operator / remittance service, by name or subtype. */
const TRANSFER_SERVICE = /transfer service|money transfer|\bMTO\b|\bIMTO\b|remittance (service|provider|company|operator|app)|\bWise\b|Remitly|Western Union|MoneyGram|WorldRemit|Xoom/i;

/** Two rail strings name the same rail: equal, or one a prefix of the other
    ("Interac" and "Interac e-Transfer"), ignoring case and punctuation. */
function sameRail(a: string, b: string): boolean {
  const k = (r: string) => r.toLowerCase().replace(/[^a-z0-9]/g, "");
  const [x, y] = [k(a), k(b)];
  return !!x && !!y && (x.startsWith(y) || y.startsWith(x));
}

/** An account drawn as its own box. Settlement, reserve, master and joint
    accounts are real venues (treasury nodes) and stay; nostros have their own
    trap. An FBO or custodial account is custody on the bank that holds it
    (prompt.ts, tools.ts add_node), so "FBO customer account" drawn as a box
    is this trap; a box named only as a pooled or FBO funds account (the
    curated references) is a drawing choice, not a wrong fact, and passes. */
const CUSTOMER_ACCOUNT = /\b(deposit|checking|chequing|current|savings|merchant|customer|bank) accounts?\b/i;
const VENUE_ACCOUNT = /settlement|reserve|master|joint|trust|escrow|nostro|vostro|prefund/i;
export function isAccountNode(n: FoFNode): boolean {
  return n.type !== "endpoint" && CUSTOMER_ACCOUNT.test(n.label) && !VENUE_ACCOUNT.test(n.label) && !/\bbank\b(?! accounts?)/i.test(n.label.replace(CUSTOMER_ACCOUNT, ""));
}

const ONRAMP = /on-?ramp|\bexchange\b|stablecoin issuer|\b(circle|paxos)\b/i;
const MERCHANT = /\b(merchant|store|shop|retailer|restaurant|caf[eé]|seller)\b/i;
const EXCEPTION = (e: FoFEdge) => ["refund", "chargeback"].includes(e.type) || !!e.layers?.includes("exception");

function checkRound3Traps(flow: FlowOfFunds): TrapViolation[] {
  const out: TrapViolation[] = [];
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  const moves = (e: FoFEdge) => edgeMoves(e);
  const carriesMoney = (e: FoFEdge) => moves(e) === "money" || moves(e) === "both";
  const carriesMessage = (e: FoFEdge) => moves(e) === "message" || moves(e) === "both";

  // Q1. The bank that credits the payee must receive the payment (QA: an RTP
  // receiving bank with nothing at all coming in). Either a message or a
  // money leg in is enough: reviewed flows legitimately show a Fedwire credit
  // with no separate message, or an FPS message with settlement drawn at the
  // central bank. On-us flows (the same bank also takes the payer's money)
  // are exempt.
  for (const b of flow.nodes) {
    if (b.type !== "institution" || isMessagingOnlyNode(b) || isPrivateOperatorNode(b)) continue;
    const creditsPayee = flow.edges.some((e) => e.source === b.id && nodes.get(e.target)?.type === "endpoint" && carriesMoney(e) && !EXCEPTION(e));
    if (!creditsPayee) continue;
    const inbound = flow.edges.filter((e) => e.target === b.id && e.source !== b.id);
    if (inbound.some((e) => nodes.get(e.source)?.type === "endpoint" && carriesMoney(e))) continue;
    if (inbound.some((e) => carriesMessage(e) || carriesMoney(e))) continue;
    out.push({
      trap: "receiving-bank-unfunded",
      targetId: b.id,
      message: `"${b.label}" credits the payee but receives nothing: draw the payment message and the settlement leg into it.`,
    });
  }

  // Q2. A leg's currency matches its rail and its own words (QA: the MXN
  // payout of a USDC sandwich tagged USD).
  for (const e of flow.edges) {
    if (moves(e) === "message" || moves(e) === "netted") continue;
    const railCur = railCurrency(e.rail, e.currency);
    // The leg's own label only: descriptions talk about the other side of
    // the conversion all the time.
    const named = /USDC|USDT|stablecoin|on-?chain/i.test(text(e.rail, e.label)) ? [] : [...new Set([...(e.label ?? "").matchAll(CURRENCY_CODE)].map((m) => m[1]))];
    const want = railCur ?? (named.length === 1 ? named[0] : null);
    if (want && e.currency && e.currency !== want) {
      out.push({
        trap: "currency-mismatch",
        targetId: e.id,
        message: `"${e.label ?? e.id}" is tagged ${e.currency}, but ${railCur ? `${e.rail} moves ${want}` : `its label says ${want}`}. Set its currency to ${want}.`,
      });
    }
  }

  // Q3. A message into a messaging-only network must come out the other side
  // (QA: the pacs.008 stopped at SWIFT; SWIFT is the carrier, not the
  // endpoint).
  for (const n of flow.nodes) {
    // A directory (DICT, Confirmation of Payee) answers a lookup; a rulebook
    // carries nothing. Only the switches and networks that relay a payment.
    if (!isMessagingOnlyNode(n) || /\bDICT\b|directory|payee|\bNacha\b|Early Warning/i.test(n.label)) continue;
    const outOf = flow.edges.filter((e) => e.source === n.id && carriesMessage(e));
    // 2026-10-02 remittance shape: the pay-in instruction ends at Interac
    // while the funding is drawn as its own money leg from the same payer
    // (the sender's bank) to the receiver: on the same rail, or to the
    // transfer service itself. That leg is where the payment lands, so the
    // instruction is not stranded.
    const deliveredByMoneyLeg = (m: FoFEdge) =>
      flow.edges.some((x) => {
        if (x.source !== m.source || x.target === n.id || !carriesMoney(x) || EXCEPTION(x)) return false;
        const to = nodes.get(x.target);
        return !!to && !isMessagingOnlyNode(to) && (sameRail(x.rail, m.rail) || TRANSFER_SERVICE.test(`${to.label} ${to.subtype ?? ""}`));
      });
    const into = flow.edges.filter((e) => e.target === n.id && carriesMessage(e) && !EXCEPTION(e) && !deliveredByMoneyLeg(e));
    if (into.length && !outOf.length) {
      out.push({
        trap: "message-ends-at-network",
        targetId: into[0].id,
        message: `"${into[0].label ?? into[0].id}" stops at ${n.label}, which only carries it: continue it from ${n.label} to the receiving bank.`,
      });
    }
  }

  // Q4. A customer's account is where its holder's money sits, not a party
  // (QA: an Interac Debit "Merchant deposit account" box). Same rule as
  // nostro-as-party.
  for (const n of flow.nodes) {
    if (!isAccountNode(n)) continue;
    out.push({
      trap: "account-as-party",
      targetId: n.id,
      message: `"${n.label}" is drawn as a party, but it is an account at a bank. Draw the bank that holds it (or fold it into its holder) and name the account in that party's description; an FBO or custodial account becomes custody on that bank (kind fbo-custodial).`,
    });
  }

  // Q5. An open-loop card purchase pays the merchant (release gate
  // cards-visa-beginner: no leg funding the merchant).
  const rails = flowRailText(flow);
  if (CARD_RAIL.test(rails) && !CLOSED_LOOP.test(text(rails, flow.metadata.description)) && flow.edges.some((e) => e.type === "authorization")) {
    const merchants = flow.nodes.filter((n) => n.type === "endpoint" && MERCHANT.test(text(n.label, n.subtype)));
    for (const m of merchants) {
      const paid = flow.edges.some((e) => e.target === m.id && carriesMoney(e) && !EXCEPTION(e));
      if (!paid) {
        out.push({
          trap: "merchant-unfunded",
          targetId: m.id,
          message: `"${m.label}" is never paid: draw the acquirer funding the merchant, net of the merchant discount fee.`,
        });
      }
    }
  }

  // Q6. Funding an on-ramp or exchange is a domestic bank payment (ACH or a
  // domestic wire), never "SWIFT" (QA: a USDC sandwich on-ramp tagged SWIFT).
  for (const e of flow.edges) {
    if (!carriesMoney(e) || !/\bSWIFT\b/i.test(e.rail)) continue;
    const ends = [nodes.get(e.source), nodes.get(e.target)];
    // A payer abroad funding the on-ramp by SWIFT is a real cross-border wire.
    if (ends[0]?.jurisdiction && ends[1]?.jurisdiction && ends[0].jurisdiction !== ends[1].jurisdiction) continue;
    if (ends.some((n) => n && ONRAMP.test(n.label))) {
      out.push({
        trap: "onramp-rail",
        targetId: e.id,
        message: `"${e.label ?? e.id}" funds the on-ramp over SWIFT, but that is a domestic bank payment: use ACH or a domestic wire (Fedwire for USD).`,
      });
    }
  }

  // Q7. A computation is not a payment (QA: Visa "Net positions calculated"
  // drawn as a money leg). The money moves on the settlement legs that follow.
  for (const e of flow.edges) {
    if (isComputationLeg(e)) {
      out.push({
        trap: "message-drawn-as-money",
        targetId: e.id,
        message: `"${e.label}" is a calculation, not a payment, but it is drawn as money. Make it a message; the money moves on the settlement legs.`,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2026-09-26 final review: a bank outside the US gets USD from the Fed.
// ---------------------------------------------------------------------------

/** The Federal Reserve as a settlement venue (its master accounts, Fedwire,
 *  or CHIPS drawn as a node), never a bank that merely holds an account. */
const FED_VENUE = /federal reserve|\bthe fed\b|^fed\b|\bfed (master|settlement|accounts?)\b|fedwire|\bFRB(NY)?\b|\bCHIPS\b|\bmaster accounts?\b/i;
const NOT_VENUE = /correspondent|beneficiary|sending|receiving|originating|\bFBO\b|\bjoint account/i;
export const isFedVenue = (n: FoFNode) => n.type !== "endpoint" && FED_VENUE.test(n.label) && !NOT_VENUE.test(n.label);
/** A US branch, agency or subsidiary, or an explicit master account, puts a
 *  foreign bank on Fedwire legitimately. */
const US_PRESENCE = /\b(U\.?S\.?|US|New York|NY|American|Miami|Chicago) (branch|agency|subsidiary|office)\b|\bmaster account\b|\bFed(eral Reserve)? account\b/i;
const FED_RAIL = /Fedwire|\bCHIPS\b|FedNow/i;

/** A bank (or other financial institution) outside the US: its own label names
 *  a place outside the US, or, with no place in the label, its country tag is
 *  not US. The label wins over the tag (the model copies the payer's country). */
export function isForeignBank(n: FoFNode): boolean {
  if (n.type === "endpoint" || n.type === "treasury" || isMessagingOnlyNode(n) || isFedVenue(n)) return false;
  const labelPlace = placeFor(n.label);
  const place = labelPlace !== undefined ? labelPlace : n.jurisdiction;
  if (place === undefined || place === "US") return false;
  return !US_PRESENCE.test(text(n.label, n.description));
}

/**
 * F1. Only banks with a Federal Reserve master account settle over Fedwire
 * (CHIPS: its participants, US-based). A bank outside the US without one (a
 * Vietnamese beneficiary bank) receives USD through its US correspondent:
 * Fedwire or CHIPS pays the correspondent, which credits the respondent's USD
 * account by book transfer (2026-09-26 final review: "the Vietnamese bank
 * receives USD from the Federal Reserve").
 */
function checkForeignBankAtFed(flow: FlowOfFunds): TrapViolation[] {
  const out: TrapViolation[] = [];
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  for (const e of flow.edges) {
    if (!isMoneyEdge(e) || e.type === "fee" || e.type === "interchange") continue;
    const ends = [nodes.get(e.source), nodes.get(e.target)];
    const foreign = ends.find((n): n is FoFNode => !!n && isForeignBank(n));
    if (!foreign) continue;
    const other = ends.find((n) => n && n !== foreign);
    const atFed = (other && isFedVenue(other)) || FED_RAIL.test(e.rail);
    if (!atFed) continue;
    out.push({
      trap: "foreign-bank-at-fed",
      targetId: e.id,
      message: `"${e.label ?? e.id}" moves USD between ${foreign.label} and ${other && isFedVenue(other) ? other.label : e.rail}, but a bank outside the US holds no Federal Reserve account: Fedwire or CHIPS pays its US correspondent, which credits its USD account by book transfer. Route this leg to that correspondent (add it if none is drawn) and draw the book transfer to ${foreign.label}.`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2026-09-27 polish review: card clearing drawn from the issuer to the network
// ("Clearing record: Barclays -> Visa" on a UK Visa debit flow).
// ---------------------------------------------------------------------------

/** A card scheme's switch (Visa, Mastercard, "Card network"), not its
 *  settlement service or a bank. */
const CARD_SWITCH = /\b(visa|visanet|mastercard|banknet|maestro|american express|amex|discover|unionpay|jcb|rupay)\b|\bcard (network|scheme|switch)\b|\bdebit network\b/i;
export const isCardSwitch = (n: FoFNode) =>
  n.type !== "endpoint" && n.type !== "treasury" && CARD_SWITCH.test(n.label) && !/settlement|\bbank\b|\bVSS\b|\baccounts?\b|issu|acquir/i.test(n.label);

const ISSUER_NAME = /\bissu(er|ing)\b|\bcard ?holder'?s bank\b/i;
const ACQUIRER_NAME = /acquir|merchant'?s bank|merchant bank|\bprocessor\b|gateway/i;

/** The card issuer: named as one (label or subtype, or a description that
 *  opens by saying so), or, when the flow names no issuer, the one bank that
 *  touches the cardholder and never the merchant. */
export function cardIssuers(flow: FlowOfFunds): Set<string> {
  const banks = flow.nodes.filter((n) => n.type === "institution" && !isCardSwitch(n) && !ACQUIRER_NAME.test(text(n.label, n.subtype)));
  const named = banks.filter(
    (n) => ISSUER_NAME.test(text(n.label, n.subtype)) || /^(the )?(card ?holder'?s )?(card )?(issuer|issuing bank)\b/i.test(n.description ?? ""),
  );
  if (named.length) return new Set(named.map((n) => n.id));
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  const touches = (bank: FoFNode, re: RegExp) =>
    flow.edges.some((e) => {
      const other = e.source === bank.id ? nodes.get(e.target) : e.target === bank.id ? nodes.get(e.source) : undefined;
      return !!other && other.type === "endpoint" && re.test(other.label);
    });
  const holderSide = banks.filter((b) => touches(b, /card ?holder|customer|consumer|shopper|buyer|payer/i) && !touches(b, /merchant|retailer|\bstores?\b|\bshops?\b|seller/i));
  return new Set(holderSide.length === 1 ? [holderSide[0].id] : []);
}

const CLEARING_WORD = /\bclear(ing|ed|s)?\b|\bpresentments?\b|\bpresent(ed|s)? (the )?(transaction|sale|purchase|record|file|batch)\b|\bbase ?ii\b|\bIPM\b|\bTC ?05\b/i;
/** Legs that do run issuer to network: disputes, reversals, the authorization
 *  response, settlement and funding, advices and reports. */
const ISSUER_TO_NETWORK_OK =
  /chargeback|dispute|retrieval|re-?present|second presentment|arbitration|revers|refund|return|fee collection|authori[sz]|approv|declin|response|settle|fund|advice|report|reconcil|confirm|acknowledg/i;

/** The clearing (presentment) legs drawn from a card issuer to the network. */
export function reversedCardClearing(flow: FlowOfFunds): FoFEdge[] {
  const issuers = cardIssuers(flow);
  if (!issuers.size) return [];
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  return flow.edges.filter((e) => {
    const dst = nodes.get(e.target);
    if (!issuers.has(e.source) || !dst || !isCardSwitch(dst)) return false;
    if (edgeMoves(e) !== "message" || e.layers?.includes("exception")) return false;
    if (e.type === "authorization" || e.type === "chargeback" || e.type === "refund") return false;
    if (e.type !== "clearing" && !CLEARING_WORD.test(text(e.label, e.description))) return false;
    return !ISSUER_TO_NETWORK_OK.test(text(e.label, e.description));
  });
}

/**
 * C1. Clearing (presentment) runs acquirer -> network -> issuer: the acquirer
 * presents the day's sales, the network passes each record to the issuer, and
 * the issuer posts it. A clearing leg from the issuer to the network is drawn
 * backwards. Disputes, the authorization response and settlement funding do
 * run issuer to network, so they never count.
 */
function checkClearingDirection(flow: FlowOfFunds): TrapViolation[] {
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  return reversedCardClearing(flow).map((e) => ({
    trap: "clearing-direction" as const,
    targetId: e.id,
    message: `"${e.label ?? e.id}" runs from ${nodes.get(e.source)?.label} to ${nodes.get(e.target)?.label}, but card clearing runs acquirer to network to issuer: the network passes the acquirer's clearing record to the issuer. Reverse this leg so it runs from the network to the issuer.`,
  }));
}

const COMPUTATION = /\b(calculat\w*|comput\w*|determin\w*|reported|reporting)\b/i;
const MONEY_VERB = /\b(paid|pays?|funded|funds?|credit\w*|debit\w*|settles?|settled|transfer\w*|moves?|sent|received)\b/i;
/** A leg drawn as money only whose own label says it is a calculation. */
export function isComputationLeg(e: FoFEdge): boolean {
  return edgeMoves(e) === "money" && COMPUTATION.test(e.label ?? "") && !MONEY_VERB.test(e.label ?? "");
}

// ---------------------------------------------------------------------------
// What the reader sees (QA round 3, item 4). A violation's `message` is
// written for the model's repair round: it names ids and says what to do
// ("Reroute the settlement leg to the bank"). The "Check this:" line in the
// chat and the Core mechanics check are for the user, so every trap has its
// own plain-English sentence that names parties and legs by their labels,
// never by id, and says what looks wrong rather than how to edit it.
// ---------------------------------------------------------------------------

const EDGE_WORD: Record<string, string> = {
  settlement: "settlement",
  funding: "funding",
  transfer: "payment",
  clearing: "clearing",
  authorization: "authorization",
  notification: "message",
  refund: "refund",
  chargeback: "chargeback",
  fee: "fee",
  interchange: "interchange",
};

/** A reader-facing sentence for one trap violation. */
export function trapUserSentence(v: TrapViolation, flow: FlowOfFunds): string {
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  const edge = flow.edges.find((e) => e.id === v.targetId);
  const node = v.targetId ? nodes.get(v.targetId) : undefined;
  const q = (s: string) => `"${s}"`;
  const legName = (e = edge) =>
    e ? (e.label ? `The step ${q(e.label)}` : `The ${e.rail} ${EDGE_WORD[e.type] ?? "step"} step`) : "One step";
  const party = (n = node) => (n ? q(n.label) : "One party");
  const endMatching = (test: (n: FoFNode) => boolean) =>
    edge ? [nodes.get(edge.source), nodes.get(edge.target)].find((n): n is FoFNode => !!n && test(n)) : undefined;
  const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

  switch (v.trap) {
    case "money-through-messaging": {
      const relay = endMatching(isMessagingOnlyNode);
      if (relay) return `${legName()} shows money moving through ${q(relay.label)}, which only carries messages; the banks move the money.`;
      const op = endMatching(isPrivateOperatorNode);
      return `${legName()} shows money held by ${op ? q(op.label) : "the operator"}, but an operator only keeps the ledger; the money sits in a settlement account.`;
    }
    case "gross-net": {
      const m = /^(.+?) settles (deferred net|gross), but .* says (gross|net)\.$/.exec(v.message);
      return m
        ? `${legName()} is described as ${m[3]} settlement, but ${m[1]} settles ${m[2]}.`
        : `${legName()} describes the wrong settlement model for its rail.`;
    }
    case "availability-vs-finality":
      return `${legName()} is timed as instant, but on this rail only the payee's credit is instant; the banks settle later, on a net basis.`;
    case "card-phases":
      return /Closed-loop/.test(v.message)
        ? "This closed-loop card program shows open-loop interchange, which it does not pay."
        : "This card flow shows the authorization but no separate settlement; authorization, clearing and settlement are distinct steps.";
    case "card-settlement-roundtrip":
      return `${legName()} sends card settlement back to the same bank shown funding it. Identify the issuer-side and acquirer-side settlement accounts separately.`;
    case "card-settlement-service-money":
      return `${legName()} shows money moving through a card settlement service without naming its bank-held account. Show the bank-to-bank money leg, or identify the actual settlement account and its bank holder.`;
    case "settlement-shown":
      return "Money moves between banks here, but the diagram doesn't show where they settle with each other.";
    case "emerging-rail-warning":
      return "This flow uses a stablecoin, crypto or sanctions-affected rail but shows no risk warning.";
    case "fintech-not-issuer":
      return `${party()} is labelled as the issuer, but the sponsor bank is the issuer of record.`;
    case "etransfer-not-acss":
      return `${legName()} says ACSS, but Interac e-Transfer settles over Lynx (deferred and bilateral, by the next business day).`;
    case "operator-overseer": {
      const onNode = /names the wrong operator for (.+?): (.+)$/.exec(v.message);
      if (node && onNode) return `${party()} names the wrong operator for ${onNode[1]}: ${onNode[2]}`;
      return `A label or note names the wrong operator: ${/wrong operator: (.+)$/.exec(v.message)?.[1] ?? "check who runs this system."}`;
    }
    case "instant-no-reversal":
      return `${legName()} shows a reversal on ${edge?.rail ?? "an instant rail"}, but instant payments can't be reversed; a return is a new payment back.`;
    case "nostro-as-party":
      return `${party()} is drawn as its own party, but a nostro is an account at the correspondent bank, not a separate institution.`;
    case "fx-in-network":
      return node
        ? `${party()} is shown converting currency, but FX happens at a bank or a money transfer operator, never inside SWIFT or a settlement system.`
        : `${legName()} converts currency on ${edge?.rail ?? "a settlement system"}, but FX happens at a bank or a money transfer operator, never inside SWIFT or a settlement system.`;
    case "processor-central-bank": {
      const m = /settles (.+?) directly at (.+?)\. A processor/.exec(v.message);
      return m
        ? `${legName()} shows ${q(m[1])} settling directly at ${m[2]}, but a processor has no central-bank account: its bank settles there and pays it.`
        : `${legName()} shows a processor settling at a central bank, which it can't do; its bank settles there.`;
    }
    case "claim-not-deposit":
      return node
        ? `${party()} is described as an insured deposit, but a wallet, money-transfer or stablecoin balance is a claim on the provider, not an insured bank deposit.`
        : "A note calls a wallet, money-transfer or stablecoin balance deposit-insured; it is a claim on the provider, not an insured bank deposit.";
    case "amounts":
      if (/placeholder is not money/.test(v.message)) return `${legName()} shows an amount of 0, which is a placeholder, not a real amount.`;
      if (/placeholder amount/.test(v.message)) return `${legName()} shows a placeholder amount instead of a real one.`;
      if (/net of interchange/.test(v.message)) return `${legName()} says it settles net of interchange, but carries the full purchase amount.`;
      return `${legName()} shows an interchange rate without saying it is illustrative; real rates vary by card, merchant and region.`;
    case "message-drawn-as-money": {
      if (edge && isComputationLeg(edge)) return `${legName()} is a calculation, not a payment, but it is drawn as money.`;
      const relay = endMatching(isMessagingOnlyNode);
      if (relay && !/style/.test(v.message)) return `${legName()} is drawn as money, but ${q(relay.label)} only carries messages.`;
      return `${legName()} is drawn in a style that doesn't match what it carries.`;
    }
    case "card-brand-mismatch":
      return `${party()} carries a Visa label on a Mastercard flow; Mastercard settles through its own settlement service.`;
    case "prose-contradicts-diagram": {
      const m = /says (.+?) (are drawn, but none is|are not drawn, but the flow draws them)/.exec(v.message);
      return m
        ? `A note says ${m[1]} ${m[2].startsWith("are drawn") ? "are drawn, but the diagram shows none" : "are not drawn, but the diagram shows them"}.`
        : "A note doesn't match what the diagram shows.";
    }
    case "orphan-node":
      return `${party()} is drawn but isn't connected to any step.`;
    case "onchain-path":
      return node
        ? `The on-chain transfer stops at ${party()} and never reaches the receiving wallet.`
        : `${legName()} comes from the stablecoin issuer but reads as the payment itself; an issuer mints or burns tokens, it doesn't pay.`;
    case "receiving-bank-unfunded":
      return `${party()} credits the payee, but nothing is shown reaching it: no payment message and no settlement.`;
    case "currency-mismatch": {
      const m = /is tagged (\w+), but (.+?)\. Set/.exec(v.message);
      return m ? `${legName()} is in ${m[1]}, but ${m[2]}.` : `${legName()} is in the wrong currency for its rail.`;
    }
    case "message-ends-at-network": {
      const relay = endMatching(isMessagingOnlyNode);
      return `${legName()} stops at ${relay ? q(relay.label) : "the network"}, which only carries it; it never reaches the receiving bank.`;
    }
    case "account-as-party":
      return `${party()} is drawn as a party, but it is an account at a bank.`;
    case "merchant-unfunded":
      return `${party()} is never shown being paid: the acquirer's payment to the merchant is missing.`;
    case "onramp-rail":
      return `${legName()} funds the on-ramp over SWIFT, but that is a domestic bank payment (ACH or a domestic wire).`;
    case "clearing-direction": {
      const issuer = edge ? nodes.get(edge.source) : undefined;
      const net = edge ? nodes.get(edge.target) : undefined;
      return `${legName()} runs from ${issuer ? q(issuer.label) : "the issuer"} to ${net ? q(net.label) : "the card network"}, but card clearing runs the other way: acquirer to network to issuer.`;
    }
    case "foreign-bank-at-fed": {
      const foreign = endMatching(isForeignBank);
      return `${legName()} has ${foreign ? q(foreign.label) : "a bank outside the US"} settling over Fedwire at the Federal Reserve, but a bank outside the US has no Fed account: its US correspondent settles for it and books the USD to its account.`;
    }
    case "securities-path": {
      const venue = endMatching(isSecuritiesVenue);
      if (venue) return `${legName()} moves money through ${q(venue.label)}, but an exchange only matches the trade; the clearing house, the depository and the banks settle it.`;
      const mgr = edge ? nodes.get(edge.target) : undefined;
      return `${legName()} pays ${mgr ? q(mgr.label) : "the ETF manager"} directly, but an investor buys ETF units from another investor through a dealer; only authorized participants deal with the manager.`;
    }
    default:
      return lower(v.message);
  }
}

const COUNT_WORD = ["", "One", "Two", "Three", "Four", "Five", "Six"];

/**
 * The reader-facing sentences for a set of violations, said once each
 * (2026-10-01 audit: "Check this" repeated the same sentence once per leg).
 * Identical sentences collapse, and a settlement-model claim that several
 * legs share becomes one sentence naming them all.
 */
export function trapUserSentences(traps: TrapViolation[], flow: FlowOfFunds): string[] {
  const GROSS_NET = /^(.+?) settles (deferred net|gross), but .* says (gross|net)\.$/;
  const edges = new Map(flow.edges.map((e) => [e.id, e]));
  // Group key per violation: the shared claim for gross-net, else the sentence.
  const groups = new Map<string, TrapViolation[]>();
  for (const v of traps) {
    const m = v.trap === "gross-net" ? GROSS_NET.exec(v.message) : null;
    const key = m ? `gross-net|${m[1]}|${m[2]}|${m[3]}` : trapUserSentence(v, flow);
    groups.set(key, [...(groups.get(key) ?? []), v]);
  }
  return [...groups.entries()].map(([key, vs]) => {
    const labels = [...new Set(vs.map((v) => edges.get(v.targetId ?? "")?.label ?? v.targetId ?? ""))];
    if (!key.startsWith("gross-net|") || labels.length < 2) return trapUserSentence(vs[0], flow);
    const [, rail, mode, claim] = key.split("|");
    const names = labels.map((l) => `"${l}"`);
    const list = `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
    return `${COUNT_WORD[names.length] ?? names.length} settlement steps (${list}) are described as ${claim} settlement, but ${rail} settles ${mode}.`;
  });
}

/**
 * The hand-kept rail tables, read-only. Exported for the KB fact-sheet pilot's
 * equivalence gate (scripts/check-kb-sheets.ts), which checks that the tables
 * generated from src/lib/kb/sheets agree with these for the pilot rails. The
 * traps above still read these hand-kept tables (swapping is pilot step 4).
 */
export const TRAP_TABLES = { NET_RAILS, GROSS_RAILS, INSTANT_PUSH, INSTANT_ON_NET, RAIL_CURRENCY, OPERATORS, MESSAGING_ONLY } as const;
