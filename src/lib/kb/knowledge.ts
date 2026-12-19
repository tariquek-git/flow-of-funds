/**
 * Payments grounding corpus.
 *
 * Every doc is embedded verbatim in the agent's system prompt, which is sent
 * with cache_control — the whole corpus is paid for once per cache window,
 * then read at ~10% price on every turn. Keep docs factual and small; editing
 * any doc invalidates the prompt cache until the next write.
 *
 * `sources` are authoritative operator/regulator references (URLs verified
 * reachable 2026-06-12). They ground the agent's citations and are surfaced
 * in the UI's Sources panel.
 */
import { normalizeRail } from "@/lib/agent/rails";
import { countryName } from "@/lib/schema/countries";
import { SOURCE_REGISTRY } from "./sources";
import { PILOT_SHEETS, fromSheet } from "./sheets";

export type KbSource = { label: string; url: string };
/** A dated fact that may change: once `date` passes, the doc must be
 *  re-verified (scripts/check-kb-freshness.ts fails until verifiedOn >= date). */
export type KbWatch = { date: string; what: string };

export type KbDoc = {
  id: string;
  title: string;
  text: string;
  tags: string[];
  sources: KbSource[];
  /** Compact drawing guidance (2026-09-25 expert review, step 3), rendered
   *  after the text. Knowledge informs; the deterministic traps verify. */
  draw?: string;
  dontDraw?: string;
  /** ISO date the doc's facts were last checked against primary sources. */
  verifiedOn?: string;
  /** Where they were checked (research notes' primary URLs). Freshness
   *  metadata only: NOT rendered into the prompt, so it costs no tokens. */
  verifiedSources?: string[];
  /** Dated facts to re-check (launches, effective dates, caps). */
  watch?: KbWatch[];
};

export { KB_FACTS_CHECKED_ON } from "./factsChecked";

export { SOURCE_REGISTRY };

const S = SOURCE_REGISTRY;

/** A pilot doc compiled from its fact sheet: same id, title, Draw and Don't draw. */
function sheetDoc(id: (typeof PILOT_SHEETS)[number]["id"]): KbDoc {
  return fromSheet(PILOT_SHEETS.find((s) => s.id === id)!);
}

