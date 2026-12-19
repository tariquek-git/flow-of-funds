import { validateFlow } from "../src/lib/schema/validate";
import { storyOrderedEdges } from "../src/lib/diagram/layout";
import { assessFlowQuality } from "../src/lib/flows/quality";
import { sourceProvenance } from "../src/lib/export/exhibit";
import { normalizeFlowStructure } from "../src/lib/schema/normalize";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import type { FlowOfFunds } from "../src/lib/schema/flow";
import { buildTrustReceipt, EVIDENCE_LIMITATION } from "../src/lib/trust/receipt";
import { evidenceForFlow } from "../src/lib/kb/coverage";
import { exhibitTrustLines } from "../src/lib/export/exhibit";
import { parseAuditCritique } from "../src/lib/agent/dailyAudit";
let failures = 0;
let passes = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passes++; } else { failures++; console.error(`${name}: ${detail}`); }
}
// schema/normalize.ts — the determinism pass. Lane order must land on the
// canonical customer → counterparty → network → banking stage regardless of the
// model-assigned `order`, and edge ordinals must come out dense 1..n whatever
// gaps/duplicates the model emitted. This is what keeps two generations of the
// same scenario from reshuffling the reader's orientation.
// ---------------------------------------------------------------------------
{
  const now = "2026-08-02T00:00:00.000Z";
  const lane = (id: string, label: string, order: number) => ({
    id,
    label,
    order,
    orientation: "horizontal" as const,
  });
  const leg = (id: string, source: string, target: string, type: string, ordinal?: number) => ({
    id,
    source,
    target,
    type,
    rail: "ACH",
    currency: "USD" as const,
    direction: "unidirectional" as const,
    ...(ordinal !== undefined ? { ordinal } : {}),
  });
  const messy = {
    id: "norm-test",
    schemaVersion: "1.0",
    metadata: {
      title: "Normalize test",
      source: "user-edited",
      jurisdiction: ["US"],
      primaryRails: [],
      currencies: ["USD"],
      createdAt: now,
      updatedAt: now,
    },
    swimlanes: [
      // Deliberately scrambled model-assigned order (banking first, customer last).
      lane("lane-a", "Banking & settlement", 1),
      lane("lane-b", "Card network", 2),
      lane("lane-c", "Merchant side", 3),
      lane("lane-d", "Customer", 9),
    ],
    nodes: [
      { id: "n1", type: "endpoint", label: "Customer", swimlaneId: "lane-d" },
      { id: "n2", type: "institution", label: "Bank", swimlaneId: "lane-a" },
    ],
    edges: [
      // Gapped + duplicated-ordinal soup: 9, 3, and one missing.
      leg("e1", "n1", "n2", "transfer", 9),
      leg("e2", "n2", "n1", "settlement", 3),
      leg("e3", "n1", "n2", "notification"),
    ],
  } as unknown as FlowOfFunds;
  const norm = normalizeFlowStructure(messy);
  const laneOrder = (norm.swimlanes ?? [])
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((l) => l.id)
    .join(",");
  check(
    "normalize: lanes land in canonical customer→merchant→network→banking order",
    laneOrder === "lane-d,lane-c,lane-b,lane-a",
    `got ${laneOrder}`,
  );
  const ords = norm.edges.map((e) => `${e.id}:${e.ordinal}`).join(",");
  check(
    "normalize: ordinals come out dense 1..n (declared ordinal wins, ties by edge order)",
    ords === "e1:2,e2:1,e3:3",
    `got ${ords}`,
  );
  check(
    "normalize: already-normal flow returns the same reference (no-op is free)",
    normalizeFlowStructure(norm) === norm,
  );
  check("normalize: normalized flow still validates", validateFlow(norm).ok);

  // Story order (Simple's reading order): the ACH-payroll shape, where the
  // payee is credited (ordinal 1) BEFORE the interbank settlement legs (2, 3).
  // Ordinal sort reads 2,3,1 across the canvas; story order must follow the
  // money path so chips ascend left-to-right: odfi→fed, fed→rdfi, rdfi→employee.
  const chain = [
    leg("credit", "rdfi", "employee", "settlement", 1),
    leg("submit", "odfi", "fed", "settlement", 2),
    leg("clear", "fed", "rdfi", "settlement", 3),
  ] as unknown as import("../src/lib/schema/flow").FoFEdge[];
  const story = storyOrderedEdges(chain).map((e) => e.id).join(",");
  check(
    "storyOrderedEdges: money-path order wins over temporal ordinals (ACH shape)",
    story === "submit,clear,credit",
    `got ${story}`,
  );
}

