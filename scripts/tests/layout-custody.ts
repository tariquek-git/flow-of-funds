// Unit tests: layout, timeline, overview and custody lenses, audited catalog. Moved verbatim from scripts/test.ts; run by it in order.

import { applyOp, parseOp } from "../../src/lib/schema/ops";
import { FLOW_TOOLS } from "../../src/lib/agent/tools";
import { buildViewEvent } from "../../src/lib/agent/view";
import { validateFlow } from "../../src/lib/schema/validate";
import { applyCustodyDim, buildEdges, CUSTODY_DIM, CUSTODY_DIM_ENDPOINT, edgeLayers, edgeInFocus, fadeOffLensNodes, layoutFlow, layoutFlowLanes, layoutFlowTimeline, parseTimingBucket, visibleEdges } from "../../src/lib/diagram/layout";
import { custodyIds, custodyOf, hasCustodyStory, holdsLine, holdsValue, inferCustodyKind, showsCustodyPlate, treasuryIds, treasuryLegSchedule } from "../../src/lib/diagram/custody";
import { CustodyKindSchema, MoneyKindSchema } from "../../src/lib/schema/flow";
import { FLOW_CATALOG } from "../../src/lib/flows/catalog";
import { check } from "./harness";
import { leg, bucketOrder, custodyLensFlow, dimmed, validBaseFlow } from "./helpers";

export async function run(): Promise<void> {

// edgeLayers: an explicit `layers` tag always wins over the type fallback.
check(
  "edgeLayers: explicit tag wins over type fallback",
  JSON.stringify(edgeLayers(leg("authorization", ["money"]))) === JSON.stringify(["money"]),
);
check(
  "edgeLayers: explicit multi-layer tag preserved verbatim",
  JSON.stringify(edgeLayers(leg("notification", ["money", "message"]))) ===
    JSON.stringify(["money", "message"]),
);
// edgeLayers fallback map: settlement/funding/fee → money.
check("edgeLayers fallback: settlement → money + settlement", JSON.stringify(edgeLayers(leg("settlement"))) === JSON.stringify(["money", "settlement"]));
check("edgeLayers fallback: funding → money", JSON.stringify(edgeLayers(leg("funding"))) === JSON.stringify(["money"]));
check("edgeLayers fallback: fee → money", JSON.stringify(edgeLayers(leg("fee"))) === JSON.stringify(["money"]));
// refund/chargeback → exception.
check("edgeLayers fallback: refund → exception", JSON.stringify(edgeLayers(leg("refund"))) === JSON.stringify(["exception"]));
check("edgeLayers fallback: chargeback → exception", JSON.stringify(edgeLayers(leg("chargeback"))) === JSON.stringify(["exception"]));
// notification/authorization → message.
check("edgeLayers fallback: notification → message", JSON.stringify(edgeLayers(leg("notification"))) === JSON.stringify(["message"]));
check("edgeLayers fallback: authorization → message", JSON.stringify(edgeLayers(leg("authorization"))) === JSON.stringify(["message"]));
// Empty layers array is treated as "no tag" → falls through to the type map.
check(
  "edgeLayers: empty layers[] falls through to type fallback",
  JSON.stringify(edgeLayers(leg("settlement", []))) === JSON.stringify(["money", "settlement"]),
);

// edgeInFocus: lens "all" + null category match everything.
check(
  "edgeInFocus: lens 'all' + null category matches a settlement leg",
  edgeInFocus(leg("settlement"), "all", null) === true,
);
check(
  "edgeInFocus: lens 'all' + null category matches a notification leg",
  edgeInFocus(leg("notification"), "all", null) === true,
);
// Lens + category COMPOSE — both must match.
check(
  "edgeInFocus: 'money' lens + 'settlement' category matches a settlement leg",
  edgeInFocus(leg("settlement"), "money", "settlement") === true,
);
check(
  "edgeInFocus: 'money' lens but WRONG category ('fee') → false",
  edgeInFocus(leg("settlement"), "money", "fee") === false,
);
check(
  "edgeInFocus: right category but WRONG lens ('exception') → false",
  edgeInFocus(leg("settlement"), "exception", "settlement") === false,
);
check(
  "edgeInFocus: 'all' lens still respects a non-null category filter",
  edgeInFocus(leg("settlement"), "all", "fee") === false,
);
check(
  "edgeInFocus: 'money' lens + null category matches any money leg",
  edgeInFocus(leg("settlement"), "money", null) === true,
);
// authorization legs are 'message' layer by fallback — a 'money' lens drops them.
check(
  "edgeInFocus: 'money' lens drops a fallback-message authorization leg",
  edgeInFocus(leg("authorization"), "money", null) === false,
);
// …but an authorization leg explicitly tagged money is kept by the money lens.
check(
  "edgeInFocus: explicit money-tagged authorization leg kept by 'money' lens",
  edgeInFocus(leg("authorization", ["money"]), "money", null) === true,
);

// layoutFlowLanes — the party-swimlane (beginner) view. The invariants that make
// it a faithful SECOND representation: one ROW per party, the edges preserved
// (no fake lifeline points), and the detail dial's edge-filtering honored exactly
// as the dagre path does. (validBaseFlow is a hoisted function declaration below.)
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "bank", type: "institution", label: "Bank" },
    { id: "payee", type: "endpoint", label: "Payee" },
  ];
  f.edges = [
    { id: "e1", source: "payer", target: "bank", type: "transfer", rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 1 },
    { id: "e2", source: "bank", target: "payee", type: "settlement", rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 2 },
  ];
  const { nodes, edges } = layoutFlowLanes(f, "standard");
  const partyNodes = nodes.filter((n) => n.type === "fofNode");
  const bands = nodes.filter((n) => n.id.startsWith("__band-"));

  // One ROW per party: every party node present, and one lane band per party.
  check("lanes: one fofNode per party", partyNodes.length === 3);
  check("lanes: one lane band per party", bands.length === 3);

  // Distinct y per row — each party really is in its own horizontal lane.
  const ys = new Set(partyNodes.map((n) => Math.round(n.position.y)));
  check("lanes: every party gets a distinct lane (distinct y)", ys.size === 3);

  // Edges preserved verbatim (same ids, same endpoints) — no invented lifeline
  // points; the real node→node legs become the cross-row handoffs.
  check("lanes: all edges preserved (count)", edges.length === 2);
  check(
    "lanes: edges keep their real source/target endpoints",
    edges.every((e) => f.edges.some((fe) => fe.id === e.id && fe.source === e.source && fe.target === e.target)),
  );

  // The party that acts first (earliest ordinal) sits in an earlier column (smaller x).
  const payer = partyNodes.find((n) => n.id === "payer")!;
  const payee = partyNodes.find((n) => n.id === "payee")!;
  check("lanes: earlier-ordinal party sits left of a later one (x order)", payer.position.x < payee.position.x);
}