export const KB_DOCS: KbDoc[] = [
  {
    id: "interac-debit",
    title: "Interac Debit (in-person, Canada)",
    text: "Interac is Canada's domestic debit network. At a Canadian retailer a cardholder taps/inserts an Interac debit card at the merchant's payment terminal. The acquirer/payment processor routes an authorization to the Interac network (Inter-Member Network switch), which forwards it to the cardholder's issuing bank for approval against the deposit account. Interac routes the authorization messages but has no direct role in clearing or settlement; it does not hold or move the funds. The money moves between issuer and acquirer banks when their net positions settle through Payments Canada systems. Parties: cardholder, merchant, acquirer/processor, Interac network, issuer. Currency CAD. Oversight: Bank of Canada (named as the overseeing authority in Interac's public disclosure). Interac Corp sets the network rules; Payments Canada runs settlement; OSFI supervises the federally regulated banks.",
    tags: ["CA", "interac", "debit", "card-present", "retail"],
    sources: [S.interacDebit, S.paymentsCanada, S.osfi],
    draw: "Interac legs as messages only; ACSS clearing (deferred net); the issuer and acquirer banks (or their settlement agents) paying net positions over Lynx in their Bank of Canada accounts, as one net settlement leg (layers settlement and money, \"Next business day, net\") with no separate Lynx node: the key mechanism; the acquirer's bank paying a non-bank acquirer or processor. Deeper layers to offer as chips, not draw: the ACSS clearing cycle; who holds the café's money until its payout (the acquirer). ACSS, Lynx and RTR are Payments Canada systems; the Bank of Canada oversees them and holds the settlement accounts.",
    dontDraw: "Interac holding or moving funds; a processor or non-bank acquirer settling at the Bank of Canada (only direct participants hold settlement accounts there); the Bank of Canada as operator of ACSS or Lynx; the e-Transfer path; Visa-style scheme settlement.",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.interac.ca/wp-content/uploads/2024/05/IMN-PPS-Public-Disclosure_vF-003.pdf", "https://www.bankofcanada.ca/core-functions/financial-system/payment-systems-the-bank-of-canada-oversees/"],
  },
  // Compiled from its fact sheet (src/lib/kb/sheets/pilot.ts, 2026-10-07 pilot).
  sheetDoc("visa-four-party"),
  {
    id: "sponsor-bank-fbo-ca",
    title: "Canadian fintech prepaid program (sponsor bank + FBO)",
    text: "A Canadian fintech issues a prepaid Visa/Mastercard as a program manager on top of a sponsor (a Schedule I bank or trust company), the issuer of record and BIN sponsor: it owns or licenses the BIN from the network. The program manager markets the card, owns the customer relationship and runs KYC under the sponsor's compliance program. Loads (Interac e-Transfer, EFT, card) pool in a For-Benefit-Of (FBO) or trust account at the sponsor and unloads leave on the same rails; the fintech's ledger tracks per-cardholder balances. Card spend authorizes through the network to the sponsor as issuer; the network's net settlement hits the sponsor's settlement account, funded from the FBO pool or program prefunding. Interchange is earned by the sponsor and shared with the program manager by contract. The issuer processor (e.g. Marqeta, Galileo, i2c) runs authorization and the card ledger; it holds no funds. Currency CAD. Oversight: OSFI, FCAC (the issuer follows the Prepaid Payment Products Regulations: no expiring funds, fee and CDIC disclosure), network rules; a program manager whose payment functions are its core business registers with the Bank of Canada as a PSP under the RPAA. The fintech is not the issuer.",
    tags: ["CA", "fintech", "prepaid", "sponsor-bank", "schedule-i", "fbo", "bin-sponsorship"],
    sources: [S.osfi, S.fcac, S.visaRules, S.bocRpaa],
    draw: "the sponsor as issuer of record and BIN sponsor; the FBO pool at the sponsor, as fbo-custodial custody on the sponsor's own box; loads and unloads on their own rails; network net settlement from the sponsor's settlement account to the acquirer side; interchange to the sponsor, shared by contract; the processor on messages only. Deeper layers to offer as chips, not draw: how the day's network settlement is funded from the FBO pool; program prefunding or a reserve. The program's own ledger is the record of who owns each dollar in the pooled FBO or trust account; the sponsor's statement shows only the pooled balance. Say so in the reply when the person asks about the FBO, the float or who owns the money.",
    dontDraw: "the fintech as issuer, BIN owner or holding the funds; the processor moving money; the network paying interchange to the program manager.",
    verifiedOn: "2026-10-01",
    verifiedSources: ["https://www.osfi-bsif.gc.ca/en", "https://www.sec.gov/Archives/edgar/data/1522540/000152254026000017/mq-20251231.htm", "https://www.marqeta.com/docs/developer-guides/about-jit-funding", "https://www.peoplesgroup.com/fintech/solutions/payments/card-issuing", "https://partner.visa.com/site/partner-types.html", "https://laws-lois.justice.gc.ca/eng/regulations/sor-2013-209/FullText.html", "https://www.canada.ca/en/financial-consumer-agency/services/rights-responsibilities/rights-prepaid-products.html", "https://www.bankofcanada.ca/2024/10/case-scenarios-about-card-program-managers/"],
  },
  {
    id: "sponsor-bank-fbo-us",
    title: "US neobank debit program (sponsor bank + FBO)",
    text: "A US neobank offers checking/debit as a program manager on a sponsor bank (the chartered, FDIC-insured issuer of record). Customer deposits are held in a pooled FBO/custodial account at the sponsor bank; with proper titling and recordkeeping, FDIC pass-through insurance can extend to end customers. The neobank's ledger tracks individual balances. Debit spend authorizes via the network to the sponsor bank as issuer; settlement debits the FBO pool. Parties: customer, neobank/program manager, processor (BaaS), sponsor bank as issuer (holding the FBO account), card network, merchant. Currency USD. Oversight: OCC/FDIC/Fed (sponsor bank), CFPB, state money-transmitter law (neobank), network rules.",
    tags: ["US", "neobank", "debit", "sponsor-bank", "fbo", "baas", "fdic"],
    sources: [S.fdic, S.cfpb, S.fed],
    draw: "the sponsor bank as issuer of record; the FBO pool at the sponsor bank, as fbo-custodial custody on the sponsor bank's own box; a note that FDIC pass-through insurance covers each end user only if the account titling and recordkeeping requirements are met, and the fintech is not a bank. The program's own ledger is the record of who owns each dollar in the pooled FBO; the sponsor bank's statement shows only the pooled balance. Say so in the reply when the person asks about the FBO or who owns the money. Deeper layers to offer as chips, not draw: the network's daily net settlement out of the FBO pool; program prefunding or a reserve.",
    dontDraw: "the neobank as issuer or bank; pass-through insurance as automatic or as covering the fintech's failure.",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.fdic.gov/resources/deposit-insurance/"],
  },
  // Compiled from its fact sheet (src/lib/kb/sheets/pilot.ts, 2026-10-07 pilot).
  sheetDoc("interac-etransfer"),
  {
    // 2026-09-24: USD wording corrected (was "a parallel USD bulk stream also runs").
    // USD items clear via the separate US Bulk Exchange, settled through NY
    // correspondents, not in ACSS. Source:
    // https://www.payments.ca/systems-services/payment-systems/retail-batch-payment-system
    id: "canada-eft-aft",
    title: "EFT / AFT (Canada bank-to-bank batch: direct deposit & pre-authorized debit)",
    text: "EFT (Electronic Funds Transfer), delivered through Payments Canada's Automated Funds Transfer (AFT) service, is Canada's batch bank-to-bank rail for recurring and bulk payments: payroll and government direct deposit, vendor/supplier payments, and pre-authorized debits (PADs) for bills and subscriptions. It is the Canadian counterpart to US ACH and is DISTINCT from Interac e-Transfer (an alias-addressed, near-real-time consumer transfer) and from Interac Debit (card-present). When a scenario is payroll, a recurring bill, a PAD, or any scheduled/bulk account-to-account payment in Canada, the rail is EFT/AFT, not e-Transfer. The originator (employer, biller, or payer) submits an AFT file to its originating financial institution following Payments Canada Standard 005 (the AFT file format). A CREDIT (direct deposit) pushes funds from the originator to each receiver; a DEBIT (PAD) pulls funds from the payer's account under a prior authorization. Items are exchanged between the originating FI and each counterparty FI and cleared through the ACSS (Automated Clearing Settlement System); credits exchanged by the business day before the due date are available to the recipient at opening on the due date (payday), per Payments Canada Rule F1. The banks settle later: the day's ACSS positions net multilaterally and settle the next business morning across settlement accounts at the Bank of Canada, paid over Lynx. Parties: originator, originating FI, ACSS clearing, receiving FI, recipient. Currency CAD. USD items do not clear in ACSS: they clear separately through the US Bulk Exchange (USBE), which settles through correspondent banks in New York. Standard: Payments Canada Standard 005 (AFT); PADs are additionally governed by Payments Canada Rule H1. Oversight: Payments Canada (rules & ACSS), Bank of Canada (settlement), OSFI (FIs). PAD payer protection is under Rule H1: when a payer makes a valid, timely claim, the Processing Member must, on a best efforts basis, immediately reimburse the payer.",
    tags: ["CA", "eft", "aft", "pad", "pre-authorized-debit", "direct-deposit", "payroll", "acss", "batch", "bank-transfer"],
    sources: [S.paymentsCanada, S.osfi, S.fcac],
    draw: "ACSS clearing (Payments Canada); payroll credit available at opening on payday; net positions settled next business morning at the Bank of Canada, paid over Lynx as one net leg (no separate Lynx node). Lynx itself is an RTGS: a payment sent over Lynx (a high-value CAD wire) settles gross, in real time and final, in central bank money at the Bank of Canada, on business days only.",
    dontDraw: "the Bank of Canada operating ACSS or Lynx (Payments Canada operates them); Lynx as 24/7; a net ACSS position as a gross Lynx payment; direct deposit as real-time; employee funds arriving the business day after payday; e-Transfer as an ACSS stream.",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.payments.ca/systems-services/payment-systems/retail-batch-payment-system", "https://www.payments.ca/sites/default/files/f1eng.pdf", "https://payments.ca/sites/default/files/h1eng.pdf"],
    watch: [{ date: "2026-12-31", what: "RTR launch (planned Q4 2026): confirm whether it is live" }],
  },
  // Compiled from its fact sheet (src/lib/kb/sheets/pilot.ts, 2026-10-07 pilot).
  sheetDoc("ach-credit"),
  {
    id: "fednow",
    title: "FedNow instant payment (US, B2B)",
    text: "FedNow is the Federal Reserve's instant-payment rail: 24/7/365, credit-push, irrevocable, with instant settlement in central bank money. A sending business instructs its bank; the bank sends an ISO 20022 payment message through the FedNow Service, which settles between the banks' Fed master accounts instantly and forwards the credit to the receiving bank. The receiving bank normally posts funds within seconds, but an accepted-without-posting exception can delay customer availability even though interbank settlement has completed. Parties: sender business, sender's bank, FedNow Service (Federal Reserve), receiver's bank, receiver business. Currency USD. Message standard: ISO 20022. Oversight: Federal Reserve. Not every bank has its own Fed master account: many smaller banks and credit unions settle FedNow, Fedwire and ACH through a correspondent or settlement agent (for a credit union, often a corporate credit union; for a community bank, a bankers' bank), so draw that agent's account or state the assumption.",
    tags: ["US", "fednow", "instant", "iso20022", "b2b", "real-time"],
    sources: [S.fedNow],
    draw: "the Fed as operator; each payment settling gross in Fed master accounts; returns as new credit pushes (pacs.004).",
    dontDraw: "debit pulls; a reversal or chargeback leg; end-of-day netting.",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.frbservices.org/resources/financial-services/fednow/operating-hours", "https://explore.fednow.org/resources/readiness-guide-iso-20022.pdf"],
  },
  {
    id: "cross-border-wire-fx",
    title: "Cross-border wire with FX (Canada -> US supplier)",
    text: "A Canadian company pays a US supplier by international wire. The company instructs its Canadian bank, which debits a CAD account and converts CAD->USD at the bank's rate (plus spread/fee). FX happens at a bank (the payer's or the payee's), never inside SWIFT or an RTGS. SWIFT carries only the instructions, bank to bank; no money moves over it. The value moves over correspondent accounts: the Canadian bank's USD nostro is its account AT the US correspondent (the correspondent calls it a vostro), not a separate party. Two routing methods: SERIAL, where the pacs.008 hops bank to bank and each bank debits and credits the accounts it holds; and COVER, where the pacs.008 goes direct to the beneficiary bank while the funds follow separately as a pacs.009 COV through the correspondents (the correspondent debits the nostro). Either way the last interbank leg settles in the currency's own system: for USD the correspondent pays the beneficiary bank over Fedwire (RTGS) or CHIPS, or by book transfer only if the beneficiary bank holds its account at that same correspondent. A bank outside the US (without a US branch) holds no Fed account: Fedwire or CHIPS pays its US correspondent, which credits its USD account by book transfer. The customer's own debit and the beneficiary's credit are book entries at their banks, not SWIFT legs. Message types: customer credit transfer pacs.008, cover pacs.009 COV, bank transfer pacs.009, return pacs.004; MT/ISO coexistence ended 22 Nov 2025, so MT103/MT202 COV are legacy names only. MONEY TRANSFER OPERATORS (Wise, Remitly) are not wires: the sender pays in over a domestic rail to the MTO's account in the sending country, the MTO converts at its rate plus fee, and pays out a domestic credit from its own prefunded account in the destination country, so no money crosses the border per transfer; the MTO rebalances its accounts separately, in bulk. An MTO balance is not deposit-insured; how it is protected depends on the country (in Canada, a payment service provider may hold end-user funds in trust in a trust account under the RPAA; US money transmitters follow state money transmitter laws). Parties: CA company, CA bank (which does the FX), correspondent/intermediary bank, US beneficiary bank, US supplier. Currencies CAD and USD. Oversight/compliance: FINTRAC (CA AML), OFAC + FinCEN (US sanctions/AML), Payments Canada / Fedwire on legs.",
    tags: ["CA", "US", "wire", "swift", "fx", "correspondent", "cross-border", "mt103"],
    sources: [S.swift, S.fintrac, S.fed, S.paymentsCanada],
    draw: "only the correspondents the payment needs; SWIFT legs as bank-to-bank messages (SWIFT carries, it never receives: a pacs.008 goes over SWIFT to the beneficiary bank, drawn into SWIFT and on to that bank, never ending at SWIFT); money on correspondent accounts, a nostro said in the correspondent's description and custody (kind nostro); FX at a bank; the last interbank money leg in the currency's own system (for USD the correspondent pays the beneficiary bank over Fedwire or CHIPS, then the beneficiary bank credits the beneficiary on its books; a bank outside the US holds no Fed account unless it has a US branch, so Fedwire or CHIPS pays ITS US correspondent, which credits its USD account by book transfer). COVER method: the pacs.008 (MT103 legacy) goes over SWIFT direct from the payer bank to the beneficiary bank while the funds follow as pacs.009 COV (MT202 COV legacy, never a second pacs.008) through the correspondents into that Fedwire/CHIPS leg. SERIAL method: the pacs.008 hops bank to bank and each bank moves the funds on the accounts it holds. The last leg is a book transfer only when the user says the beneficiary bank banks at the same correspondent (an assumption annotation). ISO 20022 names on labels, MT names only as \"legacy\". MTO: five or six boxes: the sender; the funding rail (their bank and the domestic rail they pay in on); the transfer service as ONE connected party, where the FX happens (no separate FX box), holding the customer's money until payout (custody, not deposit-insured; protected as the country's rules require); its payout partner or channel in the destination (partner bank, mobile wallet or cash-pickup agent, named from the remittance corridors doc with \"typically\" wording), holding the service's prefunded float in the destination currency (custody, kind prefunded); the recipient. Each payout is a local domestic credit from that float, and the service sends only an instruction per transfer, so no money crosses the border per transfer. The key mechanism, drawn: the prefunding leg, service -> payout partner, type funding, layers settlement and money, labelled \"Prefund the <currency> float\", timing \"Periodic, not per transfer\", rail \"Bank wire (treasury)\". Deeper layers to offer as chips, not draw: the local rail's interbank settlement; the pay-in rail's settlement between the sending-side banks; compliance screening. The closing question for a remittance is which payout channel (\"Bank deposit, or a bKash wallet?\"), those two as the first suggest_followups. A re-purposed party (a \"nostro\" that becomes a \"prefunded payout account\") gets its description, custody and every edge text rewritten, so no stale text remains.",
    dontDraw: "money over SWIFT; a nostro or vostro node; FX inside SWIFT, Fedwire or any RTGS; SWIFT on the customer's own legs (payer -> their bank, beneficiary bank -> beneficiary are book entries at that bank); an extra bank invented to reach Fedwire; the Fed or a Fedwire leg paying a foreign bank directly; MT names as current; an MTO transfer as a SWIFT wire; the prefunding leg as a per-transfer step; switch boxes (Interac, InstaPay) on a remittance, where the rail is named on its legs.",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.swift.com/sites/default/files/files/swift-iso-20022-end-of-coexistence-guide.pdf", "https://www.bis.org/cpmi/publ/d147.pdf", "https://www.bis.org/publ/bcbs154.pdf"],
  },
  {
    id: "disputes-refunds",
    title: "Refunds, disputes, and chargebacks (exception paths)",
    text: "A refund is merchant-initiated: the merchant instructs its acquirer to push funds back through the network to the issuer, which credits the cardholder. It reverses the settlement direction of the original sale and typically takes days. A chargeback is issuer-initiated on the cardholder's behalf (dispute): the issuer raises it through the network, debiting the acquirer, which debits the merchant; the merchant may re-present evidence. Visa Debit and Debit Mastercard disputes run under the same network chargeback rules and time limits as credit (time limits vary by dispute condition; for example, Visa allows 120 days from the processing date for condition 10.1, EMV counterfeit fraud). Interac Debit has no comparable chargeback right: unauthorized-use claims are investigated by the issuer under Interac's zero-liability policy, and merchant disputes have no network reversal path. ACH has its own return framework (Nacha return codes, unauthorized-debit returns). An ACH return is not a chargeback. Wires and FedNow/RTP credits are irrevocable; recovery is by request-for-return, not by right.",
    tags: ["chargeback", "refund", "dispute", "returns", "exceptions"],
    sources: [S.visaRules, S.nacha],
    draw: "chargebacks only on card rails, with the merchant's re-presentment (second presentment) as a possible next step; ACH returns with R-codes; instant-rail recoveries as new payments.",
    dontDraw: "a chargeback or reversal leg on wires, FedNow, RTP, Pix, SCT Inst, Faster Payments or e-Transfer.",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://usa.visa.com/dam/VCOM/download/about-visa/visa-rules-public.pdf", "https://www.nacha.org/rules/differentiating-unauthorized-return-reasons"],
  },
  {
    id: "reg-e-error-resolution",
    title: "Reg E error resolution (US consumer EFT disputes)",
    text: "Regulation E (12 CFR Part 1005) governs error resolution for consumer electronic fund transfers (debit cards, prepaid accounts, and ACH debits). It does not cover credit cards (billing errors there run under Reg Z). On notice of an unauthorized EFT or other error, the institution must investigate promptly: resolve within 10 business days, or extend the investigation to 45 days (longer for new accounts, POS, or foreign transactions) only if it posts provisional credit to the consumer within 10 business days. Consumer liability for unauthorized transfers is tiered: typically capped at $50 if a lost/stolen access device is reported within 2 business days, up to $500 if reported later, and, if not reported within 60 days of the statement showing the first unauthorized transfer, liability for transfers made after those 60 days and before notice up to the amount of those transfers (not unlimited; other amounts can apply when a card or other access device is involved). In sponsor-bank programs the issuer of record carries the Reg E obligation; the provisional credit typically posts to the cardholder's ledger balance, and the cost is allocated per the program agreement, often to the program manager, frequently via a reserve account the bank can debit.",
    tags: ["US", "reg-e", "dispute", "provisional-credit", "debit", "prepaid", "unauthorized"],
    sources: [S.cfpb],
    draw: "provisional credit from the issuer of record.",
    dontDraw: "Reg E on credit cards (billing errors run under Reg Z).",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.consumerfinance.gov/rules-policy/regulations/1005/11/", "https://www.consumerfinance.gov/rules-policy/regulations/1026/13/"],
  },
  {
    id: "rtp-vs-fednow",
    title: "RTP (The Clearing House) vs FedNow",
    text: "RTP and FedNow are both US instant-payment rails: 24/7/365, credit-push only, irrevocable once settled, ISO 20022 messaging, with funds available to the receiver in seconds. The structural difference is settlement: RTP (The Clearing House, launched 2017) settles by transferring positions within a single prefunded joint account held at the Federal Reserve Bank of New York. Funding participants hold a prefunded position before sending; a Non-funding Participant may instead have no prefunded position and use a Funding Provider. Liquidity management sits with the participant or its Funding Provider. FedNow (Federal Reserve, launched 2023) settles directly across each participant's Federal Reserve master account, with no prefunded pool. Network coverage and per-transaction limits change over time: FedNow defaults each participant's limit to $100,000, and participants can configure it up to the network maximum. Neither rail pulls funds; debits are modeled as a request-for-payment message followed by a credit push.",
    tags: ["US", "rtp", "fednow", "instant", "iso20022", "prefunding", "settlement"],
    sources: [S.tchRtp, S.fedNow],
    draw: "The Clearing House as RTP operator on message legs, directing position transfers in the prefunded joint account at the NY Fed; prefunding into that account, never into the operator node; the Fed as FedNow operator.",
    dontDraw: "the Fed operating RTP; RTP moving money master account to master account per payment; debit pulls.",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.theclearinghouse.org/payment-systems/rtp/institution", "https://www.frbservices.org/news/communications/111225-fednow-transaction-limit-increase"],
  },
  {
    id: "ach-returns-sec-codes",
    title: "ACH returns and SEC codes",
    text: "The Nacha Operating Rules define a return framework: an RDFI returns an entry with an R-code through the ACH operator back to the ODFI. Most administrative returns (R01 insufficient funds, R02 account closed) must be returned so the ODFI receives them within 2 banking days of settlement. Consumer unauthorized returns (R10 · customer advises not authorized; R11 · not in accordance with authorization) have a 60-calendar-day window and require a Written Statement of Unauthorized Debit from the consumer. SEC codes identify the authorization channel and set the proof-of-authorization requirements: PPD (prearranged consumer), WEB (internet/mobile-authorized consumer debit), TEL (phone-authorized), CCD (corporate). The ODFI warrants every entry it originates: returns debit the ODFI, which has recourse to its originator under the origination agreement. Uncollected returns are ODFI credit exposure, which is why ODFIs underwrite and monitor originators (Nacha also sets a 0.5% unauthorized-return rate threshold, which triggers scrutiny rather than acting as a hard cap). An ACH return is not a card chargeback: different rulebook, windows, and liability allocation.",
    tags: ["US", "ach", "returns", "sec-codes", "nacha", "r01", "r10", "web", "odfi"],
    sources: [S.nacha, S.fedAch],
    draw: "returns RDFI -> operator -> ODFI, with the R-code. When a return is drawn, the return leg runs RDFI -> ACH operator -> ODFI, within the 2-banking-day return window for these administrative returns (R01, R02, R03, R04, R09).",
    dontDraw: "an ACH return as a card chargeback; any debit-only return code on a CREDIT entry: R01 insufficient funds, R09 uncollected funds, R10 unauthorized debit (these apply to debits only); a returned credit uses administrative codes such as R02 account closed, R03 no account, R04 invalid account number.",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.nacha.org/rules/differentiating-unauthorized-return-reasons", "https://achdevguide.nacha.org/ach-file-details"],
  },
  {
    id: "glossary",
    title: "Glossary & conventions",
    text: "Node types: endpoint (people/businesses originating or receiving), institution (banks, networks, operators), intermediary (processors, program managers, FX, correspondents), treasury (settlement venues such as central-bank settlement accounts; an FBO/custodial account is custody on the bank that holds it, not a node). Edge types include authorization, clearing, settlement, funding, refund, chargeback, interchange, fee, reconciliation, transfer, notification. A chargeback path runs from cardholder/issuer back toward merchant/acquirer (dispute). Scope spans CA/US/EU/UK/India/Brazil; each supported region is grounded by its own knowledge-base doc.",
    tags: ["glossary", "conventions", "node-types", "edge-types"],
    sources: [],
  },
  {
    id: "sepa-instant-eu",
    title: "SEPA Instant Credit Transfer (SCT Inst) \u00b7 EUR account-to-account, euro area",
    text: "SEPA Instant Credit Transfer (SCT Inst) moves euro instantly between accounts at different euro-area PSPs. The payer PSP debits the payer and submits an ISO 20022 instruction (pacs.008) to an instant CSM (EBA CLEARING RT1 or ECB TIPS) under the EPC rulebook; the payee PSP confirms (pacs.002) and credits the payee in under 10 seconds, 24/7/365. Interbank settlement is finalized real-time GROSS in central-bank money on the Eurosystem's books: TIPS settles each payment on the PSPs' TIPS Dedicated Cash Accounts (TIPS DCAs), and RT1, EBA CLEARING's instant-payment CSM (an SFD-designated system, not a central-bank RTGS), likewise settles each payment gross in immediately available central-bank funds, with participant liquidity held on a dedicated RT1 AS technical account in TIPS. There is no netting and no deferred cycle on either CSM; T2 (TARGET RTGS) only funds/defunds the TIPS DCA. Standard SCT (not instant) is a batch scheme cleared by a CSM such as STEP2 and settled via T2 on business days; the payee is credited by the next business day (D+1). Oversight: ECB/Eurosystem; rulebook owner: EPC (2025 SCT Inst rulebook v1.1, in force 5 Oct 2025); Regulation (EU) 2024/886.",
    tags: ["EU", "EUR", "sct-inst", "sepa-instant", "instant", "a2a"],
    sources: [{ label: "European Payments Council \u00b7 SEPA Instant Credit Transfer (scheme owner / rulebook)", url: "https://www.europeanpaymentscouncil.eu/what-we-do/sepa-instant-credit-transfer" }, { label: "European Payments Council \u00b7 2025 SCT Inst rulebook version 1.1 (in force 5 Oct 2025)", url: "https://www.europeanpaymentscouncil.eu/document-library/rulebooks/2025-sepa-instant-credit-transfer-rulebook-version-11" }, { label: "ECB \u00b7 TARGET Services / TIPS (instant settlement on TIPS DCAs in central-bank money)", url: "https://www.ecb.europa.eu/paym/target/html/index.en.html" }],
    draw: "TIPS or RT1 settling each payment gross in central-bank money; the EPC as rulebook owner only.",
    dontDraw: "SEPA as a system (it is a scheme); netting on SCT Inst; standard SCT as instant; T2 as 24/7; a recall as a reversal.",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.ecb.europa.eu/paym/target/tips/html/index.en.html", "https://eur-lex.europa.eu/eli/reg/2024/886/oj/eng"],
  },
  // Compiled from its fact sheet (src/lib/kb/sheets/pilot.ts, 2026-10-07 pilot).
  sheetDoc("uk-faster-payments"),
  {
    // Split from the Faster Payments doc (2026-09-25 gate round 4): sharing one
    // doc let CHAPS's gross RTGS text blur the FPS drawing.
    id: "uk-chaps",
    title: "UK CHAPS \u00b7 High-value GBP (Bank of England RTGS)",
    text: "CHAPS is the UK's high-value sterling system, operated by the Bank of England in its RTGS service (RT2): each payment settles individually, gross, in real time and final in central-bank money across participants' reserve/settlement accounts, 06:00-18:00 on business days only. ISO 20022. Typical use: house purchases, large corporate payments.",
    tags: ["UK", "chaps", "rtgs", "high-value", "bank-of-england"],
    sources: [{ label: "Bank of England \u00b7 RTGS and CHAPS", url: "https://www.bankofengland.co.uk/payments/a-brief-introduction-to-the-real-time-gross-settlement-system-and-chaps" }],
    draw: "the Bank of England as operator and settlement venue; each payment gross and final.",
    dontDraw: "CHAPS as Pay.UK's; netting; 24/7 operation.",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.bankofengland.co.uk/news/2025/april/renewed-rtgs-service"],
  },
  {
    id: "uk-emi-safeguarding",
    title: "UK e-money safeguarding (EMI, prepaid and card programmes)",
    text: "In the UK an e-money institution (EMI) issues e-money, a claim on the issuer for the money it received, typically as a prepaid card or e-wallet. The EMI holds the e-money liability and is liable to its customers. Under the Electronic Money Regulations 2011 (EMRs, regulations 20 to 22) the EMI must safeguard the funds it receives in exchange for e-money, called relevant funds. Either it keeps them segregated from its own funds and, if it still holds them at the end of the business day after receipt, places them in a separate safeguarding account at an authorised credit institution (or the Bank of England), or invests them in secure, liquid, low-risk assets held with an authorised custodian; or the funds are covered by an insurance policy or a comparable guarantee from an authorised insurer or credit institution, with the proceeds payable on insolvency into a separate designated account. The safeguarding account is designated as such, is used only for those funds, and no one but the EMI may have an interest in them; the bank holds the balance in custody, safeguarded for the EMI's customers, not as the EMI's own money. On the EMI's insolvency, e-money holders' claims on that asset pool rank ahead of other creditors. The safeguarding account is separate from the EMI's own operating account and from the account used to settle with a card scheme. In a card programme the BIN sponsor (the scheme principal member that sponsors the BIN) is liable to the scheme for settlement; scheme settlement runs through a separate settlement account, funded from the safeguarding account as customers spend (or from programme prefunding); safeguarded balances are never used for the EMI's own expenses. E-money is not a deposit, and deposit-insurance protection (FSCS) generally does not apply to it; safeguarding is the protection. The FCA's Supplementary Regime (PS25/12) has applied to EMIs since 7 May 2026, adding record-keeping, reporting and monitoring duties; the FCA's intended end-state CASS-style regime (CASS 15) would replace the EMR safeguarding requirements once legislation allows. Oversight: FCA (conduct and safeguarding), PSR (payment systems), card scheme rules. Currency GBP. This is the UK regime: an EMI authorised elsewhere in Europe falls under its own national regime.",
    tags: ["UK", "GBP", "emi", "e-money", "electronic-money", "safeguarding", "prepaid", "card-programme", "bin-sponsor", "fca"],
    sources: [
      { label: "legislation.gov.uk \u00b7 Electronic Money Regulations 2011, regulation 21 (safeguarding option 1: segregated safeguarding account)", url: "https://www.legislation.gov.uk/uksi/2011/99/regulation/21" },
      { label: "legislation.gov.uk \u00b7 Electronic Money Regulations 2011, regulation 22 (safeguarding option 2: insurance or guarantee)", url: "https://www.legislation.gov.uk/uksi/2011/99/regulation/22" },
      { label: "FCA \u00b7 PS25/12: changes to the safeguarding regime for payments and e-money firms", url: "https://www.fca.org.uk/publications/policy-statements/ps25-12-changes-safeguarding-regime-payments-and-e-money-firms" },
      { label: "FCA \u00b7 Payment Services Regulations 2017 and Electronic Money Regulations 2011", url: "https://www.fca.org.uk/firms/payment-services-regulations-e-money-regulations" },
    ],
    draw: "the customer paying the EMI, which holds the e-money liability; the safeguarding account at a credit institution as custody (safeguarded, beneficiary the customers), on that bank's own box and separate from the EMI's own funds; a separate settlement account for scheme settlement; for a card programme the BIN sponsor / principal member as liable to the scheme for settlement. Deeper layers to offer as chips, not draw: how the settlement account is funded; the daily reconciliation of the safeguarding account to the e-money ledger.",
    dontDraw: "safeguarded funds as the EMI's own money; the safeguarding account used for scheme settlement; FSCS deposit insurance for e-money (it generally does not apply); the EMI as the scheme's settlement counterparty when a BIN sponsor sponsors the BIN.",
    verifiedOn: "2026-10-07",
    verifiedSources: ["https://www.legislation.gov.uk/uksi/2011/99/regulation/20", "https://www.legislation.gov.uk/uksi/2011/99/regulation/21", "https://www.legislation.gov.uk/uksi/2011/99/regulation/22", "https://www.legislation.gov.uk/uksi/2011/99/regulation/24", "https://www.fca.org.uk/publications/policy-statements/ps25-12-changes-safeguarding-regime-payments-and-e-money-firms", "https://www.fca.org.uk/firms/payment-services-regulations-e-money-regulations"],
    watch: [{ date: "2027-01-31", what: "FCA end-state safeguarding regime (CASS 15 'relevant funds' rules replacing EMR regs 20 to 24): confirm whether HM Treasury has repealed the EMR requirements and the date CASS 15 applies; Supplementary Regime in force since 7 May 2026" }],
  },
  {
    id: "india-upi",
    title: "India UPI \u00b7 Instant A2A Payment to Merchant (NPCI switch orchestrates debit + credit; deferred multilateral NET settlement at RBI)",
    text: "India's UPI is an instant INR account-to-account rail operated by NPCI and regulated by the RBI. UPI apps are Third-Party App Providers (TPAPs, e.g. BHIM/GPay/PhonePe) riding on PSP/sponsor banks, not wallets, since UPI is account-to-account. The payer approves with a UPI PIN; the TPAP app forwards the request to NPCI's central switch, which orchestrates both legs: it sends a debit request (with PIN auth) to the payer's remitter/issuer bank (which debits the payer) and, on debit success, a credit request to the merchant's beneficiary bank (which credits the merchant in seconds, 24/7). NPCI does not hold or move funds. It routes/authenticates messages and computes each member bank's single multilateral net position. NPCI (a Type-D RTGS member) submits a Multilateral Net Settlement Batch (MNSB) file to the RBI's RTGS over the Net Settlement Interface, where the already-netted positions settle on a DEFERRED MULTILATERAL NET basis. Each member's single net debit/net credit posts ALL-OR-NONE (atomically) to its settlement (current) account in central-bank money over same-day cycles (~10 authorized-transaction cycles/day plus separate dispute cycles under the 2025 framework). If any net-debit member lacks funds, the whole MNSB stays pending. RTGS settlement is where finality occurs, final/irrevocable under the PSS Act, 2007. The model is NET, not gross: RBI defines gross settlement as one-to-one without netting (the opposite of an MNSB); RTGS settles gross only for its own native instructions. NPCI's Settlement Guarantee Fund (\u224890% bank line of credit + \u224810% member cash collateral) backstops member-bank default.",
    tags: ["instant-payments", "account-to-account", "UPI", "NPCI", "RBI", "TPAP"],
    sources: [{ label: "NPCI \u00b7 UPI product page (operator)", url: "https://www.npci.org.in/product/upi" }, { label: "NPCI \u00b7 NFS Settlement Process (net debit/net credit positions settled via MNSB on member settlement accounts with RBI; MNSB settles all-or-none in RTGS)", url: "https://www.npci.org.in/PDF/npci/others/NFS-Settlement-Process.pdf" }, { label: "World Bank \u00b7 Fast Payments / India IMPS & UPI case study (deferred multilateral net settlement; NPCI computes net positions settled in RBI RTGS)", url: "https://fastpayments.worldbank.org/sites/default/files/2021-10/World_Bank_FPS_India_IMPS_and_UPI_Case_Study.pdf" }],
    draw: "the NPCI switch as messages; net settlement in cycles at the RBI; the app riding on a PSP bank.",
    dontDraw: "NPCI or the app holding funds; gross settlement per payment; the RBI operating UPI.",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.rbi.org.in/scripts/PaymentSystems_UM.aspx", "https://www.npci.org.in/who-we-are/risk-management/settlement-risk-management"],
  },
  {
    id: "brazil-pix",
    title: "Brazil Pix \u00b7 BRL Instant Payment (SPI / DICT, Banco Central do Brasil)",
    text: "Pix is Brazil's instant payment scheme operated by Banco Central do Brasil (BCB). The payer PSP resolves the payee's Pix key via DICT, the BCB-run alias directory exposed as a REST/OpenAPI API over RSFN (a message lookup, not money and NOT ISO 20022). The payer PSP blocks/reserves the payer's funds and submits a signed ISO 20022 pacs.008 order into the SPI (Sistema de Pagamentos Instant\u00e2neos), the BCB real-time gross settlement system for Pix. SPI checks and blocks the payer PSP's PI (Conta PI) balance and forwards the order to the receiving PSP, which validates it can credit, makes a PROVISIONAL credit annotation (anota\u00e7\u00e3o provis\u00f3ria de cr\u00e9dito), and returns a pacs.002 (ACSP, AcceptedSettlementInProcess, or reject AB09) within ~1.4s (median per BCB Manual de Tempos). Only after that ACSP confirmation does SPI effect the interbank settlement, debiting the payer PSP's PI account and crediting the payee PSP's PI account in central-bank money, transaction by transaction, definitive and irrevocable (the t4 'finality' moment), 24/7/365. SPI then sends the conclusive pacs.002 (ACSC) first to the payee PSP, which (only now, AFTER finality) makes the REAL customer credit; SPI also confirms to the payer PSP, which finalizes the real debit. So the order is provisional acceptance \u2192 interbank finality \u2192 real customer credit; finality is gated on the payee PSP's ACSP, and the customer credit follows finality (BCB Manual de Fluxos \u00a73.1.1; Manual de Tempos v7.0). End to end ~10s. Money settles AT the BCB on PI accounts, not THROUGH SPI or DICT; PI accounts are funded via the STR reserves RTGS.",
    tags: ["instant-payments", "a2a", "rtgs", "central-bank-money", "iso20022", "brazil"],
    sources: [{ label: "Banco Central do Brasil \u00b7 Pix (official overview)", url: "https://www.bcb.gov.br/en/financialstability/pix_en" }, { label: "BCB \u00b7 Manual de Fluxos do Processo de Efetiva\u00e7\u00e3o do Pix (\u00a73.1.1 immediate-settlement flow between direct participants: step 8 provisional credit annotation, step 11 Conta PI settlement finality, step 14 real customer credit AFTER finality)", url: "https://www.bcb.gov.br/content/estabilidadefinanceira/pix/Regulamento_Pix/III_ManualdeFluxosdoProcessodeEfetivacaodoPix.pdf" }, { label: "BCB \u00b7 Manual de Tempos do Pix v7.0 (timeline: t3' SPI receives pacs.002, t4 = finality / Conta PI balance exchange precedes the real credit; ~10s end-to-end, 40s hard limit)", url: "https://www.bcb.gov.br/content/estabilidadefinanceira/pix/Regulamento_Pix/IX_ManualdeTemposdoPix.pdf" }],
    draw: "SPI settling each payment gross (RTGS) in central-bank money in PI accounts at the BCB; the payee credited within seconds, 24/7; DICT as a lookup.",
    dontDraw: "a private operator; netting; a MED return as a chargeback (it is a new pacs.004 payment).",
    verifiedOn: "2026-09-25",
    verifiedSources: ["https://www.bcb.gov.br/content/estabilidadefinanceira/sistemapagamentosinstantaneos_docs/principios_infraestruturas_mercado_financeiro.pdf"],
  },
  // 2026-10-01: country docs from real user asks (research notes:
  // ~/inbox/research/2026-10-01/fof-kb-real-asks/). Domestic rails only; the
  // cross-border middle leg comes from cross-border-wire-fx.
  {
    id: "philippines-instapay",
    title: "Philippines \u00b7 InstaPay, QR Ph, PESONet",
    text: "InstaPay: real-time PHP credit push, 24/7, up to PHP 50,000, between banks and e-money issuers (GCash, Maya). BancNet (now PNPI) runs the switch, PPMI the scheme, the BSP oversees. The payee is credited in seconds; net positions settle later in cycles in PhilPaSSplus, the BSP's RTGS. QR Ph P2M is an InstaPay push from the payer's bank or e-wallet app to the merchant's, not a card. PESONet is batch, cleared by PCHC (now PNPI), netted in PhilPaSSplus three times a day. E-money is not PDIC-insured. Inbound remittances pay out by bank credit or e-wallet.",
    tags: ["PH", "instapay", "pesonet", "qr-ph", "e-money", "remittance"],
    sources: [S.bspInstapayFaq],
    draw: "a domestic InstaPay or PESONet payment: the switch on message legs and net settlement in PhilPaSSplus. A remittance into the Philippines: the MTO model in five or six boxes, no switch, PhilPaSSplus or second bank box for the service: the payout partner pays from its prefunded PHP float, and the float's periodic top-up is the key mechanism; the payout's net settlement in PhilPaSSplus is a chip to offer, not drawn.",
    dontDraw: "USDC, card or SWIFT legs for a domestic payment; the switch holding funds; gross per-payment settlement.",
    verifiedOn: "2026-10-01",
    verifiedSources: ["https://www.bsp.gov.ph/PaymentAndSettlement/FAQ_Instapay.pdf", "https://www.bsp.gov.ph/PaymentandSettlement/Instapay%20Participants.pdf", "https://www.bsp.gov.ph/PaymentAndSettlement/FAQ_NRPSFramework.pdf", "https://www.bsp.gov.ph/PaymentAndSettlement/FAQs_3MBS_of_the_PESONet.pdf", "https://www.pchc.com.ph/pesonet", "https://www.philpayments.org.ph/instapay", "https://www.bsp.gov.ph/Media_and_Research/Primers%20Faqs/QR_Ph_P2M_FAQs.pdf", "https://www.bsp.gov.ph/Lists/Directories/Attachments/7/emi.pdf", "https://www.bsp.gov.ph/Regulations/Issuances/2026/M-2026-011.pdf"],
    watch: [{ date: "2027-03-31", what: "BSP near-24/7 PhilPaSSplus and more InstaPay settlement cycles (Dec 2025 discussion paper)" }],
  },
  {
    id: "australia-npp-becs",
    title: "Australia \u00b7 NPP (Osko, PayID, PayTo) and BECS",
    text: "NPP: real-time A2A, 24/7, run by NPP Australia (part of AP+). PayID is the alias, Osko an overlay; with PayTo the payer approves an agreement in their bank app and the merchant's bank then pulls payments under it. The payee is credited in seconds and each payment settles gross in the RBA's Fast Settlement Service across Exchange Settlement Accounts. BECS (Direct Entry, AusPayNet) is the batch rail for direct credits and debits, netted and settled same day in RITS, the RBA's RTGS; no closure date is set.",
    tags: ["AU", "npp", "osko", "payid", "payto", "becs", "rba"],
    sources: [{ label: "RBA \u00b7 New Payments Platform", url: "https://www.rba.gov.au/payments-and-infrastructure/new-payments-platform/" }],
    draw: "NPP Australia on message legs; per-payment gross settlement in the FSS at the RBA; BECS netted in RITS.",
    dontDraw: "NPP or AP+ holding funds; netting on NPP; BECS as real-time; the RBA operating NPP.",
    verifiedOn: "2026-10-01",
    verifiedSources: ["https://www.auspayplus.com.au/solutions/npp", "https://www.auspayplus.com.au/solutions/payto-faqs", "https://www.rba.gov.au/payments-and-infrastructure/rits/about.html", "https://auspaynet.com.au/network/direct-debit-electronic-transfers", "https://auspaynet.com.au/insights/BECS_Transition", "https://www.auspayplus.com.au/2026-ap-roadmap", "https://www.rba.gov.au/publications/bulletin/2018/sep/the-new-payments-platform-and-fast-settlement-service.html"],
    watch: [{ date: "2027-06-30", what: "BECS closure date (none set since Dec 2025) and Osko/SCT harmonisation" }],
  },
  {
    id: "south-africa-rtc-payshap",
    title: "South Africa \u00b7 EFT, RTC and PayShap",
    text: "PayInc (ex BankservAfrica, half owned by the SARB) clears retail payments; PASA manages the system; the SARB oversees it and runs SAMOS, its RTGS. EFT is batch. RTC (closing March 2027) and PayShap (phone-number ShapID, up to R50,000) credit the payee in seconds; the banks settle afterwards in SAMOS, in scheduled windows through the day. Money from abroad arrives by SWIFT wire at an Authorised Dealer bank or via a licensed money transfer operator paying out locally.",
    tags: ["ZA", "payshap", "rtc", "eft", "samos", "sarb", "payinc"],
    sources: [{ label: "SARB \u00b7 payments and settlements (SAMOS)", url: "https://www.resbank.co.za/en/home/what-we-do/payments-and-settlements/settlement-services" }],
    draw: "PayInc on message legs; settlement later in SAMOS windows; cross-border via a wire or an MTO.",
    dontDraw: "PayInc holding funds; SAMOS settlement at the moment of credit; a foreign rail reaching PayShap directly.",
    verifiedOn: "2026-10-01",
    // PayShap/RTC settlement windows: secondary only (AfricaNenda SIIPS 2024
    // case study); the SAMOS PFMI disclosure does not name the stream.
    verifiedSources: ["https://businessreports.payinc.co.za/pdf/PayInc_Business_Report_2025.pdf", "https://www.resbank.co.za/en/home/what-we-do/payments-and-settlements/settlement-services", "https://pasa.org.za/wp-content/uploads/2025/06/PASA-IR-2024.pdf", "https://www.resbank.co.za/content/dam/sarb/media-releases/2023/payshap-/Press%20release%20on%20the%20launch%20of%20Payshap%20-%20a%20digital%20payment%20service.pdf", "https://www.resbank.co.za/content/dam/sarb/what-we-do/financial-surveillance/financial-surveillance-documents/2026/Currency%20and%20Exchanges%20Manual%20for%20ADLAs.pdf"],
    watch: [{ date: "2027-03-31", what: "RTC switch-off (PayInc, March 2027); PayShap limit changes" }],
  },
  {
    id: "stablecoin-usdc",
    title: "USD stablecoin payment & on-chain settlement (USDC); bitcoin; XRP",
    text: "A fiat-backed stablecoin (e.g. USDC) is a token pegged 1:1 to a fiat currency and redeemable from its issuer; value moves PEER-TO-PEER on a public blockchain while the peg is held OFF-CHAIN by the issuer's reserves. Issuance/redemption: an approved institutional customer wires USD to the issuer (Circle for USDC), which MINTS USDC and holds matching reserves (mostly a government money-market fund and bank cash), and BURNS USDC on redemption to return USD. Only such institutions redeem directly; everyone else sells on an exchange, where the price can differ from $1. Transfer leg: the payer signs a transaction moving USDC from their wallet (self-custody or hosted) to the payee's wallet; validators include it in a block on the chain (e.g. Ethereum, Base, Solana) and it reaches FINALITY on-chain. No bank and no central operator sit in the transfer; the payer pays a network gas fee. Settlement IS the on-chain confirmation: no deferred net cycle, no interchange, no central-bank money. Merchant acceptance: a crypto payment processor/PSP (e.g. Coinbase Commerce, BitPay, Stripe) receives the USDC for the merchant and typically converts it to fiat, paying the merchant by ACH. Cross-border (stablecoin sandwich): only the middle leg is on-chain; the ends are bank rails with cut-offs, and FX happens at the off-ramp. A stablecoin balance is a claim on the issuer, not a bank deposit, and is not FDIC or CDIC insured. Parties: payer wallet, payee/merchant wallet, blockchain validators, issuer (Circle), reserve custodian, on-/off-ramp or PSP, the merchant's bank. Regulation: the US GENIUS Act was signed in July 2025 but is not yet effective (by 18 Jan 2027 at the latest; OCC, FDIC, Treasury and Federal Reserve implementing rules were still proposals as of Sep 2026); Canada's Stablecoin Act (in Bill C-15) received Royal Assent on 26 Mar 2026, with the Bank of Canada as supervisor, but the framework is not in force (expected 2027); the EU regulates e-money tokens under MiCA. KEY CONTRAST with bank rails: trust shifts from central-bank settlement to the issuer's reserves plus the chain's consensus. BITCOIN has no issuer and no reserve: miners add a block about every 10 minutes, finality is probabilistic (about six confirmations for high value) and transfers are irreversible; Lightning moves bitcoin off-chain over payment channels opened and closed on-chain. XRP (Ripple Payments, ex On-Demand Liquidity) is a BRIDGE asset with no issuer: an exchange buys XRP with fiat, it crosses the XRP Ledger, a destination exchange sells it and a payout partner pays out on the destination's own rail and currency (e.g. INR over IMPS or UPI), never a sending-country rail. FX is at the ends; a validated XRPL ledger (3-5 s) is final, not probabilistic.",
    tags: ["stablecoin", "usdc", "crypto", "on-chain", "blockchain", "wallet", "digital-asset", "USD", "settlement", "circle"],
    sources: [S.circleUsdc, { label: "bitcoin.org \u00b7 Some things you need to know", url: "https://bitcoin.org/en/you-need-to-know" }],
    draw: "the not-a-deposit warning annotation (type warning, targetType canvas: not a bank deposit, not deposit-insured, and whose claim the balance is, the issuer's or the exchange's while it holds it) in the first turn with the parties, so a cut-off can never drop it; issuer mint and burn against reserves; fiat legs on bank rails; FX at the off-ramp; USDC left at an exchange as a custodial claim on the exchange until withdrawn; an off-ramp sale at market price as distinct from issuer redemption (burn); the on-chain money leg wallet to wallet into the off-ramp's or payee's wallet (the chain, its miners or validators get the broadcast as a message and confirm it; they never hold the money, and each wallet belongs to its holder); the issuer's leg as a mint or burn, never the payment; bitcoin finality as probabilistic, stronger with each confirmation; XRP exchange to exchange. Chains have no country: never set jurisdiction on a blockchain, network, validator, token or smart-contract node or on a self-custody wallet; a hosted wallet or exchange takes its operator's country.",
    dontDraw: "a stablecoin, wallet or exchange balance as an insured deposit; retail redeeming directly with the issuer; the whole cross-border path as on-chain; money ending at the chain, miners or validators; a country on the chain, a validator, a token or a self-custody wallet; a bitcoin issuer, reserve or chargeback; one confirmation as final; XRP as a stablecoin.",
    verifiedOn: "2026-09-30",
    verifiedSources: ["https://www.occ.gov/news-issuances/bulletins/2026/bulletin-2026-3.html", "https://www.canada.ca/en/department-finance/programs/financial-sector-policy/canadas-stablecoin-framework.html", "https://www.dlapiper.com/en-ca/insights/publications/2026/04/canada-enacts-framework-to-regulate-stablecoin-in-bill-c15", "https://www.circle.com/transparency", "https://bitcoin.org/en/you-need-to-know", "https://lightning.network/lightning-network-paper.pdf", "https://docs.ripple.com/products/payments-odl/introduction/products", "https://xrpl.org/docs/concepts/transactions/finality-of-results", "https://xrpl.org/docs/concepts/ledgers/ledger-close-times", "https://www.cdic.ca/depositors/whats-covered/"],
    watch: [{ date: "2027-01-18", what: "US GENIUS Act effective (at the latest); check final rules" }, { date: "2027-06-30", what: "Canada Stablecoin Act in force (TBD 2027)" }],
  },
  {
    // 2026-09-30 launch pressure test: the FX forward was drawn beside a
    // spot-funded wire and hedged nothing.
    id: "fx-conversion-hedging",
    title: "FX conversion and hedging (spot, forward, NDF, CLS)",
    text: "FX is a service of a bank, dealer or MTO, never a rail. SPOT: the payer's bank converts at its customer rate (interbank rate plus a spread the bank keeps; no separate fee leg) for delivery on the spot value date (T+2 most pairs, T+1 USD/CAD); an UNHEDGED payment is funded by a spot conversion on or just before the payment date. FORWARD: a separate contract struck earlier (trade date) to buy the payment currency at a fixed rate for a future value date; nothing moves at trade date beyond margin. At maturity the payer delivers the sold currency (CAD) and the bank delivers the bought currency (USD) at the forward rate, and THAT USD funds the wire (or the forward is cash-settled or rolled and the payment converts spot). A hedged wire therefore has two hedge legs at the payer's bank (CAD in under the forward, USD out at the forward rate) feeding the payment's funding; a forward drawn beside a spot-funded wire hedges nothing. NDF: a non-deliverable currency (INR, BRL, CNY) cash-settles the rate difference in USD and the real payment converts onshore. Banks settle their own interbank FX trades payment-versus-payment through CLS for its 18 currencies (USD, CAD, EUR, GBP, JPY, CHF, AUD, MXN and others; not BRL, INR, CNY); CLS holds accounts at those central banks and is a bank-to-bank venue, never part of the customer's leg.",
    tags: ["fx", "hedging", "forward", "spot", "ndf", "cls", "cross-border", "treasury"],
    sources: [S.cls, S.swift],
    draw: "A hedge funds the payment: an FX forward is a separate contract (trade date, then value date) whose maturity legs run into the payer's bank (the payer delivers the sold currency; the bank delivers the bought currency at the forward rate, timing the forward value date) and that bought currency is the funding of the wire or on-ramp purchase; FX at a bank or MTO with the spread kept; a spot conversion only when the payment is unhedged; interbank FX payment-versus-payment in CLS (eligible currencies include USD, CAD, EUR, GBP, MXN) only between banks and only when asked.",
    dontDraw: "a forward disconnected from the payment's funding (a forward drawn beside a spot-funded payment hedges nothing and is wrong); FX inside SWIFT, Fedwire, CHIPS, CLS or any RTGS; the spread as a scheme fee; a CAD/USD hedge on the on-chain USDC leg (it belongs to the on-ramp purchase); CLS on a customer leg.",
    verifiedOn: "2026-09-30",
    verifiedSources: ["https://www.cls-group.com/products/settlement/clssettlement/currencies/", "https://www.cls-group.com/products/settlement/clssettlement/"],
  },
  {
    id: "fedwire-chips",
    title: "Fedwire Funds Service and CHIPS (USD high-value settlement)",
    text: "Fedwire Funds Service is the Federal Reserve's RTGS: each transfer settles individually, immediately and irrevocably in central-bank money across Federal Reserve master accounts (a bank without one settles through its correspondent's). Hours: 22 hours a business day, 9:00 p.m. ET the prior calendar day to 7:00 p.m. ET, customer cutoff shortly before close; not 24/7 (the Fed's Nov 2025 action expands it to 22 hours a day, 6 days a week, Sunday to Friday, from 2028; still not 24/7), so a wire after cutoff settles the next business day. CHIPS is The Clearing House's private USD system (about 43 direct participants, mostly large and foreign-owned banks, over USD 2 trillion a day): each participant prefunds an opening position over Fedwire into the CHIPS account at the New York Fed by 9:00 a.m. ET; CHIPS continuously matches and nets payment orders against those balances and releases them with intraday finality (most in seconds); after CHIPS closes to payment messages at 6:00 p.m. ET, residual positions are funded over Fedwire and paid out. So CHIPS is real-time NET settlement, final on release, funded from Fed accounts; Fedwire is gross. The final USD leg of a cross-border wire runs on one of them: the correspondent pays the beneficiary's bank (or its US correspondent), which books the credit to its customer. Neither carries FX; SWIFT carries the instruction. Oversight: Federal Reserve (operates Fedwire; supervises CHIPS as a designated FMU). Currency USD.",
    tags: ["US", "fedwire", "chips", "rtgs", "high-value", "wire", "usd", "settlement"],
    sources: [S.fedwireHours, S.tchChips, S.fed],
    draw: "Fedwire as gross, final, immediate settlement between Fed master accounts; CHIPS as prefunded real-time net settlement with intraday finality, funded from Fed accounts, closing to payment messages at 6:00 p.m. ET; the final USD leg of a wire on one of them, paid to the beneficiary bank's US correspondent when that bank holds no Fed account (then a book transfer at the correspondent); business-day timing with a cutoff.",
    dontDraw: "money through SWIFT; FX on a Fedwire or CHIPS leg; a bank outside the US paid over Fedwire directly; CHIPS as an RTGS or a Fed system; Fedwire as 24/7.",
    verifiedOn: "2026-09-30",
    verifiedSources: ["https://www.frbservices.org/resources/financial-services/wires/operating-hours.html", "https://www.federalregister.gov/documents/2025/11/17/2025-19942/federal-reserve-action-to-expand-fedwirer-funds-service-and-national-settlement-service-operating", "https://www.theclearinghouse.org/payment-systems/chips"],
    watch: [{ date: "2028-01-01", what: "Fedwire expanded operating days (planned from 2028): confirm live schedule" }],
  },
  {
    id: "swift-timing",
    title: "SWIFT timing and tracking (gpi, ISO 20022 CBPR+, cutoffs, compliance holds)",
    text: "SWIFT is messaging and never moves or holds money: a wire's time is the sum of bank cutoffs, correspondent hops, settlement-system hours and compliance checks, not a SWIFT clock. Since 22 Nov 2025 the MT/ISO 20022 coexistence for cross-border payments (CBPR+) has ended: pacs.008 (customer credit transfer), pacs.009 COV (cover), pacs.009 (bank transfer), pacs.004 (return) and pacs.002 (status) are current; MT103 and MT202 COV are legacy labels. Swift gpi gives each payment a UETR (an end-to-end reference every bank keeps) and a Tracker: banks confirm credit, deducts and FX are visible, gpi reports nearly 60 percent of payments credited within 30 minutes and almost all within 24 hours, and stop-and-recall (gSRP) is a request to the holding bank, not a reversal. Timing per leg: the payer bank's cutoff (often mid-afternoon local) decides whether the pacs.008 leaves today; each correspondent applies its own cutoff and sanctions screening (OFAC and equivalents), and a hit or a missing beneficiary field parks the payment for hours or days; the final leg settles in the currency's system hours (Fedwire or CHIPS for USD, Lynx for CAD, CHAPS for GBP, T2 for EUR). Say 'same day before cutoff, otherwise next business day; 1 to 2 business days typical with correspondents, longer on a compliance hold', never 'bank processing time'. Charges: SHA (each bank may deduct), OUR (payer pays all), BEN (all deducted).",
    tags: ["swift", "gpi", "iso20022", "cbpr+", "timing", "cutoff", "cross-border", "wire", "compliance"],
    sources: [S.swiftGpi, S.swift],
    draw: "SWIFT on message legs only (rail 'SWIFT (messaging)'), bank to bank, each message drawn into SWIFT and on to the receiving bank (SWIFT carries, it never receives); ISO 20022 names (pacs.008 for the customer credit transfer, pacs.009 COV for a bank-to-bank cover); timing per leg from cutoffs and settlement-system hours; a compliance hold as a possible delay note; SHA, OUR or BEN on the principal leg when fees are asked for.",
    dontDraw: "money over SWIFT; a message ending at SWIFT; SWIFT on a customer's own leg; 'bank processing time' as the timing; MT names as current; a gpi recall as a chargeback; SWIFT as 24/7 settlement.",
    verifiedOn: "2026-09-30",
    verifiedSources: ["https://www.swift.com/sites/default/files/files/swift-iso-20022-end-of-coexistence-guide.pdf", "https://www.swift.com/products/swift-gpi", "https://www.swift.com/news-events/news/iso-20022-bytes-payments-focus-instruction-messages-november-2025"],
  },
  {
    // Companion to stablecoin-usdc for the cross-border corridor. 2026-09-30
    // pressure test: the on-ramp was funded 'domestically in USD' by a Canadian
    // payer, the payout rail went unnamed, and Ethereum was tagged US.
    id: "usdc-cross-border",
    title: "USDC cross-border corridor (on-ramp, on-chain, off-ramp; e.g. Canada to Mexico)",
    text: "A stablecoin payout is a sandwich of three legs. ON-RAMP (payer's country): the payer pays over a domestic rail in its OWN jurisdiction and currency to a licensed on-ramp or exchange (Canada: CAD over Interac e-Transfer, EFT or a Lynx wire to a FINTRAC-registered MSB or CSA-registered dealer; US: USD over ACH or Fedwire); the on-ramp converts (CAD to USDC at its rate, spread kept) and delivers USDC to the payer's wallet or hosted account. A Canadian payer funds 'domestically in USD' only if it holds a USD account; never draw a US on-ramp funded by ACH for a payer with no US account. ON-CHAIN: USDC moves wallet to wallet (Ethereum, Base, Solana, Polygon); validators confirm it, final after the chain's rule (seconds to minutes, 24/7), gas fee to the payer. The chain, validators, token contract and a self-custody wallet have NO jurisdiction; a hosted wallet or exchange takes its operator's country. OFF-RAMP (payee's country): the payee's exchange or off-ramp sells or redeems USDC for local currency at its rate and pays out over the LOCAL rail: MXN over SPEI (Banco de México's real-time system, 24/7/365, seconds), BRL over Pix, USD over ACH or Fedwire; payout timing is that rail's. Redemption at par with Circle is institutional; everyone else sells at market. A USDC balance is a claim on Circle's reserves, not a bank deposit, uninsured; on an exchange it is a claim on the exchange until withdrawn. Naming SPEI or Pix as this corridor's payout leg is fine; a purely domestic SPEI flow is still not something we map. Compliance: FINTRAC (CA MSB), FinCEN (US), Travel Rule data on VASP transfers; the US GENIUS Act (signed July 2025) is effective by 18 Jan 2027 at the latest; the Mexican off-ramp's local licensing is inferred beyond our sources.",
    tags: ["stablecoin", "usdc", "cross-border", "on-ramp", "off-ramp", "spei", "pix", "mxn", "wallet", "on-chain", "circle", "MX"],
    sources: [S.circleUsdc, S.banxicoSpei, S.fintrac],
    draw: "the stablecoin sandwich in three legs: funding the on-ramp is a domestic bank payment in the PAYER's own country and currency (a Canadian payer pays CAD over Interac e-Transfer, EFT or Lynx to a Canadian-registered on-ramp; a US payer pays USD over ACH or Fedwire); one wallet-to-wallet on-chain leg with the chain or validators on a confirmation message only; off-ramp sale then every payout leg in the destination currency on its local rail, named (MXN over SPEI, BRL over Pix) with that rail's timing; no jurisdiction on the chain, contract, validators or a self-custody wallet; the not-a-deposit warning in the first turn.",
    dontDraw: "a payer funding a foreign on-ramp 'domestically' in a currency it does not hold (never \"domestically in USD\" for a payer with no US account); SWIFT on the on-ramp leg; the chain, wallets or contract tagged with a country; money ending at the chain or validators; a USD payout when the payee wanted local currency; a CAD/USD forward on the on-chain leg.",
    verifiedOn: "2026-09-30",
    verifiedSources: ["https://www.circle.com/usdc", "https://www.banxico.org.mx/payment-systems/d/%7B90965A55-8F44-7DD2-45CF-2BF1D7C0B75B%7D.pdf", "https://fintrac-canafe.canada.ca/msb-esm/msb-eng", "https://www.dlapiper.com/en-ca/insights/publications/2026/04/canada-enacts-framework-to-regulate-stablecoin-in-bill-c15"],
    watch: [{ date: "2027-01-18", what: "US GENIUS Act effective (at the latest)" }],
  },
  {
    // 2026-09-30 pressure test (TD Visa, London hotel, DCC): the DCC quote was
    // railed 'Visa', scheme fees were omitted, and TD got a separate
    // 'issuer settlement bank'.
    id: "card-dcc-cross-border",
    title: "Card payments abroad: dynamic currency conversion (DCC), FX and cross-border fees",
    text: "A Canadian cardholder paying a London hotel in GBP: WITHOUT DCC the merchant charges GBP, the transaction clears through the network in GBP, the network converts to the billing currency (CAD) at its wholesale rate on the processing date, and the issuer adds its own foreign-transaction markup (typically 2.5 percent at large Canadian banks, per the cardholder agreement) inside the posted amount. WITH DCC the merchant's acquirer or a DCC provider (Fexco, Monex, Planet) quotes the price in the cardholder's home currency at the terminal or checkout, at a rate that includes a markup (commonly 3 to 7 percent, sometimes more); Visa and Mastercard rules require a genuine choice and disclosure of rate and markup. If accepted, authorization and clearing run in CAD for a CAD amount, so the network does no conversion; the markup is revenue shared among DCC provider, acquirer and merchant, who carry the FX risk between quote and settlement; the issuer may still charge its foreign-transaction fee. The DCC quote and choice are a TERMINAL or CHECKOUT exchange between cardholder and merchant (acquirer or DCC provider behind it), not a network leg: never rail it 'Visa' or 'Mastercard'. Scheme fees on a cross-border sale are billed by the network to the members, never paid by the cardholder: acquirer-side assessments such as Visa's International Service Assessment (about 0.8 to 1.2 percent) and international acquirer fee, plus issuer-side assessments; label any rate illustrative. Interchange is the applicable inter-regional rate, netted in settlement as always. Issuer and acquirer settle net positions through the network's settlement service in the settlement currency; a large bank issuer (TD, RBC, Barclays) settles from its own account, so draw a separate 'issuer settlement bank' only for a non-bank or small issuer that names its settlement agent. Parties: cardholder, merchant, acquirer (plus DCC provider), network, issuer.",
    tags: ["cards", "dcc", "fx", "cross-border", "visa", "mastercard", "scheme-fees", "foreign-transaction-fee", "interchange", "CA", "GB"],
    sources: [S.visaRules, S.fcac],
    draw: "DCC is not a network leg: the DCC quote and the cardholder's choice as a message between cardholder and merchant or acquirer, made at the terminal or checkout by the merchant's acquirer or DCC provider, railed on the acquirer, terminal or PSP, never \"Visa\" or \"Mastercard\"; with DCC, authorization and clearing in the cardholder's currency and the markup as a fee shared by DCC provider, acquirer and merchant, the issuer's foreign-transaction fee possibly still applying; without DCC, the network conversion and the issuer's foreign-transaction fee as the issuer's own fee; scheme assessments as fees billed by the network to the members (never paid by the cardholder, rates illustrative) when fees are asked for; interchange netted; a bank issuer settling for itself.",
    dontDraw: "the DCC quote on rail Visa or Mastercard; the markup as a network or interchange fee; a separate issuer settlement bank for a large bank issuer; scheme fees paid by the cardholder; a fixed rate as a rule.",
    verifiedOn: "2026-09-30",
    verifiedSources: ["https://usa.visa.com/dam/VCOM/download/about-visa/visa-rules-public.pdf", "https://www.td.com/content/dam/tdct/document/pdf/personal-banking/cbi-roc-en.pdf", "https://en.wikipedia.org/wiki/Dynamic_currency_conversion"],
  },
  {
    // 2026-10-01: real user ask "How does money move when I purchase an ETF?"
    id: "securities-etf-settlement",
    title: "Buying an ETF or share: securities settlement (Canada CDS, US DTCC)",
    text: "A retail ETF buy is a secondary-market trade: the investor buys existing units from another investor, not from the ETF manager. Cash sits at the dealer (CIRO investment dealer; US broker-dealer): securities are held in trust; free cash is held in trust or, with statement disclosure, used in the dealer's business (US: Rule 15c3-3 reserve). CIPF (US: SIPC), not CDIC/FDIC, covers missing property if the dealer fails, not market losses. The dealer routes the order to an exchange or ATS, which matches it and reports it to CDS (TMX), the central counterparty in CDSX (US: NSCC). Settlement is T+1 (since May 2024), delivery versus payment in two legs: units move by book entry at the depository (CDS; US: DTC) and the dealer credits the investor's beneficial position; cash nets per participant and settles end of day over Lynx to CDS's Bank of Canada account (US: NSCC/DTC net-net via settling banks over the Fed's NSS). Only designated brokers / authorized participants create or redeem units with the manager, in blocks. A US ETF via a Canadian dealer: the dealer converts CAD to USD and settles at DTC via a US clearing broker or CDS's DTC link.",
    tags: ["CA", "US", "securities", "etf", "cds", "cdsx", "dtcc", "nscc", "dtc", "t+1", "dvp", "cipf"],
    sources: [S.cdsClearing, S.dtccSettlement, S.cipf],
    draw: "the cash leg and the units leg as separate flows (DVP, T+1), units as book entries at the depository, not money; the order via the dealer; the exchange or ATS on messages only; CDS or NSCC as central counterparty; net cash end of day over Lynx (US: rail NSS, via settling banks); FX at the dealer.",
    dontDraw: "the investor paying the ETF manager; the exchange or ATS holding money; instant or same-day settlement; CDIC or FDIC on a brokerage account.",
    verifiedOn: "2026-10-01",
    verifiedSources: ["https://www.bankofcanada.ca/core-functions/financial-system/clearing-and-settlement-systems/", "https://www.cds.ca/participants/settlement-and-clearing/trade-clearing-and-settlement", "https://www.cds.ca/participants/services/international-services", "https://www.cds.ca/resource/en/94", "https://www.securities-administrators.ca/news/csa-announces-adoption-of-amendments-to-national-instrument-24-101-institutional-trade-matching-and-settlement/", "https://www.sec.gov/oiea/investor-alerts-and-bulletins/new-t1-settlement-cycle-what-investors-need-know-investor", "https://www.dtcc.com/understanding-settlement/index.html", "https://www.sec.gov/files/34-102022-fact-sheet.pdf", "https://www.sipc.org/for-investors/what-sipc-protects", "https://www.cipf.ca/cipf-coverage/about-cipf-coverage", "https://www.ciro.ca/sites/default/files/2026-08/IDPC-Rules-081126-EN.pdf", "https://www.sec.gov/investor/alerts/etfs.pdf", "https://www.osc.ca/en/securities-law/instruments-rules-policies/8/81-102-81-102cp/unofficial-consolidation-national-instrument-81-102-investment-funds"],
  },
  // 2026-10-02: remittance is a common ask ("send money to X"). One compact
  // table: where the money lands in the destination, so the payout leg names
  // a real channel instead of "local payout rail (inferred)". Channel
  // mechanics beyond what is named here stay inferred (ai-inferred-note).
  // Compiled from its fact sheet (src/lib/kb/sheets/pilot.ts, 2026-10-07 pilot).
  sheetDoc("remittance-corridors"),
];

