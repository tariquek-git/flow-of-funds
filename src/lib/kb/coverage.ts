import type { FlowOfFunds } from "@/lib/schema/flow";
import { KB_DOCS, kbCoverageForEdge, type KbSource } from "./knowledge";

export type CoverageStatus = "kb-backed" | "reviewed-template-only" | "planned";

export type PaymentRailCoverage = {
  id: string;
  label: string;
  region: string;
  status: CoverageStatus;
  kbDocIds: string[];
  seedIds: string[];
  authorityFamilies: string[];
  note?: string;
};

export type ActiveFlowEvidence = {
  supportTier: "kb-backed" | "partial" | "template-only" | "uncovered";
  coverageIds: string[];
  coveredEdges: number;
  relevantEdges: number;
  sources: KbSource[];
  humanReview: { reviewer: string; reviewedAt: string } | null;
};

/**
 * Honest production coverage, not an aspirational list of the world's rails.
 *
 * `kb-backed` means the agent receives a compact mechanics document with at
 * least one named official/operator source. `reviewed-template-only` means a
 * fixed diagram exists, but open-ended AI generation must still treat the rail
 * as outside the KB. `planned` is visible to maintainers only and must never be
 * described to users as supported.
 */
export const PAYMENT_RAIL_COVERAGE: PaymentRailCoverage[] = [
  { id: "ca-interac", label: "Interac Debit and e-Transfer", region: "Canada", status: "kb-backed", kbDocIds: ["interac-debit", "interac-etransfer"], seedIds: ["interac-debit", "interac-etransfer"], authorityFamilies: ["Interac", "Payments Canada"] },
  { id: "ca-batch", label: "EFT, AFT and ACSS", region: "Canada", status: "kb-backed", kbDocIds: ["canada-eft-aft"], seedIds: ["acss-eft-aft-ca", "pad-debit-ca"], authorityFamilies: ["Payments Canada", "Bank of Canada"] },
  { id: "ca-high-value", label: "Lynx", region: "Canada", status: "reviewed-template-only", kbDocIds: [], seedIds: ["lynx-wire-ca"], authorityFamilies: ["Payments Canada", "Bank of Canada"], note: "Fixed reviewed flow exists; open-ended Lynx generation remains outside the KB." },
  { id: "ca-rtr", label: "Real-Time Rail", region: "Canada", status: "reviewed-template-only", kbDocIds: [], seedIds: ["rtr-instant-ca"], authorityFamilies: ["Payments Canada", "Bank of Canada"], note: "Model as a planned/not-yet-live system until the operator confirms launch." },
  { id: "us-ach", label: "ACH", region: "United States", status: "kb-backed", kbDocIds: ["ach-credit", "ach-returns-sec-codes"], seedIds: ["ach-payroll", "ach-debit-web"], authorityFamilies: ["Nacha", "Federal Reserve"] },
  { id: "us-instant", label: "FedNow and RTP", region: "United States", status: "kb-backed", kbDocIds: ["fednow", "rtp-vs-fednow"], seedIds: ["fednow-b2b", "fednow-p2p", "rtp-b2b"], authorityFamilies: ["Federal Reserve", "The Clearing House"] },
  // 2026-09-30: Fedwire and CHIPS gained a mechanics doc (RTGS vs prefunded real-time net).
  { id: "us-fedwire", label: "Fedwire Funds Service and CHIPS", region: "United States", status: "kb-backed", kbDocIds: ["fedwire-chips"], seedIds: ["wire-fx"], authorityFamilies: ["Federal Reserve", "The Clearing House"] },
  { id: "cards-visa", label: "Visa four-party credit", region: "Cards", status: "kb-backed", kbDocIds: ["visa-four-party"], seedIds: ["visa-four-party"], authorityFamilies: ["Visa"] },
  // 2026-09-25: Mastercard credit shares the four-party mechanics doc (settlement
  // via Mastercard's settlement service and member settlement banks). Debit
  // (Debit Mastercard, Maestro) is still outside the KB.
  { id: "cards-mastercard", label: "Mastercard credit", region: "Cards", status: "kb-backed", kbDocIds: ["visa-four-party"], seedIds: [], authorityFamilies: ["Mastercard"], note: "Credit only; Mastercard debit is still outside the KB." },
  { id: "eu-sct-inst", label: "SEPA Instant Credit Transfer", region: "Euro area", status: "kb-backed", kbDocIds: ["sepa-instant-eu"], seedIds: ["sepa-instant-eu"], authorityFamilies: ["European Payments Council", "ECB"] },
  { id: "gb-fps", label: "Faster Payments", region: "United Kingdom", status: "kb-backed", kbDocIds: ["uk-faster-payments"], seedIds: ["uk-faster-payments"], authorityFamilies: ["Pay.UK", "Bank of England"] },
  { id: "gb-chaps", label: "CHAPS", region: "United Kingdom", status: "kb-backed", kbDocIds: ["uk-chaps"], seedIds: [], authorityFamilies: ["Bank of England"] },
  // 2026-10-07: UK EMI / prepaid programme safeguarding (QA crew report); mechanics doc, no seed flow.
  { id: "gb-emi-safeguarding", label: "UK e-money institution and card programme safeguarding", region: "United Kingdom", status: "kb-backed", kbDocIds: ["uk-emi-safeguarding"], seedIds: [], authorityFamilies: ["FCA", "legislation.gov.uk"] },
  { id: "crypto-bitcoin", label: "Bitcoin (on-chain; Lightning)", region: "Crypto", status: "kb-backed", kbDocIds: ["stablecoin-usdc"], seedIds: [], authorityFamilies: [] },
  { id: "in-upi", label: "UPI", region: "India", status: "kb-backed", kbDocIds: ["india-upi"], seedIds: ["india-upi"], authorityFamilies: ["NPCI", "Reserve Bank of India"] },
  { id: "br-pix", label: "Pix", region: "Brazil", status: "kb-backed", kbDocIds: ["brazil-pix"], seedIds: ["brazil-pix", "brazil-pix-merchant-checkout"], authorityFamilies: ["Banco Central do Brasil"] },
  { id: "cross-border", label: "SWIFT correspondent wire", region: "Cross-border", status: "kb-backed", kbDocIds: ["cross-border-wire-fx", "swift-timing"], seedIds: ["wire-fx"], authorityFamilies: ["SWIFT", "Federal Reserve", "Payments Canada"] },
  // 2026-09-30 launch KB round: background docs that improve diagrams, not rails of their own.
  { id: "fx-hedging", label: "FX conversion and hedging (spot, forward, NDF, CLS)", region: "Cross-border", status: "kb-backed", kbDocIds: ["fx-conversion-hedging"], seedIds: [], authorityFamilies: ["CLS"], note: "Treasury mechanics only; FX always happens at a bank, dealer or MTO, never on a rail." },
  { id: "crypto-usdc-corridor", label: "USDC cross-border corridor (on-ramp, on-chain, off-ramp)", region: "Crypto", status: "kb-backed", kbDocIds: ["stablecoin-usdc", "usdc-cross-border"], seedIds: [], authorityFamilies: ["Circle", "Banco de México"], note: "SPEI or Pix may be named as the off-ramp payout leg; a purely domestic SPEI flow stays outside the KB." },
  { id: "cards-dcc", label: "Card DCC, FX and cross-border fees", region: "Cards", status: "kb-backed", kbDocIds: ["card-dcc-cross-border", "visa-four-party"], seedIds: [], authorityFamilies: ["Visa", "Mastercard"], note: "Fee rates are illustrative; DCC is a terminal or checkout exchange, never a network leg." },
  // 2026-10-01: from real user asks. Domestic rails only; cross-border legs use the wire/MTO doc.
  { id: "au-npp", label: "NPP, PayID, PayTo and BECS", region: "Australia", status: "kb-backed", kbDocIds: ["australia-npp-becs"], seedIds: [], authorityFamilies: ["Reserve Bank of Australia", "Australian Payments Plus"] },
  { id: "ph-instapay", label: "InstaPay, PESONet and QR Ph", region: "Philippines", status: "kb-backed", kbDocIds: ["philippines-instapay"], seedIds: [], authorityFamilies: ["Bangko Sentral ng Pilipinas"] },
  { id: "za-rtc", label: "RTC, PayShap and EFT", region: "South Africa", status: "kb-backed", kbDocIds: ["south-africa-rtc-payshap"], seedIds: [], authorityFamilies: ["South African Reserve Bank", "PayInc"] },
  // 2026-10-01: retail ETF/share purchase, money and securities legs only.
  { id: "securities-etf", label: "ETF and share purchases (dealer, CDS / DTCC, T+1 DVP)", region: "Canada and United States", status: "kb-backed", kbDocIds: ["securities-etf-settlement"], seedIds: [], authorityFamilies: ["CIRO", "CDS (TMX)", "SEC", "DTCC"] },
  // 2026-10-02: remittances to the largest destinations. Names the typical payout
  // channel per country; the destination's clearing and settlement stay inferred.
  { id: "remittance-corridors", label: "Remittance corridors: payout channels in the top destinations (India, Mexico, Philippines, China, Pakistan, Bangladesh, Nigeria, Vietnam, Egypt, Guatemala)", region: "Cross-border", status: "kb-backed", kbDocIds: ["remittance-corridors", "cross-border-wire-fx"], seedIds: [], authorityFamilies: ["World Bank / KNOMAD", "Bangladesh Bank", "Reserve Bank of India", "Banco de México"], note: "Payout channel named per country only; local clearing and settlement in these countries is not covered and must carry the inferred warning." },
];

