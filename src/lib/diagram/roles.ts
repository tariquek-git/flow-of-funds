import type { FoFNode } from "@/lib/schema/flow";
import { placeFor } from "@/lib/flows/place";

/**
 * Party roles for the on-canvas icon tile and the legend's Party key. One role
 * per node, derived only from fields the flow already carries (subtype first,
 * then custody kind, then label keywords, then the structural node type). No
 * new data: a flow that says nothing specific falls back to its node type.
 */
export type PartyRole =
  | "person"
  | "merchant"
  | "bank"
  | "central-bank"
  | "network"
  | "processor"
  | "wallet"
  | "settlement"
  | "regulator"
  | "correspondent";

export const PARTY_ROLES: ReadonlyArray<{ role: PartyRole; label: string; examples: string }> = [
  { role: "person", label: "Person", examples: "Cardholder, sender, consumer" },
  { role: "merchant", label: "Merchant", examples: "Store, café, online seller" },
  { role: "bank", label: "Commercial bank", examples: "Issuer, acquirer, sender's bank" },
  { role: "central-bank", label: "Central bank", examples: "Bank of Canada, Federal Reserve" },
  { role: "network", label: "Network or switch", examples: "Routes messages, not money" },
  { role: "processor", label: "Processor or gateway", examples: "Card processor, gateway" },
  { role: "wallet", label: "Fintech or wallet", examples: "Wallet app, money transfer service" },
  { role: "settlement", label: "Settlement service", examples: "Where banks settle with each other" },
  { role: "regulator", label: "Regulator", examples: "Overseer, supervisor" },
  { role: "correspondent", label: "Correspondent bank", examples: "Cross-border, nostro accounts" },
];

const SUBTYPE_ROLE: Record<string, PartyRole> = {
  "central-bank": "central-bank",
  network: "network",
  "scheme-operator": "network",
  "scheme-manager": "network",
  operator: "network",
  // Clearing houses are where banks clear and settle: settlement-service style
  // (beta round 2, 2026-09-25), not a network and never a central bank.
  "clearing-house": "settlement",
  "settlement-service": "settlement",
  "settlement-system": "settlement",
  messaging: "network",
  "messaging-network": "network",
  "payment-platform": "network",
  "payment-network": "network",
  "card-network": "network",
  switch: "network",
  processor: "processor",
  gateway: "processor",
  wallet: "wallet",
  fintech: "wallet",
  "program-manager": "wallet",
  neobank: "wallet",
  exchange: "wallet",
  // A money transfer operator is a fintech, not a card processor (QA 2026-10-07).
  "money-transfer-operator": "wallet",
  "money-transfer-service": "wallet",
  "money-transfer-provider": "wallet",
  mto: "wallet",
  "remittance-provider": "wallet",
  "remittance-service": "wallet",
  "remittance-operator": "wallet",
  "remittance-company": "wallet",
  correspondent: "correspondent",
  fx: "correspondent",
  cls: "correspondent",
  regulator: "regulator",
  issuer: "bank",
  custodian: "bank",
};

/** Actual central banks, by name. Central-bank style is ONLY for these
    (and accounts held at them), never for a settlement system that a model
    subtyped "central-bank" ("Payments Canada ACSS settlement"). */
const CENTRAL_BANK_RE =
  /central bank|reserve bank|federal reserve|\bfed master\b|\bfrbny\b|eurosystem|bundesbank|banque de france|bank of (england|canada|mexico|japan)|banco central|monetary authority|\b(ECB|RBI|BCB|BoE|BoC)\b/i;

/** Settlement systems and services where banks settle with each other. */
const SETTLEMENT_RE =
  /\b(ACSS|Lynx|VSS|TARGET2?|T2|TIPS|CHIPS|CLS|CSM)\b|clearing house|clearing and settlement|settlement (service|system|accounts?)\b|\bsettlement( \([^)]*\))?$/i;

/** Networks and switches that route messages, whatever subtype a model gave
    them ("payment platform"): card schemes, SWIFT, Interac, UPI. */
const NETWORK_RE =
  /^(the )?(swift|interac|visa|visanet|mastercard|banknet|american express|amex|discover|unionpay|jcb|npci|upi|zelle)\b|\bswift\b(?!.*\bbank\b)|e-?transfer (platform|network|service)|\b(payment|card|messaging) (platform|network|switch)\b|\b(upi|card) switch\b/i;

/** Business words, matched as whole words (plural allowed): "Corner shop",
    "Online store" and "Coffee shops" are merchants, but "UK shopper",
    "Shoppers" and "Storekeeper's customer" are people, not stores. */