/** Deduplicated list for the UI Sources panel. */
export const ALL_SOURCES: KbSource[] = Object.values(SOURCE_REGISTRY);

// ---------------------------------------------------------------------------
// KB coverage for an AI-assembled leg.
//
// Per-element provenance lights up on the 24 seeds, but every AI-generated leg
// reads a uniform "AI-inferred". The honest middle tier: when a leg's RAIL is
// documented in this corpus, we can say so. It does NOT mean the AI's specifics
// are correct, only that the rail itself is grounded; the leg still wants a look.
//
// CONSERVATIVE on purpose. Under-claiming (returning null) is safe; over-claiming
// destroys the moat. So:
//  - We match the RAW edge.rail against high-confidence, rail-specific prefixes,
//    NOT the lossy family bucket from normalizeRail(). normalizeRail folds LVTS
//    (and, before 2026-10-01, Lynx) into "Payments Canada", which would otherwise borrow the EFT/AFT
//    doc's coverage. Lynx (Canada's high-value wire/RTGS) is NOT in any doc, so
//    it must read inferred. The same goes for RTR (seeds only); Fedwire and
//    CHIPS gained their own doc on 2026-09-30.
//  - normalizeRail() is still used as a fallback for the families that map
//    cleanly and unambiguously to exactly one doc (Interac, ACH, FedNow, RTP,
//    Visa, Mastercard, SEPA, UPI, Pix, SWIFT). Mastercard credit is covered by
//    the card-networks doc (visa-four-party) since 2026-09-25: its mechanics are
//    the same four-party model; Mastercard DEBIT stays excluded above.
//  - Anything we are not confident about returns null.
// ---------------------------------------------------------------------------