// layoutFlowLanes: overview detail drops message legs, EXACTLY like the dagre
// path (buildEdges is shared) — so the detail dial behaves identically in both views.
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "a", type: "endpoint", label: "Payer" },
    { id: "b", type: "institution", label: "Bank" },
  ];
  f.edges = [
    { id: "m1", source: "a", target: "b", type: "transfer", rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 1 },
    { id: "n1", source: "b", target: "a", type: "notification", rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 2 },
  ];
  const overview = layoutFlowLanes(f, "overview").edges;
  const full = layoutFlowLanes(f, "full").edges;
  check("lanes: overview detail drops the message (notification) leg", overview.length === 1 && overview[0].id === "m1");
  check("lanes: full detail keeps the message leg", full.length === 2);
}

// layoutFlowLanes: declared swimlanes order the rows (parties inherit lane order),
// while per-party rows are still one-per-party.
{
  const f = validBaseFlow();
  f.swimlanes = [
    { id: "lane-bank", label: "Bank", orientation: "horizontal", order: 0 },
    { id: "lane-customer", label: "Customer", orientation: "horizontal", order: 1 },
  ];
  f.nodes = [
    { id: "payer", type: "endpoint", label: "Payer", swimlaneId: "lane-customer" },
    { id: "bank", type: "institution", label: "Bank", swimlaneId: "lane-bank" },
  ];
  f.edges = [
    { id: "e1", source: "payer", target: "bank", type: "transfer", rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 1 },
  ];
  const partyNodes = layoutFlowLanes(f, "standard").nodes.filter((n) => n.type === "fofNode");
  const bank = partyNodes.find((n) => n.id === "bank")!;
  const payer = partyNodes.find((n) => n.id === "payer")!;
  // lane-bank has order 0, so the bank row sits ABOVE the customer row even though
  // the customer (payer) acts first by ordinal — declared swimlanes win.
  check("lanes: declared swimlane order ranks rows (bank above customer)", bank.position.y < payer.position.y);
}

// 0 (instant / real-time / message zone): case variants + the T+0 exchange leg.
for (const [t, why] of [
  ["Real-time", "Real-time"],
  ["real-time", "real-time"],
  ["instant", "instant"],
  ["Seconds", "Seconds"],
  ["seconds", "seconds"],
  ["Real-time gross", "Real-time gross"],
  ["T+0 exchange", "T+0 exchange"],
  ["Minutes", "Minutes"],
] as const) {
  check(`parseTimingBucket: "${t}" → instant (0) [${why}]`, bucketOrder(t) === 0, `got ${bucketOrder(t)}`);
}

// 1 (same day).
for (const t of ["Same day", "same-day net cycle", "Settlement date (T+1 or Same Day ACH)"]) {
  check(`parseTimingBucket: "${t}" → same-day (1)`, bucketOrder(t) === 1, `got ${bucketOrder(t)}`);
}

// 2 (T+1 / next business day): end-of-day + bare batch + effective-date.
for (const t of [
  "T+1 net settlement",
  "Next business day (net)",
  "Effective date (next-day or Same Day ACH)",
  "T+0 end-of-day batch",
  "Batch",
]) {
  check(`parseTimingBucket: "${t}" → T+1/next-day (2)`, bucketOrder(t) === 2, `got ${bucketOrder(t)}`);
}

// 3 (T+2): the T+1-T+2 range buckets at its LATER edge; both hyphen + en-dash forms.
for (const t of ["T+1-T+2", "T+1-T+2 batch payout", "T+1–T+2", "T+1–T+2 batch payout"]) {
  check(`parseTimingBucket: "${t}" → T+2 (3)`, bucketOrder(t) === 3, `got ${bucketOrder(t)}`);
}
// REGRESSION GUARD: "Payout schedule (T+2 or batch)" (the real payfac sub-merchant
// leg in catalog.ts) carries an explicit T+2, so the T+2 block must win over both
// the Days "payout schedule" keyword and the T+1 "batch" keyword it also contains.
check(
  'parseTimingBucket: "Payout schedule (T+2 or batch)" → T+2 (3)',
  bucketOrder("Payout schedule (T+2 or batch)") === 3,
  `got ${bucketOrder("Payout schedule (T+2 or batch)")}`,
);

// 4 (days / exception bucket): return windows, post-finality, multi-day, program agreement.
for (const t of [
  "Per return code window",
  "after finality",
  "instant, post-finality",
  "≤60 calendar days of statement (to limit liability)",
  "≤10 business days (Reg E)",
  "Per program agreement",
  "Up to 30 days",
]) {
  check(`parseTimingBucket: "${t}" → days/exception (4)`, bucketOrder(t) === 4, `got ${bucketOrder(t)}`);
}

// Fallbacks: no timing, empty/whitespace, and an unrecognized phrase all → instant zone (0).
check("parseTimingBucket: undefined timing → instant fallback (0)", bucketOrder(undefined) === 0);
check("parseTimingBucket: empty string → instant fallback (0)", bucketOrder("") === 0);
check("parseTimingBucket: whitespace-only → instant fallback (0)", bucketOrder("   ") === 0);
check(
  "parseTimingBucket: unknown phrase → instant fallback (0)",
  bucketOrder("whenever the gnomes feel like it") === 0,
  `got ${bucketOrder("whenever the gnomes feel like it")}`,
);
// The bucket is monotonic: instant sits strictly left of settlement.
check(
  "parseTimingBucket: instant order < T+2 order (axis reads left=feels-instant, right=settles)",
  parseTimingBucket("instant").order < parseTimingBucket("T+1-T+2").order,
);

// layoutFlowTimeline (the time-axis view). Invariants: a position for EVERY node
// and EVERY edge, edges preserved verbatim (shared buildEdges), and x ordered by
// settlement timing so an instant leg's party sits LEFT of a T+2 leg's party.
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "bank", type: "institution", label: "Bank" },
    { id: "payee", type: "endpoint", label: "Payee" },
  ];
  f.edges = [
    // Customer-facing auth feels instant.
    { id: "e1", source: "payer", target: "bank", type: "authorization", rail: "Visa", currency: "USD", direction: "unidirectional", ordinal: 1, timing: "Real-time" },
    // The money actually settles two days later.
    { id: "e2", source: "bank", target: "payee", type: "settlement", rail: "Visa", currency: "USD", direction: "unidirectional", ordinal: 2, timing: "T+1-T+2 batch payout" },
  ];
  const { nodes, edges } = layoutFlowTimeline(f, "standard");
  const partyNodes = nodes.filter((n) => n.type === "fofNode");
  const timeBands = nodes.filter((n) => n.id.startsWith("__timeband-"));

  // A position for EVERY node (every party rendered) and EVERY edge preserved.
  check("timeline: a position for every party node", partyNodes.length === 3);
  check(
    "timeline: every party node has a finite x/y position",
    partyNodes.every((n) => Number.isFinite(n.position.x) && Number.isFinite(n.position.y)),
  );
  check("timeline: all edges preserved (count)", edges.length === 2);
  check(
    "timeline: edges keep their real source/target endpoints",
    edges.every((e) => f.edges.some((fe) => fe.id === e.id && fe.source === e.source && fe.target === e.target)),
  );

  // x reads as the settlement-time axis: the instant-anchored party (payer) sits
  // strictly LEFT of the party that only appears on a T+2 settlement leg (payee).
  const payer = partyNodes.find((n) => n.id === "payer")!;
  const payee = partyNodes.find((n) => n.id === "payee")!;
  check(
    "timeline: instant-leg party sits left of a T+2 settlement party (x order = time)",
    payer.position.x < payee.position.x,
    `payer.x=${payer.position.x} payee.x=${payee.position.x}`,
  );

  // Labeled time-bucket bands render for the buckets in use (Instant + T+2 here),
  // so the axis is self-explaining.
  check("timeline: renders a labeled band per used bucket", timeBands.length >= 2);
  const labels = timeBands.map((b) => (b.data as { label: string }).label);
  check("timeline: bands carry the bucket headings", labels.includes("Instant") && labels.includes("T+2"), labels.join(","));
}

