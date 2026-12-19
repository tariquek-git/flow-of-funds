// Unit tests: export provenance, KB coverage, legacy links, glossary matching. Moved verbatim from scripts/test.ts; run by it in order.

import type { FoFEdge, FlowOfFunds } from "../../src/lib/schema/flow";
import { elementProvenance } from "../../src/lib/export/exhibit";
import { kbCoverageForEdge, kbCoverageForRail } from "../../src/lib/kb/knowledge";
import { LEGACY_EXAMPLE_PROMPTS, legacyExampleIdForPrompt, legacyExampleRedirect } from "../../src/lib/flows/legacyLinks";
import { handoffAction } from "../../src/lib/handoff";
import { FLOW_CATALOG } from "../../src/lib/flows/catalog";
import { edgeStyle as legendEdgeStyle } from "../../src/lib/diagram/edgeStyle";
import { matchTerms } from "../../src/content/match";
import type { FoFNode } from "../../src/lib/schema/flow";
import { check } from "./harness";
import { validBaseFlow } from "./helpers";

export async function run(): Promise<void> {

// ---------------------------------------------------------------------------
// 4c. export/exhibit.ts — elementProvenance: a user-edited element forfeits the
// verified stamp even when an explicit regulatory_footnote cites it.
// ---------------------------------------------------------------------------

// A footnoted, NON-edited element reads verified-with-citation (case a).
{
  const f = validBaseFlow();
  f.annotations = [
    {
      id: "fn-1",
      type: "regulatory_footnote",
      targetType: "node",
      targetId: "b",
      text: "Cited rule for the bank node.",
    },
  ];
  const prov = elementProvenance(f, { kind: "node", id: "b" });
  check(
    "elementProvenance: footnoted, non-edited element → verified-with-citation",
    prov.kind === "verified" && prov.source?.text === "Cited rule for the bank node.",
    `got ${JSON.stringify(prov)}`,
  );
}

// The SAME footnoted element, once individually user-edited, falls through to
// inferred (the citation may no longer describe the edited content).
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "a", type: "endpoint", label: "Payer" },
    { id: "b", type: "institution", label: "Bank", metadata: { provenance: "user-edited" } },
  ];
  f.annotations = [
    {
      id: "fn-1",
      type: "regulatory_footnote",
      targetType: "node",
      targetId: "b",
      text: "Cited rule for the bank node.",
    },
  ];
  const prov = elementProvenance(f, { kind: "node", id: "b" });
  check(
    "elementProvenance: footnoted but user-edited element → inferred (no verified stamp)",
    prov.kind === "inferred",
    `got ${JSON.stringify(prov)}`,
  );
}

// ---------------------------------------------------------------------------
// 4d. kb/knowledge.ts — kbCoverageForRail / kbCoverageForEdge: the deterministic,
// CONSERVATIVE rail → KB-doc map. Covered rails resolve to the RIGHT doc; RTR,
// Lynx, and any unknown rail return null (never over-claim).
// ---------------------------------------------------------------------------