export interface KbEdgeCoverage {
  docId: string;
  /** The full, formal doc title — used for the link/tooltip. */
  docTitle: string;
  /** A short, human label for inline prose ("Interac e-Transfer", "Canada EFT/AFT").
   *  Keeps the easygoing voice from fighting the long formal title. */
  shortLabel: string;
  source?: KbSource;
}

/**
 * Short, human label per KB doc, for inline prose in the provenance copy. The
 * full docTitle still rides on the link/tooltip; this is the warm, glanceable
 * name. Keyed by docId so it stays beside the doc it describes.
 */
const DOC_SHORT_LABEL: Record<string, string> = {
  "interac-debit": "Interac Debit",
  "interac-etransfer": "Interac e-Transfer",
  "canada-eft-aft": "Canada EFT/AFT",
  "ach-credit": "US ACH",
  fednow: "FedNow",
  "rtp-vs-fednow": "RTP & FedNow",
  "visa-four-party": "card networks (credit)",
  "cross-border-wire-fx": "SWIFT cross-border wire",
  "sepa-instant-eu": "SEPA Instant",
  "uk-faster-payments": "UK Faster Payments",
  "uk-chaps": "UK CHAPS",
  "india-upi": "India UPI",
  "brazil-pix": "Brazil Pix",
  "stablecoin-usdc": "USDC stablecoin",
  "philippines-instapay": "Philippines InstaPay/PESONet",
  "australia-npp-becs": "Australia NPP/BECS",
  "south-africa-rtc-payshap": "South Africa RTC/PayShap",
  "fx-conversion-hedging": "FX conversion and hedging",
  "fedwire-chips": "Fedwire and CHIPS",
  "swift-timing": "SWIFT timing (gpi)",
  "usdc-cross-border": "USDC cross-border corridor",
  "card-dcc-cross-border": "card DCC and cross-border fees",
  "securities-etf-settlement": "securities settlement (CDS/DTCC)",
  "remittance-corridors": "remittance corridors",
};

