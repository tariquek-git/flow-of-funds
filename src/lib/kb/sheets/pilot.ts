/**
 * The five pilot sheets (2026-10-07): four rails and one corridor, converted
 * mechanically from their KB docs. No fact was added, fetched or changed;
 * wording moved from the doc prose into fields. `basis` is "official" where
 * the doc's own sources or verifiedSources back the fact (dated with the
 * doc's verifiedOn), otherwise "inference" with the reason. A field the doc
 * says nothing about is left out and appears in the gap list
 * (scripts/check-kb-sheets.ts prints it).
 */
import { SOURCE_REGISTRY as S } from "../sources";
import type { CorridorSheet, RailSheet } from "./types";

// ── Interac e-Transfer ─────────────────────────────────────────────────────
const ET = "2026-09-25";
/** Interac's consumer FAQ (added 2026-10-02): Interac does not hold the funds. */
const ET_FAQ = "2026-10-02";
const ET_PPS = S.interacETransferPps.url;
const ET_PSP_NEWS = "https://www.interac.ca/en/content/news/interac-broadens-access-to-interac-e-transfer-for-payment-service-providers-under-new-federal-framework/";
const ET_ACCESS_NEWS = "https://www.interac.ca/en/content/news/interac-broadens-access-to-the-interac-e-transfer-service/";
const ET_WEALTHSIMPLE = "https://help.wealthsimple.com/hc/en-ca/articles/360056590614-How-we-keep-your-money-safe";
const RTR_MILESTONE = "https://www.payments.ca/critical-milestone-achieved-law-and-rules-approved-canadas-real-time-rail";

export const INTERAC_ETRANSFER_SHEET: RailSheet = {
  kind: "rail",
  id: "interac-etransfer",
  name: "Interac e-Transfer",
  direction: "push",
  verifiedSources: [ET_PPS, RTR_MILESTONE, ET_PSP_NEWS, ET_ACCESS_NEWS, ET_WEALTHSIMPLE],
  title: "Interac e-Transfer (account-to-account, Canada)",
  tags: ["CA", "interac", "e-transfer", "a2a", "p2p", "notification"],
  aliases: ["Interac e-Transfer", "e-Transfer"],
  mechanism: {
    value:
      "Interac e-Transfer moves money between Canadian bank accounts using an email/mobile alias. Sender initiates from their online banking; their bank debits the sender and sends a notification (with a security question, or Autodeposit) via the Interac platform. WHERE THE MONEY SITS (state it as fact, never as unknown or as a question): Interac does not hold the funds; the SENDING bank holds them, from the debit until the transfer is deposited, cancelled or expires. With Autodeposit the recipient's bank deposits at once, so that hold is momentary. Only the sending bank's internal ledger or suspense account for the held funds is bank-specific and not public. The recipient's bank credits the recipient on deposit, typically within seconds.",
    basis: "official",
    source: S.interacETransfer.url,
    also: [S.interacETransferFaq.url],
    verifiedOn: ET,
  },
  currency: { value: { code: "CAD" }, basis: "official", source: S.interacETransfer.url, verifiedOn: ET },
  operator: { value: { name: "Interac Corp" }, basis: "official", source: S.interacETransfer.url, verifiedOn: ET },
  overseer: {
    value: { text: "the Bank of Canada (a designated prominent payment system)" },
    basis: "official",
    source: S.bocOversight.url,
    verifiedOn: "2026-10-07",
  },
  messagesOnly: { value: ["Interac"], basis: "official", source: S.interacETransferFaq.url, verifiedOn: ET_FAQ },
  access: {
    value: "a non-bank (e.g. Wealthsimple) joins as a direct or indirect participant or through one, settling via a settlement agent in Lynx; its client cash sits in trust at CDIC member banks",
    basis: "official",
    source: ET_PSP_NEWS,
    also: [ET_ACCESS_NEWS, ET_WEALTHSIMPLE],
    verifiedOn: ET,
  },
  settlement: {
    value: {
      venue: "Lynx (Payments Canada's high-value system)",
      via: "directly or through a settlement agent",
      asset: "central-bank",
      mode: "bilateral",
      cadence: "across accounts at the Bank of Canada, by the next business day (Interac calculates each participant's bilateral net positions per daily cycle and sends settlement files)",
      note: "not ACSS (ACSS clears Interac Debit, AFT and cheques, not e-Transfer); a move to Payments Canada's Real-Time Rail is planned, not live",
    },
    basis: "official",
    source: ET_PPS,
    also: [S.paymentsCanada.url, RTR_MILESTONE],
    verifiedOn: ET,
    watch: [
      { date: "2026-12-31", what: "RTR launch (planned Q4 2026): confirm whether it is live" },
      { date: "2027-06-30", what: "e-Transfer migration to RTR (planned 2027 phase, unverified)" },
    ],
  },
  payeeCreditBeforeFinality: { value: true, basis: "official", source: ET_PPS, verifiedOn: ET },
  // 2026-10-08 knowledge batch (owner-approved rows 2, 3, 5), fetched 2026-10-07.
  irrevocable: {
    value: true,
    text: "no reversal once deposited; the sender can cancel only before deposit",
    basis: "official",
    source: S.interacPersonalFaq.url,
    verifiedOn: "2026-10-07",
  },
  limits: { value: "set by each financial institution", basis: "official", source: S.interacPersonalFaq.url, verifiedOn: "2026-10-07" },
  hours: { value: "24/7/365", basis: "official", source: S.interacETransferBusiness.url, verifiedOn: "2026-10-07" },
  exceptions: { value: "a cancelled or expired transfer goes back to the sender", basis: "official", source: S.interacETransferFaq.url, verifiedOn: ET_FAQ },
  gapNotes: {
    messageStandard: "the doc names no message standard",
    liquidity: "the doc says nothing on prefunding or caps",
  },
  draw: "Interac legs as messages; the funds held at the sender's bank until deposit, cancellation or expiry, as custody on the sender's bank (beneficiary the sender); the sender's own-account debit or hold as type transfer (money), never settlement; the interbank settlement legs on rail \"Lynx\": Interac computes each participant's bilateral positions per daily cycle and the banks settle them bilaterally over Lynx, in Bank of Canada money, by the next business day (deferred bilateral, not ACSS), a non-bank via its settlement agent; that net leg (sender's bank -> recipient's bank, layers settlement and money, \"Next business day, net\") is the key mechanism and needs no separate Lynx node. Deeper layer to offer as a chip, not draw: the Bank of Canada settlement accounts behind Lynx.",
  dontDraw: "ACSS; Interac moving or holding money; the in-flight funds as an unknown location or a question (only the sending bank's internal account is unknown); RTR as live (ACSS, Lynx and RTR are Payments Canada systems, overseen by the Bank of Canada); payee credit as interbank finality; a reversal leg; a non-bank as a bank or CDIC member.",
};