// Covered rails → the genuinely-covering doc. (Inputs use the rail label the
// editor/agent would actually write; the helper normalizes/keys internally.)
{
  const cases: Array<[string, string]> = [
    ["Interac", "interac-etransfer"],
    ["Interac e-Transfer", "interac-etransfer"],
    // OVER-CLAIM FIX: a card-present Interac Debit leg must cite the interac-debit
    // doc, NOT the A2A e-Transfer doc it used to borrow via the Interac family.
    ["Interac Debit", "interac-debit"],
    ["Interac Flash", "interac-debit"],
    ["ACH", "ach-credit"],
    ["FedNow", "fednow"],
    ["RTP", "rtp-vs-fednow"],
    ["Visa", "visa-four-party"],
    ["SEPA", "sepa-instant-eu"],
    ["SCT Inst", "sepa-instant-eu"],
    ["UPI", "india-upi"],
    ["Pix", "brazil-pix"],
    // UNDER-CLAIM FIX: documented instant rails the seeds actually label this way.
    ["SPI", "brazil-pix"],
    ["DICT", "brazil-pix"],
    ["Faster Payments", "uk-faster-payments"],
    ["Faster Payments (DNS net settlement instruction)", "uk-faster-payments"],
    ["TIPS", "sepa-instant-eu"],
    ["TIPS DCA (central-bank money)", "sepa-instant-eu"],
    ["EBA CLEARING RT1 / TIPS", "sepa-instant-eu"],
    ["SWIFT wire", "cross-border-wire-fx"],
    ["SWIFT (messaging)", "cross-border-wire-fx"],
    ["MT103", "cross-border-wire-fx"],
    // 2026-09-30: Fedwire and CHIPS have their own doc (US high-value settlement).
    ["Fedwire", "fedwire-chips"],
    ["CHIPS", "fedwire-chips"],
    ["EFT (CPA 005)", "canada-eft-aft"],
    ["ACSS / AFT", "canada-eft-aft"],
    ["USDC", "stablecoin-usdc"],
    ["XRP Ledger", "stablecoin-usdc"],
    ["InstaPay", "philippines-instapay"],
    ["PESONet", "philippines-instapay"],
    ["NPP", "australia-npp-becs"],
    ["PayTo", "australia-npp-becs"],
    ["BECS", "australia-npp-becs"],
    ["PayShap", "south-africa-rtc-payshap"],
    ["CDSX", "securities-etf-settlement"],
    ["CDS (CNS)", "securities-etf-settlement"],
    ["NSCC CNS", "securities-etf-settlement"],
    ["DTC book entry", "securities-etf-settlement"],
  ];
  for (const [rail, expectDoc] of cases) {
    const cov = kbCoverageForRail(rail);
    check(
      `kbCoverageForRail: "${rail}" → ${expectDoc} (covered)`,
      cov !== null && cov.docId === expectDoc,
      `got ${JSON.stringify(cov)}`,
    );
    // A covered doc always carries its title; covering docs here all have a source.
    check(
      `kbCoverageForRail: "${rail}" coverage carries title + source`,
      !!cov && cov.docTitle.length > 0 && !!cov.source?.url,
      `got ${JSON.stringify(cov)}`,
    );
    // And a short, human label for inline prose (distinct concern from the title).
    check(
      `kbCoverageForRail: "${rail}" coverage carries a short label`,
      !!cov && typeof cov.shortLabel === "string" && cov.shortLabel.length > 0,
      `got ${JSON.stringify(cov)}`,
    );
  }
}

// Seeds-only / uncovered rails → null. These MUST NOT borrow another doc's
// grounding. LVTS normalizes to "Payments Canada" (Lynx keeps its name); neither is in any doc.
{
  const nulls = [
    "RTR",
    "Real-Time Rail",
    "Lynx",
    "LVTS",
    "Zelle",
    "Wise",
    "Pomegranate Pay",
    "",
    // OVER-CLAIM FIX: debit card-network legs must NOT borrow the credit
    // four-party (visa-four-party) doc — it is the CREDIT model + Durbin/Reg II.
    "Visa Debit",
    "Mastercard Debit",
    "Maestro",
    // OVER-CLAIM FIX: bare pacs.008 is shared by many instant rails (Pix, SCT
    // Inst, FedNow), so it no longer buckets to SWIFT and reads inferred.
    "pacs.008",
    "pacs",
    // OVER-CLAIM FIX: SEPA Direct Debit is a PULL scheme; the only SEPA doc is
    // instant CREDIT (SCT Inst), so SDD must read inferred, not borrow it.
    "SEPA Direct Debit",
    "SEPA DD",
    "SDD",
    "BPAY",
    "PayNow",
  ];
  for (const rail of nulls) {
    check(
      `kbCoverageForRail: "${rail}" → null (not over-claimed)`,
      kbCoverageForRail(rail) === null,
      `got ${JSON.stringify(kbCoverageForRail(rail))}`,
    );
  }
  check("kbCoverageForRail: undefined → null", kbCoverageForRail(undefined) === null);
}

// kbCoverageForEdge mirrors the rail resolution and tolerates a missing rail.
{
  check(
    "kbCoverageForEdge: covered rail edge → covering doc",
    kbCoverageForEdge({ rail: "ACH" })?.docId === "ach-credit",
  );
  check(
    "kbCoverageForEdge: lynx edge → null",
    kbCoverageForEdge({ rail: "Lynx" }) === null,
  );
  check("kbCoverageForEdge: rtr edge → null", kbCoverageForEdge({ rail: "RTR" }) === null);
  check("kbCoverageForEdge: undefined edge → null", kbCoverageForEdge(undefined) === null);
}

