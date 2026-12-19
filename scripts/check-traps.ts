/**
 * Accuracy-trap gate for the curated library. Every reviewed template must pass
 * the deterministic trap checks (src/lib/flows/traps.ts), and each trap must
 * still fire on a deliberately broken fixture so a regex regression can't make
 * the gate silently pass everything.
 */
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { checkTraps, trapUserSentence, trapUserSentences } from "../src/lib/flows/traps";
import {
  ensureCryptoWarning,
  fixClearingDirection,
  fixFinalReview,
  fixForeignBankAtFed,
  fixOnchainPath,
  fixProcessorAtCentralBank,
  foldHolderWallets,
  foldOperatorFx,
  repairableTraps,
  trapFlagNote,
  connectOrphanCardholder,
  dropOrphanInfrastructure,
  ensurePassThroughNote,
  fixCardInterchange,
  fixEditedFlow,
  fixMerchantFunding,
  fixReceivingBankUnfunded,
  fixWeekOne,
  PASS_THROUGH_NOTE,
  fixDuplicateMerchantFunding,
  fixGeneratedFlow,
  fixLynxVenue,
  fixSwitchCustody,
  fixCopiedCustody,
  fixHedgedTiming,
  LYNX_VENUE_LABEL,
  SWITCH_CUSTODY_HOLDER,
} from "../src/lib/agent/flowFixes";
import { normalizeFlowRails } from "../src/lib/agent/rails";
import { edgeMoves } from "../src/lib/diagram/edgeStyle";
import { interchangeToIssuer } from "../src/lib/eval/golden";
import { GATE_PROBES } from "../src/lib/eval/gate";
import type { FlowOfFunds } from "../src/lib/schema/flow";

let failed = 0;
for (const [id, flow] of Object.entries(FLOW_CATALOG)) {
  const v = checkTraps(flow);
  if (v.length) {
    failed++;
    console.log(`✗ ${id}`);
    for (const x of v) console.log(`    [${x.trap}] ${x.message}`);
  }
}

// Negative fixtures: each must trip its trap.
const base = (over: Partial<FlowOfFunds>): FlowOfFunds => ({
  ...structuredClone(FLOW_CATALOG[Object.keys(FLOW_CATALOG)[0]]),
  annotations: [],
  ...over,
});
const n = (id: string, type: "endpoint" | "institution" | "intermediary" | "treasury", label: string, subtype?: string) => ({ id, type, label, subtype });
const e = (id: string, source: string, target: string, type: string, rail: string, extra: Record<string, unknown> = {}) =>
  ({ id, source, target, type, rail, direction: "unidirectional", ...extra }) as FlowOfFunds["edges"][number];

const negatives: { trap: string; flow: FlowOfFunds }[] = [
  { trap: "money-through-messaging", flow: base({ nodes: [n("a", "institution", "Bank A"), n("s", "intermediary", "SWIFT", "network"), n("b", "institution", "Bank B")], edges: [e("1", "a", "s", "settlement", "SWIFT"), e("2", "s", "b", "settlement", "SWIFT")] }) },
  { trap: "gross-net", flow: base({ nodes: [n("a", "institution", "Bank A"), n("b", "institution", "Bank B")], edges: [e("1", "a", "b", "settlement", "Faster Payments", { label: "Real-time gross settlement at BoE" })] }) },
  { trap: "gross-net", flow: base({ nodes: [n("a", "institution", "Bank A"), n("b", "institution", "Bank B")], edges: [e("1", "a", "b", "settlement", "Pix", { label: "Deferred net settlement" })] }) },
  { trap: "card-phases", flow: base({ nodes: [n("a", "institution", "Issuer"), n("b", "institution", "Acquirer")], edges: [e("1", "b", "a", "authorization", "Visa"), e("2", "a", "b", "funding", "Visa")] }) },
  { trap: "availability-vs-finality", flow: base({ nodes: [n("a", "institution", "Bank A"), n("b", "institution", "Bank B")], edges: [e("1", "a", "b", "settlement", "Faster Payments", { timing: "Instant" })] }) },
  { trap: "emerging-rail-warning", flow: base({ nodes: [n("a", "endpoint", "Payer"), n("b", "endpoint", "Merchant")], edges: [e("1", "a", "b", "transfer", "USDC on-chain")] }) },
];
// 2026-09-25 expert review, step 4: one planted error per new trap.
const nd = (id: string, type: "endpoint" | "institution" | "intermediary" | "treasury", label: string, extra: Record<string, unknown> = {}) =>
  ({ id, type, label, ...extra }) as FlowOfFunds["nodes"][number];
const twoBanks = [n("a", "institution", "Bank A"), n("b", "institution", "Bank B")];
negatives.push(
  // Private release candidate 8c88ff0: one aggregate member-bank box was
  // drawn paying into VSS and receiving its own sale proceeds back from VSS.
  { trap: "card-settlement-roundtrip", flow: base({
    metadata: { ...base({}).metadata, title: "Canadian Visa credit purchase", primaryRails: ["Visa"] },
    nodes: [nd("members", "institution", "Member Settlement Banks"), nd("vss", "treasury", "Visa Settlement (VSS)")],
    edges: [
      e("s15", "members", "vss", "settlement", "Visa", { layers: ["money", "settlement"], label: "Net settlement through Visa service" }),
      e("s16", "vss", "members", "settlement", "Visa", { layers: ["money", "settlement"], label: "Net position paid to acquirer bank" }),
    ],
  }) },
  { trap: "card-settlement-service-money", flow: base({
    metadata: { ...base({}).metadata, title: "Canadian Visa credit purchase", primaryRails: ["Visa"] },
    nodes: [nd("isb", "institution", "Issuer settlement bank"), nd("asb", "institution", "Acquirer settlement bank"), nd("vss", "treasury", "Visa settlement (VSS)")],
    edges: [
      e("s12", "isb", "vss", "settlement", "Visa", { layers: ["money", "settlement"], label: "Issuer-side net settlement" }),
      e("s13", "vss", "asb", "settlement", "Visa", { layers: ["money", "settlement"], label: "Acquirer-side net settlement" }),
    ],
  }) },
  { trap: "operator-overseer", flow: base({ nodes: [...twoBanks, nd("lynx", "institution", "Lynx (Bank of Canada)")], edges: [e("1", "a", "lynx", "settlement", "Lynx"), e("2", "lynx", "b", "settlement", "Lynx")] }) },
  { trap: "operator-overseer", flow: base({ nodes: [...twoBanks, nd("rtp", "institution", "RTP network", { description: "Instant payment system operated by the Federal Reserve." })], edges: [e("1", "a", "rtp", "settlement", "RTP"), e("2", "rtp", "b", "settlement", "RTP")] }) },
  { trap: "operator-overseer", flow: base({ nodes: [...twoBanks, nd("op", "institution", "ACH operator (Nacha)")], edges: [e("1", "a", "op", "clearing", "ACH"), e("2", "a", "b", "settlement", "ACH")] }) },
  { trap: "operator-overseer", flow: base({ nodes: [...twoBanks, nd("upi", "institution", "UPI switch", { description: "The RBI operates UPI and routes the request." })], edges: [e("1", "a", "b", "settlement", "UPI")] }) },
  { trap: "instant-no-reversal", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "FedNow"), e("2", "b", "a", "refund", "FedNow", { label: "Payment reversal" })] }) },
  { trap: "instant-no-reversal", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "Pix"), e("2", "b", "a", "chargeback", "Pix", { label: "Chargeback" })] }) },
  { trap: "nostro-as-party", flow: base({ nodes: [...twoBanks, nd("nos", "treasury", "USD nostro account at correspondent")], edges: [e("1", "a", "nos", "funding", "SWIFT wire"), e("2", "nos", "b", "settlement", "Fedwire")] }) },
  { trap: "fx-in-network", flow: base({ nodes: [...twoBanks, nd("sw", "intermediary", "SWIFT", { description: "Carries the pacs.008 and converts CAD to USD." })], edges: [e("1", "a", "sw", "clearing", "SWIFT"), e("2", "a", "b", "settlement", "Fedwire")] }) },
  { trap: "fx-in-network", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "Fedwire", { label: "FX conversion CAD to USD" })] }) },
  { trap: "processor-central-bank", flow: base({ nodes: [nd("psp", "intermediary", "Stripe (processor)"), nd("fed", "treasury", "Federal Reserve master accounts"), ...twoBanks], edges: [e("1", "psp", "fed", "settlement", "Fedwire"), e("2", "a", "b", "settlement", "Fedwire")] }) },
  { trap: "claim-not-deposit", flow: base({ nodes: [...twoBanks, nd("w", "intermediary", "USDC wallet", { description: "Holds the customer's USDC; FDIC-insured deposits." })], edges: [e("1", "a", "b", "settlement", "ACH"), e("2", "a", "w", "funding", "USDC on-chain")], annotations: [{ id: "w1", type: "warning", text: "Stablecoin risk." }] as FlowOfFunds["annotations"] }) },
  { trap: "claim-not-deposit", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "ACH")], annotations: [{ id: "n1", type: "note", text: "Your Wise balance is covered by FDIC insurance like a bank deposit." }] as FlowOfFunds["annotations"] }) },
  { trap: "amounts", flow: base({ nodes: [n("c", "endpoint", "Cardholder"), n("m", "endpoint", "Merchant"), ...twoBanks], edges: [e("1", "c", "m", "authorization", "Visa", { amount: { value: 120, unit: "fixed" } }), e("2", "a", "b", "settlement", "Visa", { label: "Settlement net of interchange", amount: { value: 120, unit: "fixed" } })] }) },
  { trap: "amounts", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "ACH", { label: "Payroll $XXX" })] }) },
  { trap: "amounts", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "ACH", { amount: { value: 0, unit: "fixed" } })] }) },
  { trap: "amounts", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "interchange", "Visa", { label: "Interchange, netted", description: "Illustrative CAD 2.16 interchange (1.8% of CAD 25) is netted in settlement." })] }) },
  { trap: "amounts", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "Visa"), e("2", "a", "b", "interchange", "Visa", { label: "Interchange 1.8%" })] }) },
  { trap: "message-drawn-as-money", flow: base({ nodes: [...twoBanks, nd("sw", "intermediary", "SWIFT")], edges: [e("1", "a", "sw", "clearing", "SWIFT", { layers: ["money"], label: "pacs.008" }), e("2", "a", "b", "settlement", "Fedwire")] }) },
  { trap: "card-brand-mismatch", flow: base({ metadata: { ...base({}).metadata, title: "Mastercard credit purchase", primaryRails: ["Mastercard"] }, nodes: [...twoBanks, nd("vss", "treasury", "Visa settlement (VSS)")], edges: [e("1", "a", "vss", "settlement", "Mastercard"), e("2", "vss", "b", "settlement", "Mastercard")] }) },
  { trap: "prose-contradicts-diagram", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "ACH"), e("2", "b", "a", "refund", "ACH", { label: "R01 return" })], annotations: [{ id: "n1", type: "assumption", text: "Returns are not drawn in this view." }] as FlowOfFunds["annotations"] }) },
  { trap: "prose-contradicts-diagram", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "ACH")], annotations: [{ id: "n1", type: "assumption", text: "Interchange is drawn as a netted edge." }] as FlowOfFunds["annotations"] }) },
  // 2026-09-25 release gate round 2 (ca-interac-debit-expert): a settlement system drawn with no leg.
  { trap: "orphan-node", flow: base({ nodes: [...twoBanks, nd("acss", "institution", "ACSS"), nd("lynx", "institution", "Lynx")], edges: [e("1", "a", "acss", "clearing", "ACSS / AFT"), e("2", "a", "b", "settlement", "ACSS / AFT", { label: "Net positions paid over Lynx" })] }) },
  // 2026-09-25 gate round 3 (xb-sandwich-expert): the on-chain leg stops at the chain; the issuer's leg drawn as the payment.
  { trap: "onchain-path", flow: base({ nodes: [n("on", "intermediary", "USD on-ramp"), nd("eth", "institution", "Ethereum (ERC-20)"), n("off", "intermediary", "BRL off-ramp"), n("r", "endpoint", "Supplier")], edges: [e("1", "on", "eth", "transfer", "USDC (ERC-20)", { layers: ["money"], label: "USDC transfer on-chain" }), e("2", "off", "r", "funding", "Pix", { layers: ["money"] })], annotations: [{ id: "w", type: "warning", targetType: "canvas", text: "Not insured." }] as FlowOfFunds["annotations"] }) },
  { trap: "onchain-path", flow: base({ nodes: [nd("c", "institution", "Circle"), n("on", "intermediary", "USD on-ramp")], edges: [e("1", "c", "on", "funding", "USDC (ERC-20)", { layers: ["money"], label: "USDC for the on-ramp" })], annotations: [{ id: "w", type: "warning", targetType: "canvas", text: "Not insured." }] as FlowOfFunds["annotations"] }) },
  // 2026-09-25 gate round 4: prefunding paid INTO the RTP operator; a money leg out of Pay.UK.
  { trap: "money-through-messaging", flow: base({ nodes: [...twoBanks, nd("rtp", "institution", "The Clearing House RTP network"), nd("j", "treasury", "RTP prefunded joint account at FRBNY")], edges: [e("1", "a", "rtp", "funding", "RTP", { layers: ["money"], label: "Participant prefunding" }), e("2", "j", "b", "settlement", "RTP", { layers: ["money", "settlement"] })] }) },
  { trap: "money-through-messaging", flow: base({ nodes: [...twoBanks, nd("p", "institution", "Pay.UK / Faster Payments"), nd("boe", "institution", "Bank of England RTGS")], edges: [e("1", "p", "boe", "settlement", "Faster Payments", { layers: ["money", "settlement"], label: "Net settlement instruction" }), e("2", "a", "boe", "settlement", "Faster Payments", { layers: ["money"] })] }) },
  // Two different banks each touch a money leg, and nothing shows the interbank settlement.
  { trap: "settlement-shown", flow: base({ nodes: [n("s", "endpoint", "Sender"), ...twoBanks, nd("i", "institution", "Interac e-Transfer platform"), n("r", "endpoint", "Recipient")], edges: [e("1", "s", "a", "transfer", "Book transfer / ledger", { layers: ["money"] }), e("2", "a", "i", "clearing", "Interac e-Transfer", { layers: ["message"] }), e("3", "b", "r", "funding", "Book transfer / ledger", { layers: ["money"] })] }) },
);
// 2026-09-26 QA round 3: one planted error per new trap, taken from the QA runs.
negatives.push(
  // e3: the RTP receiving bank only posts the customer credit; nothing reaches it.
  { trap: "receiving-bank-unfunded", flow: base({ nodes: [n("s", "endpoint", "Sending business"), n("sb", "institution", "Sending bank"), nd("rtp", "institution", "The Clearing House (RTP operator)"), nd("j", "treasury", "RTP joint account at the FRBNY"), n("rb", "institution", "Receiving bank"), n("r", "endpoint", "Receiving business")], edges: [e("1", "s", "sb", "transfer", "Book transfer / ledger", { layers: ["money"] }), e("2", "sb", "rtp", "clearing", "RTP", { layers: ["message"] }), e("3", "sb", "j", "settlement", "RTP", { layers: ["money", "settlement"], label: "Position transfer in prefunded account" }), e("4", "rb", "r", "transfer", "Book transfer / ledger", { layers: ["money"], label: "Posts customer credit" })] }) },
  // e4: the MXN payout over SPEI tagged USD.
  { trap: "currency-mismatch", flow: base({ nodes: [n("off", "intermediary", "Stablecoin off-ramp"), n("mb", "institution", "Mexican payout bank")], edges: [e("1", "off", "mb", "funding", "SPEI", { layers: ["money"], currency: "USD", label: "MXN payout funding" })] }) },
  // g2: the pacs.008 stops at SWIFT.
  { trap: "message-ends-at-network", flow: base({ nodes: [...twoBanks, nd("sw", "intermediary", "SWIFT")], edges: [e("1", "a", "sw", "notification", "SWIFT", { layers: ["message"], label: "pacs.008 sent to beneficiary bank" }), e("2", "a", "b", "settlement", "Fedwire", { layers: ["money"] })] }) },
  // e1: an Interac Debit "Merchant deposit account" box.
  { trap: "account-as-party", flow: base({ nodes: [n("acq", "institution", "Acquirer / processor"), nd("mda", "treasury", "Merchant deposit account"), n("m", "endpoint", "Merchant")], edges: [e("1", "acq", "mda", "funding", "Book transfer / ledger", { layers: ["money"], label: "Merchant proceeds credited" })] }) },
  // b1: Visa "Net positions calculated" drawn as money.
  { trap: "message-drawn-as-money", flow: base({ nodes: [nd("v", "institution", "Visa"), nd("vss", "treasury", "Visa settlement (VSS)")], edges: [e("1", "v", "vss", "settlement", "Visa", { layers: ["money"], label: "Net positions calculated" })] }) },
  // Release gate cards-visa-beginner: the merchant is never paid.
  { trap: "merchant-unfunded", flow: base({ nodes: [n("c", "endpoint", "Cardholder"), n("m", "endpoint", "Store"), n("acq", "institution", "Acquirer"), n("iss", "institution", "Issuer"), nd("vss", "treasury", "Visa settlement (VSS)")], edges: [e("1", "c", "m", "authorization", "Visa"), e("2", "iss", "vss", "settlement", "Visa", { layers: ["money"] }), e("3", "vss", "acq", "settlement", "Visa", { layers: ["money"] })] }) },
  // e4: the on-ramp funded "over SWIFT" by a US company.
  { trap: "onramp-rail", flow: base({ nodes: [n("pb", "institution", "US payer bank"), n("on", "intermediary", "Stablecoin on-ramp")], edges: [e("1", "pb", "on", "funding", "SWIFT", { layers: ["money"], currency: "USD", label: "USD wire funding" })] }) },
  // Release gate (Haiku fallback): the Bank of Canada "operates" Lynx, in a note.
  { trap: "operator-overseer", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "Lynx")], annotations: [{ id: "n1", type: "note", targetType: "canvas", text: "The Bank of Canada operates Lynx, the high-value system." }] as FlowOfFunds["annotations"] }) },
);
// 2026-09-26 final review: one planted error per finding, from the gate runs.
const interacProcessor = () =>
  base({ nodes: [n("iss", "institution", "Cardholder's issuing bank"), nd("acq", "intermediary", "Acquirer / processor", { subtype: "acquirer-processor", jurisdiction: "CA" }), nd("boc", "institution", "Bank of Canada", { subtype: "central-bank" }), n("m", "endpoint", "Retailer")], edges: [e("s1", "iss", "boc", "settlement", "Lynx", { layers: ["money", "settlement"], label: "Issuer settles net position" }), e("s2", "boc", "acq", "settlement", "Lynx", { layers: ["money", "settlement"], label: "Acquirer receives net settlement" }), e("f", "acq", "m", "funding", "Book transfer / ledger", { layers: ["money"], label: "Merchant funded" })] });