// Catalog copy: the Regulation E dispute seed keeps provisional credit
// conditional. (Formerly beside the unused story/brief.ts checks.)
{
  const disputeCopy = JSON.stringify(FLOW_CATALOG["card-dispute-rege"]);
  check(
    "dispute seed: Regulation E provisional credit is conditional and includes new-account timing",
    /if the issuer cannot complete its investigation within 10 business days/i.test(disputeCopy) &&
      /20-business-day threshold/i.test(disputeCopy) &&
      /error-notice deadline/i.test(disputeCopy) &&
      !/requires the issuer to investigate and post provisional credit within 10 business days/i.test(
        disputeCopy,
      ),
  );

}

{
  const instructionOnly: Array<[string, string]> = [
    ["fednow-b2b", "e2"],
    ["fednow-p2p", "e2"],
    ["rtp-b2b", "e2"],
    ["brazil-pix", "e3"],
    ["brazil-pix-merchant-checkout", "e7"],
  ];
  check(
    "instant rails: submitted payment instructions are message-only before settlement",
    instructionOnly.every(([flowId, edgeId]) => {
      const edge = FLOW_CATALOG[flowId]?.edges.find((candidate) => candidate.id === edgeId);
      return edge?.layers?.includes("message") === true && !edge.layers.includes("money");
    }),
  );

  const fedNow = FLOW_CATALOG["fednow-b2b"];
  check(
    "FedNow: customer availability is qualified separately from master-account settlement",
    fedNow.edges.find((edge) => edge.id === "e6")?.timing?.includes("exceptions can delay") ===
      true &&
      fedNow.annotations?.some(
        (annotation) =>
          annotation.type === "warning" && /accepted-without-posting/i.test(annotation.text),
      ) === true,
  );

  const wire = FLOW_CATALOG["wire-fx"];
  check(
    "cross-border wire: modeled Fedwire settlement is not conflated with correspondent posting",
    wire.edges.find((edge) => edge.id === "e6")?.rail === "Fedwire Funds Service" &&
      !wire.edges.some((edge) => edge.rail === "Fedwire / correspondent") &&
      /beneficiary posting varies/i.test(
        wire.edges.find((edge) => edge.id === "e7")?.timing ?? "",
      ) &&
      wire.annotations?.some(
        (annotation) => annotation.type === "assumption" && /models the final US/i.test(annotation.text),
      ) === true,
  );
}