/** Short human label for a doc, falling back to its full title if none is set. */
function docShortLabel(doc: KbDoc): string {
  return DOC_SHORT_LABEL[doc.id] ?? doc.title;
}

/** Alphanumeric-lowercased key so spacing/punctuation/casing never matter. */
const railKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A doc's first source (the primary citation), if it has one. */
function primarySource(doc: KbDoc): KbSource | undefined {
  return doc.sources[0];
}

function docById(id: string): KbDoc | undefined {
  return KB_DOCS.find((d) => d.id === id);
}

/**
 * Rails that LOOK Canada-domestic but are NOT covered, checked before any other
 * rule so they can never borrow another doc's grounding. Lynx/LVTS (high-value
 * wire) and RTR (Real-Time Rail) are seeds-only, never KB docs. These MUST
 * read inferred. (Fedwire and CHIPS are covered by fedwire-chips since 2026-09-30.)
 */
const UNCOVERED_RAIL_KEYS: RegExp[] = [
  /^lynx/, // Canada high-value wire (Payments Canada Lynx) — no doc
  /^lvts/, // Lynx's former name — no doc
  /^rtr/, // Real-Time Rail (Canada) — seed only, no doc
  /^realtimerail/,
  // Debit card-network legs are NOT covered by visa-four-party (that doc is the
  // CREDIT four-party model + Durbin/Reg II). Checked here, before the Visa/
  // Mastercard family fallback, so a debit-card leg reads "inferred" until a
  // debit-specific doc exists — never borrowing the credit doc's grounding.
  /^visadebit/,
  /^mastercarddebit/,
  /^maestro/, // Mastercard's debit brand
  // SEPA Direct Debit is a PULL scheme. The only SEPA doc (sepa-instant-eu) is
  // instant CREDIT (SCT Inst), so excluding SDD here, before the SEPA family
  // fallback, keeps a direct-debit leg "inferred" instead of borrowing the
  // credit doc's grounding (it would otherwise fold into the SEPA family).
  /^sepadirectdebit/,
  /^sepadd/,
  /^sdd/,
];