// layoutFlowTimeline: detail dial behaves identically to the other views, so
// overview drops message legs (buildEdges is shared).
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "a", type: "endpoint", label: "Payer" },
    { id: "b", type: "institution", label: "Bank" },
  ];
  f.edges = [
    { id: "m1", source: "a", target: "b", type: "transfer", rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 1, timing: "instant" },
    { id: "n1", source: "b", target: "a", type: "notification", rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 2, timing: "instant" },
  ];
  const overview = layoutFlowTimeline(f, "overview").edges;
  const full = layoutFlowTimeline(f, "full").edges;
  check("timeline: overview detail drops the message (notification) leg", overview.length === 1 && overview[0].id === "m1");
  check("timeline: full detail keeps the message leg", full.length === 2);
}

// layoutFlowTimeline: a leg with NO timing still gets a node position (instant zone),
// so an untimed flow never loses a party.
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "a", type: "endpoint", label: "Payer" },
    { id: "b", type: "institution", label: "Bank" },
  ];
  f.edges = [
    { id: "e1", source: "a", target: "b", type: "transfer", rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 1 },
  ];
  const partyNodes = layoutFlowTimeline(f, "standard").nodes.filter((n) => n.type === "fofNode");
  check("timeline: untimed flow still positions every party (instant zone)", partyNodes.length === 2);
}

// ---------------------------------------------------------------------------
// 4b2. overview floor — Simple never degenerates. For EVERY audited seed in
// FLOW_CATALOG, the "overview" detail (the Simple dial position) must still
// tell the money story: at least 2 visible legs and at least 3 non-ghosted
// parties. Uses the exact functions the app renders with (visibleEdges for the
// leg set, layoutFlow's ghosting for the parties) so this floor can't drift
// from what users actually see.
// ---------------------------------------------------------------------------
for (const [seedId, seedFlow] of Object.entries(FLOW_CATALOG)) {
  const legs = visibleEdges(seedFlow, "overview", null);
  const { nodes } = layoutFlow(seedFlow, "overview");
  const visibleParties = nodes.filter(
    (n) => n.type === "fofNode" && !(n.data as { _ghosted?: boolean })._ghosted,
  );
  check(
    `overview floor: Simple never degenerates — ${seedId} keeps >= 2 edges`,
    legs.length >= 2,
    `got ${legs.length} visible edge(s)`,
  );
  check(
    `overview floor: Simple never degenerates — ${seedId} keeps >= 3 non-ghosted nodes`,
    visibleParties.length >= 3,
    `got ${visibleParties.length} non-ghosted node(s)`,
  );
}

// ---------------------------------------------------------------------------
// 4b2a. custody floor — "Where it sits" is offered EXACTLY when it lights
// something up, in EITHER of the two ways it can. Every custody control (the
// toolbar pills, the desktop legend row, the mobile segments) gates on
// hasCustodyStory(); this pins that helper to the thing users actually see, by
// running the real buildEdges focus pass over every seed and counting the
// authored custody plates the lens stamps, then asserting the gate agrees with
// their union. It fails in BOTH directions, which is the point:
//  - too loose, and a flow that owns a treasury node nothing authored and only
//    MESSAGE legs reach gets offered a lens that dims the entire canvas over
//    plates with nothing to say, while the caption still describes it;
//  - too tight, and a seed whose ONLY treasury leg is a message leg has its
//    AUTHORED holder/beneficiary/finality text made unreachable — the plate is
//    stamped only under this lens, so gating the lens away hides the content.
//    sepa-instant-eu is exactly that seed, and the second check below pins it
//    for every seed rather than by name.
// Uses "full" detail so the floor is about the flow, not the Labels dial.
// ---------------------------------------------------------------------------
for (const [seedId, seedFlow] of Object.entries(FLOW_CATALOG)) {
  const focused = (buildEdges(seedFlow, "full", null, "custody") as Array<{
    data?: { _dimmed?: boolean };
  }>).filter((e) => !e.data?._dimmed).length;
  const treasury = new Set(treasuryIds(seedFlow));
  const plates = seedFlow.nodes.filter(
    (n) => treasury.has(n.id) && custodyOf(n).authored !== null,
  ).length;
  check(
    `custody floor: ${seedId} offers "Where it sits" only when it shows a leg or a plate`,
    hasCustodyStory(seedFlow) === (focused > 0 || plates > 0),
    `hasCustodyStory=${hasCustodyStory(seedFlow)} but ${focused} focused leg(s) and ${plates} authored plate(s)`,
  );
  check(
    `custody floor: ${seedId} never hides authored custody behind the gate`,
    plates === 0 || hasCustodyStory(seedFlow),
    `${plates} authored custody plate(s) are unreachable — the lens is not offered`,
  );
}

// The concrete regression the union above exists for, pinned by name so a future
// re-tightening of the gate names its victim. sepa-instant-eu authors a full
// custody block on eurosystem-settlement (holder, beneficiary, finality, in
// central-bank money) and reaches it ONLY via e5, layered ["message"].
{
  const sepa = FLOW_CATALOG["sepa-instant-eu"];
  const dca = sepa.nodes.find((n) => n.id === "eurosystem-settlement")!;
  const moneyLegsToTreasury = sepa.edges.filter(
    (e) =>
      edgeLayers(e).includes("money") &&
      (e.source === "eurosystem-settlement" || e.target === "eurosystem-settlement"),
  ).length;
  check("sepa-instant-eu: the DCA is a treasury node", dca.type === "treasury");
  check(
    "sepa-instant-eu: the DCA carries authored custody (holder text lives only on the plate)",
    custodyOf(dca).authored?.holder?.startsWith("Eurosystem") === true,
  );
  // 2026-09-30 launch review: the settlement money legs now terminate AT the
  // declared venue (payer PSP -> TIPS DCA -> payee PSP), per the house rule that
  // a declared settlement venue is never bypassed. The custody gate must still
  // be offered, now for both reasons (plate + focused legs).
  check(
    "sepa-instant-eu: both settlement money legs terminate at the DCA venue",
    moneyLegsToTreasury === 2,
    `got ${moneyLegsToTreasury} money leg(s)`,
  );
  check(
    'sepa-instant-eu: "Where it sits" is offered, so the authored block stays reachable',
    hasCustodyStory(sepa),
  );
}