/**
 * Build an evidence receipt for the active diagram from the current KB.
 * This is intentionally derived at read time: a shared flow cannot retain an
 * old "grounded" badge after its source mapping or coverage tier changes.
 * Human review is never inferred from `metadata.source === "seed"`.
 */
export function evidenceForFlow(flow: FlowOfFunds): ActiveFlowEvidence {
  const relevantEdges = flow.edges.filter((edge) => edge.type !== "fee" && edge.type !== "interchange");
  const matchedDocs = relevantEdges
    .map((edge) => kbCoverageForEdge(edge))
    .filter((item): item is NonNullable<typeof item> => !!item);
  const docIds = [...new Set(matchedDocs.map((item) => item.docId))];
  const sources = [...new Map(
    matchedDocs
      .flatMap((match) => KB_DOCS.find((doc) => doc.id === match.docId)?.sources ?? [])
      .map((source) => [source.url, source]),
  ).values()];
  const coverageIds = PAYMENT_RAIL_COVERAGE
    .filter((rail) => rail.seedIds.includes(flow.id) || rail.kbDocIds.some((id) => docIds.includes(id)))
    .map((rail) => rail.id);
  const coveredEdges = matchedDocs.length;
  const supportTier =
    coveredEdges > 0 && coveredEdges === relevantEdges.length
      ? "kb-backed"
      : coveredEdges > 0
        ? "partial"
        : flow.metadata.source === "seed"
          ? "template-only"
          : "uncovered";

  return {
    supportTier,
    coverageIds,
    coveredEdges,
    relevantEdges: relevantEdges.length,
    sources,
    humanReview: null,
  };
}