/**
 * High-confidence RAW-rail → docId rules, matched on the alphanumeric key by
 * prefix. Ordered; first match wins. Each entry maps a rail to a doc whose
 * `tags` GENUINELY cover that rail. Deliberately narrow: a rail not listed here
 * (and not resolvable via the family fallback) returns null.
 */
const RAW_RAIL_DOC_RULES: Array<[RegExp, string]> = [
  // Card-present Interac (Debit / Flash) is its OWN doc and MUST resolve here,
  // before the "Interac" family fallback would otherwise fold it into the A2A
  // e-Transfer doc. (Bare "Interac" still maps to interac-etransfer via the
  // family bucket; "Interac e-Transfer" matches neither prefix here and also
  // takes the family path → interac-etransfer.)
  [/^(interacdebit|interacflash)/, "interac-debit"],
  // Canada batch bank-to-bank: EFT / AFT / ACSS / PAD all live in canada-eft-aft.
  // (Lynx/LVTS are excluded above, so "Payments Canada" never reaches here as Lynx.)
  [/^(eft|aft|acss|pad|preauthorizeddebit|directdeposit)/, "canada-eft-aft"],
  // UK Faster Payments (the uk-faster-payments doc). Seed rail "Faster Payments".
  [/^(fasterpayments|fps|payuk)/, "uk-faster-payments"],
  // Brazil Pix: the brazil-pix doc names SPI (settlement) + DICT (alias directory).
  // Seeds label legs "SPI" / "DICT"; "Pix" itself also resolves via the family bucket.
  [/^(pix|spi|dict)/, "brazil-pix"],
  // SEPA Instant (SCT Inst) on RT1 / TIPS → sepa-instant-eu. Kept as a RAW rule
  // (NOT a widened SEPA family bucket) so SEPA Direct Debit is never pulled into
  // this instant-credit doc. Seeds use "TIPS" / "EBA CLEARING RT1 / TIPS" / "TIPS DCA".
  [/^(sctinst|sepainstant|tips|ebaclearing|rt1)/, "sepa-instant-eu"],
  // 2026-10-02: a generic card network (no brand named) is the same
  // four-party credit model as Visa / Mastercard.
  [/^(cardnetwork|cardscheme|networksettlement)/, "visa-four-party"],
  // USDC / stablecoin on-chain settlement.
  [/^(usdc|usdstablecoin|stablecoin)/, "stablecoin-usdc"],
  // 2026-10-01 real-user asks. XRP rides the stablecoin/crypto doc (bridge-asset
  // paragraph); the three country docs cover their named domestic rails only.
  [/^(xrp|xrpl)/, "stablecoin-usdc"],
  [/^(instapay|pesonet|qrph|philpass)/, "philippines-instapay"],
  [/^(npp|newpaymentsplatform|osko|payto|payid|becs|bulkelectronicclearing|directentry)/, "australia-npp-becs"],
  [/^(payshap|rtc|realtimeclearing|samos)/, "south-africa-rtc-payshap"],
  // 2026-09-30: Fedwire and CHIPS have their own doc (US high-value settlement).
  [/^(fedwire|chips)/, "fedwire-chips"],
  // 2026-10-01: securities clearing and depository legs (CDSX, CNS, DTC).
  [/^(cdsx|cds|nscc|dtc|continuousnetsettlement)/, "securities-etf-settlement"],
];

/**
 * Family-bucket → docId, used ONLY for families that map cleanly and
 * unambiguously to a single doc. Keyed on the normalizeRail() output. Excludes
 * "Payments Canada" (ambiguous: covers EFT/AFT but NOT Lynx) by simply not
 * listing it; Fedwire resolves through the raw-rail rules above.
 */
const FAMILY_DOC_MAP: Record<string, string> = {
  Interac: "interac-etransfer",
  ACH: "ach-credit",
  FedNow: "fednow",
  RTP: "rtp-vs-fednow",
  Visa: "visa-four-party",
  Mastercard: "visa-four-party",
  SWIFT: "cross-border-wire-fx",
  SEPA: "sepa-instant-eu",
  UPI: "india-upi",
  Pix: "brazil-pix",
};

/**
 * Resolve a rail string to the KB doc that documents it, conservatively, or
 * null. Exported and pure so it is unit-testable and reusable.
 */
export function kbCoverageForRail(rail: string | undefined): KbEdgeCoverage | null {
  if (typeof rail !== "string") return null;
  const trimmed = rail.trim();
  if (!trimmed) return null;
  const k = railKey(trimmed);
  if (!k) return null;

  // (0) Hard exclusions first — these can never borrow another doc's grounding.
  if (UNCOVERED_RAIL_KEYS.some((re) => re.test(k))) return null;

  // (1) High-confidence raw-rail prefixes (Interac Debit, EFT/AFT/ACSS/PAD,
  //     Faster Payments, Pix/SPI/DICT, SEPA Instant, USDC, …).
  for (const [re, docId] of RAW_RAIL_DOC_RULES) {
    if (re.test(k)) {
      const doc = docById(docId);
      if (doc)
        return {
          docId: doc.id,
          docTitle: doc.title,
          shortLabel: docShortLabel(doc),
          source: primarySource(doc),
        };
    }
  }

  // (2) Clean family buckets (Interac, ACH, FedNow, RTP, Visa, Mastercard,
  //     SWIFT, SEPA, UPI, Pix). normalizeRail folds e.g. "Interac e-Transfer"
  //     → "Interac"; "MT103" → "SWIFT"; "SCT Inst" → "SEPA".
  const family = normalizeRail(trimmed);
  const docId = FAMILY_DOC_MAP[family];
  if (docId) {
    const doc = docById(docId);
    if (doc)
      return {
        docId: doc.id,
        docTitle: doc.title,
        shortLabel: docShortLabel(doc),
        source: primarySource(doc),
      };
  }

  // (3) Not confidently covered → inferred.
  return null;
}

/**
 * Debit / card-present / direct-debit signals in a leg's own free text. The
 * prompt's RAIL_GUIDANCE steers the model toward FAMILY-level rails ("Visa",
 * "Interac") with the sub-type in the LABEL, so the label is where a debit leg
 * reveals itself when the rail alone can't. Word-bounded so the verb in prose
 * ("issuer debits the FBO pool") does not match, while "debit card", "direct
 * debit", "tap", "contactless", "POS" do.
 */
const DEBIT_CONTEXT_RE =
  /\b(debit|card[- ]present|contactless|tap(?:s|ped)?|point[- ]of[- ]sale|pos|maestro|flash)\b/i;

/**
 * Docs whose grounding does NOT extend to debit / card-present / direct-debit
 * legs of their family: visa-four-party is the CREDIT model (+ Durbin/Reg II),
 * sepa-instant-eu is instant CREDIT (SCT Inst, not SDD), interac-etransfer is
 * A2A push (not card-present). A debit-context leg must not borrow them.
 */
const DEBIT_BLIND_DOC_IDS = new Set(["visa-four-party", "sepa-instant-eu", "interac-etransfer"]);