// OVER-CLAIM FIX (raw rails survive normalization): every AI flow runs through
// normalizeFlowRails() BEFORE provenance, folding "Interac Debit" → "Interac",
// "Visa Debit" → "Visa", "SEPA Direct Debit" → "SEPA" — which used to blind the
// raw-key debit exclusions/rules and let a debit leg cite a credit/A2A doc.
// The folder stashes the original in metadata.railRaw; coverage must read it.
{
  // (1) Card-present Interac leg → the interac-debit doc, NOT e-Transfer.
  const cov = kbCoverageForEdge({ rail: "Interac", metadata: { railRaw: "Interac Debit" } });
  check(
    "kbCoverageForEdge: normalized Interac leg with railRaw 'Interac Debit' → interac-debit doc",
    cov?.docId === "interac-debit",
    `got ${JSON.stringify(cov)}`,
  );
  // (2) Visa Debit leg → excluded (must not borrow the credit four-party doc).
  check(
    "kbCoverageForEdge: normalized Visa leg with railRaw 'Visa Debit' → null",
    kbCoverageForEdge({ rail: "Visa", metadata: { railRaw: "Visa Debit" } }) === null,
  );
  // (3) SEPA Direct Debit leg → must not cite the SCT Inst (instant CREDIT) doc.
  check(
    "kbCoverageForEdge: normalized SEPA leg with railRaw 'SEPA Direct Debit' → null",
    kbCoverageForEdge({ rail: "SEPA", metadata: { railRaw: "SEPA Direct Debit" } }) === null,
  );
  // A STALE stash (edge re-railed by hand since) is ignored: the live rail decides.
  check(
    "kbCoverageForEdge: stale railRaw (edge re-railed to ACH) → ach-credit, not interac-debit",
    kbCoverageForEdge({ rail: "ACH", metadata: { railRaw: "Interac Debit" } })?.docId ===
      "ach-credit",
  );
}

// Family-level rail with the debit specifics only in the LABEL (RAIL_GUIDANCE
// sends sub-types there): the credit-/push-only docs must not vouch for it.
{
  check(
    "kbCoverageForEdge: Visa family + debit label → null (credit doc can't vouch)",
    kbCoverageForEdge({ rail: "Visa", label: "Debit card tap at terminal" }) === null,
  );
  check(
    "kbCoverageForEdge: Interac family + card-present label → null (not the e-Transfer doc)",
    kbCoverageForEdge({ rail: "Interac", label: "Taps card at POS" }) === null,
  );
  check(
    "kbCoverageForEdge: SEPA family + direct-debit label → null (not the SCT Inst doc)",
    kbCoverageForEdge({ rail: "SEPA", label: "Direct debit collection" }) === null,
  );
  // The verb form in prose is NOT a debit signal — coverage stays.
  check(
    "kbCoverageForEdge: Visa family + 'debits' verb label → still visa-four-party",
    kbCoverageForEdge({ rail: "Visa", label: "Network debits the acquirer" })?.docId ===
      "visa-four-party",
  );
  // And a neutral family leg keeps its coverage untouched.
  check(
    "kbCoverageForEdge: Visa family + neutral label → visa-four-party",
    kbCoverageForEdge({ rail: "Visa", label: "Auth request" })?.docId === "visa-four-party",
  );
}

// ---------------------------------------------------------------------------
// 4e. export/exhibit.ts — elementProvenance KB-grounded tier: an AI-generated
// flow's covered-rail EDGE reads kb-grounded (with the KB doc as source); an
// rtr/lynx edge reads inferred; a SEED edge still reads verified.
// ---------------------------------------------------------------------------

// AI flow, covered-rail edge → kb-grounded with the KB doc surfaced as source.
{
  const f = validBaseFlow();
  f.metadata.source = "ai-generated";
  f.edges = [
    { id: "e1", source: "a", target: "b", type: "transfer", rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 1 },
  ];
  const prov = elementProvenance(f, { kind: "edge", id: "e1" });
  check(
    "elementProvenance: AI flow, covered-rail edge (Interac) → kb-grounded",
    prov.kind === "kb-grounded" && !!prov.source?.url,
    `got ${JSON.stringify(prov)}`,
  );
}

// AI flow, an RTR edge → inferred (RTR is seeds-only, never a KB doc).
{
  const f = validBaseFlow();
  f.metadata.source = "ai-generated";
  f.edges = [
    { id: "e1", source: "a", target: "b", type: "transfer", rail: "RTR", currency: "CAD", direction: "unidirectional", ordinal: 1 },
  ];
  const prov = elementProvenance(f, { kind: "edge", id: "e1" });
  check(
    "elementProvenance: AI flow, RTR edge → inferred (not kb-grounded)",
    prov.kind === "inferred",
    `got ${JSON.stringify(prov)}`,
  );
}