// ── ACH credit ─────────────────────────────────────────────────────────────
const ACH = "2026-09-30";
const ACH_HOW = "https://achdevguide.nacha.org/how-ach-works";
const ACH_SCHEDULE = "https://www.frbservices.org/resources/resource-centers/same-day-ach/fedach-processing-schedule.html";
const ACH_AVAILABILITY = "https://www.nacha.org/resources/same-day-ach-schedules-and-funds-availability";
const ACH_LIMIT = "https://www.nacha.org/news/same-day-ach-payment-limit-increase-10-million";

export const ACH_CREDIT_SHEET: RailSheet = {
  kind: "rail",
  id: "ach-credit",
  name: "ACH",
  direction: "push",
  verifiedSources: [ACH_HOW, ACH_SCHEDULE, ACH_AVAILABILITY, ACH_LIMIT],
  title: "ACH credit push (US, direct deposit payroll)",
  tags: ["US", "ach", "credit-push", "payroll", "direct-deposit", "nacha", "odfi", "rdfi"],
  aliases: ["ACH"],
  mechanism: {
    value:
      "ACH is the US batch interbank network. For payroll direct deposit the employer originates a credit-push entry through its bank (the ODFI). The ODFI batches and submits entries to an ACH Operator, which routes them to each employee's bank (the RDFI). The RDFI posts the credit to the employee on the effective/settlement date (next-day or Same Day ACH). Funds availability (Nacha Operating Rules): a Same Day ACH credit must be available by 1:30 p.m. RDFI local time for the first window, by 5:00 p.m. for the second, and by the end of the RDFI's processing day for the third; a next-day credit on the settlement date, and a PPD credit the RDFI received by 5:00 p.m. on the banking day before settlement by 9:00 a.m. on the settlement date.",
    basis: "official",
    source: S.nacha.url,
    also: [ACH_HOW, ACH_AVAILABILITY],
    verifiedOn: ACH,
  },
  currency: { value: { code: "USD" }, basis: "official", source: S.nacha.url, verifiedOn: ACH },
  limits: {
    value: "Same Day per-payment cap $1M, $10M from 17 Sep 2027",
    basis: "official",
    source: ACH_LIMIT,
    verifiedOn: ACH,
    // 2026-09-30: Nacha news release confirms the rule (approved 27 Apr 2026) takes effect 17 Sep 2027.
    watch: [{ date: "2027-09-17", what: "Same Day ACH per-payment cap rises to $10M (Nacha rule approved 27 Apr 2026)" }],
  },
  operator: {
    value: { name: "FedACH or EPN", display: "FedACH (Federal Reserve) or EPN (The Clearing House)", rulebook: "Nacha", notOperator: ["Nacha"] },
    basis: "official",
    source: ACH_HOW,
    also: [S.fedAch.url],
    verifiedOn: ACH,
  },
  overseer: {
    value: { text: "Nacha governs the network (rules); the Federal Reserve operates FedACH" },
    basis: "inference",
    why: "Nacha's How ACH Payments Work page says \"Nacha governs the ACH Network\"; the FedACH pages cover operation. No regulator is named as overseer of the network itself",
  },
  messageStandard: { value: "Nacha file (PPD entries)", basis: "official", source: ACH_HOW, verifiedOn: ACH },
  messagesOnly: { value: ["Nacha"], basis: "official", source: S.nacha.url, verifiedOn: ACH },
  access: {
    value: "a small bank or credit union without its own master account settles through its correspondent or settlement agent's account (a corporate credit union or a bankers' bank)",
    basis: "inference",
    why: "no cited source covers settlement-agent access for ACH",
  },
  settlement: {
    value: { venue: "Fed accounts", asset: "central-bank", mode: "net", cadence: "per settlement window" },
    basis: "official",
    source: ACH_SCHEDULE,
    also: [S.fedAch.url],
    verifiedOn: ACH,
  },
  exceptions: {
    value: "returns on payroll credits are administrative (R02 account closed, R03 no account, R04 invalid account number); R10 (unauthorized) applies to debits, not credits",
    basis: "official",
    source: S.nacha.url,
    verifiedOn: ACH,
  },
  gapNotes: {
    hours: "settlement windows are named, but the doc gives no operating hours",
    payeeCreditBeforeFinality: "the doc does not say whether availability precedes settlement",
    irrevocable: "the doc does not say; traps.ts does not list ACH as instant push either",
    liquidity: "the doc says nothing on prefunding or caps beyond the Same Day limit",
  },
  draw: "Nacha as rulebook only; FedACH or EPN as operator; net settlement in Fed accounts per window, the key mechanism: one settlement leg per bank side, tagged settlement and money, \"Net, on the settlement date\". Deeper layers to offer as chips, not draw: a payroll provider funding its payroll account before payday; the Same Day ACH windows. Timing from the Nacha funds-availability rules: a Same Day ACH credit is available by 1:30 p.m. RDFI local time for the first window, 5:00 p.m. for the second, and by the end of the RDFI's processing day for the third; a next-day credit by 5:00 p.m. on the settlement date; a PPD payroll credit the RDFI received by 5:00 p.m. the day before is available by 9:00 a.m. on the settlement date.",
  dontDraw: "Nacha moving money; ACH as real-time; each payment settling gross; \"availability varies by RDFI\" in place of the Nacha times; R10 on a payroll credit (a returned payroll credit is administrative: R02 account closed, R03 no account, R04 invalid number).",
};