const vietnamWire = () =>
  base({ nodes: [n("pb", "institution", "Canadian bank"), nd("corr", "institution", "USD correspondent bank", { jurisdiction: "US" }), nd("fed", "treasury", "Federal Reserve settlement accounts"), nd("vn", "institution", "Supplier's bank in Vietnam"), n("sup", "endpoint", "Vietnamese supplier")], edges: [e("w1", "pb", "corr", "funding", "Book transfer / ledger", { layers: ["money"], label: "USD nostro debited" }), e("w2", "corr", "fed", "settlement", "Fedwire", { layers: ["money", "settlement"], label: "USD settlement sent via Fedwire" }), e("w3", "fed", "vn", "settlement", "Fedwire", { layers: ["money", "settlement"], label: "USD payment reaches beneficiary bank" }), e("w4", "vn", "sup", "transfer", "Book transfer / ledger", { layers: ["money"], label: "Supplier credited" })] });
const mtoSplit = () =>
  base({ nodes: [n("s", "endpoint", "US sender"), nd("op", "intermediary", "Money transfer operator", { subtype: "money transfer operator" }), nd("usa", "treasury", "Operator's US USD account"), nd("fx", "intermediary", "Operator FX", { subtype: "foreign exchange", description: "Converts USD to EUR at the operator's rate." }), nd("eua", "treasury", "Operator's EUR prefunded account"), n("rb", "institution", "Recipient's German bank"), n("r", "endpoint", "Recipient")], edges: [e("m1", "s", "usa", "transfer", "ACH", { layers: ["money"], label: "USD pay-in" }), e("m2", "usa", "fx", "transfer", "Book transfer / ledger", { layers: ["money"], label: "USD converted" }), e("m3", "fx", "eua", "funding", "Book transfer / ledger", { layers: ["money"], label: "EUR allocated" }), e("m4", "eua", "rb", "settlement", "SEPA", { layers: ["money", "settlement"], label: "Local EUR payout" }), e("m5", "rb", "r", "transfer", "Book transfer / ledger", { layers: ["money"], label: "Recipient credited" })] });
const bitcoinPayment = () =>
  base({ nodes: [n("payer", "endpoint", "Payer"), nd("pw", "treasury", "Payer self-custody wallet"), nd("net", "institution", "Bitcoin network (miners)"), nd("qw", "treasury", "Payee self-custody wallet"), n("payee", "endpoint", "Payee")], edges: [e("b1", "payer", "pw", "transfer", "Book transfer / ledger", { layers: ["money"], label: "Authorize wallet spend" }), e("b2", "pw", "net", "transfer", "Bitcoin on-chain", { layers: ["money", "message"], label: "Broadcast transaction" }), e("b3", "net", "qw", "notification", "Bitcoin on-chain", { layers: ["message"], label: "Confirmations accrue" }), e("b4", "pw", "qw", "transfer", "Bitcoin on-chain", { layers: ["money", "settlement"], label: "Bitcoin transfer settles on-chain" })], annotations: [{ id: "w", type: "warning", targetType: "canvas", text: "Not a bank deposit." }] as FlowOfFunds["annotations"] });
negatives.push(
  // 1. Interac Debit flagship: the acquirer / processor paid its net position by the Bank of Canada.
  { trap: "processor-central-bank", flow: interacProcessor() },
  // 2. MTO flagship: "FX" / "conversion" on the Fedwire rebalancing leg; the orphan operator.
  { trap: "fx-in-network", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "funding", "Fedwire", { layers: ["money", "settlement"], label: "Rebalance settlement", description: "The currency conversion path is not specified." })] }) },
  { trap: "fx-in-network", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "CHAPS", { label: "GBP leg with FX" })] }) },
  { trap: "fx-in-network", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "Lynx", { label: "Converted and settled" })] }) },
  { trap: "orphan-node", flow: mtoSplit() },
  // 3. The Vietnam wire: the beneficiary bank paid by the Federal Reserve; a Fedwire leg into a foreign bank.
  { trap: "foreign-bank-at-fed", flow: vietnamWire() },
  { trap: "foreign-bank-at-fed", flow: base({ nodes: [nd("corr", "institution", "US correspondent bank", { jurisdiction: "US" }), n("vcb", "institution", "Vietcombank")], edges: [e("1", "corr", "vcb", "settlement", "Fedwire", { layers: ["money", "settlement"] })] }) },
  { trap: "foreign-bank-at-fed", flow: base({ nodes: [nd("ca", "institution", "Canadian bank", { jurisdiction: "CA" }), nd("corr", "intermediary", "US correspondent bank", { jurisdiction: "US" })], edges: [e("1", "ca", "corr", "settlement", "Fedwire", { layers: ["money", "settlement"], label: "Debit USD nostro, send to correspondent" })] }) },
  // 4. Bitcoin flagship: the transfer stops at the miners; the payee floats beside its wallet.
  { trap: "onchain-path", flow: bitcoinPayment() },
  { trap: "orphan-node", flow: bitcoinPayment() },
);
const finalReviewPositives: { name: string; trap: string; flow: FlowOfFunds }[] = [
  { name: "Fedwire leg that says the FX happened at the operator", trap: "fx-in-network", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "funding", "Fedwire", { label: "USD rebalancing (after FX at the operator)" })] }) },
  { name: "Fedwire leg that says no FX happens on it", trap: "fx-in-network", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "Fedwire", { description: "USD only; no FX happens on Fedwire." })] }) },
  { name: "SWIFT leg naming where the FX happens", trap: "fx-in-network", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "funding", "SWIFT", { layers: ["message"], description: "The FX execution point depends on the operator's banks." })] }) },
  { name: "US correspondent credits the Vietnamese bank by book transfer", trap: "foreign-bank-at-fed", flow: base({ nodes: [nd("fed", "treasury", "Federal Reserve settlement accounts"), nd("corr", "institution", "Beneficiary bank's US correspondent", { jurisdiction: "US" }), n("vcb", "institution", "Vietcombank")], edges: [e("1", "fed", "corr", "settlement", "Fedwire", { layers: ["money", "settlement"] }), e("2", "corr", "vcb", "transfer", "Book transfer / ledger", { layers: ["money"] })] }) },
  { name: "A foreign bank's New York branch settles over Fedwire", trap: "foreign-bank-at-fed", flow: base({ nodes: [nd("db", "institution", "Deutsche Bank (New York branch)", { jurisdiction: "EU" }), nd("us", "institution", "US beneficiary bank", { jurisdiction: "US" })], edges: [e("1", "db", "us", "settlement", "Fedwire", { layers: ["money", "settlement"] })] }) },
  { name: "SWIFT message to a foreign bank is not a Fed leg", trap: "foreign-bank-at-fed", flow: base({ nodes: [nd("corr", "institution", "US correspondent bank", { jurisdiction: "US" }), n("vcb", "institution", "Vietcombank")], edges: [e("1", "corr", "vcb", "notification", "SWIFT", { layers: ["message"], label: "pacs.008" })] }) },
  { name: "A wallet that names its chain is the receiving wallet, not the chain", trap: "onchain-path", flow: base({ nodes: [n("on", "intermediary", "On-ramp"), nd("w", "intermediary", "Off-ramp wallet (Ethereum)")], edges: [e("1", "on", "w", "transfer", "USDC (ERC-20)", { layers: ["money"], label: "USDC sent" })], annotations: [{ id: "w", type: "warning", targetType: "canvas", text: "Not insured." }] as FlowOfFunds["annotations"] }) },
];

// 2026-09-27 polish review: card clearing drawn issuer -> network (a UK Visa
// debit flow drew "Clearing record: Barclays -> Visa", Barclays the issuer).
const ukDebitParties = (issuer: ReturnType<typeof nd>) => [
  n("shop", "endpoint", "UK shopper"),
  issuer,
  nd("visa", "intermediary", "Visa", { subtype: "network" }),
  nd("vss", "treasury", "Visa settlement (VSS)"),
  n("acq", "institution", "Merchant acquirer"),
  n("m", "endpoint", "Corner shop"),
];
const ukDebitLegs = [
  e("a1", "acq", "visa", "authorization", "Visa", { layers: ["message"], label: "Authorization request" }),
  e("a2", "visa", "bar", "authorization", "Visa", { layers: ["message"], label: "Authorization request" }),
  e("d1", "bar", "shop", "funding", "Book transfer / ledger", { layers: ["money"], label: "Account debited" }),
  e("s1", "bar", "vss", "settlement", "VisaNet Settlement Service", { layers: ["money", "settlement"], label: "Issuer settles net position" }),
  e("s2", "vss", "acq", "settlement", "VisaNet Settlement Service", { layers: ["money", "settlement"], label: "Acquirer receives net settlement" }),
  e("f1", "acq", "m", "funding", "Book transfer / ledger", { layers: ["money"], label: "Merchant funded" }),
];
const ukDebit = (clearing: FlowOfFunds["edges"][number], issuer = nd("bar", "institution", "Barclays", { subtype: "issuer" })) =>
  base({ nodes: ukDebitParties(issuer), edges: [...ukDebitLegs, clearing] });