// AI flow, a Lynx edge → inferred (Lynx has no doc).
{
  const f = validBaseFlow();
  f.metadata.source = "ai-generated";
  f.edges = [
    { id: "e1", source: "a", target: "b", type: "transfer", rail: "Lynx", currency: "CAD", direction: "unidirectional", ordinal: 1 },
  ];
  const prov = elementProvenance(f, { kind: "edge", id: "e1" });
  check(
    "elementProvenance: AI flow, Lynx edge → inferred (not kb-grounded)",
    prov.kind === "inferred",
    `got ${JSON.stringify(prov)}`,
  );
}

// A SEED edge stays verified even on a covered rail (seed wins over kb-grounded).
{
  const f = validBaseFlow(); // source: "seed", edge e1 rail "Interac"
  const prov = elementProvenance(f, { kind: "edge", id: "e1" });
  check(
    "elementProvenance: seed edge (covered rail) → verified (seed beats kb-grounded)",
    prov.kind === "verified",
    `got ${JSON.stringify(prov)}`,
  );
}

// A user-edited covered-rail edge falls to kb-grounded (it left the seed, but the
// rail is still documented) — honestly the middle tier, not verified.
{
  const f = validBaseFlow();
  f.edges = [
    { id: "e1", source: "a", target: "b", type: "transfer", rail: "ACH", currency: "CAD", direction: "unidirectional", ordinal: 1, metadata: { provenance: "user-edited" } },
  ];
  const prov = elementProvenance(f, { kind: "edge", id: "e1" });
  check(
    "elementProvenance: user-edited covered-rail edge → kb-grounded (rail still documented)",
    prov.kind === "kb-grounded",
    `got ${JSON.stringify(prov)}`,
  );
}

// A NODE in an AI flow stays inferred (the rail is the unit of KB coverage, v1).
{
  const f = validBaseFlow();
  f.metadata.source = "ai-generated";
  const prov = elementProvenance(f, { kind: "node", id: "b" });
  check(
    "elementProvenance: AI flow node → inferred (nodes are not kb-grounded in v1)",
    prov.kind === "inferred",
    `got ${JSON.stringify(prov)}`,
  );
}

// ---------------------------------------------------------------------------
// 5. flows/legacyLinks.ts — old example links keep working (2026-10-02: no
//    library or templates; the tool draws every flow live)
// ---------------------------------------------------------------------------
{
  const go = (path: string, qs = "") => legacyExampleRedirect(path, new URLSearchParams(qs));
  const wire = `/studio?q=${encodeURIComponent(LEGACY_EXAMPLE_PROMPTS["wire-fx"])}`;
  check("legacy: /examples → /studio", go("/examples") === "/studio");
  check("legacy: /examples/ → /studio", go("/examples/") === "/studio");
  check("legacy: /examples/wire-fx → studio with its prompt", go("/examples/wire-fx") === wire, `got ${go("/examples/wire-fx")}`);
  check("legacy: /examples/wire-fx/opengraph-image → same prompt", go("/examples/wire-fx/opengraph-image") === wire);
  check("legacy: /examples/<unknown> → bare /studio, never a 404", go("/examples/not-a-seed") === "/studio");
  check("legacy: /examples/%E0 (malformed) → /studio", go("/examples/%E0") === "/studio");
  check("legacy: /examples/__proto__ → /studio", go("/examples/__proto__") === "/studio");
  check("legacy: /studio?seed=wire-fx&sel=edge:e1 → studio with its prompt", go("/studio", "seed=wire-fx&sel=edge:e1") === wire);
  check("legacy: /?seed=wire-fx → studio with its prompt", go("/", "seed=wire-fx") === wire);
  check("legacy: /studio?seed=<unknown> → /studio", go("/studio", "seed=nope") === "/studio");
  check("legacy: /studio?q=x is not a legacy link", go("/studio", "q=x") === null);
  check("legacy: /studio and / alone are not legacy links", go("/studio") === null && go("/") === null);
  check("legacy: /s/abc (saved/shared user flow) is untouched", go("/s/abc") === null && go("/share/abc") === null);
  check("legacy: /examplesx is not a legacy link", go("/examplesx") === null);
  check(
    "legacy: every catalog id has a prompt that maps back to it",
    Object.keys(FLOW_CATALOG).every((id) => legacyExampleIdForPrompt(LEGACY_EXAMPLE_PROMPTS[id] ?? "") === id),
  );
  // A redirected old example from another site's link (no landing token,
  // foreign referrer) only prefills, like any other foreign ?q: crawlers
  // following old example links must not spend a generation.
  const foreign = { token: null, referrer: "https://www.linkedin.com/", origin: "https://flows.fintechnorth.ca" };
  check("legacy: a legacy prompt from a foreign referrer only prefills", handoffAction({ ...foreign, q: LEGACY_EXAMPLE_PROMPTS["wire-fx"] }) === "prefill");
  check("legacy: a legacy prompt with no referrer only prefills", handoffAction({ ...foreign, referrer: "", q: LEGACY_EXAMPLE_PROMPTS["wire-fx"] }) === "prefill");
  check("legacy: any other foreign ?q still only prefills", handoffAction({ ...foreign, q: "Spend your budget on this" }) === "prefill");
}