const MERCHANT_RE =
  /\b(merchants?|retailers?|e-?tailers?|stores?|shops?|webshops?|suppliers?|sellers?|billers?|business(es)?|employers?|importers?|exporters?|compan(y|ies)|corporations?|corp|inc|ltd|llc|plc|gmbh)\b|\bcaf[ée]/i;

/** Money transfer operators and remittance providers ("Transfer service"). */
const MTO_RE =
  /\bmoney[- ]transfer (operator|service|provider|business|company)\b|\bremittance (provider|service|operator|company|business)\b|\bremitter service\b|^(the )?transfer (service|operator|provider)\b|\bMTO\b/i;

/** The far-end party that pays the recipient out ("Philippine payout partner"). */
const PAYOUT_PARTNER_RE = /\bpay-?out (partner|bank|agent|channel|provider)\b|\bdisbursement (partner|bank|agent)\b/i;

/** A person-side or business-side subtype on an endpoint wins over its label. */
const PERSON_SUBTYPE_RE = /^(cardholder|customer|consumer|shopper|buyer|payer|sender|remitter|individual|person|employee|debtor)$/;
const MERCHANT_SUBTYPE_RE = /^(merchant|retailer|seller|biller|business|supplier|employer|corporate|company)$/;

function endpointRole(sub: string, label: string): PartyRole {
  if (PERSON_SUBTYPE_RE.test(sub)) return "person";
  if (MERCHANT_SUBTYPE_RE.test(sub)) return "merchant";
  return MERCHANT_RE.test(label) ? "merchant" : "person";
}

/** Short caption under the party name when the flow gives no subtype. */
const ROLE_CAPTION: Record<PartyRole, string> = {
  person: "person",
  merchant: "merchant",
  bank: "bank",
  "central-bank": "Central bank",
  network: "network",
  processor: "processor",
  wallet: "fintech",
  settlement: "settlement service",
  regulator: "regulator",
  correspondent: "correspondent",
};

/** The quiet type line on a party card, in reader words ("clearing house",
    not "clearing-house"). One source for the studio card (FofNode) and the
    share page drawing, so both always name a party the same way. */
export function roleCaption(node: Pick<FoFNode, "subtype">, role: PartyRole): string {
  if (role === "central-bank") return "Central bank";
  const sub = (node.subtype ?? "").trim();
  // A subtype that contradicts the drawn role (a settlement system subtyped
  // "central-bank") is not repeated as its caption.
  if (/central[\s_-]*bank/i.test(sub)) return ROLE_CAPTION[role];
  return sub ? sub.replace(/[-_]/g, " ") : ROLE_CAPTION[role];
}

export function partyRole(node: Pick<FoFNode, "type" | "subtype" | "label" | "custody">): PartyRole {
  const sub = (node.subtype ?? "").toLowerCase().trim().replace(/[\s_]+/g, "-");
  const label = node.label;
  const has = (re: RegExp) => re.test(label);
  // A settlement account (a treasury node) or a named settlement service.
  // A bank that merely participates ("Sending bank (Lynx participant)") stays a bank.
  const settlementNamed = has(SETTLEMENT_RE) && !has(/\bbank\b|participant|institution|clearer/i);
  const mapped = SUBTYPE_ROLE[sub];
  if (mapped && mapped !== "central-bank") {
    // An operator that is itself the settlement system (ACSS, Lynx).
    if (mapped === "network" && sub === "operator" && has(/\b(ACSS|Lynx)\b|settlement/i)) return "settlement";
    return mapped;
  }
  // Payments Canada's systems (ACSS, Lynx, RTR) are never the Bank of Canada,
  // even when a label mentions it ("Bank of Canada ACSS settlement").
  if (has(/\b(ACSS|Lynx|RTR)\b|Payments Canada/i) && !has(/\bbank\b(?! of canada)|participant|clearer/i)) return "settlement";
  if (has(CENTRAL_BANK_RE)) return "central-bank";
  // Subtyped or held like a central bank, but not named as one: a settlement
  // service or account, not the central bank itself.
  if (mapped === "central-bank" || node.custody?.kind === "central-bank") return "settlement";
  if (has(/regulator|supervisor|oversight/i)) return "regulator";
  // A treasury node is an account where value rests: a settlement service,
  // even when its label names the network that runs it.
  if (node.type === "treasury") return /correspondent|nostro|vostro/i.test(label) ? "correspondent" : "settlement";
  if (settlementNamed) return "settlement";
  if (has(NETWORK_RE)) return "network";
  if (has(/correspondent|nostro|vostro|cross-border/i)) return "correspondent";
  if (has(/scheme|card network|payment network|network switch|\bnetwork\b|switch|clearing house/i)) return "network";
  if (has(/wallet|alipay|wechat|m-?pesa|gcash|paymaya|program manager|\bfintech\b|neobank|payfac/i)) return "wallet";
  // Remittance providers are fintechs. A payout partner is the bank (or wallet)
  // that pays out at the far end: the label says which; a bare "payout partner"
  // is a bank, the usual case.
  if (has(MTO_RE) || /money-transfer|remittance/.test(sub)) return "wallet";
  if (has(PAYOUT_PARTNER_RE) || /payout|pay-out|disbursement/.test(sub)) return has(/\b(wallets?|mobile money)\b/i) ? "wallet" : "bank";
  if (has(/processor|gateway|terminal/i) && node.type !== "institution") return "processor";
  switch (node.type) {
    case "endpoint":
      return endpointRole(sub, label);
    case "institution":
      return "bank";
    case "intermediary":
      return "processor";
  }
}