const clearingPlanted: { name: string; flow: FlowOfFunds }[] = [
  { name: "issuer subtype, clearing leg", flow: ukDebit(e("c8", "bar", "visa", "clearing", "Visa clearing", { layers: ["message"], label: "Clearing record", ordinal: 8 })) },
  { name: "unnamed issuer (the cardholder's bank), clearing leg", flow: ukDebit(e("c8", "bar", "visa", "clearing", "Visa clearing", { label: "Clearing record", description: "Barclays sends the clearing record to Visa." }), n("bar", "institution", "Barclays")) },
  { name: "issuing bank presenting to a card network", flow: base({ nodes: [n("iss", "institution", "Issuing bank"), n("net", "intermediary", "Card network")], edges: [e("1", "iss", "net", "notification", "Mastercard", { layers: ["message"], label: "First presentment" })] }) },
];
negatives.push(...clearingPlanted.map((p) => ({ trap: "clearing-direction", flow: p.flow })));
finalReviewPositives.push(
  { name: "Issuer -> network authorization response", trap: "clearing-direction", flow: ukDebit(e("r", "bar", "visa", "authorization", "Visa", { layers: ["message"], label: "Authorization response (approved)" })) },
  { name: "Issuer -> network approval drawn as a clearing-type message", trap: "clearing-direction", flow: ukDebit(e("r", "bar", "visa", "clearing", "Visa", { layers: ["message"], label: "Approval response" })) },
  { name: "Issuer funds its settlement at the settlement service", trap: "clearing-direction", flow: ukDebit(e("s", "bar", "vss", "funding", "Faster Payments", { layers: ["money"], label: "Issuer settlement funding", description: "Issuer sends funds to Visa's settlement account." })) },
  { name: "Issuer -> Visa settlement funding drawn to the switch", trap: "clearing-direction", flow: ukDebit(e("s", "bar", "visa", "settlement", "Visa", { layers: ["money", "settlement"], label: "Net settlement funding" })) },
  { name: "Acquirer -> network clearing", trap: "clearing-direction", flow: ukDebit(e("c", "acq", "visa", "clearing", "Visa clearing", { layers: ["message"], label: "Clearing records" })) },
  { name: "Network -> issuer clearing", trap: "clearing-direction", flow: ukDebit(e("c", "visa", "bar", "clearing", "Visa clearing", { layers: ["message"], label: "Clearing record" })) },
  { name: "Issuer raises a chargeback through the network", trap: "clearing-direction", flow: ukDebit(e("cb", "bar", "visa", "clearing", "Visa disputes", { layers: ["message", "exception"], label: "Chargeback clearing" })) },
  { name: "Interac e-Transfer: sender bank registers the transfer", trap: "clearing-direction", flow: base({ nodes: [n("s", "endpoint", "Sender"), n("sb", "institution", "Sender's bank"), n("i", "intermediary", "Interac e-Transfer platform")], edges: [e("1", "s", "sb", "funding", "Book transfer / ledger", { layers: ["money"] }), e("2", "sb", "i", "clearing", "Interac e-Transfer", { layers: ["message"], label: "Register transfer" })] }) },
);

// 2026-09-27 week one (edit-on-us): an on-us flow passes once its book
// transfer is drawn; two banks still need their settlement shown.
const onUsParties = [n("s", "endpoint", "Sender"), n("bk", "institution", "Both customers' bank", "bank"), nd("i", "institution", "Interac e-Transfer platform", { subtype: "network" }), n("r", "endpoint", "Recipient")];
const onUsFee = e("fee", "bk", "i", "fee", "Interac", { layers: ["money"], label: "Platform fee, if applicable" });
finalReviewPositives.push(
  { name: "On-us e-Transfer with a platform fee paid to Interac", trap: "settlement-shown", flow: base({ nodes: onUsParties, edges: [e("1", "s", "bk", "transfer", "Book transfer / ledger", { layers: ["money"], label: "Debit sender account" }), e("2", "bk", "i", "clearing", "Interac e-Transfer", { layers: ["message"] }), e("3", "bk", "r", "transfer", "Book transfer / ledger", { layers: ["money"], label: "Credit recipient account" }), onUsFee] }) },
  { name: "On-us: the book transfer (same bank) leg is the settlement", trap: "settlement-shown", flow: base({ nodes: [...onUsParties, n("p", "institution", "Bill payment processor")], edges: [e("1", "s", "bk", "transfer", "Book transfer / ledger", { layers: ["money"] }), e("3", "bk", "r", "transfer", "Book transfer / ledger", { layers: ["money"], label: "Book transfer (same bank)" }), e("4", "bk", "p", "funding", "Book transfer / ledger", { layers: ["money"], label: "Processor collects" })] }) },
);
negatives.push(
  // Two banks credit and debit their own customers; a fee to Interac does not stand in for settlement.
  { trap: "settlement-shown", flow: base({ nodes: [n("s", "endpoint", "Sender"), ...twoBanks, nd("i", "institution", "Interac e-Transfer platform"), n("r", "endpoint", "Recipient")], edges: [e("1", "s", "a", "transfer", "Book transfer / ledger", { layers: ["money"] }), e("2", "a", "i", "fee", "Interac", { layers: ["money"] }), e("3", "b", "r", "funding", "Book transfer / ledger", { layers: ["money"] })] }) },
  // A "same bank" label cannot hide two banks.
  { trap: "settlement-shown", flow: base({ nodes: [n("s", "endpoint", "Sender"), ...twoBanks, n("r", "endpoint", "Recipient")], edges: [e("1", "s", "a", "transfer", "Book transfer / ledger", { layers: ["money"] }), e("3", "b", "r", "transfer", "Book transfer / ledger", { layers: ["money"], label: "Book transfer (same bank)" })] }) },
);

for (const neg of negatives) {
  const hit = checkTraps(neg.flow).some((v) => v.trap === neg.trap);
  if (!hit) { failed++; console.log(`✗ negative fixture did not trip ${neg.trap}`); }
}
const releaseRoundtrip = negatives.find((v) => v.trap === "card-settlement-roundtrip")?.flow;
if (!releaseRoundtrip || !repairableTraps(releaseRoundtrip).some((v) => v.trap === "card-settlement-roundtrip")) {
  failed++; console.log("✗ card settlement round trip did not enter the one-round repair lint");
} else if (!/Check this:.*same bank/.test(trapFlagNote(repairableTraps(releaseRoundtrip), releaseRoundtrip) ?? "")) {
  failed++; console.log("✗ card settlement round trip has no reader-facing warning if repair fails");
}

