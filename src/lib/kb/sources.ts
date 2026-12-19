/**
 * Authoritative operator/regulator references cited in the KB (URLs verified
 * reachable 2026-06-12). Lives in its own module so the fact sheets
 * (./sheets) and knowledge.ts can both import it without a load-order cycle.
 * knowledge.ts re-exports it unchanged.
 */
import type { KbSource } from "./knowledge";

export const SOURCE_REGISTRY = {
  paymentsCanada: {
    label: "Payments Canada · payment systems (Lynx, ACSS)",
    url: "https://www.payments.ca/systems-services/payment-systems",
  },
  interacDebit: {
    label: "Interac Corp · Interac Debit",
    url: "https://www.interac.ca/en/business/products/interac-debit/",
  },
  interacETransfer: {
    label: "Interac Corp · Interac e-Transfer",
    url: "https://www.interac.ca/en/consumers/products/interac-e-transfer/",
  },
  // 2026-09-25: primary source for e-Transfer settlement (Lynx, deferred
  // bilateral, next business day), as at 30 Apr 2026.
  // 2026-10-02 c: Interac's consumer FAQ: Interac does not hold the funds;
  // the sending institution holds them until deposit, cancellation or expiry.
  interacETransferFaq: {
    label: "Interac Corp · Interac e-Transfer FAQ",
    url: "https://www.interac.ca/en/resources/personal-resources/personal-faq/interac-e-transfer/",
  },
  interacETransferPps: {
    label: "Interac Corp · e-Transfer PPS self-assessment (2026)",
    url: "https://www.interac.ca/wp-content/uploads/2026/07/Interac-e-Transfer-PPS-Self-Assessment-Public-Discloser-2026.pdf",
  },
  // 2026-10-08: Interac pages that back the e-Transfer limits, reversal rule and hours.
  interacPersonalFaq: {
    label: "Interac Corp · personal FAQ",
    url: "https://www.interac.ca/en/resources/personal-resources/personal-faq/",
  },
  interacETransferBusiness: {
    label: "Interac Corp · e-Transfer for Business",
    url: "https://www.interac.ca/en/payments/business/send-receive-money-with-interac-e-transfer-for-business/",
  },
  bocOversight: {
    label: "Bank of Canada · oversight of prominent payment systems",
    url: "https://www.bankofcanada.ca/core-functions/financial-system/oversight-designated-clearing-settlement-systems/",
  },
  nacha: { label: "Nacha Operating Rules", url: "https://www.nacha.org/rules" },
  fedNow: {
    label: "Federal Reserve · FedNow Service",
    url: "https://www.frbservices.org/financial-services/fednow",
  },
  fedAch: {
    label: "Federal Reserve · FedACH",
    url: "https://www.frbservices.org/financial-services/ach",
  },
  visaRules: {
    label: "Visa Core Rules and Visa Product and Service Rules",
    url: "https://usa.visa.com/dam/VCOM/download/about-visa/visa-rules-public.pdf",
  },
  tchRtp: {
    label: "The Clearing House · RTP network",
    url: "https://www.theclearinghouse.org/payment-systems/rtp",
  },
  fdic: {
    label: "FDIC · deposit insurance (pass-through coverage)",
    url: "https://www.fdic.gov/resources/deposit-insurance/",
  },
  cfpb: { label: "CFPB · consumer financial protection rules", url: "https://www.consumerfinance.gov/" },
  osfi: { label: "OSFI · federally regulated financial institutions", url: "https://www.osfi-bsif.gc.ca/en" },
  fcac: { label: "FCAC · consumer protection (Canada)", url: "https://www.fcac-acfc.gc.ca/" },
  fintrac: { label: "FINTRAC · AML/ATF (Canada)", url: "https://fintrac-canafe.canada.ca/intro-eng" },
  swift: { label: "SWIFT · messaging standards (MT/ISO 20022)", url: "https://www.swift.com/" },
  sepaEpc: { label: "European Payments Council · SEPA Instant Credit Transfer", url: "https://www.europeanpaymentscouncil.eu/what-we-do/sepa-instant-credit-transfer" },
  ecbTarget: { label: "ECB · TARGET Services (TIPS instant settlement)", url: "https://www.ecb.europa.eu/paym/target/html/index.en.html" },
  payUk: { label: "Pay.UK · Faster Payment System", url: "https://www.wearepay.uk/what-we-do/payment-systems/faster-payment-system/" },
  payUkFpsIso20022: { label: "Pay.UK · Faster Payment System ISO 20022 Standards Library", url: "https://www.wearepay.uk/what-we-do/payment-systems/faster-payment-system/faster-payment-system-iso20022-standards-library/" },
  boe: { label: "Bank of England · RTGS & settlement", url: "https://www.bankofengland.co.uk/payment-and-settlement" },
  fed: { label: "Federal Reserve · payment systems", url: "https://www.federalreserve.gov/" },
  circleUsdc: { label: "Circle · USDC (issuer; reserves & monthly attestations)", url: "https://www.circle.com/usdc" },
  // 2026-09-30 launch KB round: FX/CLS, Fedwire/CHIPS, SWIFT gpi, SPEI, DCC.
  cls: { label: "CLS · CLSSettlement eligible currencies (PvP settlement)", url: "https://www.cls-group.com/products/settlement/clssettlement/currencies/" },
  fedwireHours: { label: "Federal Reserve · Fedwire Funds Service operating hours", url: "https://www.frbservices.org/resources/financial-services/wires/operating-hours.html" },
  tchChips: { label: "The Clearing House · CHIPS", url: "https://www.theclearinghouse.org/payment-systems/chips" },
  swiftGpi: { label: "Swift · gpi (UETR tracking, speed and fee transparency)", url: "https://www.swift.com/products/swift-gpi" },
  banxicoSpei: { label: "Banco de México · SPEI (Interbank Electronic Payment System)", url: "https://www.banxico.org.mx/payment-systems/d/%7B90965A55-8F44-7DD2-45CF-2BF1D7C0B75B%7D.pdf" },
  // 2026-10-01: securities settlement (ETF purchases) and the prepaid RPAA note.
  cdsClearing: { label: "TMX CDS · CDSX clearing and settlement", url: "https://www.cds.ca/participants/settlement-and-clearing/trade-clearing-and-settlement" },
  dtccSettlement: { label: "DTCC · NSCC and DTC settlement", url: "https://www.dtcc.com/understanding-settlement/index.html" },
  cipf: { label: "CIPF · coverage", url: "https://www.cipf.ca/cipf-coverage/about-cipf-coverage" },
  bocRpaa: { label: "Bank of Canada · RPAA", url: "https://www.bankofcanada.ca/2024/10/case-scenarios-about-card-program-managers/" },
  // 2026-10-02: remittance corridors (top destinations and their payout channels).
  knomadBrief41: { label: "World Bank / KNOMAD · Migration and Development Brief 41 (Dec 2024): remittance flows 2024", url: "https://blogs.worldbank.org/en/peoplemove/in-2024--remittance-flows-to-low--and-middle-income-countries-ar" },
  bangladeshBankPaySystems: { label: "Bangladesh Bank · payment and settlement systems (BEFTN, NPSB, BD-RTGS, MFS)", url: "https://www.bb.org.bd/en/index.php/financialactivity/paysystems" },
  rbiMtss: { label: "RBI · Master Direction, Money Transfer Service Scheme (cash payout cap, NEFT/IMPS credit)", url: "https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=10868" },
  banxicoRemesas: { label: "Banco de México · Ingresos por remesas, diciembre 2025 (cash vs account payout)", url: "https://www.banxico.org.mx/publicaciones-y-prensa/remesas/%7BED06F2CB-06BA-2EC6-D145-73FF4579BADA%7D.pdf" },
  // 2026-10-08: Philippines payout channels (BSP pages; the e-money list names G-Xchange, GCash's operator, and Maya Philippines, not "GCash").
  bspInstapayFaq: { label: "BSP · InstaPay FAQ", url: "https://www.bsp.gov.ph/PaymentAndSettlement/FAQ_Instapay.pdf" },
  bspPesonetFaq: { label: "BSP · PESONet FAQ", url: "https://www.bsp.gov.ph/PaymentAndSettlement/FAQs_3MBS_of_the_PESONet.pdf" },
  bspEmoneyIssuers: { label: "BSP · e-money issuers", url: "https://www.bsp.gov.ph/Lists/Directories/Attachments/7/emi.pdf" },
} as const satisfies Record<string, KbSource>;