// ---------------------------------------------------------------------------
// 4b3. diagram/custody.ts — the custody lens core ("Where it sits"). custodyOf:
// authored custody wins and stays verbatim; the keyword fallback may suggest
// `kind` ONLY (a chip), structurally never holder/atRisk/protection — so
// deposit-insurance text can only come from an authored `protection` field.
// treasuryLegSchedule: dwell windows from money-leg ordinals, hidden (not
// guessed) whenever ordinal coverage is incomplete.
// ---------------------------------------------------------------------------

// custodyOf precedence: an authored custody object is returned verbatim, and an
// authored `kind` suppresses the keyword guess even when the label screams a
// DIFFERENT kind.
{
  const v = custodyOf({
    label: "FBO omnibus account",
    description: "Pooled for benefit of sub-merchants",
    custody: {
      holder: "Sponsor bank",
      beneficiary: "Sub-merchants, pooled",
      kind: "bank-owned",
      atRisk: "Acquirer until T+2",
      protection: "CDIC-insured up to $100k per depositor",
    },
  });
  check("custodyOf: authored custody returned verbatim (holder)", v.authored?.holder === "Sponsor bank");
  check("custodyOf: authored custody returned verbatim (protection)", v.authored?.protection === "CDIC-insured up to $100k per depositor");
  check(
    "custodyOf: authored kind wins — no keyword guess offered despite an FBO label",
    v.authored?.kind === "bank-owned" && v.inferredKind === null,
    `inferredKind=${v.inferredKind}`,
  );
}

// Authored custody WITHOUT a kind: authored fields stand, and the heuristic may
// fill only the kind chip gap (in its own clearly-a-guess slot).
{
  const v = custodyOf({
    label: "FBO account at sponsor bank",
    custody: { holder: "Sponsor bank" },
  });
  check("custodyOf: partial authored custody preserved", v.authored?.holder === "Sponsor bank");
  check("custodyOf: heuristic fills only the missing kind chip", v.inferredKind === "fbo-custodial");
  check(
    "custodyOf: heuristic never invents protection/atRisk (authored carries none)",
    v.authored?.protection === undefined && v.authored?.atRisk === undefined,
  );
}

// Heuristic limits: a label mentioning FDIC/CDIC must NOT surface any authored
// custody (insurance text renders only from an authored `protection` field) —
// the keyword path can produce a kind chip at most.
{
  const v = custodyOf({
    label: "FDIC-insured FBO account",
    description: "CDIC coverage applies",
  });
  check("custodyOf: insurance keywords never fabricate authored custody", v.authored === null);
  check("custodyOf: insurance keywords may still chip the kind", v.inferredKind === "fbo-custodial");
}

// An empty (or all-blank) authored custody object carries no claims — it
// degrades exactly like a missing field, and the chip heuristic still applies.
{
  const empty = custodyOf({ label: "Prefunded settlement pool", custody: {} });
  check("custodyOf: empty custody object degrades to not-authored", empty.authored === null);
  check("custodyOf: empty custody object still allows the kind chip", empty.inferredKind === "prefunded");
  const blank = custodyOf({ label: "Nostro account", custody: { holder: "  " } });
  check("custodyOf: all-blank custody object degrades to not-authored", blank.authored === null);
}

// No authored custody + no keyword match: both slots null (the view renders
// "custody: not specified", never an invented claim).
{
  const v = custodyOf({ label: "Acquirer", description: "Processes card payments" });
  check("custodyOf: unmatched node yields no authored custody and no chip", v.authored === null && v.inferredKind === null);
}

// inferCustodyKind keyword table: order + conservatism.
check(
  "inferCustodyKind: 'Reserve Bank of India' resolves central-bank, not reserve-collateral",
  inferCustodyKind({ label: "Reserve Bank of India settlement account" }) === "central-bank",
);
check(
  "inferCustodyKind: description-only signal works (omnibus)",
  inferCustodyKind({ label: "Scheme pool", description: "A pooled omnibus account" }) === "omnibus",
);
check(
  "inferCustodyKind: case-insensitive prefunded variants",
  inferCustodyKind({ label: "Pre-Funded position" }) === "prefunded" &&
    inferCustodyKind({ label: "prefunded position" }) === "prefunded",
);
check("inferCustodyKind: nostro", inferCustodyKind({ label: "USD Nostro at correspondent" }) === "nostro");
check("inferCustodyKind: wallet", inferCustodyKind({ label: "Consumer wallet balance" }) === "wallet");
check(
  "inferCustodyKind: conservative — a plain bank label gets NO chip",
  inferCustodyKind({ label: "Issuing bank" }) === null,
);

// treasuryIds: only treasury-typed nodes.
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "pool", type: "treasury", label: "Settlement pool" },
    { id: "bank", type: "institution", label: "Bank" },
  ];
  f.edges = [
    { id: "e1", source: "payer", target: "pool", type: "funding", rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 1 },
  ];
  check("treasuryIds: returns exactly the treasury nodes", treasuryIds(f).join(",") === "pool");
}

// hasCustodyStory: the gate every custody control uses, pinned on synthetic
// flows so it holds independently of what the seed catalog happens to contain.
// Two independent sufficient conditions, one hard floor (no treasury = no lens).
{
  const noTreasury = validBaseFlow();
  noTreasury.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "bank", type: "institution", label: "Bank" },
  ];
  noTreasury.edges = [
    { id: "e1", source: "payer", target: "bank", type: "transfer", layers: ["money"], rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 1 },
  ];
  check("hasCustodyStory: no treasury node means no lens, whatever the legs say", !hasCustodyStory(noTreasury));

  // Money leg into a treasury node, nothing authored: the lens focuses legs.
  const moneyLeg = validBaseFlow();
  moneyLeg.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "pool", type: "treasury", label: "Settlement pool" },
  ];
  moneyLeg.edges = [
    { id: "e1", source: "payer", target: "pool", type: "funding", layers: ["money"], rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 1 },
  ];
  check("hasCustodyStory: a money leg touching a treasury node offers the lens", hasCustodyStory(moneyLeg));

  // Treasury node reached ONLY by a message leg and authoring nothing: the lens
  // would dim every leg over a plate with nothing to say. Stay hidden.
  const messageOnly = validBaseFlow();
  messageOnly.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "pool", type: "treasury", label: "Settlement pool" },
  ];
  messageOnly.edges = [
    { id: "e1", source: "payer", target: "pool", type: "clearing", layers: ["message"], rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: 1 },
  ];
  check("hasCustodyStory: a message-only, unauthored treasury node stays hidden", !hasCustodyStory(messageOnly));

  // Same shape, but the treasury node AUTHORS custody. The plate renders only
  // under this lens, so the gate must open or the authored text is unreachable.
  const authored = validBaseFlow();
  authored.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "pool", type: "treasury", label: "Settlement pool", custody: { holder: "Central bank, on the PSPs' books" } },
  ];
  authored.edges = messageOnly.edges;
  check(
    "hasCustodyStory: authored custody alone opens the lens on a message-only treasury node",
    hasCustodyStory(authored),
  );

  // ...but an EMPTY authored object carries no claims (custodyOf degrades it to
  // null), so it must NOT open the gate on its own.
  const blank = validBaseFlow();
  blank.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "pool", type: "treasury", label: "Settlement pool", custody: { holder: "  " } },
  ];
  blank.edges = messageOnly.edges;
  check("hasCustodyStory: a blank custody object does not open the lens", !hasCustodyStory(blank));

  check("hasCustodyStory: null/undefined flow is never a custody story", !hasCustodyStory(null) && !hasCustodyStory(undefined));
}