// Source-backed seed invariants: Visa interchange is a netted allocation,
// while CoP's participant lookup is distinct from the peer-to-peer name-check.
{
  const visa = FLOW_CATALOG["visa-four-party"];
  const interchange = visa.edges.find((e) => e.id === "e8");
  check(
    "Visa seed: interchange is visually a netted fee, not an extra transfer",
    !!interchange && legendEdgeStyle(interchange).kind === "netted" && interchange.emphasis === "secondary",
  );
  check(
    "Visa seed: net-settlement timing is explicitly service-dependent",
    visa.edges.filter((e) => e.id === "e6" || e.id === "e7").every((e) => /typically|varies by settlement service/i.test(e.timing ?? "")),
  );
  check(
    "Visa seed: settlement rail does not claim an unverified universal funding network",
    !visa.metadata.primaryRails.some((rail) => /Fedwire-funded/i.test(rail)),
  );

  const fps = FLOW_CATALOG["uk-faster-payments"];
  const lookup = fps.edges.find((e) => e.id === "e2a");
  const nameCheck = fps.edges.find((e) => e.id === "e2");
  check(
    "CoP seed: directory lookup is connected and separate from the peer-to-peer name-check",
    !!lookup && lookup.source === "payer-bank" && lookup.target === "cop-directory" &&
      !!nameCheck && nameCheck.source === "payer-bank" && nameCheck.target === "payee-bank" && /peer-to-peer/i.test(nameCheck.label ?? ""),
  );
  check(
    "CoP seed: directory is not described as the central API route or an aggregator",
    !/routed via directory|directory\/aggregator/i.test(fps.edges.map((e) => e.label ?? "").join(" ") + fps.nodes.map((n) => n.description ?? "").join(" ")),
  );
}