// ---------------------------------------------------------------------------
// trust/receipt.ts — honest origin, support limits, caveats, and review state
// ---------------------------------------------------------------------------
{
  const curated = structuredClone(FLOW_CATALOG["interac-debit"]);
  curated.annotations = [
    ...(curated.annotations ?? []),
    {
      id: "receipt-assumption",
      type: "assumption",
      targetType: "canvas",
      text: "  The merchant uses the mapped acquiring path.  ",
    },
    {
      id: "receipt-warning",
      type: "warning",
      targetType: "canvas",
      text: "Confirm scheme rules before external use.",
    },
  ];

  const receipt = buildTrustReceipt(curated);
  const directEvidence = evidenceForFlow(curated);
  const fedNowEvidence = evidenceForFlow(FLOW_CATALOG["fednow-b2b"]);
  const rtpEvidence = evidenceForFlow(FLOW_CATALOG["rtp-b2b"]);
  check(
    "trust receipt: seed origin is honestly labelled Curated example",
    receipt.origin.label === "Curated example" && receipt.origin.kind === "curated-template",
  );
  check(
    "trust receipt: seed origin copy never claims verified, audited, or reviewed",
    !/\b(?:verified|audited|reviewed)\b/i.test(`${receipt.origin.label} ${receipt.origin.detail}`),
    receipt.origin.detail,
  );
  check(
    "trust receipt: evidence is the active flow's document-level matched-leg support",
    receipt.evidence.coveredLegs === directEvidence.coveredEdges &&
      receipt.evidence.relevantLegs === directEvidence.relevantEdges &&
      receipt.evidence.sources.map((source) => source.url).join("|") ===
        directEvidence.sources.map((source) => source.url).join("|"),
  );
  check(
    "trust receipt: evidence states document/rail matching is not claim verification",
    receipt.evidence.limitation === EVIDENCE_LIMITATION &&
      /document\/rail matching/i.test(receipt.evidence.limitation) &&
      /not claim verification/i.test(receipt.evidence.limitation),
  );
  check(
    "trust receipt: assumptions and warnings are retained and normalized",
    receipt.assumptions.at(-1) === "The merchant uses the mapped acquiring path." &&
      receipt.warnings.at(-1) === "Confirm scheme rules before external use.",
  );
  check(
    "trust receipt: current null human-review data renders as Not recorded",
    receipt.humanReview.recorded === false && receipt.humanReview.label === "Not recorded",
  );
  check(
    "trust receipt: FedNow flow does not cite the separate RTP network",
    fedNowEvidence.sources.length > 0 &&
      fedNowEvidence.sources.every((source) => !/clearing house|rtp network/i.test(source.label)),
    fedNowEvidence.sources.map((source) => source.label).join(" | "),
  );
  check(
    "trust receipt: RTP flow retains an RTP operator source",
    rtpEvidence.sources.some((source) => /clearing house|rtp network/i.test(source.label)),
    rtpEvidence.sources.map((source) => source.label).join(" | "),
  );
  const stablecoinCopy = JSON.stringify([
    FLOW_CATALOG["usdc-onchain-payment"],
    FLOW_CATALOG["usdc-cross-border-payout"],
    FLOW_CATALOG["stablecoin-merchant-accept"],
  ]);
  check(
    "trust receipt: stablecoin examples avoid guarantee, zero-risk, finality, and Travel Rule absolutes",
    !/guarantees? redeemability|takes no volatility|carries no volatility risk/i.test(stablecoinCopy) &&
      !/irreversible on-chain|no Travel Rule obligation|Not a VASP, so/i.test(stablecoinCopy) &&
      /treated as economically final/i.test(stablecoinCopy) &&
      /facts, jurisdiction, and providers|actual parties, services, jurisdiction/i.test(
        stablecoinCopy,
      ) &&
      /counterparty/.test(stablecoinCopy) &&
      /depeg/.test(stablecoinCopy),
  );
  check(
    "trust receipt: quality assessment is deterministic and shared",
    JSON.stringify(receipt.quality.checks) === JSON.stringify(assessFlowQuality(curated)) &&
      JSON.stringify(buildTrustReceipt(curated)) === JSON.stringify(receipt),
  );

  const aiDraft = structuredClone(curated);
  aiDraft.metadata.source = "ai-generated";
  const edited = structuredClone(curated);
  edited.metadata.source = "user-edited";
  check(
    "trust receipt: AI and edited origins use the required plain labels",
    buildTrustReceipt(aiDraft).origin.label === "AI draft" &&
      buildTrustReceipt(edited).origin.label === "Edited flow",
  );
  check(
    "share/export provenance: public labels are honest while tones stay compatible",
    sourceProvenance("seed").short === "Curated example" &&
      sourceProvenance("seed").tone === "grounded" &&
      sourceProvenance("ai-generated").short === "AI draft" &&
      sourceProvenance("ai-generated").tone === "caution" &&
      sourceProvenance("user-edited").short === "Edited flow" &&
      sourceProvenance("user-edited").tone === "caution",
  );
  const exhibitLines = exhibitTrustLines(curated);
  check(
    "exhibit trust footer: origin and document/rail limit survive export",
    exhibitLines.originAndSupport.startsWith("Curated example ·") &&
      /Document\/rail support \d+\/\d+ matched legs/.test(exhibitLines.originAndSupport) &&
      /not claim verification/i.test(exhibitLines.originAndSupport),
    exhibitLines.originAndSupport,
  );
  check(
    "exhibit trust footer: null human review is explicitly not recorded",
    exhibitLines.reviewAndCaveat.startsWith("Human review: not recorded") &&
      exhibitLines.caveats.some((line) => line.includes("The merchant uses the mapped acquiring path.")) &&
      exhibitLines.caveats.some((line) => line.includes("Confirm scheme rules before external use.")),
    exhibitLines.reviewAndCaveat,
  );
  const caveatedAi = structuredClone(aiDraft);
  caveatedAi.annotations = [
    ...(caveatedAi.annotations ?? []),
    {
      id: "ai-inferred-note",
      type: "warning",
      targetType: "canvas",
      text: "One rail is inferred.",
    },
  ];
  const caveatedLines = exhibitTrustLines(caveatedAi);
  check(
    "exhibit trust footer: warning never replaces AI origin or review state",
    caveatedLines.originAndSupport.startsWith("AI draft ·") &&
      caveatedLines.reviewAndCaveat.startsWith("Human review: not recorded ·") &&
      caveatedLines.caveats.includes("Warning: One rail is inferred."),
  );
}

// ---------------------------------------------------------------------------
// agent/dailyAudit.ts — provider errors are unknown, never silently CLEAN
// ---------------------------------------------------------------------------
{
  check(
    "daily audit: exact CLEAN is a completed clean verdict",
    JSON.stringify(parseAuditCritique(" CLEAN ")) ===
      JSON.stringify({ completed: true, flagged: false, reason: "" }),
  );
  check(
    "daily audit: a specific FLAGGED verdict is retained",
    JSON.stringify(parseAuditCritique("FLAGGED: missing settlement leg")) ===
      JSON.stringify({ completed: true, flagged: true, reason: "missing settlement leg" }),
  );
  check(
    "daily audit: empty or malformed model output is unknown, not clean",
    ["", "Looks good", "FLAGGED:"].every((value) => {
      const parsed = parseAuditCritique(value);
      return parsed.completed === false && parsed.flagged === false;
    }),
  );
}

// ---------------------------------------------------------------------------

console.log(`${passes} production regression checks passed; ${failures} failed`);
if (failures) process.exit(1);