// Custody on any box that holds the money (Stage 0, 2026-10-04): the prompt
// puts an FBO on the sponsor bank's own box (kind fbo-custodial), so the lens
// must count and plate THAT box, not only treasury nodes. A switch whose
// custody only says it holds nothing gets a plate but is not a place value rests.
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "user", type: "endpoint", label: "Payout user" },
    { id: "fintech", type: "intermediary", label: "Fintech" },
    {
      id: "sponsor",
      type: "institution",
      label: "Sponsor bank (ODFI)",
      custody: { kind: "fbo-custodial", holder: "Sponsor bank", beneficiary: "Fintech users, pooled" },
    },
    { id: "nacha", type: "institution", label: "Nacha", custody: { holder: "No funds (routes messages only)" } },
    { id: "rdfi", type: "institution", label: "User's bank (RDFI)" },
  ];
  f.edges = [
    { id: "e1", source: "fintech", target: "sponsor", type: "authorization", layers: ["message"], rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 1 },
    { id: "e2", source: "sponsor", target: "rdfi", type: "settlement", layers: ["money", "settlement"], rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 2 },
    { id: "e3", source: "rdfi", target: "user", type: "funding", layers: ["money"], rail: "Book transfer", currency: "USD", direction: "unidirectional", ordinal: 3 },
  ];
  const byId = (id: string) => f.nodes.find((n) => n.id === id)!;
  check("custody: a sponsor bank carrying its FBO holds value", holdsValue(byId("sponsor")));
  check("custody: a 'no funds' switch block is not a place value rests", !holdsValue(byId("nacha")));
  check("custody: a bank with no custody does not hold value by type alone", !holdsValue(byId("rdfi")));
  check("custody: plates on the FBO bank and the 'no funds' switch, not on unauthored banks", showsCustodyPlate(byId("sponsor")) && showsCustodyPlate(byId("nacha")) && !showsCustodyPlate(byId("rdfi")));
  // 2026-10-06: the default view shows who holds the money on the card itself.
  check(
    "custody: the in-card holds line shows on the FBO bank only (never a 'no funds' switch, an unauthored bank or an endpoint)",
    holdsLine(byId("sponsor")) !== null &&
      holdsLine(byId("nacha")) === null &&
      holdsLine(byId("rdfi")) === null &&
      holdsLine({ type: "endpoint", label: "Sender", custody: { holder: "Sender's bank", beneficiary: "Sender" } }) === null &&
      holdsLine({ type: "institution", label: "Bank", custody: {} }) === null,
  );
  check("custody: custodyIds is exactly the FBO bank", custodyIds(f).join(",") === "sponsor");
  check("hasCustodyStory: an FBO on a sponsor bank opens the lens with no treasury node", hasCustodyStory(f));
  const onlySwitch = validBaseFlow();
  onlySwitch.nodes = [f.nodes[0], f.nodes[3], f.nodes[4]];
  onlySwitch.edges = [];
  check("hasCustodyStory: a lone 'no funds' block is not a custody story", !hasCustodyStory(onlySwitch));
  const lensEdges = buildEdges(f, "standard", null, "custody");
  const lit = lensEdges.filter((e) => !(e.data as { _dimmed?: boolean } | undefined)?._dimmed).map((e) => e.id);
  check("custody lens: the money leg out of the FBO bank is in focus", lit.includes("e2"), lit.join(","));
}

// treasuryLegSchedule: dwell window = lowest in-ordinal money leg → highest
// out-ordinal money leg, timing strings passed through VERBATIM.
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "pool", type: "treasury", label: "Settlement pool" },
    { id: "payee", type: "endpoint", label: "Payee" },
  ];
  f.edges = [
    { id: "in1", source: "payer", target: "pool", type: "funding", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 1, timing: "T+1" },
    { id: "in2", source: "payer", target: "pool", type: "settlement", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 3, timing: "T+2" },
    { id: "out1", source: "pool", target: "payee", type: "settlement", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 5, timing: "Same day" },
    { id: "out2", source: "pool", target: "payee", type: "funding", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 9, timing: "end of day" },
  ];
  const sched = treasuryLegSchedule(f);
  const dwell = sched.get("pool");
  check("treasuryLegSchedule: computes a window for a covered treasury node", dwell !== undefined);
  check(
    "treasuryLegSchedule: firstIn is the LOWEST in-ordinal money leg",
    dwell?.firstIn.edgeId === "in1" && dwell?.firstIn.ordinal === 1,
    `got ${dwell?.firstIn.edgeId} @ ${dwell?.firstIn.ordinal}`,
  );
  check(
    "treasuryLegSchedule: lastOut is the HIGHEST out-ordinal money leg",
    dwell?.lastOut.edgeId === "out2" && dwell?.lastOut.ordinal === 9,
    `got ${dwell?.lastOut.edgeId} @ ${dwell?.lastOut.ordinal}`,
  );
  check(
    "treasuryLegSchedule: timing strings verbatim (no bucketing, no rewording)",
    dwell?.firstIn.timing === "T+1" && dwell?.lastOut.timing === "end of day",
  );
  check("treasuryLegSchedule: non-treasury nodes never appear", !sched.has("payer") && !sched.has("payee"));
}

// Hide-when-uncovered: ONE un-ordinaled money leg touching the node hides its
// window (it could be the true first-in / last-out — never guess).
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "pool", type: "treasury", label: "Settlement pool" },
    { id: "payee", type: "endpoint", label: "Payee" },
  ];
  f.edges = [
    { id: "in1", source: "payer", target: "pool", type: "funding", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 1, timing: "T+1" },
    { id: "out1", source: "pool", target: "payee", type: "settlement", rail: "ACH", currency: "USD", direction: "unidirectional", timing: "Same day" }, // no ordinal
  ];
  check("treasuryLegSchedule: an un-ordinaled money leg hides the node's window", !treasuryLegSchedule(f).has("pool"));
}