// 2026-09-30 launch review: source-backed seed invariants for the curated
// examples. Each check pins a correction against the KB (src/lib/kb/knowledge.ts)
// and the primary sources named in the seed's annotations.
{
  const seedText = (f: FlowOfFunds) =>
    [f.metadata.title, f.metadata.description ?? "", f.metadata.narrative ?? "", ...f.metadata.primaryRails,
      ...f.nodes.map((n) => `${n.label} ${n.description ?? ""}`),
      ...f.edges.map((e) => `${e.rail} ${e.label ?? ""} ${e.description ?? ""} ${e.timing ?? ""}`),
      ...(f.annotations ?? []).map((a) => a.text ?? "")].join(" \n ");
  const isMoney = (e: FoFEdge) => (e.layers ?? []).includes("money") || (e.layers ?? []).includes("settlement");

  // 1. wire-fx: serial method, SWIFT messages only, nostro as custody, one Fedwire money leg.
  const wire = FLOW_CATALOG["wire-fx"];
  const swiftIds = new Set(wire.nodes.filter((n) => /SWIFT/i.test(n.label)).map((n) => n.id));
  check("wire-fx seed: SWIFT node carries no money leg", !wire.edges.some((e) => isMoney(e) && (swiftIds.has(e.source) || swiftIds.has(e.target))));
  check("wire-fx seed: no FX desk or nostro party, and nostro is not a rail",
    !wire.nodes.some((n) => /FX desk|nostro|vostro/i.test(n.label)) && !wire.metadata.primaryRails.some((r) => /nostro/i.test(r)));
  check("wire-fx seed: nostro is authored as custody on the correspondent (kind nostro)",
    wire.nodes.find((n) => n.id === "correspondent")?.custody?.kind === "nostro");
  const wireSettle = wire.edges.filter((e) => e.type === "settlement");
  check("wire-fx seed: exactly one interbank settlement leg, correspondent -> beneficiary bank over Fedwire",
    wireSettle.length === 1 && wireSettle[0].source === "correspondent" && wireSettle[0].target === "usbank" && /Fedwire/.test(wireSettle[0].rail));
  check("wire-fx seed: nostro debit is a book entry at the correspondent, not a cover payment",
    wire.edges.some((e) => e.source === "cabank" && e.target === "correspondent" && isMoney(e) && /nostro/i.test(e.label ?? "") && /book entry/i.test(e.description ?? "")) &&
      !/cover payment/i.test(wire.edges.map((e) => `${e.label} ${e.description}`).join(" ")));
  check("wire-fx seed: SWIFT legs are pacs.008 with MT103 marked legacy",
    wire.edges.filter((e) => /SWIFT/i.test(e.rail)).every((e) => /pacs\.008/.test(e.messageStandard ?? "") && /legacy/i.test(e.messageStandard ?? "")));
  check("wire-fx seed: OFAC / FinCEN are not listed as bank regulators (screening is described in text)",
    !wire.nodes.some((n) => (n.regulators ?? []).some((r) => /OFAC|FinCEN/.test(r))) && /OFAC/.test(seedText(wire)));
  check("wire-fx seed: charge option (OUR/SHA/BEN), serial method and gpi timing are annotated",
    /\bOUR\b/.test(seedText(wire)) && /\bSHA\b/.test(seedText(wire)) && /\bBEN\b/.test(seedText(wire)) && /serial/i.test(seedText(wire)) && /gpi/i.test(seedText(wire)));
  check("wire-fx seed: FX is described at the Canadian bank, never on a SWIFT or Fedwire leg",
    wire.edges.filter((e) => /SWIFT|Fedwire/i.test(e.rail)).every((e) => !/\bFX\b|conver/i.test(`${e.label} ${e.description}`)) &&
      /convert/i.test(wire.nodes.find((n) => n.id === "cabank")?.description ?? ""));

  // 2. cross-border-card: EC commitments stated as the primary source says; markup and DCC wording.
  const xb = FLOW_CATALOG["cross-border-card"];
  const xbText = (xb.annotations ?? []).map((a) => a.text).join(" ");
  check("cross-border-card seed: EC commitments cite the 2019 cases and hedge the 2029 extension",
    /AT\.39398/.test(xbText) && /AT\.40049/.test(xbText) && /check current status/i.test(xbText) && !/through Nov 2029/.test(xbText));
  check("cross-border-card seed: issuer foreign-transaction markup and DCC rate wording",
    /about 2\.5%/.test(xbText) && /DCC provider's or acquirer's rate/.test(xbText) && /shared between the DCC provider or acquirer and the merchant/.test(xbText));

  // 3. sepa-instant-eu: settlement runs through the declared TIPS venue; EC is not the EPC's regulator.
  const sepa = FLOW_CATALOG["sepa-instant-eu"];
  const sepaSettle = sepa.edges.filter((e) => e.type === "settlement");
  check("sepa-instant-eu seed: every settlement leg terminates at the Eurosystem venue",
    sepaSettle.length === 2 && sepaSettle.every((e) => e.source === "eurosystem-settlement" || e.target === "eurosystem-settlement") &&
      !sepa.edges.some((e) => e.source === "payer-psp" && e.target === "payee-psp" && isMoney(e)));
  check("sepa-instant-eu seed: EPC node lists no regulator (the Commission does not regulate the EPC)",
    !(sepa.nodes.find((n) => n.id === "epc-scheme")?.regulators ?? []).length && /2024\/886/.test(seedText(sepa)));

  // 4. uk-faster-payments: no self-loop at the Bank of England; prefunding comes from a participant.
  const fps = FLOW_CATALOG["uk-faster-payments"];
  check("uk-faster-payments seed: no edge loops a node to itself", !fps.edges.some((e) => e.source === e.target));
  check("uk-faster-payments seed: no money moves between the Bank of England node and its own accounts",
    !fps.edges.some((e) => isMoney(e) && ((e.source === "boe-rtgs" && e.target === "settlement-accounts") || (e.source === "settlement-accounts" && e.target === "boe-rtgs"))));
  check("uk-faster-payments seed: prefunding is paid by a participant bank into the accounts at the BoE",
    fps.edges.some((e) => e.type === "funding" && e.source === "payer-bank" && e.target === "settlement-accounts" && /pre-?fund/i.test(e.label ?? "")));
  check("uk-faster-payments seed: net settlement debits the payer bank and credits the payee bank",
    fps.edges.some((e) => e.type === "settlement" && e.source === "payer-bank" && e.target === "settlement-accounts") &&
      fps.edges.some((e) => e.type === "settlement" && e.source === "settlement-accounts" && e.target === "payee-bank"));
  check("uk-faster-payments seed: primary rails have balanced parentheses",
    fps.metadata.primaryRails.every((r) => (r.match(/\(/g) ?? []).length === (r.match(/\)/g) ?? []).length));

  // 5. interac-debit: ACSS clears, net positions settle next business day at the Bank of Canada over Lynx.
  const debit = FLOW_CATALOG["interac-debit"];
  const debitSettle = debit.edges.filter((e) => e.type === "settlement");
  check("interac-debit seed: settlement legs run over Lynx, timed next business day, and name ACSS clearing",
    debitSettle.length === 2 && debitSettle.every((e) => e.rail === "Lynx" && /next business day/i.test(e.timing ?? "") && /ACSS/.test(`${e.label} ${e.description}`)));
  check("interac-debit seed: the settlement venue is the Bank of Canada in central-bank money",
    /Bank of Canada/.test(debit.nodes.find((n) => n.id === "settlement")?.label ?? "") && debit.nodes.find((n) => n.id === "settlement")?.custody?.moneyKind === "central-bank");
  check("interac-debit seed: merchant payout timing stays hedged to the acquirer contract",
    /contract/i.test(debit.edges.find((e) => e.id === "e8")?.timing ?? ""));

  // 6. usdc-onchain-payment: money moves wallet to wallet; the contract and chain nodes carry no jurisdiction.
  const usdc = FLOW_CATALOG["usdc-onchain-payment"];
  const usdcMoney = usdc.edges.filter((e) => isMoney(e) && e.type !== "fee");
  check("usdc-onchain-payment seed: the only principal money leg is sender wallet -> receiver wallet",
    usdcMoney.length === 1 && usdcMoney[0].source === "sender-wallet" && usdcMoney[0].target === "receiver-wallet");
  check("usdc-onchain-payment seed: the token contract sits only on message legs",
    usdc.edges.filter((e) => e.source === "usdc-contract" || e.target === "usdc-contract").every((e) => !isMoney(e)));
  const chainish = (n: FoFNode) => /blockchain|validator|block producer|token contract|self-custody/i.test(`${n.label} ${n.subtype ?? ""}`) || (n.subtype === "wallet" && /self-custody/i.test(n.description ?? ""));
  for (const id of ["usdc-onchain-payment", "usdc-cross-border-payout", "crypto-exchange-onramp", "stablecoin-merchant-accept"]) {
    const bad = FLOW_CATALOG[id].nodes.filter((n) => chainish(n) && n.jurisdiction !== undefined).map((n) => n.id);
    check(`${id} seed: chain, validator, token-contract and self-custody wallet nodes carry no jurisdiction`, bad.length === 0, bad.join(", "));
  }

  // 7. usdc-cross-border-payout: MiCA is a regulation; EU redemption via Circle's EU EMI.
  const payout = FLOW_CATALOG["usdc-cross-border-payout"];
  const offramp = payout.nodes.find((n) => n.id === "offramp");
  check("usdc-cross-border-payout seed: MiCA is not listed as a regulator; the national competent authority is",
    !(offramp?.regulators ?? []).some((r) => r.trim() === "MiCA") && (offramp?.regulators ?? []).some((r) => /national competent authority/i.test(r) && /MiCA/.test(r)));
  check("usdc-cross-border-payout seed: redemption runs through Circle's EU EMI at par in USD, with the reason stated",
    /EU EMI/.test(payout.edges.find((e) => e.id === "e8")?.label ?? "") && /referenced currency/i.test(payout.edges.find((e) => e.id === "e8")?.description ?? ""));

  // 8. prepaid-sponsor-ca: the issuer of record is a federally regulated issuer, not only a Schedule I bank.
  const prepaid = FLOW_CATALOG["prepaid-sponsor-ca"];
  check("prepaid-sponsor-ca seed: sponsor is described as a federally regulated issuer (Schedule I bank or trust company)",
    !prepaid.nodes.some((n) => n.label === "Schedule I sponsor bank") && /federally regulated/i.test(prepaid.nodes.find((n) => n.id === "sponsor")?.label ?? "") && /trust company/i.test(seedText(prepaid)));

  // 9. card-dispute-rege: dispute windows are marked Visa-specific.
  const dispute = FLOW_CATALOG["card-dispute-rege"];
  check("card-dispute-rege seed: chargeback and re-presentment windows are marked Visa-specific with Mastercard differing",
    ["e3", "e8"].every((id) => { const t = dispute.edges.find((e) => e.id === id)?.timing ?? ""; return /Visa/.test(t) && /Mastercard/.test(t); }));

  // 10. rtr-instant-ca: status is dated, not "at time of writing".
  const rtr = FLOW_CATALOG["rtr-instant-ca"];
  check("rtr-instant-ca seed: launch status is dated 'As of September 2026' and never 'at time of writing'",
    /As of September 2026/.test(seedText(rtr)) && !/at time of writing/i.test(seedText(rtr)) && /not (yet )?live/i.test(seedText(rtr)));
}