/**
 * Coverage for a flow EDGE (the rail is the accurate unit of KB coverage).
 * Prefers the PRE-normalization rail: on every AI flow, normalizeFlowRails()
 * folds rails to family buckets ("Interac Debit" → "Interac", "SEPA Direct
 * Debit" → "SEPA") BEFORE provenance ever runs, which would blind the raw-key
 * exclusions/rules above and let a debit leg cite a credit doc. The folder
 * stashes the original in `metadata.railRaw`; it is trusted only while it still
 * folds to the same family as the edge's current rail (a hand-re-railed edge
 * ignores the stale stash). And because RAIL_GUIDANCE sends sub-types to the
 * LABEL, a debit/card-present signal in the leg's own text demotes the
 * credit-/push-only docs to null (inferred) — under-claiming is safe,
 * over-claiming destroys the moat. Returns null for any uncovered edge.
 */
export function kbCoverageForEdge(
  edge:
    | { rail?: string; label?: string; description?: string; metadata?: Record<string, unknown> }
    | undefined,
): KbEdgeCoverage | null {
  if (!edge) return null;
  const stashed = edge.metadata?.["railRaw"];
  const rail =
    typeof stashed === "string" &&
    stashed.trim() &&
    typeof edge.rail === "string" &&
    normalizeRail(stashed) === normalizeRail(edge.rail)
      ? stashed
      : edge.rail;
  const coverage = kbCoverageForRail(rail);
  if (!coverage) return null;
  if (
    DEBIT_BLIND_DOC_IDS.has(coverage.docId) &&
    DEBIT_CONTEXT_RE.test(`${edge.label ?? ""} ${edge.description ?? ""}`)
  ) {
    return null;
  }
  return coverage;
}

// ---------------------------------------------------------------------------
// Scenario-scoped KB selection (retrieval only; the doc TEXT above is untouched).
//
// Every model round used to carry the WHOLE corpus in the system prompt. Most
// requests are about one or two rails, so the rest is dead weight on every
// round's input (and on time-to-first-token). `selectKbDocs` picks the docs a
// request actually needs, by rail/jurisdiction tags + keyword match, plus a
// small always-included CORE.
//
// CONSERVATIVE on purpose — under-selection is the failure mode that matters
// (the model would treat a covered rail as "beyond the KB" and add a spurious
// caveat, or draw it without its grounding). So the selector falls back to the
// FULL KB, byte-identical to the pre-scoping prompt, whenever:
//  - nothing rail-specific matched (vague, greeting, generic "instant payment");
//  - the request names a rail the KB does NOT cover (Zelle, Visa Direct, RTR,
//    Lynx, SPEI, NPP, SEPA Direct Debit, …) — off-KB caveat behaviour
//    and refusal behaviour then run on exactly the prompt they were tuned on;
//  - the match is so broad that scoping would save little (> MAX_SCOPED_DOCS).
// ---------------------------------------------------------------------------

/** Always included when scoping: conventions + the exception-path mechanics
 *  every generate draws (refund/chargeback/return). The accuracy-trap RULES
 *  themselves live in the static system-prompt prefix, which is always sent. */
export const KB_CORE_DOC_IDS = ["glossary", "disputes-refunds"] as const;

/** Above this many non-core docs, scoping saves too little — send the full KB. */
export const MAX_SCOPED_DOCS = 7;

type Jurisdiction = "CA" | "US" | "EU" | "UK" | "IN" | "BR" | "PH" | "AU" | "ZA";

/**
 * Rails with NO KB doc. Naming any of them IN THE USER'S WORDS (prompt or
 * the user's own history turns, never our replies) forces the full KB, so the "AI-inferred" caveat path sees the same
 * prompt it always did. Word-bounded. Deliberately NOT applied to the current
 * canvas: reviewed seeds carry template-only plumbing legs (Fedwire, Lynx) that
 * are no reason to drop scoping for an unrelated edit.
 */
export const OFF_KB_RAIL_RE =
  /\b(zelle|visa\s*direct|mastercard\s*send|push[- ]to[- ]card|rtr|real[- ]time\s*rail|lynx|lvts|bacs|spei|codi|mexic\w*|mxn|bpay|paynow|sepa\s*direct\s*debit|sdd|paypal|venmo|cash\s*app|apple\s*pay|google\s*pay|alipay|wechat|m-?pesa|swish|sofort|klarna|bnpl|buy\s*now,?\s*pay\s*later|earned[- ]wage|ewa|open\s*banking|cheques?|paper\s*checks?|checks?\s*(deposits?|clearing|imag\w*)|zengin|cips|interstellar|galactic)\b/i;

/** Jurisdiction signals in free text. Only used to FILTER docs matched by a
 *  generic (non-rail) keyword; a rail-specific match is never filtered out.
 *  The upper-case-only patterns (no `i` flag) separate "US"/"UK" the country
 *  from "us" the pronoun ("draw us a flow"). */
const JURISDICTION_RE: Record<Jurisdiction, RegExp[]> = {
  CA: [/\b(canad\w*|cad|qu[ée]bec\w*|ontario|toronto|montr[ée]al|vancouver|payments\s*canada|osfi|fintrac|fcac|interac|schedule\s*i)\b/i],
  US: [
    /\b(usa|united\s*states|american|usd|federal\s*reserve|nacha|fdic|cfpb|reg(ulation)?\s*e|durbin)\b/i,
    /\bus\s+(consumers?|business\w*|merchants?|suppliers?|banks?|payroll|neobanks?|compan\w+|dollars?|debit|cards?)\b/i,
    /\bU\.?S\.?A?\b/,
  ],
  EU: [/\b(euro\w*|eur|sepa|ecb|eurozone)\b/i, /\bEU\b/],
  UK: [/\b(united\s*kingdom|british|britain|england|gbp|sterling|pay\.?uk)\b/i, /\bU\.?K\.?\b/],
  IN: [/\b(india\w*|inr|rupees?|npci|rbi)\b/i],
  BR: [/\b(brazil\w*|brasil\w*|brl|reais)\b/i],
  PH: [/\b(philippin\w*|filipin\w*|php|manila|bangko\s*sentral|bsp|gcash|maya)\b/i],
  AU: [/\b(australi\w*|aud|aussie|sydney|melbourne|rba)\b/i],
  ZA: [/\b(south\s*africa\w*|zar|rand|sarb|johannesburg|cape\s*town)\b/i],
};

/** True when free text names any jurisdiction the knowledge base covers
 *  (the gated web search uses this to keep covered countries from searching). */
export function namesCoveredJurisdiction(text: string): boolean {
  return (Object.keys(JURISDICTION_RE) as Jurisdiction[]).some((j) => matchesJurisdiction(j, text));
}

const matchesJurisdiction = (j: Jurisdiction, text: string): boolean =>
  JURISDICTION_RE[j].some((re) => re.test(text));

/** Map the server-derived viewer region (e.g. "Canada") to a jurisdiction. */
function viewerJurisdiction(region: string | undefined): Jurisdiction | null {
  if (!region) return null;
  for (const j of Object.keys(JURISDICTION_RE) as Jurisdiction[]) {
    if (matchesJurisdiction(j, region)) return j;
  }
  return null;
}

type DocRule = {
  /** Rail-specific names: a hit always includes the doc. */
  rail?: RegExp;
  /** Generic concepts: a hit includes the doc only if its jurisdiction fits. */
  generic?: RegExp;
  /** Doc jurisdictions (empty = jurisdiction-neutral). */
  j: Jurisdiction[];
};

// "e-?trans(?:fer|er)" also catches the common typo "etranser" (live run 152).
const INTERAC_RE = /\b(interac|e-?trans(?:fer|er)s?|emt|virements?\s+interac|autodeposit)\b/i;
/**
 * Remittance phrasings and destinations (2026-10-02). A hit pulls the corridors
 * table AND the wire/MTO doc (the transfer-service model lives there), so
 * "send money to Nigeria", "pay family in Pakistan", "Wise to India" and
 * "etransfer to Bangladesh" all get the same plain five-box shape.
 * Destination countries without a doc of their own are listed here; India,
 * the Philippines and Mexico route through their own rules and the generic
 * remittance words.
 */
const REMITTANCE_RE =
  /\b(remit\w*|send\w*\s+(?:some\s+)?money\s+(?:to|from|abroad|overseas|home|back)|transfer\w*\s+money\s+(?:to|abroad|overseas)|pay\w*\s+(?:my\s+|our\s+|the\s+)?(?:family|parents|mother|father|relatives)|money\s+transfer|wise|remitly|western\s*union|moneygram|xoom|taptap|bang\w*desh\w*|bkash|nagad|beftn|pakistan\w*|raast|jazzcash|easypaisa|nigeria\w*|nibss|naira|viet\s?nam\w*|napas|egypt\w*|guatemala\w*|chin(?:a|ese)|cash\s+pickup|mobile\s+wallet)\b/i;

/**
 * The remittance-corridors doc's destination countries that have no doc of
 * their own (the doc names each one's payout channels, central bank and one
 * rule). The gated web search treats them as covered (webSearch.ts
 * EXTRA_COVERED_COUNTRY_RES), so "send money to Nigeria" or "Nigeria NIP"
 * reads the KB instead of searching. India and the Philippines are covered
 * jurisdictions already; Mexico stays an off-KB rail (OFF_KB_RAIL_RE), so a
 * Mexican flow still searches.
 */
export const CORRIDOR_COUNTRY_RE = /\b(bang\w*desh\w*|pakistan\w*|nigeria\w*|viet\s?nam\w*|egypt\w*|guatemala\w*|chin(?:a|ese))\b/i;