// Near misses: correct statements that must NOT trip the new traps.
const positives: { name: string; trap: string; flow: FlowOfFunds }[] = [
  { name: "RTP operator directs the position transfer into the joint account; message legs to the operator", trap: "money-through-messaging", flow: base({ nodes: [...twoBanks, nd("rtp", "institution", "RTP network (The Clearing House)"), nd("j", "treasury", "RTP prefunded joint account (at FRBNY)")], edges: [e("1", "a", "rtp", "transfer", "RTP", { layers: ["message"], label: "Submit credit-push instruction" }), e("2", "rtp", "j", "settlement", "RTP", { layers: ["money"], label: "Position transfer in joint account" }), e("3", "j", "b", "settlement", "RTP", { layers: ["money"] })] }) },
  { name: "Visa switch carries messages; money via Visa settlement (VSS)", trap: "money-through-messaging", flow: base({ nodes: [...twoBanks, nd("v", "institution", "Visa network"), nd("vss", "treasury", "Visa settlement (VSS)")], edges: [e("1", "b", "v", "authorization", "Visa"), e("2", "a", "vss", "settlement", "Visa", { layers: ["money"] }), e("3", "vss", "b", "settlement", "Visa", { layers: ["money"] })] }) },
  { name: "On-chain leg wallet to wallet; issuer leg is a mint", trap: "onchain-path", flow: base({ nodes: [nd("c", "institution", "Circle (USDC issuer)"), n("on", "intermediary", "USD on-ramp"), nd("eth", "institution", "Ethereum validators"), n("off", "intermediary", "BRL off-ramp")], edges: [e("1", "c", "on", "funding", "USDC (ERC-20)", { layers: ["money"], label: "Mint USDC against USD" }), e("2", "on", "eth", "transfer", "USDC (ERC-20)", { layers: ["money"], label: "USDC sent" }), e("3", "eth", "off", "transfer", "USDC (ERC-20)", { layers: ["money"], label: "USDC received" })], annotations: [{ id: "w", type: "warning", targetType: "canvas", text: "Not insured." }] as FlowOfFunds["annotations"] }) },
  { name: "Regulator and rulebook owner stand alone as context", trap: "orphan-node", flow: base({ nodes: [...twoBanks, nd("osfi", "institution", "OSFI"), nd("nacha", "institution", "Nacha", { subtype: "rulebook" }), nd("reg", "institution", "Payments Canada (regulator)")], edges: [e("1", "a", "b", "settlement", "Lynx")] }) },
  // 2026-09-25 release gate regression (edit-on-us): one bank serves both people,
  // Interac carries messages only, both money legs are book entries at that bank.
  { name: "On-us e-Transfer: book transfer inside one bank", trap: "settlement-shown", flow: base({ nodes: [n("s", "endpoint", "Sender"), n("bk", "institution", "Same bank (sender and recipient)", "bank"), n("i", "institution", "Interac e-Transfer platform", "network"), n("r", "endpoint", "Recipient")], edges: [e("1", "s", "bk", "transfer", "Book transfer / ledger", { layers: ["money"] }), e("2", "bk", "i", "clearing", "Interac", { layers: ["message"] }), e("3", "i", "r", "notification", "Interac", { layers: ["message"] }), e("4", "bk", "r", "funding", "Book transfer / ledger", { layers: ["money"] })] }) },
  { name: "Payments Canada operates Lynx; BoC oversees and holds accounts", trap: "operator-overseer", flow: base({ nodes: [...twoBanks, nd("lynx", "institution", "Lynx (Payments Canada)", { description: "Operated by Payments Canada; overseen by the Bank of Canada, which holds the settlement accounts." }), nd("boc", "treasury", "Bank of Canada Lynx settlement accounts")], edges: [e("1", "a", "lynx", "settlement", "Lynx"), e("2", "lynx", "boc", "settlement", "Lynx"), e("3", "boc", "b", "settlement", "Lynx")] }) },
  { name: "RTP joint account at the NY Fed; FedNow run by the Fed", trap: "operator-overseer", flow: base({ nodes: [...twoBanks, nd("j", "treasury", "RTP prefunded joint account (at FRBNY)"), nd("r", "institution", "RTP (The Clearing House)", { description: "The Federal Reserve operates FedNow, while TCH runs RTP." })], edges: [e("1", "a", "j", "settlement", "RTP"), e("2", "j", "b", "settlement", "RTP"), e("3", "a", "r", "clearing", "RTP")] }) },
  { name: "Nacha rules, FedACH operates", trap: "operator-overseer", flow: base({ nodes: [...twoBanks, nd("op", "institution", "ACH operator (FedACH)", { description: "Operates under Nacha ACH rules." })], edges: [e("1", "a", "op", "clearing", "ACH"), e("2", "a", "b", "settlement", "ACH")] }) },
  { name: "FedNow return as a new credit push", trap: "instant-no-reversal", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "FedNow"), e("2", "b", "a", "refund", "FedNow", { label: "Return as a new payment (pacs.004)" })] }) },
  { name: "Reversal request is a message", trap: "instant-no-reversal", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "RTP"), e("2", "a", "b", "notification", "RTP", { label: "Request for return" })] }) },
  { name: "UPI auto-reversal of a failed debit", trap: "instant-no-reversal", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "UPI", { label: "Net settlement" }), e("2", "b", "a", "refund", "UPI", { label: "Auto-reversal of failed debit" })] }) },
  { name: "Visa chargeback is fine", trap: "instant-no-reversal", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "Visa"), e("2", "b", "a", "chargeback", "Visa", { label: "Chargeback" })] }) },
  { name: "Correspondent bank that holds the nostro", trap: "nostro-as-party", flow: base({ nodes: [...twoBanks, nd("c", "intermediary", "USD correspondent bank (holds the nostro)")], edges: [e("1", "a", "c", "settlement", "Book transfer / ledger"), e("2", "c", "b", "settlement", "Fedwire")] }) },
  { name: "FX at the bank; SWIFT only messages", trap: "fx-in-network", flow: base({ nodes: [nd("a", "institution", "Canadian bank", { description: "Converts CAD to USD at its rate." }), n("b", "institution", "US bank"), nd("sw", "intermediary", "SWIFT", { description: "Messages only; no FX conversion happens here." })], edges: [e("1", "a", "sw", "clearing", "SWIFT", { label: "pacs.008 (USD, after FX at the bank)" }), e("2", "a", "b", "settlement", "Fedwire")] }) },
  { name: "Card network converts currency (allowed)", trap: "fx-in-network", flow: base({ nodes: [...twoBanks, nd("v", "institution", "Visa (cross-border)", { description: "Sets the FX rate and converts to the billing currency." })], edges: [e("1", "a", "v", "clearing", "Visa"), e("2", "a", "b", "settlement", "Visa")] }) },
  { name: "Acquiring bank settles at the Fed", trap: "processor-central-bank", flow: base({ nodes: [n("acq", "institution", "Acquiring bank"), nd("fed", "treasury", "Federal Reserve master accounts"), ...twoBanks], edges: [e("1", "acq", "fed", "settlement", "Fedwire"), e("2", "a", "b", "settlement", "Fedwire")] }) },
  { name: "Pix payment institution settles at the BCB (allowed)", trap: "processor-central-bank", flow: base({ nodes: [nd("psp", "intermediary", "Receiving PSP (payment institution)"), nd("bcb", "treasury", "Banco Central do Brasil PI accounts"), ...twoBanks], edges: [e("1", "psp", "bcb", "settlement", "SPI"), e("2", "a", "b", "settlement", "SPI")] }) },
  { name: "Stablecoin NOT insured; FBO pass-through insured", trap: "claim-not-deposit", flow: base({ nodes: [...twoBanks, nd("w", "intermediary", "USDC wallet", { description: "A claim on the issuer, not FDIC-insured." }), nd("f", "treasury", "FBO account at sponsor bank", { description: "FDIC-insured deposits (pass-through)." })], edges: [e("1", "a", "b", "settlement", "ACH"), e("2", "a", "w", "funding", "USDC on-chain"), e("3", "a", "f", "funding", "ACH")], annotations: [{ id: "w1", type: "warning", text: "Stablecoins are not bank deposits and are not FDIC or CDIC insured." }] as FlowOfFunds["annotations"] }) },
  { name: "Net settlement amount below gross; illustrative interchange", trap: "amounts", flow: base({ nodes: [n("c", "endpoint", "Cardholder"), n("m", "endpoint", "Merchant"), ...twoBanks], edges: [e("1", "c", "m", "authorization", "Visa", { amount: { value: 120, unit: "fixed" } }), e("2", "a", "b", "settlement", "Visa", { label: "Settlement net of interchange", amount: { value: 117.84, unit: "fixed" } }), e("3", "b", "a", "interchange", "Visa", { label: "Interchange (illustrative 1.8%, netted)" })] }) },
  { name: "Interchange arithmetic matches the stated purchase", trap: "amounts", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "interchange", "Visa", { label: "Interchange, netted", description: "Illustrative CAD 0.45 interchange (1.8% of CAD 25) is netted in settlement." })] }) },
  { name: "Actual card settlement account is named", trap: "card-settlement-service-money", flow: base({ metadata: { ...base({}).metadata, title: "Visa card purchase", primaryRails: ["Visa"] }, nodes: [n("isb", "institution", "Issuer settlement bank"), n("asb", "institution", "Acquirer settlement bank"), nd("acct", "treasury", "Visa settlement account at designated bank")], edges: [e("1", "isb", "acct", "settlement", "Visa", { layers: ["money", "settlement"] }), e("2", "acct", "asb", "settlement", "Visa", { layers: ["money", "settlement"] })] }) },
  { name: "Mastercard flow with Mastercard settlement", trap: "card-brand-mismatch", flow: base({ metadata: { ...base({}).metadata, title: "Mastercard credit purchase", primaryRails: ["Mastercard"] }, nodes: [...twoBanks, nd("mss", "treasury", "Mastercard settlement")], edges: [e("1", "a", "mss", "settlement", "Mastercard"), e("2", "mss", "b", "settlement", "Mastercard")] }) },
  { name: "Note that matches the diagram", trap: "prose-contradicts-diagram", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "ACH")], annotations: [{ id: "n1", type: "assumption", text: "Returns and refunds are not drawn; one settlement window is shown." }] as FlowOfFunds["annotations"] }) },
  // 2026-09-26 QA round 3 near misses.
  { name: "Serial wire: the beneficiary bank gets a Fedwire credit and no separate message", trap: "receiving-bank-unfunded", flow: base({ nodes: [n("c", "institution", "US correspondent"), nd("fed", "treasury", "Fedwire"), n("bb", "institution", "Beneficiary bank"), n("r", "endpoint", "Supplier")], edges: [e("1", "c", "fed", "settlement", "Fedwire", { layers: ["money"] }), e("2", "fed", "bb", "settlement", "Fedwire", { layers: ["money"] }), e("3", "bb", "r", "transfer", "Book transfer / ledger", { layers: ["money"] })] }) },
  { name: "On-us transfer: one bank takes the payer's money and credits the payee", trap: "receiving-bank-unfunded", flow: base({ nodes: [n("s", "endpoint", "Sender"), n("bk", "institution", "Same bank"), n("r", "endpoint", "Recipient")], edges: [e("1", "s", "bk", "transfer", "Book transfer / ledger", { layers: ["money"] }), e("2", "bk", "r", "transfer", "Book transfer / ledger", { layers: ["money"] })] }) },
  { name: "USDC leg stays USD even when its description names the payout currency", trap: "currency-mismatch", flow: base({ nodes: [n("on", "intermediary", "On-ramp"), n("off", "intermediary", "BRL off-ramp")], edges: [e("1", "on", "off", "transfer", "USDC (ERC-20)", { layers: ["money"], currency: "USD", label: "USDC sent for payout", description: "Converted to BRL at the off-ramp." })] }) },
  { name: "A rail string naming several rails is not one currency", trap: "currency-mismatch", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "funding", "Domestic rail (Pix, bank transfer, or NEFT)", { layers: ["money"], currency: "INR" })] }) },
  { name: "A Pix key lookup ends at DICT", trap: "message-ends-at-network", flow: base({ nodes: [...twoBanks, nd("d", "institution", "DICT (Alias Directory)")], edges: [e("1", "a", "d", "notification", "Pix", { layers: ["message"], label: "Resolve Pix key" }), e("2", "a", "b", "settlement", "SPI", { layers: ["money"] })] }) },
  { name: "Settlement and FBO accounts are venues, not parties", trap: "account-as-party", flow: base({ nodes: [...twoBanks, nd("s", "treasury", "Bank of Canada settlement accounts"), nd("f", "treasury", "FBO account at sponsor bank"), nd("j", "treasury", "RTP joint account at FRBNY")], edges: [e("1", "a", "s", "settlement", "Lynx"), e("2", "s", "b", "settlement", "Lynx"), e("3", "a", "f", "funding", "ACH"), e("4", "a", "j", "settlement", "RTP")] }) },
  { name: "Net settlement paid is money", trap: "message-drawn-as-money", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "Visa", { layers: ["money"], label: "Net position paid (calculated by Visa)" })] }) },
  { name: "A Canadian payer wires USD to a US exchange over SWIFT", trap: "onramp-rail", flow: base({ nodes: [nd("pb", "institution", "Canadian bank", { jurisdiction: "CA" }), nd("x", "intermediary", "US crypto exchange", { jurisdiction: "US" })], edges: [e("1", "pb", "x", "funding", "SWIFT", { layers: ["money"], currency: "USD" })] }) },
  { name: "A note that gets the Lynx operator right", trap: "operator-overseer", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "Lynx")], annotations: [{ id: "n1", type: "note", targetType: "canvas", text: "Payments Canada operates Lynx; the Bank of Canada oversees it and holds the settlement accounts." }] as FlowOfFunds["annotations"] }) },
];
// 2026-10-01 real-user asks (Philippines, Australia, XRP): one planted error
// per new trap-table entry, and correct statements that must stay clean.
negatives.push(
  { trap: "gross-net", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "InstaPay", { label: "Real-time gross settlement at the BSP" })] }) },
  { trap: "gross-net", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "NPP", { label: "Deferred net settlement at the RBA" })] }) },
  { trap: "gross-net", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "BECS", { label: "Settles gross, one by one" })] }) },
  { trap: "availability-vs-finality", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "InstaPay", { timing: "Instant" })] }) },
  { trap: "operator-overseer", flow: base({ nodes: [...twoBanks, nd("npp", "institution", "NPP (Reserve Bank of Australia)")], edges: [e("1", "a", "npp", "notification", "NPP"), e("2", "a", "b", "settlement", "NPP")] }) },
  { trap: "operator-overseer", flow: base({ nodes: [...twoBanks, nd("sw", "institution", "InstaPay switch", { description: "InstaPay, operated by the BSP, routes the credit." })], edges: [e("1", "a", "sw", "notification", "InstaPay"), e("2", "a", "b", "settlement", "InstaPay", { label: "Net settlement" })] }) },
  { trap: "emerging-rail-warning", flow: base({ nodes: [n("x1", "intermediary", "Sending exchange XRP wallet"), n("x2", "intermediary", "Destination exchange XRP wallet")], edges: [e("1", "x1", "x2", "transfer", "XRP Ledger")] }) },
  { trap: "onchain-path", flow: base({ nodes: [n("x1", "intermediary", "Sending exchange wallet"), nd("xrpl", "institution", "XRP Ledger"), n("x2", "intermediary", "Payout partner")], edges: [e("1", "x1", "xrpl", "transfer", "XRP Ledger", { layers: ["money"], label: "XRP sent" }), e("2", "x2", "x1", "notification", "XRP Ledger")], annotations: [{ id: "w", type: "warning", targetType: "canvas", text: "Not a bank deposit." }] as FlowOfFunds["annotations"] }) },
  // 2026-10-01 b: PHP/AUD/ZAR are real codes now; a domestic leg tagged USD is a mismatch.
  { trap: "currency-mismatch", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "funding", "InstaPay", { layers: ["money"], currency: "USD", label: "Merchant credited" })] }) },
  { trap: "currency-mismatch", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "funding", "PayShap", { layers: ["money"], currency: "USD", label: "Recipient credited" })] }) },
  // Live run 2026-10-01 (ph-remit): a settlement money leg out of the InstaPay switch.
  { trap: "money-through-messaging", flow: base({ nodes: [...twoBanks, nd("ip", "institution", "BancNet / PNPI InstaPay switch")], edges: [e("1", "a", "ip", "clearing", "InstaPay"), e("2", "ip", "b", "settlement", "PhilPaSSplus", { label: "Net position settlement" })] }) },
  { trap: "money-through-messaging", flow: base({ nodes: [...twoBanks, nd("npp", "institution", "NPP Australia")], edges: [e("1", "a", "npp", "settlement", "NPP", { layers: ["money"], label: "Funds sent" }), e("2", "npp", "b", "settlement", "NPP", { layers: ["money"], label: "Funds received" })] }) },
  { trap: "claim-not-deposit", flow: base({ nodes: [...twoBanks, nd("g", "intermediary", "GCash", { description: "E-money balance; a PDIC-insured deposit." })], edges: [e("1", "a", "b", "settlement", "InstaPay", { label: "Net settlement" })] }) },
);
positives.push(
  { name: "InstaPay settles net in PhilPaSSplus cycles", trap: "gross-net", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "InstaPay", { label: "Net positions settled in PhilPaSSplus", timing: "Next settlement cycle" })] }) },
  { name: "NPP settles gross in the FSS", trap: "gross-net", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "NPP", { label: "Real-time gross settlement in the RBA FSS" })] }) },
  { name: "NPP Australia operates NPP; the RBA settles", trap: "operator-overseer", flow: base({ nodes: [...twoBanks, nd("npp", "institution", "NPP Australia (AP+)", { description: "Operates the NPP; the RBA settles each payment in its Fast Settlement Service." })], edges: [e("1", "a", "npp", "notification", "NPP"), e("2", "a", "b", "settlement", "NPP")] }) },
  { name: "XRP wallet to wallet with a warning", trap: "onchain-path", flow: base({ nodes: [n("x1", "intermediary", "Sending exchange wallet"), nd("xrpl", "institution", "XRP Ledger"), n("x2", "intermediary", "Destination exchange wallet")], edges: [e("1", "x1", "x2", "transfer", "XRP Ledger", { layers: ["money"], label: "XRP transfer" }), e("2", "x1", "xrpl", "notification", "XRP Ledger", { label: "Validated ledger" })], annotations: [{ id: "w", type: "warning", targetType: "canvas", text: "Not a bank deposit." }] as FlowOfFunds["annotations"] }) },
  { name: "InstaPay switch carries messages; banks settle in PhilPaSSplus", trap: "money-through-messaging", flow: base({ nodes: [...twoBanks, nd("ip", "institution", "InstaPay switch (BancNet)"), nd("ph", "treasury", "PhilPaSSplus settlement accounts (BSP)")], edges: [e("1", "a", "ip", "clearing", "InstaPay", { layers: ["message"] }), e("2", "ip", "b", "clearing", "InstaPay", { layers: ["message"] }), e("3", "a", "ph", "settlement", "PhilPaSSplus", { label: "Net position paid" }), e("4", "ph", "b", "settlement", "PhilPaSSplus", { label: "Net position received" })] }) },
  { name: "NPP payment settled in ESAs at the RBA FSS", trap: "money-through-messaging", flow: base({ nodes: [...twoBanks, nd("npp", "institution", "NPP Australia"), nd("fss", "treasury", "Exchange Settlement Accounts (RBA FSS)")], edges: [e("1", "a", "npp", "notification", "NPP", { layers: ["message"] }), e("2", "npp", "b", "notification", "NPP", { layers: ["message"] }), e("3", "a", "fss", "settlement", "NPP", { label: "Gross settlement in the FSS" }), e("4", "fss", "b", "settlement", "NPP", { label: "Gross settlement in the FSS" })] }) },
  { name: "InstaPay leg in PHP, NPP leg in AUD", trap: "currency-mismatch", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "funding", "InstaPay", { layers: ["money"], currency: "PHP", label: "Merchant credited" }), e("2", "a", "b", "funding", "NPP", { layers: ["money"], currency: "AUD", label: "Payee credited" })] }) },
  { name: "GCash e-money is not PDIC-insured", trap: "claim-not-deposit", flow: base({ nodes: [...twoBanks, nd("g", "intermediary", "GCash (e-money issuer)", { description: "E-money, not a deposit and not PDIC-insured." })], edges: [e("1", "a", "b", "settlement", "InstaPay", { label: "Net settlement" })] }) },
);
// 2026-10-01 securities settlement (ETF purchases): the exchange holds no
// money, and the investor never pays the ETF manager.
negatives.push(
  { trap: "securities-path", flow: base({ nodes: [nd("dlr", "intermediary", "Investor's dealer"), nd("tsx", "institution", "Toronto Stock Exchange"), nd("sd", "intermediary", "Seller's dealer")], edges: [e("1", "dlr", "tsx", "settlement", "CDSX", { layers: ["money"], label: "Purchase cash paid" }), e("2", "tsx", "sd", "settlement", "CDSX", { layers: ["money"], label: "Proceeds paid" })] }) },
  { trap: "securities-path", flow: base({ nodes: [nd("inv", "endpoint", "Investor"), nd("mgr", "institution", "ETF manager")], edges: [e("1", "inv", "mgr", "funding", "EFT", { layers: ["money"], label: "Buy ETF units" })] }) },
  { trap: "securities-path", flow: base({ nodes: [nd("inv", "endpoint", "Retail investor"), nd("ny", "institution", "NYSE Arca (exchange or ATS)")], edges: [e("1", "inv", "ny", "transfer", "Fedwire", { layers: ["money"], label: "Cash for ETF" })] }) },
);
positives.push(
  { name: "Exchange carries the trade report; cash nets over Lynx", trap: "securities-path", flow: base({ nodes: [nd("dlr", "intermediary", "Investor's dealer"), nd("tsx", "institution", "Toronto Stock Exchange"), nd("cds", "institution", "CDS (CDSX)"), nd("boc", "treasury", "CDS settlement account at the Bank of Canada")], edges: [e("1", "dlr", "tsx", "authorization", "TSX", { layers: ["message"], label: "Buy order" }), e("2", "tsx", "cds", "clearing", "CDSX", { layers: ["message"], label: "Trade reported" }), e("3", "dlr", "boc", "settlement", "Lynx", { layers: ["money", "settlement"], label: "Net cash paid end of day" }), e("4", "tsx", "dlr", "fee", "TSX", { layers: ["money"], label: "Trading fee" })] }) },
  { name: "Authorized participant delivers a basket to the ETF manager", trap: "securities-path", flow: base({ nodes: [nd("ap", "intermediary", "Authorized participant"), nd("mgr", "institution", "ETF manager")], edges: [e("1", "ap", "mgr", "transfer", "DTC", { layers: ["money"], label: "Basket and cash for a creation unit" })] }) },
  { name: "A crypto exchange holds customer cash (not a securities venue)", trap: "securities-path", flow: base({ nodes: [nd("inv", "endpoint", "Investor"), nd("x", "intermediary", "Crypto exchange")], edges: [e("1", "inv", "x", "funding", "Interac e-Transfer", { layers: ["money"], label: "Fund account" })] }) },
  { name: "Investor pays the dealer, not the manager", trap: "securities-path", flow: base({ nodes: [nd("inv", "endpoint", "Investor"), nd("dlr", "intermediary", "Investment dealer")], edges: [e("1", "inv", "dlr", "funding", "EFT", { layers: ["money"], label: "Fund brokerage account" })] }) },
);
// 2026-10-02 remittance corridors. (1) The pay-in instruction ends at Interac
// while the funding is its own money leg on the same rail from the same
// sender's bank to the transfer service: not stranded. (2) Corridor payout
// rails carry their own currency (a Bangladesh payout leg was tagged EUR).
const remitNodes = [
  n("snd", "endpoint", "Sender"),
  n("sb", "institution", "Sender's bank"),
  nd("ix", "intermediary", "Interac e-Transfer", { subtype: "network" }),
  nd("mto", "intermediary", "Transfer service", { subtype: "money transfer operator" }),
  nd("bk", "intermediary", "bKash", { subtype: "mobile wallet" }),
  n("rcp", "endpoint", "Recipient"),
];
const remitEdges = (payout: Partial<FlowOfFunds["edges"][number]> = {}) => [
  e("1", "snd", "sb", "transfer", "Book transfer / ledger", { layers: ["money"], currency: "CAD", label: "Debit sender" }),
  e("2", "sb", "ix", "notification", "Interac e-Transfer", { layers: ["message"], currency: "CAD", label: "Pay-in instruction" }),
  e("3", "sb", "mto", "funding", "Interac e-Transfer", { layers: ["money"], currency: "CAD", label: "Pay-in funds" }),
  e("4", "mto", "bk", "funding", "bKash", { layers: ["money"], currency: "BDT", label: "Wallet payout", ...payout }),
  e("5", "bk", "rcp", "transfer", "bKash", { layers: ["money"], currency: "BDT", label: "Recipient credited" }),
];
positives.push(
  { name: "Remittance: Interac pay-in instruction with its funding leg drawn separately", trap: "message-ends-at-network", flow: base({ nodes: remitNodes, edges: remitEdges() }) },
  { name: "Remittance: the same shape after rail normalization (Interac family)", trap: "message-ends-at-network", flow: normalizeFlowRails(base({ nodes: remitNodes, edges: remitEdges() })) },
  { name: "Remittance: the funding leg to the transfer service on a different rail", trap: "message-ends-at-network", flow: base({ nodes: remitNodes, edges: remitEdges().map((x) => (x.id === "3" ? { ...x, rail: "Bank transfer" } : x)) }) },
  { name: "Remittance: bKash payout in BDT", trap: "currency-mismatch", flow: base({ nodes: remitNodes, edges: remitEdges() }) },
  { name: "Corridor payout rails in their own currencies", trap: "currency-mismatch", flow: base({ nodes: twoBanks, edges: [
    e("1", "a", "b", "funding", "BEFTN", { layers: ["money"], currency: "BDT" }),
    e("2", "a", "b", "funding", "Raast", { layers: ["money"], currency: "PKR" }),
    e("3", "a", "b", "funding", "NIP (NIBSS Instant Payment)", { layers: ["money"], currency: "NGN" }),
    e("4", "a", "b", "funding", "NAPAS 247", { layers: ["money"], currency: "VND" }),
    e("5", "a", "b", "funding", "InstaPay (Egypt IPN)", { layers: ["money"], currency: "EGP" }),
    e("6", "a", "b", "funding", "InstaPay", { layers: ["money"], currency: "EGP", label: "Egypt payout" }),
    e("7", "a", "b", "funding", "GCash", { layers: ["money"], currency: "PHP" }),
    e("8", "a", "b", "funding", "IMPS", { layers: ["money"], currency: "INR" }),
    e("9", "a", "b", "funding", "SPEI", { layers: ["money"], currency: "MXN" }),
  ] }) },
);
const remitNegatives: { trap: string; flow: FlowOfFunds }[] = [
  // The pay-in instruction stops at Interac and nothing on that rail lands anywhere.
  { trap: "message-ends-at-network", flow: base({ nodes: remitNodes, edges: remitEdges().filter((x) => x.id !== "3") }) },
  // A funding leg on a different rail to some other bank does not deliver the Interac message.
  { trap: "message-ends-at-network", flow: base({ nodes: [...remitNodes, n("ob", "institution", "Other bank")], edges: remitEdges().map((x) => (x.id === "3" ? { ...x, rail: "Wire", target: "ob" } : x)) }) },
  // A money leg from a different payer does not deliver it either.
  { trap: "message-ends-at-network", flow: base({ nodes: remitNodes, edges: remitEdges().map((x) => (x.id === "3" ? { ...x, source: "snd" } : x)) }) },
  { trap: "currency-mismatch", flow: base({ nodes: remitNodes, edges: remitEdges({ currency: "EUR" }) }) },
  ...([
    ["BEFTN", "EUR"], ["BD-RTGS", "USD"], ["NPSB", "EUR"], ["Nagad", "USD"],
    ["UPI", "USD"], ["NEFT", "EUR"], ["SPEI", "USD"], ["Raast", "USD"], ["JazzCash", "EUR"], ["Easypaisa", "USD"],
    ["NIP", "USD"], ["NAPAS", "USD"], ["InstaPay Egypt", "USD"], ["IPN", "EUR"], ["GCash", "USD"], ["Maya", "EUR"],
  ] as const).map(([rail, cur]) => ({ trap: "currency-mismatch", flow: base({ nodes: twoBanks, edges: [e("1", "a", "b", "funding", rail, { layers: ["money"], currency: cur })] }) })),
];
// The main negative loop ran above; check these here, then join the plain-
// language sentence check below.
for (const neg of remitNegatives) {
  if (!checkTraps(neg.flow).some((v) => v.trap === neg.trap)) {
    failed++;
    console.log(`✗ remittance negative did not trip ${neg.trap}: ${neg.flow.edges.map((x) => `${x.rail}/${x.currency}`).join(", ")}`);
  }
}
negatives.push(...remitNegatives);
positives.push(...finalReviewPositives);
for (const pos of positives) {
  const hits = checkTraps(pos.flow).filter((v) => v.trap === pos.trap);
  if (hits.length) { failed++; console.log(`✗ near miss "${pos.name}" tripped ${pos.trap}: ${hits[0].message}`); }
}