// Hide-when-uncovered: money legs on only ONE side (in but no out) yield nothing.
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "pool", type: "treasury", label: "Settlement pool" },
  ];
  f.edges = [
    { id: "in1", source: "payer", target: "pool", type: "funding", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 1 },
  ];
  check("treasuryLegSchedule: in-only coverage yields no window", !treasuryLegSchedule(f).has("pool"));
}

// Message legs neither count toward the window NOR break coverage: an
// un-ordinaled notification touching the pool is ignored, and an authorization
// leg explicitly tagged layers:["money"] IS counted (edgeLayers is the shared
// story-layer definition).
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "pool", type: "treasury", label: "Settlement pool" },
    { id: "payee", type: "endpoint", label: "Payee" },
  ];
  f.edges = [
    { id: "in1", source: "payer", target: "pool", type: "authorization", layers: ["money"], rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 2, timing: "Real-time" },
    { id: "out1", source: "pool", target: "payee", type: "settlement", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 4, timing: "T+1" },
    { id: "n1", source: "pool", target: "payer", type: "notification", rail: "ACH", currency: "USD", direction: "unidirectional" }, // message, no ordinal
  ];
  const dwell = treasuryLegSchedule(f).get("pool");
  check("treasuryLegSchedule: un-ordinaled MESSAGE leg does not break coverage", dwell !== undefined);
  check(
    "treasuryLegSchedule: money-tagged authorization leg counts as the in-leg",
    dwell?.firstIn.edgeId === "in1" && dwell?.lastOut.edgeId === "out1",
    `got in=${dwell?.firstIn.edgeId} out=${dwell?.lastOut.edgeId}`,
  );
}

// A flow with no treasury nodes yields an empty schedule (nothing invented).
{
  const f = validBaseFlow();
  check("treasuryLegSchedule: no treasury nodes → empty schedule", treasuryLegSchedule(f).size === 0);
}

// Schema: the custody object rides NodeSchema (optional — legacy flows and all
// seeds still validate) and survives the op path first-class (NodePayload omits
// only position/metadata, so add_node carries custody with ZERO protocol changes).
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "a", type: "endpoint", label: "Payer" },
    {
      id: "pool",
      type: "treasury",
      label: "FBO pool",
      custody: { holder: "Sponsor bank", kind: "fbo-custodial", moneyKind: "commercial", protection: "FDIC pass-through, if requirements met" },
    },
  ];
  f.edges = [
    { id: "e1", source: "a", target: "pool", type: "funding", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 1 },
  ];
  const res = validateFlow(f);
  check("schema: a node with authored custody validates", res.ok, res.ok ? "" : res.errors.join("; "));

  const op = parseOp("add_node", {
    id: "pool2",
    type: "treasury",
    label: "Reserve pool",
    custody: { kind: "prefunded", atRisk: "PSP until settlement" },
  });
  check("ops: add_node accepts a custody payload (first-class, not metadata)", op !== null);
  const applied = op ? applyOp(f, op) : f;
  const pool2 = applied.nodes.find((n) => n.id === "pool2");
  check(
    "ops: custody survives applyOp verbatim",
    pool2?.custody?.kind === "prefunded" && pool2?.custody?.atRisk === "PSP until settlement",
  );
  const bad = parseOp("add_node", {
    id: "pool3",
    type: "treasury",
    label: "Bad pool",
    custody: { kind: "made-up-kind" },
  });
  check("ops: add_node rejects an unknown custody kind", bad === null);
}

// Custody focus: money legs touching the treasury pool stay bright; a money leg
// that bypasses the pool and a message leg touching it both dim.
{
  const edges = buildEdges(custodyLensFlow(), "standard", null, "custody");
  check("custody lens: money leg INTO the treasury pool is focused", !dimmed(edges, "m1"));
  check("custody lens: money leg OUT of the treasury pool is focused", !dimmed(edges, "m2"));
  check("custody lens: money leg bypassing the pool dims", dimmed(edges, "m3"));
  check("custody lens: fee (money) leg touching the pool is focused", !dimmed(edges, "f1"));
  check("custody lens: MESSAGE leg touching the pool dims (money-layer only)", dimmed(edges, "msg1"));
  check(
    "custody lens: every leg still renders (dimmed, never removed)",
    edges.length === custodyLensFlow().edges.length,
    `got ${edges.length}`,
  );
}

// Off-lens fade (2026-10-02): under the default Money + Settlement layers a
// party whose legs are all messages (a card network's switch) fades with them;
// endpoints, lit parties and leg-less context nodes stay; no lens, no change.
{
  const f = validBaseFlow();
  f.nodes = [
    { id: "holder", type: "endpoint", label: "Cardholder" },
    { id: "iss", type: "institution", label: "Issuer" },
    { id: "net", type: "institution", label: "Card network" },
    { id: "acq", type: "institution", label: "Acquirer" },
    { id: "merchant", type: "endpoint", label: "Merchant" },
    { id: "reg", type: "institution", label: "Regulator" },
  ];
  f.edges = [
    { id: "a1", source: "acq", target: "net", type: "authorization", rail: "Card network", currency: "USD", direction: "unidirectional", ordinal: 1 },
    { id: "a2", source: "net", target: "iss", type: "authorization", rail: "Card network", currency: "USD", direction: "unidirectional", ordinal: 2 },
    { id: "s1", source: "iss", target: "acq", type: "settlement", rail: "Card network", currency: "USD", direction: "unidirectional", ordinal: 3 },
    { id: "p1", source: "acq", target: "merchant", type: "funding", rail: "Book transfer / ledger", currency: "USD", direction: "unidirectional", ordinal: 4 },
    { id: "h1", source: "holder", target: "merchant", type: "authorization", rail: "Card network", currency: "USD", direction: "unidirectional", ordinal: 5 },
  ];
  const nodes = layoutFlow({ ...f, swimlanes: [] }, "standard").nodes;
  const off = (ns: typeof nodes, id: string) => !!(ns.find((n) => n.id === id)?.data as { _offLens?: boolean } | undefined)?._offLens;
  const money = fadeOffLensNodes(nodes, buildEdges(f, "standard", null, ["money", "settlement"]), f);
  check("off-lens fade: a messages-only card network fades under Money + Settlement", off(money, "net"));
  check("off-lens fade: issuer and acquirer on the money path stay lit", !off(money, "iss") && !off(money, "acq"));
  check("off-lens fade: an endpoint with only a message leg never fades", !off(money, "holder"));
  check("off-lens fade: a leg-less context node is left alone", !off(money, "reg"));
  check("off-lens fade: the Messages lens lights the network again", !off(fadeOffLensNodes(nodes, buildEdges(f, "standard", null, ["message"]), f), "net"));
  check("off-lens fade: no lens, same array (no re-render)", fadeOffLensNodes(nodes, buildEdges(f, "standard", null, "all"), f) === nodes);
}