// ── Card networks (four-party) ─────────────────────────────────────────────
const VISA = "2026-09-29";

export const VISA_FOUR_PARTY_SHEET: RailSheet = {
  kind: "rail",
  id: "visa-four-party",
  name: "Card networks",
  direction: "pull",
  verifiedSources: [
    S.visaRules.url,
    "https://www.americanexpress.com/us/merchant/optblue.html",
    "https://www.discoverglobalnetwork.com/our-network/reach-and-acceptance/",
    "https://www.dm.mastercard.us/content/dam/public/mastercardcom/na/global-site/documents/DCC-Guide-2025-Merchant-Version.pdf",
    "https://www.canada.ca/en/financial-consumer-agency/services/credit-cards/credit-card-work.html",
    "https://smartpay.gsa.gov/guidance-and-audits/smart-bulletins/007/",
  ],
  title: "Card networks: Visa and Mastercard (four-party); Amex and Discover (three-party)",
  tags: ["US", "visa", "mastercard", "credit", "four-party", "interchange"],
  aliases: ["Visa", "Mastercard", "Card network"],
  mechanism: {
    value:
      "The four-party (open-loop) model has cardholder, merchant, acquirer (merchant's bank/processor), and issuer (cardholder's bank), with the card network in the middle (Visa and Mastercard are the main four-party networks; the mechanics below are the same for both, so a flow that names no network shows a generic card network). Flow: (1) Authorization: merchant -> acquirer -> network -> issuer -> back. (2) Clearing: transaction records exchanged through the network. (3) Settlement: issuer and acquirer meet their net obligations through the applicable network settlement service and settlement banks/accounts; interchange reduces the acquirer's settlement position and is earned by the issuer (it is borne by the acquirer's side). The network is the settlement agent: through its settlement service (VisaNet Settlement Service, VSS, for Visa) it calculates each member's net position, provides reporting, and directs the funds between the members' settlement banks and its own settlement account at a settlement bank; the network's authorization/clearing switch is not the cash account and never holds the money. Mastercard works similarly but uses its own services: authorization over its network, clearing through its Global Clearing Management System, and net settlement directed by Mastercard's settlement service between the members' settlement banks; label that node Mastercard settlement, never Visa or VSS. Interchange is netted inside that settlement amount, not paid as a separate transfer. The acquirer charges the merchant a merchant discount rate (interchange + network assessment + acquirer margin) and funds the merchant net of it under its own payout schedule (often T+1 to T+2, illustrative), without waiting for the cardholder; network assessments are billed to the members as fees. (4) Repayment: on a credit card the issuer has already paid settlement; the cardholder repays the issuer later, by the statement due date. American Express and Discover are three-party by default: the same firm issues, acquires and runs the network, so there is no separate interchange flow; they become four-party when a third party acquires (Amex OptBlue, most Discover merchants) or issues (Amex GNS partner banks). DCC: at the terminal the acquirer or its DCC provider offers to bill a foreign card in the cardholder's currency at its own rate and markup; the cardholder chooses. The sale clears in that currency, so the issuer converts nothing; the acquirer is settled and the merchant paid in local currency. Without DCC the network converts and the issuer may add a fee (often 2.5% in Canada).",
    basis: "official",
    source: S.visaRules.url,
    also: [
      "https://www.americanexpress.com/us/merchant/optblue.html",
      "https://www.discoverglobalnetwork.com/our-network/reach-and-acceptance/",
      "https://www.dm.mastercard.us/content/dam/public/mastercardcom/na/global-site/documents/DCC-Guide-2025-Merchant-Version.pdf",
      "https://www.canada.ca/en/financial-consumer-agency/services/credit-cards/credit-card-work.html",
      "https://smartpay.gsa.gov/guidance-and-audits/smart-bulletins/007/",
    ],
    verifiedOn: VISA,
  },
  // No ISO code: the network clears and converts across currencies (see DCC).
  currency: { value: { text: "USD in US" }, basis: "official", source: S.visaRules.url, verifiedOn: VISA },
  // 2026-10-08 knowledge batch (owner-approved rows 6, 7), fetched 2026-10-07.
  operator: { value: { name: "Visa (VisaNet)" }, basis: "official", source: S.visaRules.url, verifiedOn: "2026-10-07" },
  payeeCreditBeforeFinality: {
    value: true,
    basis: "inference",
    source: S.visaRules.url,
    why: "Visa Core Rules 1.5.6.2 has the acquirer pay the merchant promptly after deposit; settlement follows clearing (7.7.5.1); the rule does not say 'before settlement'",
  },
  overseer: { value: { text: "card network rules; in the US, CFPB (consumer protection)" }, basis: "official", source: S.cfpb.url, verifiedOn: VISA },
  settlement: {
    value: {
      venue: "the network's settlement service",
      mode: "net",
      cadence:
        "within the timeframe Visa's public rules set for the applicable settlement service and currency, not one universal T+1 rule (an illustrative US next business day is typical and service-dependent)",
    },
    basis: "official",
    source: S.visaRules.url,
    verifiedOn: VISA,
  },
  gapNotes: {
    hours: "the doc gives no operating hours",
    limits: "the doc gives no limits",
    messageStandard: "the doc names no message standard",
    access: "the doc does not say who may be a direct member",
    irrevocable: "chargebacks live in disputes-refunds; this doc does not say",
    liquidity: "the doc says nothing on collateral or prefunding",
  },
  notApplicable: {
    messagesOnly: "the switch never holds money (kept in the mechanism), but the network's settlement service is on the money path, so no body is messages-only; traps.ts keeps card networks out of MESSAGING_ONLY",
    exceptions: "disputes and chargebacks live in disputes-refunds",
  },
  draw: "the network as a generic \"Card network\" with a \"Network settlement service\" (legs on rail \"Card network\") unless the user names a network or the scheme has only one; network legs as messages; a processor/PSP (e.g. Stripe) on the path merchant -> processor -> network, not only on merchant funding; settlement via the scheme's settlement service and member settlement banks/accounts, card money reaching the merchant as scheme settlement -> acquirer's settlement bank -> (the processor, if it holds merchant funds) -> merchant. The key mechanism on every card diagram: the issuer side paying its daily net position to the acquirer side as one settlement leg (layers settlement and money, \"Daily, net\"), directed by the network's settlement service on message legs. Deeper layers to offer as chips, not draw: the members' settlement banks; who holds the merchant's money until payout. Cards pay the merchant: every open-loop card purchase draws the acquirer funding the merchant net of the merchant discount, even on a dispute flow (the original sale); the merchant discount may differ from interchange. Interchange is a fee NETTED inside the daily settlement total, never wired separately: at most ONE secondary edge of type interchange, acquirer -> issuer, labelled e.g. \"Interchange (netted in settlement)\", emphasis secondary, or a fee_breakdown annotation on the settlement leg; if folded into settlement, the issuer's settlement leg says \"net of interchange\"; any rate labelled illustrative. For a CREDIT card also draw the cardholder's later repayment to the issuer (statement payment, type funding, money, timing \"By the statement due date\"): the issuer funds settlement long before the cardholder pays it back. A large bank issuer settles from its own account: draw a separate \"issuer settlement bank\" only for a non-bank issuer or one that names its settlement agent. American Express defaults to the three-party model: Amex issues the card, acquires the merchant and pays the merchant net of the merchant discount fee (name that fee); a separate acquirer only when the user names one. Visa's and Mastercard's rules are network rules, not regulators: \"Visa Core Rules\" in text, never in a node's regulators. A specific network is at most one optional follow-up option, never the closing question; settlement timing typical, not universal; DCC FX at the DCC provider.",
  dontDraw: "money through the network switch; a network brand the user did not name, in the title, labels, notes or reply; DCC FX at the network or issuer; interchange as a separate payment; an amount copied from an example into a different purchase; Visa labels on a Mastercard flow; litigation or fee caps (Reg II, MDL 1720, CCCA) as parties or legs.",
};