// An orphan that survives the repair round is flagged to the reader, not shipped silently.
{
  const orphaned = base({ nodes: [...twoBanks, nd("lynx", "institution", "Lynx")], edges: [e("1", "a", "b", "settlement", "ACSS / AFT")] });
  const flag = trapFlagNote(repairableTraps(orphaned), orphaned);
  if (!flag || !/^Check this:.*Lynx/.test(flag)) { failed++; console.log(`✗ orphan-node: no "Check this" flag (${flag})`); }
  // 2026-09-30: on a fresh build the finalize pass removes orphan
  // infrastructure the model left floating (a venue, a correspondent), so
  // the flag above is reserved for a floating endpoint, which stays.
  const swept = dropOrphanInfrastructure(orphaned);
  if (swept.nodes.some((n) => n.id === "lynx") || checkTraps(swept).some((v) => v.trap === "orphan-node")) { failed++; console.log("✗ orphan-node: dropOrphanInfrastructure left the floating Lynx venue"); }
  const payee = base({ nodes: [...twoBanks, nd("p", "endpoint", "Payee")], edges: [e("1", "a", "b", "settlement", "Lynx")] });
  if (!dropOrphanInfrastructure(payee).nodes.some((n) => n.id === "p")) { failed++; console.log("✗ orphan-node: dropOrphanInfrastructure removed a floating payee (a missing leg, not a spare box)"); }
}