// ---------------------------------------------------------------------------
// 5b. content/match.ts — matchTerms: element -> glossary chips, whole-word only
// ---------------------------------------------------------------------------

{
  const mkEdge = (o: Partial<FoFEdge>): FoFEdge =>
    ({
      id: "e",
      source: "a",
      target: "b",
      type: "settlement",
      rail: "Interac",
      currency: "CAD",
      direction: "unidirectional",
      ...o,
    }) as FoFEdge;
  const mkNode = (o: Partial<FoFNode>): FoFNode =>
    ({ id: "n", type: "institution", label: "x", ...o }) as FoFNode;
  const slugs = (el: FoFNode | FoFEdge) => matchTerms(el).map((t) => t.slug);

  // Edge type taxonomy: a settlement leg on Interac surfaces the settlement term.
  check(
    'matchTerms: settlement leg (rail Interac) → "settlement"',
    slugs(mkEdge({ type: "settlement", rail: "Interac" })).includes("settlement"),
    `got ${slugs(mkEdge({ type: "settlement", rail: "Interac" })).join(",")}`,
  );
  check(
    'matchTerms: authorization leg → "authorization"',
    slugs(mkEdge({ type: "authorization", label: "Auth hold" })).includes("authorization"),
  );
  check(
    'matchTerms: chargeback leg → "chargeback"',
    slugs(mkEdge({ type: "chargeback", label: "Cardholder dispute" })).includes("chargeback"),
  );
  // Label match independent of type: an interchange fee on a funding leg.
  check(
    'matchTerms: label "Interchange fee" on a funding leg → "interchange"',
    slugs(mkEdge({ type: "funding", label: "Interchange fee" })).includes("interchange"),
  );

  // Node label / subtype matches.
  check('matchTerms: node "Issuer" → "issuer"', slugs(mkNode({ label: "Issuer" })).includes("issuer"));
  check(
    'matchTerms: node "Acme Sponsor Bank" → "sponsor-bank"',
    slugs(mkNode({ label: "Acme Sponsor Bank" })).includes("sponsor-bank"),
  );
  check(
    'matchTerms: node subtype "odfi" → "odfi"',
    slugs(mkNode({ label: "Originating bank", subtype: "odfi" })).includes("odfi"),
  );
  check(
    'matchTerms: node "Correspondent Bank" → "correspondent-bank"',
    slugs(mkNode({ label: "Correspondent Bank" })).includes("correspondent-bank"),
  );

  // WORD-BOUNDARY GUARD: "ach" must NEVER fire inside an unrelated word.
  check(
    'matchTerms: "ach" does NOT match inside "attach"/"co-attach"',
    slugs(mkNode({ label: "Attach machine", subtype: "co-attach" })).length === 0,
    `got ${slugs(mkNode({ label: "Attach machine", subtype: "co-attach" })).join(",")}`,
  );

  // No over-firing on a generic, non-jargon party.
  check(
    'matchTerms: generic "Merchant" node surfaces no chips',
    slugs(mkNode({ label: "Merchant" })).length === 0,
    `got ${slugs(mkNode({ label: "Merchant" })).join(",")}`,
  );

  // Cap: never more than 5 chips, in stable GLOSSARY order.
  check(
    "matchTerms: result is capped at 5",
    matchTerms(mkNode({ label: "Issuer acquirer processor sponsor bank program manager interchange" })).length <= 5,
  );
}
}