// ── UK Faster Payments ─────────────────────────────────────────────────────
const FPS = "2026-09-29";
const FPS_PRINCIPLES = {
  label: "Pay.UK · Faster Payments System Principles (Jan 2026, v11): real-time 24/7, DNS ~3x/business day via central-bank funds at the Bank of England, Reserve/Settlement and Pre-Funded Accounts",
  url: "https://www.wearepay.uk/wp-content/uploads/2026/02/Pay.UK-Faster-Payments-System-Principles-v-11-Jan-2026.pdf",
};
const FPS_COP = {
  label: "Pay.UK · Confirmation of Payee (peer-to-peer API, participant directory and separate aggregator access model)",
  url: "https://www.wearepay.uk/what-we-do/overlay-services/confirmation-of-payee/",
};
const BOE_RTGS_INTRO = "https://www.bankofengland.co.uk/payments/a-brief-introduction-to-the-real-time-gross-settlement-system-and-chaps";
const BOE_RENEWED_RTGS = "https://www.bankofengland.co.uk/news/2025/april/renewed-rtgs-service";

export const UK_FASTER_PAYMENTS_SHEET: RailSheet = {
  kind: "rail",
  id: "uk-faster-payments",
  name: "UK Faster Payments",
  direction: "push",
  verifiedSources: [S.payUkFpsIso20022.url, FPS_PRINCIPLES.url, FPS_COP.url, BOE_RTGS_INTRO, BOE_RENEWED_RTGS],
  title: "UK Faster Payments · Instant GBP A2A Transfer (Pay.UK / Bank of England)",
  tags: ["instant-payments", "a2a", "faster-payments", "pay.uk", "bank-of-england", "rtgs"],
  aliases: ["Faster Payments", "FPS"],
  inlineSources: [FPS_PRINCIPLES, FPS_COP],
  mechanism: {
    value:
      "UK Faster Payments (FPS) is an instant sterling A2A rail on the Vocalink/Mastercard platform. The payee is credited within seconds. Confirmation of Payee (CoP) is a separate peer-to-peer API name-check overlay with its own standards (do not assume the FPS payment-message standard applies to CoP): a directory identifies participating organisations, while the responding/payee PSP checks the account name against its own records. The directory is not central infrastructure for the API exchange and does not perform the match. Eligible PSPs may also access CoP through an aggregator; that is a separate service-provider role, not the directory itself.",
    basis: "official",
    source: S.payUk.url,
    also: [FPS_COP.url],
    verifiedOn: FPS,
  },
  currency: { value: { code: "GBP" }, basis: "official", source: S.payUk.url, verifiedOn: FPS },
  hours: { value: "24/7/365", basis: "official", source: FPS_PRINCIPLES.url, verifiedOn: FPS },
  operator: {
    value: { name: "Pay.UK", notOperator: ["Bank of England", "BoE"] },
    basis: "official",
    source: S.payUk.url,
    verifiedOn: FPS,
  },
  overseer: {
    value: {
      text: "the PSR (economic) and FCA (conduct) regulate it, while the Bank of England supervises it (Banking Act 2009) and provides settlement",
      clause: "the Bank of England supervises it and provides settlement",
    },
    basis: "official",
    source: FPS_PRINCIPLES.url,
    also: [BOE_RTGS_INTRO],
    verifiedOn: FPS,
  },
  messageStandard: {
    value: "Pay.UK states that FPS central infrastructure uses ISO 20022 and publishes recommended ISO 8583-to-ISO 20022 conversion mapping guidance for interfaces; that does not establish which format every participant uses on every interface",
    basis: "official",
    source: S.payUkFpsIso20022.url,
    verifiedOn: FPS,
  },
  messagesOnly: { value: ["Confirmation of Payee"], basis: "official", source: FPS_COP.url, verifiedOn: FPS },
  settlement: {
    value: {
      venue: "the Bank of England's RTGS",
      via: "on Pay.UK's multilateral net settlement instruction, across reserve/settlement accounts",
      asset: "central-bank",
      mode: "net",
      cadence: "about three times per business day; weekend/holiday payments settle the next business day",
      note: "FPS is not itself an RTGS system",
    },
    basis: "official",
    source: FPS_PRINCIPLES.url,
    also: [BOE_RENEWED_RTGS],
    verifiedOn: FPS,
  },
  payeeCreditBeforeFinality: { value: true, basis: "official", source: FPS_PRINCIPLES.url, verifiedOn: FPS },
  // 2026-10-08 knowledge batch (owner-approved rows 8, 9), fetched 2026-10-07.
  irrevocable: {
    value: true,
    text: "cannot be revoked or recalled once sent; a return is a new payment",
    basis: "official",
    source: FPS_PRINCIPLES.url,
    verifiedOn: "2026-10-07",
  },
  limits: {
    value: "up to £1m scheme maximum; PSPs may set lower limits",
    basis: "official",
    source: S.payUk.url,
    also: [FPS_PRINCIPLES.url],
    verifiedOn: "2026-10-07",
  },
  liquidity: {
    value: "cash-collateralised Pre-Funded Accounts covering each participant's Net Sender Cap eliminate settlement risk",
    basis: "official",
    source: FPS_PRINCIPLES.url,
    verifiedOn: FPS,
  },
  gapNotes: {
    access: "the doc does not say who may be a direct participant",
    exceptions: "the doc says nothing on returns or recalls",
  },
  draw: "Pay.UK as operator on message legs only; payee credited in seconds; participants' cash-prefunded accounts at the Bank of England; net settlement there about three times a business day.",
  dontDraw: "FPS as RTGS; payee credit as settlement; a money leg into or out of Pay.UK; the Bank of England operating FPS (it operates CHAPS).",
};