// Custody composes with the legend-category focus exactly like the story lenses:
// custody + "fee" leaves ONLY the treasury-touching fee leg bright.
{
  const edges = buildEdges(custodyLensFlow(), "standard", "fee", "custody");
  check("custody lens × fee focus: treasury fee leg stays bright", !dimmed(edges, "f1"));
  check("custody lens × fee focus: treasury settlement leg dims", dimmed(edges, "m2"));
  check("custody lens × fee focus: non-treasury money leg dims", dimmed(edges, "m3"));
}

// Even at overview detail, the custody lens keeps the full leg set (a lens shows
// every leg so its story reads complete; the dim carries the focus).
{
  const edges = buildEdges(custodyLensFlow(), "overview", null, "custody");
  check(
    "custody lens: overview detail still renders every leg",
    edges.length === custodyLensFlow().edges.length,
    `got ${edges.length}`,
  );
}

// A flow with NO treasury node: nothing matches the custody focus, but every
// leg still renders (dim = honest "no custody accounts drawn here", never a
// hidden diagram).
{
  const f = validBaseFlow();
  const edges = buildEdges(f, "standard", null, "custody");
  check(
    "custody lens: treasury-less flow dims all legs but renders them all",
    edges.length === f.edges.length && f.edges.every((e) => dimmed(edges, e.id)),
  );
}

// edgeInFocus alone cannot know treasury adjacency, so "custody" is the
// conservative no-match there (buildEdges owns the real test) — de-emphasize,
// never remove.
check(
  "edgeInFocus: 'custody' lens is a conservative no-match without flow context",
  edgeInFocus({ type: "settlement" }, "custody", null) === false,
);

// applyCustodyDim through the layout path: treasury full-strength, endpoints at
// the never-ghost floor (0.75), other parties at the shipped dim (0.12) — and
// positions identical to the lens-free layout (decoration only, no re-layout).
{
  const f = custodyLensFlow();
  const plain = layoutFlow(f, "standard");
  const custody = layoutFlow(f, "standard", null, "custody");
  const dimOf = (id: string): number | undefined =>
    (custody.nodes.find((n) => n.id === id)?.data as { _custodyDim?: number } | undefined)
      ?._custodyDim;
  check("applyCustodyDim: treasury node carries NO dim", dimOf("pool") === undefined);
  check(
    "applyCustodyDim: endpoints held at the never-ghost floor",
    dimOf("payer") === CUSTODY_DIM_ENDPOINT && dimOf("payee") === CUSTODY_DIM_ENDPOINT,
  );
  check(
    "applyCustodyDim: non-treasury infrastructure drops to the shipped dim",
    dimOf("psp") === CUSTODY_DIM && dimOf("bank") === CUSTODY_DIM,
  );
  check(
    "applyCustodyDim: positions byte-identical to the lens-free layout",
    JSON.stringify(custody.nodes.map((n) => [n.id, n.position])) ===
      JSON.stringify(plain.nodes.map((n) => [n.id, n.position])),
  );
  check(
    "applyCustodyDim: a non-custody lens returns the SAME array (identity, no churn)",
    applyCustodyDim(plain.nodes, "money") === plain.nodes &&
      applyCustodyDim(plain.nodes, "all") === plain.nodes,
  );
  check(
    "applyCustodyDim: lens-free layout carries no custody dim",
    plain.nodes.every(
      (n) => (n.data as { _custodyDim?: number } | undefined)?._custodyDim === undefined,
    ),
  );
}

// set_view plumbing: the server-side whitelist accepts lens "custody" (so an
// agent custody view event survives to the client), and the cached tool schema
// offers it to the model.
check(
  "buildViewEvent: accepts lens 'custody'",
  buildViewEvent('{"lens":"custody"}').lens === "custody",
);
{
  const setView = FLOW_TOOLS.find((t) => (t as { name: string }).name === "set_view") as
    | { input_schema: { properties: Record<string, { enum?: string[] }> } }
    | undefined;
  check(
    "set_view tool: lens enum includes 'custody'",
    !!setView?.input_schema.properties.lens?.enum?.includes("custody"),
  );
  const addNode = FLOW_TOOLS.find((t) => (t as { name: string }).name === "add_node") as
    | { input_schema: { properties: Record<string, unknown> } }
    | undefined;
  check(
    "add_node tool: exposes the custody object so the model can author it",
    !!addNode && "custody" in addNode.input_schema.properties,
  );
}