/** Global networks and settlement services belong to no one country: they do
    not inherit the payer's tag (beta round 2: SWIFT and Visa's settlement
    service tagged US). */
const GLOBAL_RE =
  /\b(swift|visa|visanet|vss|mastercard|banknet|american express|amex|unionpay|jcb|discover|cls)\b|\bcard (network|scheme)\b|\bnetwork settlement\b/i;

/** Place words in a party's own label → a country code, bank names included
    (RBC is Canada). Anything this list misses falls back to flows/place.ts
    placeFor, so any country it knows (Ghana, Bhutan, ...) shows its code. */
const PLACE_CODE: Array<[RegExp, string]> = [
  [/\b(canada|canadian|toronto|montr[ée]al|vancouver|calgary|ottawa|qu[ée]bec)\b|\b(RBC|TD|BMO|CIBC|Scotiabank|Desjardins)\b/i, "CA"],
  [/\b(united states|usa|new york|chicago|san francisco|los angeles|delaware)\b/i, "US"],
  [/\b(united kingdom|britain|british|london|england|scotland)\b/i, "GB"],
  [/\b(germany|german|frankfurt|france|french|paris|spain|madrid|italy|milan|netherlands|dutch|amsterdam|ireland|dublin|belgium|brussels|portugal|lisbon|austria|vienna|finland|helsinki|euro ?area|eurozone)\b/i, "EU"],
  [/\b(india|indian|mumbai|delhi|bengaluru|bangalore)\b/i, "IN"],
  [/\b(brazil|brazilian|s[ãa]o paulo|rio de janeiro)\b/i, "BR"],
  [/\b(mexico|mexican|monterrey|guadalajara)\b/i, "MX"],
  [/\b(viet ?nam(ese)?|vietcombank|hanoi|ho chi minh)\b/i, "VN"],
  [/\b(china|chinese|beijing|shanghai)\b/i, "CN"],
  [/\bhong kong\b/i, "HK"],
  [/\b(japan(ese)?|tokyo)\b/i, "JP"],
  [/\bsingapore\b/i, "SG"],
  [/\b(philippines|filipino|manila)\b/i, "PH"],
  [/\b(nigeria(n)?|lagos)\b/i, "NG"],
  [/\b(kenya(n)?|nairobi)\b/i, "KE"],
  [/\b(australia(n)?|sydney|melbourne)\b/i, "AU"],
  [/\b(switzerland|swiss|zurich|geneva)\b/i, "CH"],
  [/\b(uae|dubai|abu dhabi)\b/i, "AE"],
  [/\b(pakistan(i)?|karachi|lahore)\b/i, "PK"],
  [/\b(bangladesh(i)?|dhaka)\b/i, "BD"],
  [/\b(korea(n)?|seoul)\b/i, "KR"],
  [/\b(indonesia(n)?|jakarta|surabaya|bandung)\b/i, "ID"],
  [/\b(south africa(n)?|johannesburg|cape town)\b/i, "ZA"],
  [/\b(new zealand|auckland|wellington)\b/i, "NZ"],
];

function placeCode(label: string): string | undefined {
  const hits = new Set(PLACE_CODE.filter(([re]) => re.test(label)).map(([, c]) => c));
  if (hits.size) return hits.size === 1 ? [...hits][0] : undefined;
  return placeFor(label);
}

/** The country tag shown on a party: none for a global network or settlement
    service, the party's own place when its label names one clearly, else the
    flow's jurisdiction tag. */
export function countryTag(node: Pick<FoFNode, "label" | "jurisdiction">): string | undefined {
  if (GLOBAL_RE.test(node.label) && !/\bbank\b/i.test(node.label)) return undefined;
  return placeCode(node.label) ?? node.jurisdiction;
}