const DOC_RULES: Record<string, DocRule> = {
  "interac-debit": {
    // Any Interac mention pulls BOTH Interac docs: the "Interac clears, never
    // holds or moves the money" trap is spelled out in the debit doc.
    rail: INTERAC_RE,
    generic: /\b(debit\s*card|tap|contactless|point[- ]of[- ]sale|pos|in[- ]store|terminal|carte\s+de\s+d[ée]bit)\b/i,
    j: ["CA"],
  },
  "interac-etransfer": {
    rail: INTERAC_RE,
    generic: /\b(p2p|person[- ]to[- ]person|a2a|account[- ]to[- ]account|email\s*money|send\s+money|split\s+the\s+bill)\b/i,
    j: ["CA"],
  },
  "visa-four-party": {
    rail: /\b(visa|mastercard|amex|american\s*express|discover|four[- ]party|interchange|visanet|card\s*networks?|card\s*schemes?|dcc|dynamic\s*currency\s*conversion)\b/i,
    generic: /\b(credit\s*cards?|prepaid\s*cards?|card\s*programs?|bin|card\s*(payment|purchase|flow|acceptance|acquiring)|acquir\w*|issuer|payfac|payment\s*facilitator|sub-?merchants?|merchant\s*(account|acquiring|funding)|chargebacks?|mdr|merchant\s*discount)\b/i,
    // Card acceptance in the covered card markets. "Issuer"/"acquirer" also
    // appear in UPI/Pix flows, which must not drag the card doc in.
    j: ["US", "CA", "EU", "UK"],
  },
  "sponsor-bank-fbo-ca": {
    generic: /\b(sponsor\s*banks?|bin\s*sponsor\w*|fbo|for\s+(the\s+)?benefit\s+of|program\s*managers?|prepaid|baas|banking[- ]as[- ]a[- ]service|neobanks?|fintech\w*|issuer\s*of\s*record|schedule\s*i|trust\s*account|float|(issuer|card)\s*processors?|marqeta|galileo|i2c|peoples\s*trust)\b/i,
    j: ["CA"],
  },
  "sponsor-bank-fbo-us": {
    rail: /\b(fdic|pass-?through\s*(insurance|coverage)?)\b/i,
    generic: /\b(sponsor\s*banks?|bin\s*sponsor\w*|fbo|for\s+(the\s+)?benefit\s+of|program\s*managers?|prepaid|baas|banking[- ]as[- ]a[- ]service|neobanks?|fintech\w*|issuer\s*of\s*record|debit\s*program|ledger\s*of\s*record|float|(issuer|card)\s*processors?|marqeta|galileo|i2c)\b/i,
    j: ["US"],
  },
  "canada-eft-aft": {
    rail: /\b(eft|aft|acss|pad|pre-?authori[sz]ed\s*debits?|payments\s*canada|rule\s*h1|d[ée]p[ôo]t\s*direct|pr[ée]l[èe]vements?|dpa|tef)\b/i,
    generic: /\b(payroll|paycheques?|paychecks?|direct\s*deposits?|direct\s*debits?|batch|bill\s*payments?|dishono(u)?red|nsf|recurring|subscriptions?|memberships?|paie)\b/i,
    j: ["CA"],
  },
  "ach-credit": {
    rail: /\b(ach|fedach|nacha|odfi|rdfi|epn)\b/i,
    generic: /\b(payroll|paychecks?|direct\s*deposits?|batch|credit\s*push)\b/i,
    j: ["US"],
  },
  "ach-returns-sec-codes": {
    rail: /\b(nacha|sec\s*codes?|r0[1-9]|r10|r29|web\s*(entry|debit)|ppd|ccd|tel\s*entry)\b|\bach\b[^.]*\b(debit|pull|returns?|unauthori[sz]ed|recurring|subscription)/i,
    generic: /\b(direct\s*debits?|debit\s*pull|returns?\s*(path|window|codes?)|unauthori[sz]ed\s*(debit|return))\b/i,
    j: ["US"],
  },
  fednow: {
    rail: /\b(fednow|fed\s*now|rtp|the\s*clearing\s*house|tch)\b/i,
    generic: /\b(instant|real[- ]time|immediate)\s*(payments?|transfers?|settlement|credit)\b/i,
    j: ["US"],
  },
  "rtp-vs-fednow": {
    rail: /\b(fednow|fed\s*now|rtp|the\s*clearing\s*house|tch)\b/i,
    // Prefunding is generic: UK FPS (net sender cap) prefunds too.
    generic: /\b((instant|real[- ]time|immediate)\s*(payments?|transfers?|settlement|credit)|prefund\w*|joint\s*account)\b/i,
    j: ["US"],
  },
  "cross-border-wire-fx": {
    // The doc also carries the money-transfer-operator model (Wise, Remitly).
    rail: /\b(wires?|wired|swift|correspondents?|mt103|pacs\.00[89]|nostro|vostro|t[ée]l[ée]virements?|virements?\s+bancaires?|wise|remitly|western\s*union|moneygram|mtos?|money\s*transfer\s*(operators?|apps?|services?))\b/i,
    generic: /\b(fx|foreign\s*exchange|cross[- ]border|conversion|remit\w*|international\s*(payments?|transfers?)|send\w*\s+money\s+(abroad|overseas|home)|(cad|usd)\s*(→|->|to)\s*(cad|usd))\b/i,
    j: [],
  },
  "reg-e-error-resolution": {
    rail: /\b(reg(ulation)?\s*e|error\s*resolution)\b/i,
    // "provisional credit" is generic: Pix and others use the phrase too.
    generic: /\b(disputes?|unauthori[sz]ed|fraud\s*claims?|provisional\s*credits?)\b/i,
    j: ["US"],
  },
  "sepa-instant-eu": {
    rail: /\b(sepa|sct\s*inst|sepa\s*instant|tips|rt1|eba\s*clearing|epc)\b/i,
    generic: /\b(instant|real[- ]time|immediate|a2a|account[- ]to[- ]account|credit\s*transfer)\b/i,
    j: ["EU"],
  },
  "uk-faster-payments": {
    rail: /\b(faster\s*payments?|fps|pay\.?uk|confirmation\s*of\s*payee)\b/i,
    generic: /\b(instant|real[- ]time|immediate|a2a|account[- ]to[- ]account|bank\s*transfer)\b/i,
    j: ["UK"],
  },
  "uk-chaps": {
    rail: /\b(chaps|rt2)\b/i,
    generic: /\b(high[- ]value|house\s*(purchase|completion)|completion\s*payment|same[- ]day\s*(transfer|payment)|rtgs)\b/i,
    j: ["UK"],
  },
  "uk-emi-safeguarding": {
    rail: /\b(e-?money|electronic\s*money|small\s*e-?money)\b/i, // not bare "EMI": in India it is a loan instalment
    generic: /\b(safeguard\w*|prepaid|card\s*programm?es?|programme\s*managers?|bin\s*sponsor\w*|principal\s*members?|customer\s*funds)\b/i,
    j: ["UK"],
  },
  "india-upi": {
    rail: /\b(upi|npci|bhim|vpa|tpap|imps)\b/i,
    generic: /\b(instant|real[- ]time|qr|merchant\s*payments?|a2a|account[- ]to[- ]account)\b/i,
    j: ["IN"],
  },
  "brazil-pix": {
    rail: /\b(pix|spi|dict|banco\s*central\s*do\s*brasil|bcb)\b/i,
    generic: /\b(instant|real[- ]time|qr|a2a|account[- ]to[- ]account)\b/i,
    j: ["BR"],
  },
  "stablecoin-usdc": {
    rail: /\b(stablecoins?|usdc|usdt|tether|circle|crypto\w*|on-?chain|blockchain|tokeni[sz]ed|digital\s*assets?|web3|ethereum|solana|bitcoin|btc|lightning\s*network|xrp\w*|ripple|on[- ]demand\s*liquidity)\b/i,
    j: [],
  },
  // 2026-10-01: one doc per newly covered country; naming the country pulls it
  // (it is that country's only doc), as do its rails, operators and wallets.
  "philippines-instapay": {
    rail: /\b(philippin\w*|filipin\w*|instapay|pesonet|qr\s*ph|philpass\w*|bancnet|pchc|ppmi|bangko\s*sentral|gcash|maya)\b/i,
    j: ["PH"],
  },
  "australia-npp-becs": {
    rail: /\b(australi\w*|npp|new\s*payments\s*platform|osko|payto|payid|becs|direct\s*entry|ap\+|australian\s*payments\s*plus|rits|fast\s*settlement\s*service)\b/i,
    j: ["AU"],
  },
  "south-africa-rtc-payshap": {
    rail: /\b(south\s*africa\w*|payshap|shapid|rtc|real[- ]time\s*clearing|bankservafrica|payinc|samos|sarb|pasa)\b/i,
    j: ["ZA"],
  },
  // 2026-09-30 launch KB round. Jurisdiction-neutral: FX, SWIFT timing and the
  // USDC corridor ride with any cross-border ask; Fedwire/CHIPS is US.
  "fx-conversion-hedging": {
    rail: /\b(fx\s*(forward|hedg\w*|swap|spot)|forwards?\s*(contract|rate|hedge)|hedg\w*|ndfs?|non-?deliverable|cls|payment[- ]versus[- ]payment|pvp|spot\s*(rate|conversion|fx)|treasury\s*desk)\b/i,
    generic: /\b(fx|foreign\s*exchange|conversion|cross[- ]border|(cad|usd|eur|gbp|mxn|brl|inr)\s*(→|->|\/|to)\s*(cad|usd|eur|gbp|mxn|brl|inr))\b/i,
    j: [],
  },
  "fedwire-chips": {
    rail: /\b(fedwire|chips|clearing\s*house\s*interbank)\b/i,
    generic: /\b(wires?|wired|high[- ]value|rtgs|correspondents?)\b/i,
    j: ["US"],
  },
  "swift-timing": {
    rail: /\b(swift|gpi|uetr|cbpr\+?|mt103|pacs\.00[89]|correspondents?|cut-?offs?|compliance\s*hold|sanctions\s*screening)\b/i,
    generic: /\b(wires?|wired|cross[- ]border|international\s*(payments?|transfers?)|how\s*long|timing|days?\s*to\s*(arrive|settle|clear))\b/i,
    j: [],
  },
  "usdc-cross-border": {
    rail: /\b(stablecoins?|usdc|usdt|on-?ramp|off-?ramp|spei|mxn|mexic\w*|pix\s*payout|crypto\s*(payout|corridor|remittance))\b/i,
    generic: /\b(cross[- ]border|payout|remittances?|supplier\s*(abroad|overseas)|international\s*(payments?|transfers?))\b/i,
    j: [],
  },
  "remittance-corridors": { rail: REMITTANCE_RE, j: [] },
  "card-dcc-cross-border": {
    rail: /\b(dcc|dynamic\s*currency\s*conversion|foreign[- ]transaction\s*fee|fx\s*fee|international\s*service\s*assessment|isa\s*fee|scheme\s*fees?|assessments?|cross[- ]border\s*(card|fee|purchase|transaction))\b/i,
    generic: /\b(abroad|overseas|travel\w*|hotel|holiday|vacation|foreign\s*(card|currency|merchant)|(london|paris|new\s*york|tokyo)\b.*\b(card|visa|mastercard))\b/i,
    j: ["US", "CA", "EU", "UK"],
  },
  // 2026-10-01: buying an ETF or share (dealer, exchange, CDS / DTCC, T+1 DVP).
  "securities-etf-settlement": {
    rail: /\b(etfs?|exchange[- ]traded\s*funds?|cdsx|cds\s*(clearing|depository|&\s*co)|tmx|dtcc|dtc|nscc|cede\s*&\s*co|cipf|sipc|ciro|brokerages?|broker[- ]dealers?|investment\s*dealers?|stocks?|equities|securities\s*(settlement|clearing|trades?|purchases?)|authori[sz]ed\s*participants?|designated\s*brokers?)\b/i,
    j: ["CA", "US"],
  },
};

const CROSS_BORDER_COUNTRY_DOCS = ["philippines-instapay", "australia-npp-becs", "south-africa-rtc-payshap"];


export type KbSelectionInput = {
  prompt: string;
  /** Existing canvas (edit/explain/critique) — its rails + labels are signal too. */
  currentFlow?: {
    metadata?: { title?: string; jurisdiction?: string[]; primaryRails?: string[]; currencies?: string[] };
    nodes?: { label?: string }[];
    edges?: { rail?: string; label?: string }[];
  } | null;
  /** Recent turns. `role` "assistant" marks our own replies (see OFF_KB_RAIL_RE). */
  history?: { text: string; role?: string }[];
  viewerRegion?: string;
};

export type KbSelection = {
  docs: KbDoc[];
  /** true = scoped subset; false = full KB (see `reason`). */
  scoped: boolean;
  reason: "scoped" | "no-specific-match" | "off-kb-rail" | "too-broad" | "disabled";
  /** Why: which docs matched by rail name / generic concept, and the
   *  jurisdictions in play. For tests and debugging; never logged. */
  matched?: { rail: string[]; generic: string[]; jurisdictions: string[] };
};

/** Free text the selector reads: prompt + current canvas + recent history. */
export function kbSelectionText(input: KbSelectionInput): string {
  const parts = [input.prompt];
  const f = input.currentFlow;
  if (f) {
    if (f.metadata?.title) parts.push(f.metadata.title);
    for (const j of f.metadata?.jurisdiction ?? []) parts.push(JURISDICTION_CODE_NAME[j] ?? countryName(j));
    for (const r of f.metadata?.primaryRails ?? []) parts.push(r);
    for (const c of f.metadata?.currencies ?? []) parts.push(c);
    for (const n of f.nodes ?? []) if (n.label) parts.push(n.label);
    for (const e of f.edges ?? []) {
      if (e.rail) parts.push(e.rail);
      if (e.label) parts.push(e.label);
    }
  }
  for (const h of (input.history ?? []).slice(-4)) parts.push(h.text.slice(0, 2000));
  return parts.join("\n");
}

/** Flow-schema jurisdiction codes → words the jurisdiction regexes read; any
 *  other code reads as its country name (schema/countries.ts). */
const JURISDICTION_CODE_NAME: Record<string, string> = {
  CA: "Canada",
  US: "United States",
  EU: "euro area",
  GB: "United Kingdom",
  IN: "India",
  BR: "Brazil",
  MX: "Mexico",
};

const FULL = (reason: KbSelection["reason"]): KbSelection => ({
  docs: KB_DOCS,
  scoped: false,
  reason,
});

/**
 * Pick the KB docs relevant to a request. Pure and deterministic (same input →
 * same docs, in corpus order) so the composed prompt is cache-stable per
 * scenario. See the section header for the full-KB fallback rules.
 */
export function selectKbDocs(input: KbSelectionInput): KbSelection {
  const text = kbSelectionText(input);
  // The user's words only: our own earlier reply naming an off-KB rail (the
  // walkthrough of a drawn "Lynx" leg, 2026-10-07) is no reason to drop
  // scoping, just as the canvas is not.
  const userWords = kbSelectionText({ prompt: input.prompt, history: input.history?.filter((t) => t.role !== "assistant") });
  if (OFF_KB_RAIL_RE.test(userWords)) return FULL("off-kb-rail");

  const detected = new Set<Jurisdiction>();
  for (const j of Object.keys(JURISDICTION_RE) as Jurisdiction[]) {
    if (matchesJurisdiction(j, text)) detected.add(j);
  }

  // Pass 1: rail-specific names. A named single-jurisdiction rail also pins the
  // jurisdiction ("ACH debit pull" is US even without the word "US").
  const railHits = new Set<string>();
  for (const [id, rule] of Object.entries(DOC_RULES)) {
    if (rule.rail?.test(text)) {
      railHits.add(id);
      if (rule.j.length === 1) detected.add(rule.j[0]);
    }
  }

  // The viewer's region is where a region-silent request lands (see the
  // VIEWER REGION instruction in buildUserTurn), so it is always allowed.
  const viewer = viewerJurisdiction(input.viewerRegion);
  const allowed = new Set(detected);
  if (viewer) allowed.add(viewer);

  // Pass 2: generic concepts, filtered by jurisdiction: keep a doc when no
  // jurisdiction was named at all, when it is jurisdiction-neutral, or when one
  // of its jurisdictions is in play.
  const genericHits = new Set<string>();
  for (const [id, rule] of Object.entries(DOC_RULES)) {
    if (railHits.has(id) || !rule.generic?.test(text)) continue;
    if (detected.size === 0 || rule.j.length === 0 || rule.j.some((j) => allowed.has(j))) {
      genericHits.add(id);
    }
  }

  // A generic concept alone ("payroll", "instant payment", "a sponsor bank")
  // with no named rail is only scoped when a jurisdiction pins it down;
  // otherwise it is the ambiguous case → full KB.
  const matched = { rail: [...railHits], generic: [...genericHits], jurisdictions: [...detected] };
  if (railHits.size === 0 && (genericHits.size === 0 || detected.size === 0)) {
    return { ...FULL("no-specific-match"), matched };
  }

  const picked = new Set<string>([...railHits, ...genericHits]);
  // A newly covered country (PH/AU/ZA) named alongside another jurisdiction
  // ("Australia to South Africa", "Canada to the Philippines") is a cross-border
  // ask: pull the wire/MTO doc for the middle leg. Limited to these countries so
  // existing CA/US/EU/UK pairings keep their selections.
  if (detected.size >= 2 && CROSS_BORDER_COUNTRY_DOCS.some((id) => picked.has(id))) picked.add("cross-border-wire-fx");
  // A remittance ask carries the transfer-service model with its payout table.
  if (picked.has("remittance-corridors")) picked.add("cross-border-wire-fx");
  // A hedge funds a payment (Stage 1: the wire rules moved from the base prompt
  // into the wire doc, so a hedged payment must still load them).
  if (picked.has("fx-conversion-hedging")) picked.add("cross-border-wire-fx");
  if (picked.size > MAX_SCOPED_DOCS) return { ...FULL("too-broad"), matched };
  for (const id of KB_CORE_DOC_IDS) picked.add(id);
  // Corpus order, never selection order, so the composed block is stable.
  return { docs: KB_DOCS.filter((d) => picked.has(d.id)), scoped: true, reason: "scoped", matched };
}

/** Render docs exactly as the system prompt always has (one `###` section each). */
export function formatKbBlock(docs: readonly KbDoc[]): string {
  return docs
    .map((d) => {
      const sources = d.sources.length
        ? `\nSources: ${d.sources.map((s) => `${s.label} <${s.url}>`).join(" · ")}`
        : "";
      const draw = d.draw ? `\nDraw: ${d.draw}` : "";
      const dont = d.dontDraw ? `\nDon't draw: ${d.dontDraw}` : "";
      return `### ${d.title}\n${d.text}${draw}${dont}${sources}`;
    })
    .join("\n\n");
}