// QA round 3 (item 4): what the reader sees is plain English. Every planted
// error's "Check this" sentence names labels, never ids, and never tells the
// user to edit ("Reroute", "Set its rail", "Tag it", "Fold it").
{
  const DEV = /\b(Reroute|Relabel|Set its|Set the|Tag it|Fold it|Route it|remove_node|update_edge|add_edge|Make it a message|Make the note|Give a real|Label it)\b|\b(Edge|Node|Note) "|"e\d+"|\be\d+\b/;
  for (const neg of negatives) {
    for (const v of checkTraps(neg.flow)) {
      const sentence = trapUserSentence(v, neg.flow);
      const ids = [...neg.flow.nodes.map((x) => x.id), ...neg.flow.edges.map((x) => x.id)].filter((id) => id.length > 2 && !neg.flow.nodes.some((x) => x.label.includes(id)) && !neg.flow.edges.some((x) => (x.label ?? "").includes(id)));
      const leaked = ids.find((id) => new RegExp(`"${id}"`).test(sentence));
      if (DEV.test(sentence) || leaked || !/^[A-Z"]/.test(sentence) || !/[.]$/.test(sentence)) {
        failed++;
        console.log(`✗ reader sentence for [${v.trap}] is not plain English: ${sentence}`);
      }
    }
  }
  // The processor-central-bank flag that QA saw ("Edge "e9" ... Reroute the settlement leg").
  const proc = base({ nodes: [nd("psp", "intermediary", "Stripe (processor)"), nd("fed", "treasury", "Federal Reserve master accounts"), ...twoBanks], edges: [e("e9", "psp", "fed", "settlement", "Fedwire"), e("2", "a", "b", "settlement", "Fedwire")] });
  const note = trapFlagNote(repairableTraps(proc), proc) ?? "";
  if (!/^Check this: /.test(note) || /e9|Reroute/.test(note)) { failed++; console.log(`✗ processor flag leaks internals: ${note}`); }
}

// A crypto flow cut short before its warning still ships one (flowFixes backstop).
{
  const bare = base({ nodes: [n("a", "endpoint", "Buyer"), n("x", "intermediary", "Exchange")], edges: [e("1", "a", "x", "transfer", "USDC on-chain")], annotations: [] });
  const fixed = ensureCryptoWarning(bare);
  const w = (fixed.annotations ?? []).find((a) => a.type === "warning" && a.targetType === "canvas");
  if (!w || !/claim on its issuer/.test(w.text) || checkTraps(fixed).some((v) => v.trap === "emerging-rail-warning")) { failed++; console.log("✗ crypto warning backstop did not add the stablecoin warning"); }
  const btc = ensureCryptoWarning(base({ nodes: [n("a", "endpoint", "Payer"), n("b", "endpoint", "Payee")], edges: [e("1", "a", "b", "transfer", "Bitcoin on-chain")], annotations: [] }));
  if (!(btc.annotations ?? []).some((a) => /no issuer/.test(a.text))) { failed++; console.log("✗ crypto warning backstop: bitcoin gets the no-issuer warning"); }
  const warned = base({ nodes: [n("a", "endpoint", "Buyer")], edges: [e("1", "a", "a", "transfer", "USDC on-chain")], annotations: [{ id: "w", type: "warning", targetType: "canvas", text: "Model's own warning." }] as FlowOfFunds["annotations"] });
  if (ensureCryptoWarning(warned) !== warned) { failed++; console.log("✗ crypto warning backstop overrode the model's own warning"); }
  const assumed = ensureCryptoWarning(base({ nodes: [n("a", "endpoint", "Seller"), n("x", "intermediary", "Exchange")], edges: [e("1", "a", "x", "transfer", "USDC on-chain")], annotations: [{ id: "as", type: "assumption", targetType: "canvas", text: "Assumes Ethereum." }] as FlowOfFunds["annotations"] }));
  if (!(assumed.annotations ?? []).some((a) => a.type === "warning")) { failed++; console.log("✗ crypto warning backstop: an assumption note is not a warning"); }
  const fiat = base({ nodes: twoBanks, edges: [e("1", "a", "b", "settlement", "ACH")], annotations: [] });
  if (ensureCryptoWarning(fiat) !== fiat) { failed++; console.log("✗ crypto warning backstop touched a fiat flow"); }
}

// 2026-09-26 final review: the deterministic repairs clear each planted
// error, keep the flow valid, and leave curated templates untouched.
{
  const fixes: { name: string; flow: FlowOfFunds; fix: (f: FlowOfFunds) => FlowOfFunds; check: (f: FlowOfFunds) => string | null }[] = [
    {
      name: "Interac Debit: the acquirer's settlement bank settles at the Bank of Canada and pays the acquirer",
      flow: interacProcessor(),
      fix: fixProcessorAtCentralBank,
      check: (f) => {
        const bank = f.nodes.find((x) => /settlement bank/i.test(x.label));
        if (!bank) return "no settlement bank added";
        if (f.edges.some((x) => (x.source === "boc" && x.target === "acq") || (x.source === "acq" && x.target === "boc"))) return "the acquirer still touches the Bank of Canada";
        if (!f.edges.some((x) => x.source === "boc" && x.target === bank.id)) return "the net position is not paid to the settlement bank";
        if (!f.edges.some((x) => x.source === bank.id && x.target === "acq")) return "the settlement bank does not pay the acquirer";
        return null;
      },
    },
    {
      name: "Interac Debit: an acquiring bank already drawn takes the leg",
      flow: (() => { const f = interacProcessor(); f.nodes.push(nd("ab", "institution", "Acquiring bank (settlement agent)")); f.edges.push(e("x", "ab", "acq", "funding", "Book transfer / ledger", { layers: ["money"] })); return f; })(),
      fix: fixProcessorAtCentralBank,
      check: (f) => (f.nodes.length !== 5 ? "added a bank although one was drawn" : f.edges.some((x) => x.source === "boc" && x.target === "ab") ? null : "did not route to the drawn acquiring bank"),
    },
    {
      name: "Vietnam wire: the Fed pays the beneficiary bank's US correspondent, which credits it by book transfer",
      flow: vietnamWire(),
      fix: fixForeignBankAtFed,
      check: (f) => {
        const corr = f.nodes.find((x) => /US correspondent/.test(x.label) && x.id !== "corr");
        if (!corr) return "no beneficiary correspondent added";
        if (!f.edges.some((x) => x.source === "fed" && x.target === corr.id)) return "Fedwire does not pay the correspondent";
        if (!f.edges.some((x) => x.source === corr.id && x.target === "vn" && /book transfer/i.test(x.rail))) return "no book transfer to the Vietnamese bank";
        return (f.annotations ?? []).some((a) => a.type === "assumption" && /US correspondent/.test(a.text)) ? null : "no assumption note";
      },
    },
    {
      name: "Canadian bank 'sending Fedwire' to its correspondent is a nostro book entry",
      flow: base({ nodes: [nd("ca", "institution", "Canadian bank", { jurisdiction: "CA" }), nd("corr", "institution", "US correspondent bank", { jurisdiction: "US" })], edges: [e("1", "ca", "corr", "settlement", "Fedwire", { layers: ["money", "settlement"], label: "USD sent over Fedwire" })] }),
      fix: fixForeignBankAtFed,
      check: (f) => (/book transfer/i.test(f.edges[0].rail) && !/Fedwire/.test(f.edges[0].label ?? "") ? null : `leg left as ${f.edges[0].rail} "${f.edges[0].label}"`),
    },
    {
      name: "Bitcoin: money wallet to wallet, the miners get the broadcast, the payee is connected",
      flow: bitcoinPayment(),
      fix: (f) => foldHolderWallets(fixOnchainPath(f)),
      check: (f) => {
        if (f.edges.some((x) => x.target === "net" && (x.layers ?? []).includes("money"))) return "money still ends at the miners";
        if (!f.edges.some((x) => x.source === "payer" && x.target === "payee" && (x.layers ?? []).includes("money"))) return "no payer-to-payee money leg";
        return null;
      },
    },
    {
      name: "Stablecoin: the leg into the chain goes on to the one receiving wallet",
      flow: base({ nodes: [n("on", "intermediary", "USD on-ramp"), nd("eth", "institution", "Ethereum validators"), n("off", "intermediary", "BRL off-ramp")], edges: [e("1", "on", "eth", "transfer", "USDC (ERC-20)", { layers: ["money"], label: "USDC sent" }), e("2", "eth", "off", "notification", "USDC (ERC-20)", { layers: ["message"], label: "Confirmed" })], annotations: [{ id: "w", type: "warning", targetType: "canvas", text: "Not insured." }] as FlowOfFunds["annotations"] }),
      fix: fixOnchainPath,
      check: (f) => (f.edges.some((x) => x.source === "on" && x.target === "off" && (x.layers ?? []).includes("money")) && f.edges.some((x) => x.source === "on" && x.target === "eth" && !(x.layers ?? []).includes("money")) ? null : "not rerouted wallet to wallet"),
    },
    {
      name: "MTO: the operator's FX box folds into the orphan operator",
      flow: mtoSplit(),
      fix: foldOperatorFx,
      check: (f) => (f.nodes.some((x) => x.id === "fx") ? "FX box kept" : !f.edges.some((x) => x.target === "op") || !f.edges.some((x) => x.source === "op") ? "operator still not on the money path" : null),
    },
  ];
  for (const p of clearingPlanted) {
    fixes.push({
      name: `Card clearing (${p.name}): flipped to run network -> issuer`,
      flow: p.flow,
      fix: fixClearingDirection,
      check: (f) => {
        const before = p.flow.edges[p.flow.edges.length - 1];
        const after = f.edges.find((x) => x.id === before.id);
        if (!after || after.source !== before.target || after.target !== before.source) return "leg not flipped";
        if (/sends the clearing record to Visa/.test(after.description ?? "")) return "old description kept";
        return checkTraps(f).some((v) => v.trap === "clearing-direction") ? "still trips clearing-direction" : null;
      },
    });
  }
  // A clearing leg already drawn network -> issuer: the reversed twin is left
  // for the repair round (and the "Check this" flag), not flipped into a duplicate.
  {
    const twin = ukDebit(e("c8", "bar", "visa", "clearing", "Visa clearing", { layers: ["message"], label: "Clearing record" }));
    twin.edges.push(e("c9", "visa", "bar", "clearing", "Visa clearing", { layers: ["message"], label: "Clearing record" }));
    if (fixClearingDirection(twin) !== twin) { failed++; console.log("✗ fixClearingDirection flipped a leg into a duplicate"); }
    const flag = trapFlagNote(repairableTraps(twin), twin) ?? "";
    if (!flag?.startsWith("Check this:") || !flag.includes('The step "Clearing record" runs from "Barclays" to "Visa", but card clearing runs the other way')) { failed++; console.log(`✗ clearing-direction flag: ${flag}`); }
  }
  for (const t of fixes) {
    const fixed = t.fix(structuredClone(t.flow));
    const why = t.check(fixed);
    const left = checkTraps(fixed).filter((v) => ["processor-central-bank", "foreign-bank-at-fed", "onchain-path", "orphan-node", "fx-in-network"].includes(v.trap));
    if (why || left.length) { failed++; console.log(`✗ fix "${t.name}": ${why ?? `still trips ${left.map((v) => v.trap).join(", ")}`}`); }
  }
  for (const [id, flow] of Object.entries(FLOW_CATALOG)) {
    if (fixFinalReview(flow) !== flow) { failed++; console.log(`✗ final-review fixes changed the curated template ${id}`); }
  }
}

// 2026-09-27 week one: the release gate's recurring misses. Each planted
// error trips (or fails its gate line) before the fix and is cleared after
// it; near misses and curated templates are left alone.
{
  const fail = (why: string) => { failed++; console.log(`✗ week one: ${why}`); };
  const trips = (f: FlowOfFunds, trap: string) => checkTraps(f).some((v) => v.trap === trap);
  const golden = (f: FlowOfFunds) => interchangeToIssuer(f, { flow: f, text: "", opsCount: 1, errors: [] });

  // Interchange: a Visa beginner flow that folds interchange away silently.
  const visaParties = [n("ch", "endpoint", "Cardholder"), n("m", "endpoint", "Store"), n("acq", "institution", "Acquiring bank", "acquirer"), nd("visa", "institution", "Visa", { subtype: "network" }), n("iss", "institution", "Issuing bank", "issuer"), nd("vss", "treasury", "Visa settlement account at settlement bank")];
  const visaLegs = (issuerLeg: Record<string, unknown> = {}) => [
    e("a1", "ch", "m", "authorization", "Visa", { layers: ["message"], label: "Card presented", ordinal: 1 }),
    e("a2", "m", "acq", "authorization", "Visa", { layers: ["message"], ordinal: 2 }),
    e("a3", "acq", "visa", "authorization", "Visa", { layers: ["message"], ordinal: 3 }),
    e("a4", "visa", "iss", "authorization", "Visa", { layers: ["message"], ordinal: 4 }),
    e("c1", "acq", "visa", "clearing", "Visa", { layers: ["message"], label: "Clearing records", ordinal: 5 }),
    e("s1", "iss", "vss", "settlement", "Visa", { layers: ["money", "settlement"], label: "Issuer net settlement", currency: "USD", ordinal: 6, ...issuerLeg }),
    e("s2", "vss", "acq", "settlement", "Visa", { layers: ["money", "settlement"], label: "Acquirer receives net", currency: "USD", ordinal: 7 }),
    e("f1", "acq", "m", "funding", "Book transfer / ledger", { layers: ["money"], label: "Merchant funded net of discount", currency: "USD", ordinal: 8 }),
    e("r1", "ch", "iss", "funding", "Book transfer / ledger", { layers: ["money"], label: "Statement repayment", currency: "USD", ordinal: 9 }),
  ];
  const visa = (issuerLeg?: Record<string, unknown>, extra: Partial<FlowOfFunds> = {}) =>
    base({ metadata: { ...base({}).metadata, title: "Visa credit card purchase", primaryRails: ["Visa"], description: "Interchange applies to the purchase.", tags: [] }, nodes: visaParties, edges: visaLegs(issuerLeg), ...extra });

  const distinctBanks = visa(undefined, {
    nodes: [...visaParties, n("isb", "institution", "Issuer settlement bank"), n("asb", "institution", "Acquirer settlement bank")],
    edges: visaLegs().map((leg) =>
      leg.id === "s1" ? { ...leg, source: "isb" } : leg.id === "s2" ? { ...leg, target: "asb" } : leg,
    ),
  });
  if (trips(distinctBanks, "card-settlement-roundtrip")) fail("distinct issuer and acquirer settlement banks were mistaken for a round trip");
  const reversedException = visa(undefined, {
    edges: [...visaLegs(), e("refund", "vss", "iss", "settlement", "Visa", { layers: ["money", "settlement", "exception"], label: "Refund net position" })],
  });
  if (trips(reversedException, "card-settlement-roundtrip")) fail("exception settlement was mistaken for the original sale returning to its sender");

  const silent = visa();
  if (golden(silent) === true) fail("interchange check passed a flow that never shows interchange reaching the issuer");
  const added = fixCardInterchange(silent);
  const leg = added.edges.find((x) => x.type === "interchange");
  if (!leg || leg.source !== "acq" || leg.target !== "iss" || edgeMoves(leg) !== "netted") fail(`no netted acquirer -> issuer interchange leg added (${JSON.stringify(leg)})`);
  if (golden(added) !== true) fail(`interchange check still fails after the fix: ${golden(added)}`);
  if (checkTraps(added).length) fail(`the interchange fix tripped ${checkTraps(added).map((v) => v.trap).join(", ")}`);

  // Folded explicitly: the settlement leg says "net of interchange" between the settlement banks (gate 2026-09-27).
  const folded = base({ ...visa(), nodes: [...visaParties.filter((x) => x.id !== "vss"), n("isb", "institution", "Issuer settlement bank", "settlement-bank"), n("asb", "institution", "Acquirer settlement bank", "settlement-bank")], edges: [...visaLegs().filter((x) => !["s1", "s2"].includes(x.id)), e("s1", "isb", "asb", "settlement", "Visa", { layers: ["money", "settlement"], label: "Net settlement, net of interchange" }), e("s0", "iss", "isb", "funding", "Book transfer / ledger", { layers: ["money"] }), e("s3", "asb", "acq", "funding", "Book transfer / ledger", { layers: ["money"] })] });
  if (golden(folded) !== true) fail(`interchange check rejects an explicit "net of interchange" settlement leg: ${golden(folded)}`);
  if (fixCardInterchange(folded) !== folded) fail("interchange fix redrew a flow that already says net of interchange");
  const noteFolded = visa(undefined, { annotations: [{ id: "fb", type: "fee_breakdown", targetType: "edge", targetId: "s1", text: "The issuer pays net of interchange." }] as FlowOfFunds["annotations"] });
  if (golden(noteFolded) !== true) fail(`interchange check rejects "net of interchange" in the settlement leg's note: ${golden(noteFolded)}`);
  // Planted: interchange drawn to the acquirer's side still fails the check, and the fix turns it round.
  const backwards = visa(undefined, { edges: [...visaLegs(), e("ix", "iss", "acq", "interchange", "Visa", { layers: ["money"], label: "Interchange" })] });
  if (golden(backwards) === true) fail("interchange check passed interchange paid to the acquirer");
  const turned = fixCardInterchange(backwards).edges.find((x) => x.id === "ix");
  if (turned?.source !== "acq" || turned?.target !== "iss") fail("backwards interchange leg not turned round");
  // A note that says interchange is not drawn stays true: the settlement leg says net of interchange instead.
  const noted = visa(undefined, { annotations: [{ id: "n1", type: "assumption", targetType: "canvas", text: "Interchange is not drawn as a separate leg." }] as FlowOfFunds["annotations"] });
  const notedFixed = fixCardInterchange(noted);
  if (notedFixed.edges.some((x) => x.type === "interchange") || golden(notedFixed) !== true || trips(notedFixed, "prose-contradicts-diagram")) fail("interchange fix contradicted a 'not drawn' note or left the check failing");
  // Near misses: Interac Debit and Amex carry no interchange leg.
  const interac = base({ ...silent, metadata: { ...silent.metadata, title: "Interac Debit purchase", primaryRails: ["Interac Debit"] }, edges: silent.edges.map((x) => ({ ...x, rail: x.rail === "Visa" ? "Interac Debit" : x.rail })) });
  if (fixCardInterchange(interac) !== interac) fail("interchange fix touched an Interac Debit flow");
  const amex = base({ ...silent, metadata: { ...silent.metadata, title: "American Express purchase", primaryRails: ["American Express"] } });
  if (fixCardInterchange(amex) !== amex) fail("interchange fix touched an Amex flow");

  // Merchant funding: the dispute flow that never pays the merchant (cards-chargeback-beginner).
  const dispute = base({
    nodes: [n("ch", "endpoint", "Cardholder"), n("m", "endpoint", "Merchant"), n("acq", "institution", "Acquirer", "acquirer"), nd("net", "institution", "Card network (Visa or Mastercard)", { subtype: "card-network" }), n("iss", "institution", "Card issuer", "issuer"), nd("ss", "treasury", "Card network settlement service")],
    edges: [
      e("d1", "ch", "iss", "authorization", "Book transfer / ledger", { layers: ["message", "exception"], label: "Dispute reported", ordinal: 1 }),
      e("d2", "iss", "net", "chargeback", "Visa", { layers: ["message", "exception"], label: "Chargeback raised", ordinal: 2 }),
      e("d3", "net", "acq", "chargeback", "Visa", { layers: ["message", "exception"], label: "Dispute delivered", ordinal: 3 }),
      e("d4", "acq", "ss", "settlement", "Visa", { layers: ["money", "settlement", "exception"], ordinal: 4 }),
      e("d5", "ss", "iss", "settlement", "Visa", { layers: ["money", "settlement", "exception"], ordinal: 5 }),
      e("d6", "acq", "m", "chargeback", "Book transfer / ledger", { layers: ["money", "exception"], label: "Merchant debited", ordinal: 6 }),
      e("d7", "iss", "ch", "funding", "Book transfer / ledger", { layers: ["money", "exception"], label: "Cardholder credited", ordinal: 7 }),
    ],
  });
  if (!trips(dispute, "merchant-unfunded")) fail("planted unpaid merchant did not trip merchant-unfunded");
  const funded = fixMerchantFunding(dispute);
  const pay = funded.edges.find((x) => x.source === "acq" && x.target === "m" && x.type === "funding");
  if (!pay || trips(funded, "merchant-unfunded") || (pay.ordinal ?? 99) >= 1) fail("merchant funding not drawn first on the dispute flow");

  // Receiving bank: a Lynx wire that stops at Lynx (ca-lynx-wire-expert).
  const lynx = base({
    nodes: [n("b", "endpoint", "Buyer"), n("sb", "institution", "Sending bank"), n("lx", "institution", "Lynx", "payment-system"), n("rb", "institution", "Receiving bank"), n("p", "endpoint", "Closing beneficiary")],
    edges: [
      e("w1", "b", "sb", "transfer", "Book transfer / ledger", { layers: ["money"], currency: "CAD", ordinal: 1 }),
      e("w2", "sb", "lx", "settlement", "Lynx", { layers: ["money", "settlement", "message"], currency: "CAD", label: "CAD wire enters Lynx", ordinal: 2 }),
      e("w3", "rb", "p", "transfer", "Book transfer / ledger", { layers: ["money"], currency: "CAD", label: "Beneficiary credited", ordinal: 3 }),
    ],
  });
  if (!trips(lynx, "receiving-bank-unfunded")) fail("planted Lynx dead end did not trip receiving-bank-unfunded");
  const onward = fixReceivingBankUnfunded(lynx);
  if (trips(onward, "receiving-bank-unfunded") || !onward.edges.some((x) => x.source === "lx" && x.target === "rb" && x.rail === "Lynx")) fail("Lynx payment not continued into the receiving bank");
  // Near miss: two dead-end venues are ambiguous, so the flow is left for the repair round.
  const twoVenues = base({ ...lynx, nodes: [...lynx.nodes, nd("boc", "treasury", "Bank of Canada settlement accounts")], edges: [...lynx.edges, e("w4", "sb", "boc", "settlement", "Lynx", { layers: ["money", "settlement"], currency: "CAD" })] });
  if (fixReceivingBankUnfunded(twoVenues) !== twoVenues) fail("receiving-bank fix guessed between two settlement venues");

  // Orphan cardholder on a sponsor-bank debit flow (gen-neobank-sponsor).
  const sponsor = base({
    metadata: { ...base({}).metadata, title: "Neobank debit program", primaryRails: ["Visa"], jurisdiction: ["US"] },
    nodes: [n("c", "endpoint", "Customer", "cardholder"), n("m", "endpoint", "Merchant"), n("proc", "intermediary", "Card processor"), nd("v", "institution", "Visa", { subtype: "network" }), n("sp", "institution", "Your bank (sponsor bank and issuer of record)", "issuing bank"), nd("fbo", "treasury", "FBO account at your bank"), n("acq", "institution", "Acquiring bank")],
    edges: [
      e("1", "m", "proc", "authorization", "Visa", { layers: ["message"], ordinal: 1 }),
      e("2", "proc", "v", "authorization", "Visa", { layers: ["message"], ordinal: 2 }),
      e("3", "v", "sp", "authorization", "Visa", { layers: ["message"], ordinal: 3 }),
      e("4", "sp", "fbo", "transfer", "Book transfer / ledger", { layers: ["money"], ordinal: 4 }),
      e("5", "sp", "acq", "settlement", "Visa", { layers: ["money", "settlement"], label: "Net settlement, net of interchange", ordinal: 5 }),
      e("6", "acq", "m", "funding", "Book transfer / ledger", { layers: ["money"], label: "Merchant funded net", ordinal: 6 }),
    ],
    annotations: [{ id: "p", type: "regulatory_footnote", targetType: "canvas", text: "FDIC pass-through insurance may apply to each customer when titling and records allow." }] as FlowOfFunds["annotations"],
  });
  if (!trips(sponsor, "orphan-node")) fail("planted orphan cardholder did not trip orphan-node");
  const joined = connectOrphanCardholder(sponsor);
  if (trips(joined, "orphan-node") || !joined.edges.some((x) => x.source === "c" && x.target === "m" && x.type === "authorization")) fail("orphan cardholder not connected to the merchant");

  // FDIC pass-through missing on a partner-bank program (us-sponsor-beginner).
  const partner = base({
    metadata: { ...base({}).metadata, title: "Fintech app balance held at a partner bank", primaryRails: ["ACH"], jurisdiction: ["US"] },
    nodes: [n("c", "endpoint", "Customer"), n("app", "intermediary", "Fintech app / program manager"), n("pb", "institution", "Partner bank"), nd("fbo", "treasury", "Pooled customer account at partner bank"), n("xb", "institution", "Customer's external bank")],
    edges: [e("1", "c", "xb", "transfer", "Book transfer / ledger", { layers: ["money"] }), e("2", "xb", "pb", "settlement", "ACH", { layers: ["money", "settlement"] }), e("3", "pb", "fbo", "funding", "Book transfer / ledger", { layers: ["money"] }), e("4", "app", "fbo", "reconciliation", "Book transfer / ledger", { layers: ["message"] })],
  });
  const noted2 = ensurePassThroughNote(partner);
  const note = (noted2.annotations ?? []).find((a) => a.text === PASS_THROUGH_NOTE);
  if (!note || note.targetId !== "fbo" || note.type !== "regulatory_footnote" || trips(noted2, "claim-not-deposit")) fail("pass-through note not added on the FBO account");
  if (ensurePassThroughNote(sponsor) !== sponsor) fail("pass-through note added although the flow already says it");
  const exchange = base({ ...partner, metadata: { ...partner.metadata, title: "Buying crypto on an exchange" }, nodes: partner.nodes.map((x) => (x.id === "app" ? { ...x, label: "Crypto exchange" } : x)) });
  if (ensurePassThroughNote(exchange) !== exchange) fail("pass-through note added to a crypto exchange's omnibus account");

  // On-us edit (edit-on-us): the model drops the recipient's bank but keeps the Lynx legs.
  const seed = FLOW_CATALOG["interac-etransfer"];
  const onUsEdit: FlowOfFunds = {
    ...structuredClone(seed),
    nodes: seed.nodes.filter((x) => x.id !== "recipientbank").map((x) => (x.id === "senderbank" ? { ...x, label: "Both customers' bank" } : x)),
    edges: seed.edges
      .filter((x) => x.source !== "recipientbank" && x.target !== "recipientbank" && x.id !== "e8")
      .concat([e("e5", "interac", "senderbank", "clearing", "Interac e-Transfer", { layers: ["message"], currency: "CAD", label: "Credit instruction" }), e("e6", "senderbank", "recipient", "funding", "Deposit account", { layers: ["money"], currency: "CAD", label: "Credit recipient" })]),
  };
  if (!trips(onUsEdit, "settlement-shown") && !onUsEdit.edges.some((x) => x.rail === "Lynx")) fail("on-us planted case lost its Lynx leg");
  const onUs = fixEditedFlow(onUsEdit, seed);
  const probe = GATE_PROBES.find((p) => p.id === "edit-on-us")!;
  const input = { flow: onUs, text: "", opsCount: 1, errors: [], before: seed };
  for (const line of probe.rubric.filter((l) => l.check)) {
    const v = line.check!(input);
    if ((line.polarity === "must" && v !== true) || (line.polarity === "must-not" && v !== true)) fail(`on-us edit fails gate line ${line.id}: ${v}`);
  }
  const book = onUs.edges.find((x) => x.source === "senderbank" && x.target === "recipient");
  if (book?.label !== "Book transfer (same bank)" || /Lynx/.test(book.rail)) fail(`on-us credit is not the book transfer (same bank): ${JSON.stringify(book)}`);
  if (onUs.nodes.some((x) => x.id === "settlement") || onUs.metadata.primaryRails.some((r) => /Lynx/.test(r)) || checkTraps(onUs).length) fail(`on-us edit keeps the Lynx venue or trips ${checkTraps(onUs).map((v) => v.trap).join(", ")}`);
  if (fixEditedFlow(seed, seed) !== seed) fail("edit fixes changed an unchanged e-Transfer flow");

  // A card edit that swaps the settlement box for a new id keeps the old id (edit-debit-card).
  const visaSeed = FLOW_CATALOG["visa-four-party"];
  const swapped: FlowOfFunds = { ...structuredClone(visaSeed), nodes: visaSeed.nodes.map((x) => (x.id === "settlement" ? { ...x, id: "visa-settlement", label: "Visa settlement service" } : x)), edges: visaSeed.edges.filter((x) => x.type !== "interchange").map((x) => ({ ...x, source: x.source === "settlement" ? "visa-settlement" : x.source, target: x.target === "settlement" ? "visa-settlement" : x.target })) };
  const kept = fixEditedFlow(swapped, visaSeed);
  if (!kept.nodes.some((x) => x.id === "settlement") || kept.nodes.some((x) => x.id === "visa-settlement")) fail("replaced node did not keep its id");
  if (!kept.edges.some((x) => x.type === "interchange" && x.source === "acquirer" && x.target === "issuer")) fail("card edit dropped interchange and the fix did not restore it");

  // Curated templates are never touched by the week-one repairs.
  for (const [id, flow] of Object.entries(FLOW_CATALOG)) {
    if (fixWeekOne(flow) !== flow) fail(`week-one repairs changed the curated template ${id}`);
    if (fixEditedFlow(flow, flow) !== flow) fail(`edit repairs changed the unedited template ${id}`);
  }
}


// 2026-10-01 depth review: regression tests for the Lynx naming slip, the
// duplicate merchant-funding leg (Rain prepaid flow) and the switch custody
// backstop. Each planted shape is fixed; near misses and curated templates
// are left alone.
{
  const fail = (why: string) => { failed++; console.log(`✗ depth review: ${why}`); };
  const cad = { currency: "CAD" };

  // Lynx: the model railed the e-Transfer settlement "Lynx" and rail
  // normalization folded it to "Payments Canada" (live run, TD to RBC).
  const etParties = [n("s", "endpoint", "Sender"), n("td", "institution", "TD (sender's bank)"), nd("ix", "institution", "Interac e-Transfer platform"), n("rbc", "institution", "RBC (recipient's bank)"), n("r", "endpoint", "Recipient")];
  const etLegs = (rail: string) => [
    e("e1", "s", "td", "transfer", "Book transfer / ledger", { layers: ["money"], ...cad, ordinal: 1 }),
    e("e2", "td", "ix", "notification", "Interac e-Transfer", { layers: ["message"], ...cad, ordinal: 2 }),
    e("e3", "ix", "rbc", "notification", "Interac e-Transfer", { layers: ["message"], ...cad, ordinal: 3 }),
    e("e4", "rbc", "r", "transfer", "Book transfer / ledger", { layers: ["money"], ...cad, ordinal: 4 }),
    e("e5", "td", "rbc", "settlement", rail, { layers: ["money", "settlement"], ...cad, label: "Net positions settle bilaterally", timing: "By the next business day", ordinal: 5 }),
  ];
  const et = (rail: string) => base({ metadata: { ...base({}).metadata, title: "Interac e-Transfer from TD to RBC", primaryRails: ["Interac e-Transfer", rail], currencies: ["CAD"], jurisdiction: ["CA"] }, nodes: etParties, edges: etLegs(rail) });
  const shipped = normalizeFlowRails(fixGeneratedFlow(et("Lynx"), "Interac e-Transfer from TD to RBC"));
  if (shipped.edges.find((x) => x.id === "e5")?.rail !== "Lynx") fail(`a Lynx settlement leg shipped as ${shipped.edges.find((x) => x.id === "e5")?.rail}`);
  for (const rail of ["Payments Canada", "LVTS"]) {
    const fixed = fixLynxVenue(et(rail));
    if (fixed.edges.find((x) => x.id === "e5")?.rail !== "Lynx") fail(`CAD interbank settlement on "${rail}" was not re-railed Lynx`);
    if (fixed.edges.find((x) => x.id === "e2")?.rail !== "Interac e-Transfer") fail("a message leg was re-railed");
  }
  // The venue box named for the operator becomes the Lynx venue.
  const venueFlow = base({ ...et("Payments Canada"), nodes: [...etParties, nd("pc", "treasury", "Payments Canada settlement systems")], edges: [...etLegs("Payments Canada").filter((x) => x.id !== "e5"), e("v1", "td", "pc", "settlement", "Payments Canada", { layers: ["money", "settlement"], ...cad }), e("v2", "pc", "rbc", "settlement", "Payments Canada", { layers: ["money", "settlement"], ...cad })] });
  const venueFixed = fixLynxVenue(venueFlow);
  if (venueFixed.nodes.find((x) => x.id === "pc")?.label !== LYNX_VENUE_LABEL || venueFixed.edges.some((x) => x.rail === "Payments Canada")) fail("Payments Canada venue not renamed to Lynx");
  if (checkTraps(venueFixed).some((v) => v.trap === "operator-overseer")) fail("the Lynx venue label trips operator-overseer");
  // Near misses: ACSS clearing (a message) and a non-CAD leg keep their rail.
  const clearing = base({ ...et("Lynx"), edges: [...etLegs("Lynx"), e("c1", "td", "rbc", "clearing", "ACSS / AFT", { layers: ["message"], ...cad })] });
  if (fixLynxVenue(clearing) !== clearing) fail("an ACSS clearing message leg was re-railed");
  // The e-Transfer ACSS trap honours negation: "deferred bilateral, not ACSS"
  // on a Lynx leg is the right claim (live run flagged it).
  const notAcss = base({ ...et("Lynx"), edges: etLegs("Lynx").map((x) => (x.id === "e5" ? { ...x, description: "TD settles the bilateral position with RBC over Lynx. Interac e-Transfer positions are deferred bilateral settlement, not ACSS." } : x)) });
  if (checkTraps(notAcss).some((v) => v.trap === "etransfer-not-acss")) fail("etransfer-not-acss fired on a leg that says not ACSS");
  const saysAcss = base({ ...et("Lynx"), edges: etLegs("Lynx").map((x) => (x.id === "e5" ? { ...x, description: "The banks settle the position in ACSS." } : x)) });
  if (!checkTraps(saysAcss).some((v) => v.trap === "etransfer-not-acss")) fail("etransfer-not-acss missed a leg that settles in ACSS");
  const usd = base({ ...et("Payments Canada"), edges: etLegs("Payments Canada").map((x) => ({ ...x, currency: "USD" as const })) });
  if (fixLynxVenue(usd) !== usd) fail("a USD leg was re-railed Lynx");

  // Duplicate merchant funding: the Rain prepaid shape (acquirer -> its
  // processor "Merchant proceeds" -> merchant "Merchant credited").
  const cardParties = [n("ch", "endpoint", "Rain customer (cardholder)"), n("m", "endpoint", "Merchant"), nd("proc", "intermediary", "Your processor"), n("acq", "institution", "Acquirer", "acquirer"), nd("visa", "institution", "Visa", { subtype: "network" }), n("iss", "institution", "Sponsor bank (issuer of record)", "issuer"), n("asb", "institution", "Acquirer settlement bank")];
  const cardLegs = [
    e("a1", "ch", "m", "authorization", "Visa", { layers: ["message"], ordinal: 1 }),
    e("a2", "m", "proc", "authorization", "Visa", { layers: ["message"], ordinal: 2 }),
    e("a3", "proc", "visa", "authorization", "Visa", { layers: ["message"], ordinal: 3 }),
    e("a4", "visa", "iss", "authorization", "Visa", { layers: ["message"], ordinal: 4 }),
    e("s1", "iss", "asb", "settlement", "Book transfer / ledger", { layers: ["money", "settlement"], ordinal: 5 }),
    e("f0", "asb", "acq", "funding", "Book transfer / ledger", { layers: ["money"], label: "Acquirer funded", ordinal: 6 }),
  ];
  const relayLegs = [
    e("f1", "acq", "proc", "funding", "Book transfer / ledger", { layers: ["money"], label: "Merchant proceeds", description: "Acquirer funds the merchant through its processor, net of merchant discount.", ordinal: 7 }),
    e("f2", "proc", "m", "funding", "Book transfer / ledger", { layers: ["money"], label: "Merchant credited", ordinal: 8 }),
  ];
  const card = (legs: FlowOfFunds["edges"], parties = cardParties) => base({ metadata: { ...base({}).metadata, title: "Canadian prepaid card purchase", primaryRails: ["Visa"] }, nodes: parties, edges: [...cardLegs, ...legs] });
  const merchantPayouts = (f: FlowOfFunds) => f.edges.filter((x) => x.target === "m" && x.layers?.includes("money"));
  const relayFixed = fixDuplicateMerchantFunding(card(relayLegs));
  const paid = merchantPayouts(relayFixed);
  if (paid.length !== 1 || paid[0].source !== "acq" || relayFixed.edges.some((x) => x.id === "f1")) fail(`relay payout not folded into one acquirer leg: ${JSON.stringify(paid)}`);
  if (paid[0] && !/net of/i.test(`${paid[0].label} ${paid[0].description}`)) fail("folded payout does not say net of the merchant discount");
  if (!relayFixed.edges.some((x) => x.id === "a3")) fail("the processor lost its authorization legs");
  if (checkTraps(relayFixed).some((v) => v.trap === "merchant-unfunded" || v.trap === "orphan-node")) fail("folding the relay left the merchant unfunded or a party floating");
  // Parallel duplicate: acquirer and processor both pay the merchant.
  const parallel = fixDuplicateMerchantFunding(card([...relayLegs, e("f3", "acq", "m", "funding", "Book transfer / ledger", { layers: ["money"], label: "Fund merchant net of discount", ordinal: 9 })]));
  const paid2 = merchantPayouts(parallel);
  if (paid2.length !== 1 || paid2[0].id !== "f3" || parallel.edges.some((x) => x.id === "f1")) fail(`parallel payouts not reduced to the acquirer's: ${JSON.stringify(paid2.map((x) => x.id))}`);
  // Near misses: a PSP that holds merchant funds, and a single direct payout.
  const psp = card(relayLegs, cardParties.map((x) => (x.id === "proc" ? { ...x, label: "Stripe (PSP)" } : x)));
  if (fixDuplicateMerchantFunding(psp) !== psp) fail("a PSP payout relay was folded");
  const direct = card([e("f3", "acq", "m", "funding", "Book transfer / ledger", { layers: ["money"], label: "Fund merchant net of discount" })]);
  if (fixDuplicateMerchantFunding(direct) !== direct) fail("a single direct merchant payout was changed");

  // Switch custody: Visa and Interac never hold funds; filler comes off.
  const custodyFlow = base({
    ...card(relayLegs),
    nodes: cardParties.map((x) =>
      x.id === "visa" ? { ...x, custody: { holder: "", kind: "bank-owned" as const, moneyKind: "commercial" as const, atRisk: "" } }
      : x.id === "proc" ? { ...x, custody: { holder: "None specified", kind: "omnibus" as const, atRisk: "N/A", finality: "Not applicable" } }
      : x.id === "iss" ? { ...x, custody: { holder: "Sponsor bank", beneficiary: "Program users, pooled", kind: "fbo-custodial" as const, atRisk: "Not specified" } }
      : x,
    ).concat([nd("amex", "institution", "American Express", { custody: { holder: "American Express", kind: "bank-owned" } })]),
  });
  const custodyFixed = fixSwitchCustody(custodyFlow);
  const nodeOf = (id: string) => custodyFixed.nodes.find((x) => x.id === id);
  if (JSON.stringify(nodeOf("visa")?.custody) !== JSON.stringify({ holder: SWITCH_CUSTODY_HOLDER })) fail(`Visa custody not set to no funds: ${JSON.stringify(nodeOf("visa")?.custody)}`);
  if (nodeOf("proc")?.custody) fail("an all-filler custody block survived");
  if (JSON.stringify(nodeOf("iss")?.custody) !== JSON.stringify({ holder: "Sponsor bank", beneficiary: "Program users, pooled", kind: "fbo-custodial" })) fail(`authored issuer custody changed beyond its filler: ${JSON.stringify(nodeOf("iss")?.custody)}`);
  if (nodeOf("amex")?.custody?.holder !== "American Express") fail("a three-party network's custody was overwritten");
  if (fixSwitchCustody(custodyFixed) !== custodyFixed) fail("switch custody fix is not idempotent");
  const plain = card(relayLegs);
  if (fixSwitchCustody(plain) !== plain) fail("a switch with no authored custody was given one");

  // Curated templates are never touched by the depth repairs.
  for (const [id, flow] of Object.entries(FLOW_CATALOG)) {
    if (fixLynxVenue(flow) !== flow) fail(`Lynx repair changed the curated template ${id}`);
    if (fixDuplicateMerchantFunding(flow) !== flow) fail(`merchant-funding repair changed the curated template ${id}`);
    if (fixSwitchCustody(flow) !== flow) fail(`custody backstop changed the curated template ${id}`);
  }
}

// 2026-10-02 design partner (2026-10-01 audit). Live Neon runs 147 (ETF) and
// 149 (Interac Debit at a coffee shop): net positions computed in CDSX and
// ACSS are paid over Lynx, and "Check this" called them wrong, once per leg.
{
  const fail = (why: string) => { failed++; console.log(`✗ design partner: ${why}`); };
  const grossNet = (f: FlowOfFunds) => checkTraps(f).filter((v) => v.trap === "gross-net");
  const leg = (id: string, source: string, target: string, label: string, extra: Record<string, unknown> = {}) =>
    e(id, source, target, "settlement", "Lynx", { layers: ["money", "settlement"], currency: "CAD", label, ...extra });

  // Live 149, verbatim legs.
  const coffee = base({
    metadata: { ...base({}).metadata, title: "Canadian Coffee Shop Interac Debit", primaryRails: ["Interac", "Payments Canada", "Lynx"] },
    nodes: [n("issuer-bank", "institution", "Cardholder's bank"), nd("interac", "institution", "Interac network"), nd("bank-of-canada", "treasury", "Bank of Canada settlement accounts"), n("acquirer-bank", "institution", "Acquirer settlement bank")],
    edges: [
      e("e4", "issuer-bank", "interac", "authorization", "Interac Debit", { layers: ["message"], label: "Approval" }),
      leg("e7", "issuer-bank", "bank-of-canada", "Issuer net position settles", { timing: "Net settlement after clearing", description: "Issuer settles its net debit position in central-bank money through its Bank of Canada settlement account over Lynx.", messageStandard: "Interac participant settlement positions" }),
      leg("e8", "bank-of-canada", "acquirer-bank", "Acquirer net position settles", { timing: "Net settlement after clearing", description: "Bank of Canada settlement credits the acquirer settlement bank for its net credit position; participant positions settle bilaterally in Lynx central-bank money.", messageStandard: "Interac participant settlement positions" }),
    ],
  });
  if (grossNet(coffee).length) fail(`Interac Debit net positions paid over Lynx flagged gross-net (live 149): ${grossNet(coffee)[0].message}`);

  // Live 147, verbatim legs.
  const etf = base({
    metadata: { ...base({}).metadata, title: "Canadian Retail ETF Purchase", primaryRails: ["CDSX", "Lynx"] },
    nodes: [nd("dealer", "intermediary", "Investor's dealer"), nd("cds", "institution", "CDS Clearing and Depository Services"), nd("bank-of-canada", "treasury", "Bank of Canada settlement accounts")],
    edges: [
      e("e5", "cds", "dealer", "settlement", "CDSX", { layers: ["settlement", "money"], label: "ETF units delivered", timing: "T+1" }),
      leg("e7", "dealer", "cds", "Net cash settlement", { timing: "T+1, end-of-day net settlement", description: "Participant cash settles net through Lynx to CDS's Bank of Canada settlement account as part of delivery-versus-payment.", messageStandard: "Lynx interbank payment" }),
      leg("e9", "cds", "bank-of-canada", "CDS cash position settles", { timing: "T+1, end-of-day net settlement", description: "CDS's net cash position is settled in central bank money through its account at the Bank of Canada.", messageStandard: "Lynx settlement to CDS account" }),
    ],
  });
  if (grossNet(etf).length) fail(`CDSX net cash paid over Lynx flagged gross-net (live 147): ${grossNet(etf)[0].message}`);

  // A leg alone says it pays a position, with no netting system on the flow.
  const position = base({ nodes: twoBanks, edges: [leg("1", "a", "b", "Card network net position paid", { timing: "Next business day" })] });
  if (grossNet(position).length) fail("a Lynx leg paying a named net position was flagged");

  // Still caught: a high-value Lynx wire described as net settlement.
  const wireNet = base({ metadata: { ...base({}).metadata, title: "Lynx wire", primaryRails: ["Lynx"] }, nodes: twoBanks, edges: [leg("1", "a", "b", "Net settlement of the wire")] });
  if (!grossNet(wireNet).length) fail("a Lynx wire said to settle net no longer trips gross-net");

  // One sentence per claim, never one per leg.
  const twoLegs = base({ metadata: { ...base({}).metadata, title: "Lynx wires", primaryRails: ["Lynx"] }, nodes: twoBanks, edges: [leg("1", "a", "b", "Issuer net settlement"), leg("2", "b", "a", "Acquirer net settlement")] });
  const sentences = trapUserSentences(grossNet(twoLegs), twoLegs);
  if (sentences.length !== 1 || !/^Two settlement steps \("Issuer net settlement" and "Acquirer net settlement"\) are described as net settlement, but Lynx settles gross\.$/.test(sentences[0])) fail(`gross-net not collapsed to one sentence: ${JSON.stringify(sentences)}`);
  const note = trapFlagNote(repairableTraps(twoLegs), twoLegs) ?? "";
  if ((note.match(/Lynx settles gross/g) ?? []).length !== 1) fail(`"Check this" repeats the same claim: ${note}`);
  if (/more under Core mechanics/.test(note)) fail(`a collapsed claim still counts as more: ${note}`);

  // Live 145 (prepaid): one FBO block copied onto every party, Visa included.
  const fbo = { kind: "fbo-custodial" as const, holder: "Sponsor bank", beneficiary: "Prepaid program customers, pooled", atRisk: "Sponsor bank under the program arrangement", moneyKind: "commercial" as const };
  const prepaid = base({
    nodes: [
      nd("cardholder", "endpoint", "Cardholder", { custody: { ...fbo, beneficiary: "Cardholder", finality: "When the sponsor bank accepts the load into the FBO account" } }),
      nd("program-manager", "intermediary", "Program manager", { custody: { ...fbo } }),
      nd("issuer-processor", "intermediary", "Issuer processor", { custody: { ...fbo } }),
      nd("visa", "institution", "Visa", { custody: { ...fbo } }),
      nd("fbo-account", "treasury", "FBO account at sponsor bank", { custody: { ...fbo, finality: "When credited to the account" } }),
      nd("sponsor-bank", "institution", "Sponsor bank", { custody: { ...fbo, finality: "When credited to the account" } }),
      nd("acquirer", "institution", "Merchant acquirer", { custody: { ...fbo } }),
      nd("merchant", "endpoint", "Merchant", { custody: { kind: "bank-owned", holder: "Merchant's bank", beneficiary: "Merchant" } }),
      nd("hand", "institution", "Issuer settlement bank", { custody: { ...fbo }, metadata: { provenance: "user-edited" } }),
    ],
    edges: [e("1", "cardholder", "sponsor-bank", "funding", "Interac e-Transfer", { layers: ["money"] })],
  });
  const fixed = fixCopiedCustody(prepaid);
  const held = fixed.nodes.filter((x) => x.custody?.kind === "fbo-custodial").map((x) => x.id).sort();
  if (JSON.stringify(held) !== JSON.stringify(["fbo-account", "hand", "sponsor-bank"])) fail(`copied FBO custody not kept only on its holder (and the hand-edited node): ${held.join(", ")}`);
  if (fixed.nodes.find((x) => x.id === "merchant")?.custody?.holder !== "Merchant's bank") fail("a custody claim on one node only was touched");
  if (fixCopiedCustody(fixed) !== fixed) fail("custody dedupe is not idempotent");
  const noHolder = base({ nodes: [nd("x", "intermediary", "Processor A", { custody: { ...fbo } }), nd("y", "intermediary", "Processor B", { custody: { ...fbo } })], edges: [] });
  if (fixCopiedCustody(noHolder) !== noHolder) fail("custody with no holder on the canvas was cleared (nothing to prefer)");
  const generated = fixGeneratedFlow(prepaid, "canadian prepaid card program");
  if (generated.nodes.find((x) => x.id === "visa")?.custody?.kind === "fbo-custodial") fail("Visa still holds the FBO after the generate fixes");

  // A timing is a time or blank.
  const hedged = base({ nodes: twoBanks, edges: [
    leg("1", "a", "b", "Card settlement", { timing: "Clearing cycle; service-dependent" }),
    leg("2", "a", "b", "Card settlement", { timing: "Visa service-dependent settlement schedule" }),
    leg("3", "a", "b", "Card settlement", { timing: "Next business day; varies by settlement service" }),
    leg("4", "a", "b", "Card settlement", { timing: "As directed by Visa, service and currency dependent", metadata: { provenance: "user-edited" } }),
  ] });
  const timed = fixHedgedTiming(hedged).edges.map((x) => x.timing ?? null);
  if (JSON.stringify(timed) !== JSON.stringify(["Clearing cycle", null, "Next business day; varies by settlement service", "As directed by Visa, service and currency dependent"])) fail(`hedged timings not cleaned as expected: ${JSON.stringify(timed)}`);

  for (const [id, flow] of Object.entries(FLOW_CATALOG)) {
    if (fixCopiedCustody(flow) !== flow) fail(`custody dedupe changed the curated template ${id}`);
    if (fixHedgedTiming(flow) !== flow) fail(`timing cleanup changed the curated template ${id}`);
  }
}

// The generate fixes repair a corridor payout leg's currency from its rail.
{
  const want: Array<[string, string]> = [
    ["BEFTN", "BDT"], ["BD-RTGS", "BDT"], ["NPSB", "BDT"], ["bKash wallet", "BDT"], ["Nagad", "BDT"],
    ["IMPS", "INR"], ["NEFT", "INR"], ["UPI", "INR"], ["SPEI", "MXN"],
    ["Raast", "PKR"], ["JazzCash", "PKR"], ["Easypaisa", "PKR"], ["NIP", "NGN"], ["NAPAS 247", "VND"],
    ["InstaPay Egypt", "EGP"], ["IPN", "EGP"], ["GCash", "PHP"], ["Maya", "PHP"], ["InstaPay", "PHP"],
  ];
  for (const [rail, cur] of want) {
    const flow = base({ nodes: twoBanks, edges: [e("1", "a", "b", "funding", rail, { layers: ["money"], currency: "EUR", label: "Payout" })] });
    const got = fixGeneratedFlow(flow, "send money abroad").edges[0]?.currency;
    if (got !== cur) { failed++; console.log(`✗ ${rail} payout tagged EUR repaired to ${got}, want ${cur}`); }
  }
  // A bare InstaPay leg already in EGP is Egypt's rail: left alone.
  const eg = base({ nodes: twoBanks, edges: [e("1", "a", "b", "funding", "InstaPay", { layers: ["money"], currency: "EGP", label: "Payout" })] });
  if (fixGeneratedFlow(eg, "send money to Egypt").edges[0]?.currency !== "EGP") { failed++; console.log("✗ an EGP InstaPay leg was changed"); }
  // The remittance shape ships with no trap at all.
  const remit = checkTraps(base({ nodes: remitNodes, edges: remitEdges() }));
  if (remit.length) { failed++; console.log(`✗ remittance shape tripped: ${remit.map((v) => v.trap).join(", ")}`); }
}

const total = Object.keys(FLOW_CATALOG).length;
if (failed) {
  console.log(`\nAccuracy traps: ${failed} failure(s) across ${total} templates + ${negatives.length} negative fixtures + ${positives.length} near misses.`);
  process.exit(1);
}
console.log(`✓ Accuracy traps: ${total} templates clean, ${negatives.length} negative fixtures trip, ${positives.length} near misses stay clean.`);