// ── Remittance corridors ───────────────────────────────────────────────────
const RC = "2026-10-02";

export const REMITTANCE_CORRIDORS_SHEET: CorridorSheet = {
  kind: "corridor",
  id: "remittance-corridors",
  name: "Remittance corridors",
  verifiedSources: [
    S.knomadBrief41.url,
    S.bangladeshBankPaySystems.url,
    "https://www.bb.org.bd/pub/quaterly/remittance_earnings/remittance%20january-march%20fy25.pdf",
    S.rbiMtss.url,
    S.banxicoRemesas.url,
    "https://www.safe.gov.cn/en/2017/1129/1365.html",
    "https://www.sbp.org.pk/dfs/Raast.html",
    "https://www.cbn.gov.ng/RSS/CircularsRSS.html",
    "https://napas.com.vn/dich-vu-chuyen-tien-nhanh-napas-247",
    "https://www.cbe.org.eg/en/payment-systems-and-services/instant-payment-network",
    "https://banguat.gob.gt/sites/default/files/banguat/Publica/SPagos/faq.pdf",
  ],
  title: "Remittance corridors: top destinations and how the payout typically lands",
  tags: ["remittance", "corridor", "payout", "MTO", "bKash", "GCash", "Raast", "NIP", "NAPAS", "SPEI", "IMPS", "cash pickup", "BD", "IN", "MX", "PH", "CN", "PK", "NG", "VN", "EG", "GT"],
  aliases: [],
  mechanism: {
    value:
      "Largest remittance destinations by 2024 inflows (World Bank/KNOMAD Migration and Development Brief 41, Dec 2024): India USD 129bn, Mexico 68bn, China 48bn, the Philippines 40bn, Pakistan 33bn; Bangladesh, Egypt, Guatemala, Nigeria and Vietnam are also in the top ten. Name the typical channel with 'typically' and ask which one.",
    basis: "official",
    source: S.knomadBrief41.url,
    verifiedOn: RC,
  },
  intermediary: {
    value: "a local partner (a bank, a mobile wallet or a cash agent)",
    basis: "inference",
    why: "the doc's framing; no cited source covers how transfer services pay out",
  },
  fxAt: { value: "the service", basis: "inference", why: "stated only in Draw (\"FX at the service\"); no cited source" },
  destinations: [
    {
      value: {
        country: "INDIA",
        currency: "INR",
        payoutChannels: "bank credit over NEFT/IMPS/UPI via the service's partner bank",
        rails: ["NEFT", "IMPS", "UPI"],
        destinationCaps: "cash only under MTSS (max USD 2,500 per transfer, cash up to INR 50,000, 30 a year per beneficiary)",
        rule: "every inward remittance carries an RBI purpose code",
        centralBank: "RBI",
      },
      basis: "official",
      source: S.rbiMtss.url,
      verifiedOn: RC,
    },
    {
      value: {
        country: "MEXICO",
        currency: "MXN",
        payoutChannels: "bank deposit over SPEI (Banxico, 24/7) or cash pickup at banks and retail chains, still about half of payouts in 2025",
        rails: ["SPEI"],
        centralBank: "Banxico",
      },
      basis: "official",
      source: S.banxicoRemesas.url,
      verifiedOn: RC,
    },
    {
      value: {
        country: "PHILIPPINES",
        currency: "PHP",
        payoutChannels: "bank credit over InstaPay or PESONet, or e-money wallets (GCash, Maya)",
        rails: ["InstaPay", "PESONet", "GCash", "Maya"],
        centralBank: "BSP",
      },
      basis: "official",
      source: S.bspInstapayFaq.url,
      also: [S.bspPesonetFaq.url, S.bspEmoneyIssuers.url],
      // The BSP e-money list names G-Xchange (GCash's operator) and Maya Philippines, not "GCash"; "GCash" is the consumer brand.
      verifiedOn: "2026-10-07",
    },
    {
      value: {
        country: "CHINA",
        currency: "CNY",
        payoutChannels: "credit to a bank account in CNY",
        rails: [],
        destinationCaps: "an individual converts up to USD 50,000 a year (SAFE quota), beyond that with documents",
        rule: "Alipay/WeChat are fed from the bank account, not paid directly",
        centralBank: "PBOC and SAFE",
      },
      basis: "official",
      source: "https://www.safe.gov.cn/en/2017/1129/1365.html",
      verifiedOn: RC,
    },
    {
      value: {
        country: "PAKISTAN",
        currency: "PKR",
        payoutChannels: "bank or wallet credit, increasingly over Raast (SBP's instant rail), JazzCash/Easypaisa wallets, cash pickup",
        rails: ["Raast", "JazzCash", "Easypaisa"],
        centralBank: "SBP, Pakistan Remittance Initiative",
      },
      basis: "official",
      source: "https://www.sbp.org.pk/dfs/Raast.html",
      verifiedOn: RC,
    },
    {
      value: {
        country: "BANGLADESH",
        currency: "BDT",
        payoutChannels: "bank credit over BEFTN (batch) or BD-RTGS (large amounts), bKash/Nagad wallets (NPSB links banks and wallets), cash at bank branches",
        rails: ["BEFTN", "BD-RTGS", "NPSB", "bKash", "Nagad"],
        rule: "a 2.5% government cash incentive on remittances through banking channels (since Jan 2022, kept in the FY2026-27 budget)",
        centralBank: "Bangladesh Bank",
      },
      basis: "official",
      source: S.bangladeshBankPaySystems.url,
      also: ["https://www.bb.org.bd/pub/quaterly/remittance_earnings/remittance%20january-march%20fy25.pdf"],
      verifiedOn: RC,
      watch: [{ date: "2027-07-01", what: "Bangladesh 2.5% remittance cash incentive: re-check the FY2027-28 budget" }],
    },
    {
      value: {
        country: "NIGERIA",
        currency: "NGN",
        payoutChannels: "bank credit over NIP (NIBSS instant), cash pickup",
        rails: ["NIP"],
        rule: "IMTOs pay out in naira, inbound only (CBN, 2024)",
        centralBank: "CBN",
      },
      basis: "official",
      source: "https://www.cbn.gov.ng/RSS/CircularsRSS.html",
      verifiedOn: RC,
    },
    {
      value: { country: "VIETNAM", currency: "VND", payoutChannels: "bank credit over NAPAS 247 (instant), cash pickup", rails: ["NAPAS"], centralBank: "SBV" },
      basis: "official",
      source: "https://napas.com.vn/dich-vu-chuyen-tien-nhanh-napas-247",
      verifiedOn: RC,
    },
    {
      value: {
        country: "EGYPT",
        currency: "EGP",
        payoutChannels: "bank credit over the IPN/InstaPay (instant inbound remittances since 2024), cash at banks",
        rails: ["IPN"],
        centralBank: "CBE",
      },
      basis: "official",
      source: "https://www.cbe.org.eg/en/payment-systems-and-services/instant-payment-network",
      verifiedOn: RC,
    },
    {
      value: {
        country: "GUATEMALA",
        currency: "GTQ",
        payoutChannels: "cash pickup at a bank (the larger share) or bank deposit",
        rails: [],
        rule: "interbank over Banguat's LBTR",
        centralBank: "Banguat",
      },
      basis: "official",
      source: "https://banguat.gob.gt/sites/default/files/banguat/Publica/SPagos/faq.pdf",
      verifiedOn: RC,
    },
  ],
  notApplicable: {
    originRail: "the origin varies by sender; the sender's rail into the service comes from the origin country's doc",
  },
  gapNotes: {
    typicalTiming: "the doc gives no end-to-end timing",
  },
  draw: "the payout leg from the transfer service to its payout partner or channel in the destination, named ('typically a bKash wallet or a bank credit over BEFTN'), then the recipient, every payout leg in the destination currency (INR, MXN, CNY, PHP, PKR, BDT, NGN, VND, EGP, GTQ); the partner's prefunded float and its periodic top-up as in the wire doc's MTO shape; FX at the service; the closing question asks which channel; the ai-inferred-note still names the destination's clearing and settlement as inferred.",
  dontDraw: "the destination's clearing or settlement mechanics (the ai-inferred-note names them as inferred where no doc covers them; the reply never says what is not mapped); a rebalancing leg per transfer; cash pickup for India above INR 50,000; an incentive as a fee leg (say it in a note); a channel this table does not name as if it were typical.",
};

/** The pilot sheets, in no particular order (KB_DOCS keeps corpus order). */
export const PILOT_SHEETS = [
  INTERAC_ETRANSFER_SHEET,
  ACH_CREDIT_SHEET,
  VISA_FOUR_PARTY_SHEET,
  UK_FASTER_PAYMENTS_SHEET,
  REMITTANCE_CORRIDORS_SHEET,
] as const;