// ---------------------------------------------------------------------------
// 4b5. flows/catalog.ts — the AUDITED custody blocks ("Where it sits" content).
// Catalog-wide integrity, enforced for every authored custody block, present
// and future:
//   (a) `kind` / `moneyKind` are valid enum members and `holder`, when present,
//       is non-blank (an all-blank block would degrade to "not specified" and
//       silently waste the authorship);
//   (b) every block actually SAYS something (custodyOf().authored non-null);
//   (c) protection text exists ONLY with an explicit source note in the seed:
//       it must name a recognized deposit-insurance scheme AND the same flow
//       must carry an annotation (on that node or the canvas) that documents
//       that scheme's insurance — the seed's own prose is the source, never a
//       keyword heuristic. Plus pinned spot checks on the flagship treasury
//       nodes so a refactor can't silently drop the authored custody.
// ---------------------------------------------------------------------------
{
  const kindValues = CustodyKindSchema.options as readonly string[];
  const moneyKindValues = MoneyKindSchema.options as readonly string[];
  const badKind: string[] = [];
  const badMoneyKind: string[] = [];
  const blankHolder: string[] = [];
  const emptyBlocks: string[] = [];
  const unsourcedProtection: string[] = [];
  const invalidFlows: string[] = [];
  let custodyBlocks = 0;
  let protectionCount = 0;
  for (const [seedId, seedFlow] of Object.entries(FLOW_CATALOG)) {
    let touched = false;
    for (const n of seedFlow.nodes) {
      if (!n.custody) continue;
      custodyBlocks++;
      touched = true;
      const at = `${seedId}/${n.id}`;
      if (n.custody.kind !== undefined && !kindValues.includes(n.custody.kind))
        badKind.push(`${at}=${String(n.custody.kind)}`);
      if (n.custody.moneyKind !== undefined && !moneyKindValues.includes(n.custody.moneyKind))
        badMoneyKind.push(`${at}=${String(n.custody.moneyKind)}`);
      if (n.custody.holder !== undefined && n.custody.holder.trim() === "") blankHolder.push(at);
      if (custodyOf(n).authored === null) emptyBlocks.push(at);
      if (n.custody.protection !== undefined) {
        protectionCount++;
        // The source-note rule: protection must name its scheme, and the seed
        // itself must document that scheme's insurance in an annotation on the
        // same node (or the canvas). "FDIC" in a label can chip a kind at most;
        // it can never source protection text.
        const scheme = n.custody.protection.match(/\b(FDIC|CDIC|NCUA|FSCS)\b/)?.[1];
        const note =
          scheme &&
          (seedFlow.annotations ?? []).some(
            (a) =>
              (a.targetType === "canvas" || (a.targetType === "node" && a.targetId === n.id)) &&
              a.text.includes(scheme) &&
              /insuran/i.test(a.text),
          );
        if (!note) unsourcedProtection.push(at);
      }
    }
    // A flow whose seeds we authored custody into must still parse whole.
    if (touched && !validateFlow(seedFlow).ok) invalidFlows.push(seedId);
  }
  check(
    "catalog custody: every authored kind is a valid CustodyKind enum member",
    badKind.length === 0,
    badKind.join(", "),
  );
  check(
    "catalog custody: every authored moneyKind is a valid MoneyKind enum member",
    badMoneyKind.length === 0,
    badMoneyKind.join(", "),
  );
  check(
    "catalog custody: holder is non-blank wherever present",
    blankHolder.length === 0,
    blankHolder.join(", "),
  );
  check(
    "catalog custody: no all-blank custody blocks (custodyOf().authored non-null)",
    emptyBlocks.length === 0,
    emptyBlocks.join(", "),
  );
  check(
    "catalog custody: protection text only with an explicit source note in the seed",
    unsourcedProtection.length === 0,
    unsourcedProtection.join(", "),
  );
  check(
    "catalog custody: flows carrying custody blocks still schema-validate",
    invalidFlows.length === 0,
    invalidFlows.join(", "),
  );
  check(
    "catalog custody: the flagship treasury nodes are authored (>= 12 blocks)",
    custodyBlocks >= 12,
    `got ${custodyBlocks}`,
  );
  // Omission-first doctrine, pinned: exactly ONE protection claim exists in the
  // audited catalog (the FDIC pass-through note on the US neobank FBO, which the
  // seed documents in annotation a1). Authoring another requires its own source
  // note in that seed AND a deliberate bump here.
  check(
    "catalog custody: exactly one documented protection claim (neobank FBO)",
    protectionCount === 1,
    `got ${protectionCount}`,
  );

  // Pinned flagship spot checks — restructured from each seed's audited prose.
  const custodyAt = (seed: string, nodeId: string) =>
    FLOW_CATALOG[seed]?.nodes.find((n) => n.id === nodeId)?.custody;
  const neoFbo = custodyAt("neobank-sponsor-us", "fbo");
  check(
    "flagship custody: neobank-sponsor-us FBO is fbo-custodial commercial money with FDIC pass-through protection",
    neoFbo?.kind === "fbo-custodial" &&
      neoFbo?.moneyKind === "commercial" &&
      /FDIC pass-through/.test(neoFbo?.protection ?? ""),
  );
  check(
    "flagship custody: neobank-sponsor-us settlement account is bank-owned with the sponsor bank at risk",
    custodyAt("neobank-sponsor-us", "settlement")?.kind === "bank-owned" &&
      /Sponsor bank/.test(custodyAt("neobank-sponsor-us", "settlement")?.atRisk ?? ""),
  );
  check(
    "flagship custody: neobank-sponsor-us reserve is reserve-collateral, program-manager money",
    custodyAt("neobank-sponsor-us", "reserve")?.kind === "reserve-collateral" &&
      /[Pp]rogram manager/.test(custodyAt("neobank-sponsor-us", "reserve")?.beneficiary ?? ""),
  );
  const caFbo = custodyAt("prepaid-sponsor-ca", "fbo");
  check(
    "flagship custody: prepaid-sponsor-ca FBO is fbo-custodial and carries NO protection (the seed documents none)",
    caFbo?.kind === "fbo-custodial" && caFbo?.protection === undefined,
  );
  check(
    "flagship custody: prepaid-sponsor-ca settlement account is bank-owned",
    custodyAt("prepaid-sponsor-ca", "settlement")?.kind === "bank-owned",
  );
  const rtp = custodyAt("rtp-b2b", "jointaccount");
  check(
    "flagship custody: RTP joint account is prefunded central-bank money at FRBNY",
    rtp?.kind === "prefunded" &&
      rtp?.moneyKind === "central-bank" &&
      /Federal Reserve Bank of New York/.test(rtp?.holder ?? ""),
  );
  check(
    "flagship custody: FedNow B2B master accounts are central-bank kind and money",
    custodyAt("fednow-b2b", "fedaccounts")?.kind === "central-bank" &&
      custodyAt("fednow-b2b", "fedaccounts")?.moneyKind === "central-bank",
  );
  check(
    "flagship custody: FedNow P2P master accounts are central-bank with acceptance-moment finality",
    custodyAt("fednow-p2p", "fedaccounts")?.kind === "central-bank" &&
      /moment of acceptance/.test(custodyAt("fednow-p2p", "fedaccounts")?.finality ?? ""),
  );
  check(
    "flagship custody: Interac e-Transfer settlement is central-bank money at the Bank of Canada",
    custodyAt("interac-etransfer", "settlement")?.kind === "central-bank" &&
      /Bank of Canada/.test(custodyAt("interac-etransfer", "settlement")?.holder ?? ""),
  );
  check(
    "flagship custody: ACSS settlement is central-bank, deferred multilateral net finality",
    custodyAt("acss-eft-aft-ca", "boc")?.kind === "central-bank" &&
      /[Dd]eferred multilateral net/.test(custodyAt("acss-eft-aft-ca", "boc")?.finality ?? ""),
  );
  check(
    "flagship custody: Lynx settlement is central-bank with irrevocable RTGS finality",
    custodyAt("lynx-wire-ca", "boc")?.kind === "central-bank" &&
      /irrevocable/.test(custodyAt("lynx-wire-ca", "boc")?.finality ?? ""),
  );
  const fps = custodyAt("uk-faster-payments", "settlement-accounts");
  check(
    "flagship custody: UK FPS settlement/PFA is prefunded (Net Sender Cap) in central-bank money",
    fps?.kind === "prefunded" &&
      fps?.moneyKind === "central-bank" &&
      /Net Sender Cap/.test(fps?.atRisk ?? ""),
  );
  const tips = custodyAt("sepa-instant-eu", "eurosystem-settlement");
  check(
    "flagship custody: SEPA Inst Eurosystem settlement is central-bank on TIPS DCAs, gross with no netting",
    tips?.kind === "central-bank" &&
      /TIPS Dedicated Cash Accounts/.test(tips?.holder ?? "") &&
      /no netting/.test(tips?.finality ?? ""),
  );
  // The custody lens derives from these blocks with no keyword help: authored
  // kind present means custodyOf() must offer NO inferred chip on these nodes.
  for (const [seed, nodeId] of [
    ["neobank-sponsor-us", "fbo"],
    ["rtp-b2b", "jointaccount"],
    ["lynx-wire-ca", "boc"],
  ] as const) {
    const n = FLOW_CATALOG[seed].nodes.find((x) => x.id === nodeId)!;
    const v = custodyOf(n);
    check(
      `flagship custody: ${seed}/${nodeId} reads back authored with no inferred chip`,
      v.authored !== null && v.authored.kind !== undefined && v.inferredKind === null,
    );
  }
}
}
