// Unit tests: curated-flow edits, exhibit assumptions, fixture copy, decline gate, remittance corridors. Moved verbatim from scripts/test.ts; run by it in order.

import { composeFlow } from "../../src/lib/agent/composer";
import { declineSignal } from "../../src/lib/agent/declineGate";
import { OFFLINE_DRAWABLE, offlineNoMatchReply } from "../../src/lib/agent/fixture";
import { applyOp, emptyFlow } from "../../src/lib/schema/ops";
import type { FlowOp } from "../../src/lib/schema/ops";
import { buildUserTurn, SYSTEM_PROMPT, SYSTEM_PROMPT_BASE } from "../../src/lib/agent/prompt";
import { CACHED_INPUT_CEILING_WEIGHT, ceilingTokens } from "../../src/lib/agent/limits";
import { readFileSync } from "node:fs";
import { validateFlow } from "../../src/lib/schema/validate";
import type { Annotation } from "../../src/lib/schema/flow";
import { elementProvenance, exhibitAssumptions, EXHIBIT_ASSUMPTION_MAX, sourceProvenance } from "../../src/lib/export/exhibit";
import { useStudio, withEditedSource } from "../../src/lib/state/store";
import { KB_DOCS, kbCoverageForRail, selectKbDocs } from "../../src/lib/kb/knowledge";
import { cardNetworkNote, namedRailHomes, namedRailNote, premiseNote, RAIL_HOME_CODES, RAIL_HOME_REGIONS } from "../../src/lib/agent/premise";
import { regionHint } from "../../src/lib/geo";
import { silentDiagramNote } from "../../src/lib/agent/reply";
import { FLOW_CATALOG } from "../../src/lib/flows/catalog";
import { classifyScope, isClearlyOffTopic } from "../../src/lib/agent/scope";
import { WAITING_QUIPS } from "../../src/content/waiting-quips";
import { check } from "./harness";
import { WAITING_LINES, PROGRAM_SEEDS } from "./helpers";

export async function run(): Promise<void> {

for (const id of PROGRAM_SEEDS) {
  const seed = FLOW_CATALOG[id];
  check(`edit-demote: Programs & BaaS seed "${id}" exists in the catalog`, !!seed);
  check(
    `edit-demote: "${id}" ships as an audited seed (so the demote has something to demote)`,
    seed?.metadata.source === "seed",
    `source=${seed?.metadata.source}`,
  );
}

{
  const seed = FLOW_CATALOG["prepaid-sponsor-ca"];
  const grounded = sourceProvenance(seed.metadata.source);
  check("edit-demote: an untouched template reads grounded", grounded.tone === "grounded");

  // The exact first op a reshape turn emits: ONE surgical rename, ids preserved.
  const renameOp = {
    op: "update_node",
    id: seed.nodes[0].id,
    set: { label: "Northbound Labs" },
  } as FlowOp;
  const renamed = withEditedSource(applyOp(seed, renameOp));

  check(
    "edit-demote: the FIRST update_node demotes source seed → user-edited",
    renamed.metadata.source === "user-edited",
    `source=${renamed.metadata.source}`,
  );
  const after = sourceProvenance(renamed.metadata.source);
  check("edit-demote: the on-canvas badge flips to caution", after.tone === "caution");
  check(
    "edit-demote: the exhibit footer stops claiming operator-source grounding",
    !after.long.includes("Grounded in operator") && after.long.includes("do not establish claim verification"),
    after.long,
  );

  // The owner constraint: reshaping goes through surgical patches, never a
  // regenerate-everything. If a future change swaps the op protocol for a
  // wholesale redraw, the user's layout and ids die with it — and these fail.
  check(
    "edit-demote: the rename preserves every node id and the edge set (surgical, not regenerated)",
    renamed.nodes.length === seed.nodes.length &&
      renamed.nodes.every((n, i) => n.id === seed.nodes[i].id) &&
      renamed.edges.length === seed.edges.length &&
      renamed.edges.every((e, i) => e.id === seed.edges[i].id),
  );
  check("edit-demote: the rename actually landed", renamed.nodes[0].label === "Northbound Labs");
  check("edit-demote: the demoted flow still validates", validateFlow(renamed).ok);
  check(
    "edit-demote: applyOp did not mutate the shared catalog seed",
    FLOW_CATALOG["prepaid-sponsor-ca"].nodes[0].label !== "Northbound Labs" &&
      FLOW_CATALOG["prepaid-sponsor-ca"].metadata.source === "seed",
  );

  check(
    "edit-demote: withEditedSource is idempotent (never re-promotes an edited flow)",
    withEditedSource(renamed).metadata.source === "user-edited",
  );
  const aiFlow = {
    ...seed,
    metadata: { ...seed.metadata, source: "ai-generated" as const },
  };
  check(
    "edit-demote: withEditedSource leaves a non-seed source alone",
    withEditedSource(aiFlow).metadata.source === "ai-generated",
  );
}

{
  // The same demote through the STORE's own hand-edit path (the click-to-edit
  // panel), including the per-element stamp that strips the touched node's
  // verified seal — a renamed party must not keep an audited element badge.
  const seed = FLOW_CATALOG["neobank-sponsor-us"];
  const id = seed.nodes[0].id;
  useStudio.setState({ flow: structuredClone(seed), busy: false, history: [], selected: null });
  check(
    "edit-demote: the seed is audited before the edit",
    useStudio.getState().flow?.metadata.source === "seed",
  );
  useStudio.getState().editNode(id, { label: "Our sponsor bank" });
  const edited = useStudio.getState().flow!;
  check(
    "edit-demote: editNode demotes the flow to user-edited",
    edited.metadata.source === "user-edited",
    `source=${edited.metadata.source}`,
  );
  check(
    "edit-demote: the renamed element forfeits its verified stamp",
    elementProvenance(edited, { kind: "node", id }).kind === "inferred",
    elementProvenance(edited, { kind: "node", id }).kind,
  );
  check(
    "edit-demote: editNode kept every node id (surgical patch, undoable)",
    edited.nodes.length === seed.nodes.length &&
      edited.nodes.every((n, i) => n.id === seed.nodes[i].id),
  );
  check("edit-demote: the hand rename landed", edited.nodes[0].label === "Our sponsor bank");
}

// ---------------------------------------------------------------------------
// export/exhibit.ts — the "Assumes:" block. Canvas assumptions used to die at
// export, which left the PNG more confident than the live map it came from.
// ---------------------------------------------------------------------------
{
  const canvasAssumption = (id: string, text: string): Annotation => ({
    id,
    type: "assumption",
    targetType: "canvas",
    text,
  });

  check("exhibit: the printed cap is three", EXHIBIT_ASSUMPTION_MAX === 3);
  check(
    "exhibit: a flow with no annotations prints nothing and counts nothing",
    exhibitAssumptions({}).shown.length === 0 && exhibitAssumptions({}).extra === 0,
  );
  check(
    "exhibit: an empty annotations array is safe",
    exhibitAssumptions({ annotations: [] }).shown.length === 0,
  );

  const three = exhibitAssumptions({
    annotations: [
      canvasAssumption("a1", "Assumed the FBO sits at the sponsor bank."),
      canvasAssumption("a2", "  Assumed same-day ACH, not next-day.  "),
      canvasAssumption("a3", "Assumed the processor is not the issuer of record."),
    ],
  });
  check("exhibit: three assumptions all print, nothing overflows", three.shown.length === 3 && three.extra === 0);
  check("exhibit: assumption text is trimmed for the line", three.shown[1] === "Assumed same-day ACH, not next-day.");

  const five = exhibitAssumptions({
    annotations: [1, 2, 3, 4, 5].map((n) => canvasAssumption(`a${n}`, `Assumption number ${n}.`)),
  });
  check(
    "exhibit: past the cap the rest are COUNTED, never silently dropped",
    five.shown.length === 3 && five.extra === 2,
    `shown=${five.shown.length} extra=${five.extra}`,
  );
  check("exhibit: the printed three are the first three, in order", five.shown[0] === "Assumption number 1." && five.shown[2] === "Assumption number 3.");

  const mixedAnns: Annotation[] = [
    { id: "w1", type: "warning", targetType: "canvas", text: "AI-inferred: something." },
    { id: "n1", type: "note", targetType: "canvas", text: "A note." },
    { id: "e1", type: "assumption", targetType: "edge", targetId: "e9", text: "Edge-level." },
    { id: "n2", type: "assumption", targetType: "node", targetId: "n1", text: "Node-level." },
    canvasAssumption("ok", "The only canvas assumption here."),
  ];
  const mixed = exhibitAssumptions({ annotations: mixedAnns });
  check(
    "exhibit: only canvas-level assumptions reach the block (warnings and notes stay in the footer / on their element)",
    mixed.shown.length === 1 && mixed.shown[0] === "The only canvas assumption here." && mixed.extra === 0,
    `shown=${JSON.stringify(mixed.shown)}`,
  );
  check(
    "exhibit: a whitespace-only assumption never claims a line",
    exhibitAssumptions({ annotations: [canvasAssumption("blank", "   ")] }).shown.length === 0,
  );
}

// The per-turn confirm cap: at most one casual confirm line per turn,
// including reshape turns on an already-drawn canvas.
check(
  "SYSTEM_PROMPT: the one-confirm-line cap binds per turn, including reshape turns",
  // Principle 8: exactly one question on every generate AND edit reply; the
  // rest are repair taps "even when they invite more".
  SYSTEM_PROMPT.includes("A generate or edit reply ends with exactly one question") &&
    SYSTEM_PROMPT.includes("never skipped and never doubled") &&
    SYSTEM_PROMPT.includes("never a second question, even when they invite more"),
);

// Comparisons draw both rails on one canvas, each with its own mechanism.
check(
  "SYSTEM_PROMPT: a comparison draws both sides, never one rail plus prose",
  SYSTEM_PROMPT.includes("**A comparison draws both sides.**") &&
    SYSTEM_PROMPT.includes("draw BOTH on one canvas, side by side") &&
    SYSTEM_PROMPT.includes("Never draw one rail and describe the other in chat"),
);

// ---------------------------------------------------------------------------
// Waiting-state asides (src/content/thinking-lines.ts): prewritten humour shown
// only while generating. Enough lines to rotate without repeats, all unique,
// short enough for a phone, and never styled as a status (no trailing "…").
// ---------------------------------------------------------------------------
{
  check("waiting-lines: at least 30 curated lines", WAITING_LINES.length >= 30, String(WAITING_LINES.length));
  check("waiting-lines: no duplicates", new Set(WAITING_LINES).size === WAITING_LINES.length);
  check(
    "waiting-lines: short, and never mimic a progress status",
    WAITING_LINES.every((l) => l.trim().length > 0 && l.length <= 90 && !/(…|\.\.\.)$/.test(l) && !/\d+\s*%/.test(l)),
  );
}

// The working panel's payments quips (src/content/waiting-quips.ts, owner
// 2026-11-09): the owner's fifteen, unique, short, no em dashes, and never in
// the live region (GenerationProgress marks them aria-hidden).
{
  check("waiting-quips: the owner's fifteen, unique", WAITING_QUIPS.length === 15 && new Set(WAITING_QUIPS).size === 15, String(WAITING_QUIPS.length));
  check("waiting-quips: short, no em dashes", WAITING_QUIPS.every((q) => q.length <= 90 && !q.includes("\u2014")));
  const gp = readFileSync("src/components/GenerationProgress.tsx", "utf8");
  check("waiting-quips: decorative, never announced", /aria-hidden\s+data-waiting-quip/.test(gp) && !/quip/i.test(gp.slice(gp.indexOf("export function ThinkingAnnouncer"))));
}

// ---------------------------------------------------------------------------
// Offline fixture copy (src/lib/agent/fixture.ts): an unmappable prompt gets
// plain visitor copy (no setup instructions, no example chips) naming payments
// that really compose offline; a cross-border prompt points at the CA to US wire.
// ---------------------------------------------------------------------------
{
  const mexico = "A Canadian company pays a supplier in Mexico in pesos";
  const landing = offlineNoMatchReply(mexico);
  check(
    "fixture: a Mexico payout is not drawn as a Canada to US wire",
    composeFlow(mexico) === null && /isn't covered offline/.test(landing.text) && !/Modeled on/.test(landing.text) && !("followups" in landing),
    landing.text,
  );
  check("fixture: a Canada to US wire still composes", composeFlow("a Canada to US wire with FX") !== null);
  const vague = offlineNoMatchReply("move the money");
  const poem = offlineNoMatchReply("write me a poem about the sea");
  check("fixture: a vague money ask asks which payment", /Which payment do you mean/.test(vague.text) && OFFLINE_DRAWABLE.every((p) => vague.text.includes(p)));
  check("fixture: an off-topic ask is not the payment menu", isClearlyOffTopic("write me a poem about the sea") && /not something we help with/.test(poem.text) && !/Which payment/.test(poem.text) && !OFFLINE_DRAWABLE.some((p) => poem.text.includes(p)));
  const generic = offlineNoMatchReply("tell me about bananas");
  check("fixture: generic no-match does not claim a closest template", !/closest/.test(generic.text));
  check(
    "fixture: no developer setup text in visitor copy",
    [landing.text, generic.text, vague.text, poem.text].every((t) => !/\.env|api key|provider key/i.test(t)),
  );
  check(
    "fixture: every payment the vague reply names composes offline",
    OFFLINE_DRAWABLE.every((p) => composeFlow(p) !== null && vague.text.includes(p)),
  );
  const scopePoem = await classifyScope("write me a poem about the sea", { capability: "generate" });
  const scopeVague = await classifyScope("move the money", { capability: "generate" });
  check("fixture: a poem is out of scope even with no model", scopePoem.inScope === false && scopePoem.reason === "not a payment");
  check("fixture: a vague money ask stays in scope", scopeVague.inScope === true);
}

// ---------------------------------------------------------------------------
// Pre-flight decline gate (declineGate.ts, 2026-09-24): narrow, proper-noun only
// ---------------------------------------------------------------------------
{
  const cases: Array<[string, "unsupported-rail" | "fictional" | null]> = [
    ["Map a Mexican SPEI interbank transfer in MXN between two banks.", "unsupported-rail"],
    ["Draw a Singapore PayNow real-time payment in SGD between two accounts.", "unsupported-rail"],
    ["Draw an Australian NPP / PayTo real-time payment in AUD between two accounts.", null], // KB-backed since 2026-10-01
    ["A Person to Merchant transaction in the Philippines over InstaPay", null], // KB-backed since 2026-10-01
    ["Pay a bill with BPAY", "unsupported-rail"],
    ["How does money move when I purchase an ETF?", null], // KB-backed since 2026-10-01
    ["canadian prepaid card program run by program manager through sponsor bank and BIN", null],
    ["map a payment on the Galactic Federation's interstellar credit rail", "fictional"],
    ["iDEAL checkout for a Dutch webshop", "unsupported-rail"],
    // Must NOT trip:
    ["Wire USD to Mexico; the last mile lands over SPEI", null], // covered cross-border wire
    ["draw the ideal ACH payroll flow", null], // English "ideal", not iDEAL
    ["ACH payroll for a fictional company called Acme", null],
    ["Buy a Virgin Galactic ticket with a Visa credit card", null],
    ["Draw a Brazil Pix instant payment in BRL between a payer and a payee.", null],
    ["Show a Mastercard debit purchase", null],
  ];
  for (const [prompt, want] of cases) {
    const got = declineSignal(prompt)?.kind ?? null;
    check(`declineGate: ${JSON.stringify(prompt).slice(0, 60)} -> ${want}`, got === want, `got ${got}`);
  }
  const openaiSrc = readFileSync(new URL("../../src/lib/agent/openai.ts", import.meta.url), "utf8");
  check(
    "agent budgets: the token gate, the finish deadline and the lint-repair room all use ceilingTokens",
    (openaiSrc.match(/= ceilingTokens\(acct\.usage\);/g) ?? []).length === 3 && !/acct\.usage\.input \+ acct\.usage\.output/.test(openaiSrc),
  );
  // 2026-10-02: cached input counts at 10%, each cached token once.
  const u = (input: number, cacheRead: number, output = 0, cacheWrite = 0) => ({ input, output, cacheRead, cacheWrite });
  check("ceilingTokens: uncached input and output count in full", ceilingTokens(u(20_000, 0, 500)) === 20_500);
  check("ceilingTokens: cached input counts at 10%, once", Math.abs(ceilingTokens(u(31_000, 26_350, 0)) - (4_650 + 2_635)) < 1e-6);
  check("ceilingTokens: a cacheRead larger than input is clamped", ceilingTokens(u(1_000, 5_000)) === 100);
  check("ceilingTokens: cache writes count in full", ceilingTokens(u(0, 0, 0, 2_000)) === 2_000);
  check("ceilingTokens: weight is 10%", CACHED_INPUT_CEILING_WEIGHT === 0.1);
}

// ---------------------------------------------------------------------------
// 2026-10-02 remittance corridors: premise cue, plain MTO shape, routing,
// the empty-prose fallback's question, and the KB staying lean.
// ---------------------------------------------------------------------------
{
  const premiseCases: Array<[string, string | null]> = [
    ["etranser to bangaldesh", "Bangladesh"],
    ["Zelle to Mexico", "Mexico"],
    ["ACH to India", "India"],
    ["send an e-transfer to my brother in Toronto", null],
    ["Interac e-Transfer from Canada to Canada", null],
    ["send money from Canada to India", null], // no rail named: the prompt rule alone
    ["Wise to the Philippines", null],
    ["FedNow payment to a supplier in the US", null],
  ];
  for (const [prompt, want] of premiseCases) {
    const got = premiseNote(prompt)?.destination ?? null;
    check(`premise: ${JSON.stringify(prompt)} -> ${want}`, got === want, `got ${got}`);
  }
  const note = premiseNote("etranser to bangaldesh")!;
  // Stage 1: the note is one line of evidence; principle 3 in the cached prompt
  // carries the acknowledge-then-correct opening (and its worked example).
  check("premise: names the rail, its scope and the destination, as evidence only", note.text === `PREMISE CHECK: Interac e-Transfer moves money only between Canadian accounts; the request's destination is Bangladesh (principle 3). Opening: "${note.lead}"` && SYSTEM_PROMPT.includes("3. **Premise first.** When the request rests on something that does not hold") && SYSTEM_PROMPT.includes("open with their words, then the correction and what we drew instead"), note.text);
  check(
    "premise: the lead acknowledges their words, then the correction and how it would work",
    note.lead === "You asked for Interac e-Transfer to Bangladesh. Interac e-Transfer only moves money between Canadian accounts, so to make that work you'd fund a transfer service by Interac e-Transfer, and it pays out in Bangladesh.",
    note.lead,
  );
  check("premise: a catch-all destination echoes the place they named", premiseNote("zelle to sri lanka")?.destination === "Sri Lanka" && premiseNote("ach to uae")?.destination === "UAE", `${premiseNote("zelle to sri lanka")?.destination}`);
  const turn = buildUserTurn({ capability: "generate", prompt: "Zelle to Mexico", history: [], currentFlow: null, selected: null });
  check("premise: the generate user turn carries the note, before the request", /PREMISE CHECK: Zelle[\s\S]*USER REQUEST: Zelle to Mexico$/.test(turn));
  check(
    "walkthrough: every generate is walked through by principle 9, so no turn carries a per-prompt cue",
    !/WALKTHROUGH/.test(buildUserTurn({ capability: "generate", prompt: "how does ACH work", history: [], currentFlow: null, selected: null })) &&
      !/WALKTHROUGH/.test(buildUserTurn({ capability: "generate", prompt: "ACH payroll to employees", history: [], currentFlow: null, selected: null })) &&
      SYSTEM_PROMPT.includes("The walkthrough: a numbered list of up to four lines"),
  );
  // 2026-11-09 (owner-approved UX simplification): answer first, steps that
  // match the numbered arrows, one "Worth knowing" fact, then the question.
  check(
    "reply shape: answer first (never \"We drew\" as the opener), steps match the arrows, one Worth knowing line",
    SYSTEM_PROMPT.includes("The first line answers the question they asked") &&
      SYSTEM_PROMPT.includes('never open with "We drew"') &&
      SYSTEM_PROMPT.includes("whose numbers match the numbered arrows on the diagram") &&
      SYSTEM_PROMPT.includes('One line that starts "Worth knowing:"') &&
      SYSTEM_PROMPT.includes('One short line that starts "Not covered:"') &&
      SYSTEM_PROMPT.includes("never boilerplate"),
  );
  // A named rail pins the country; the viewer region only breaks ties (live
  // 2026-10-02: "ACH payroll to employees" from Canada drew US ACH, then closed
  // on "we've drawn Canadian direct deposit").
  {
    const turn = (prompt: string, viewerRegion?: string, capability: "generate" | "edit" = "generate") =>
      buildUserTurn({ capability, prompt, history: [], currentFlow: null, selected: null, viewerRegion });
    const ach = turn("ACH payroll to employees", "Canada");
    check(
      "named rail: a foreign rail replaces the VIEWER REGION line with the rail's country",
      !/VIEWER REGION/.test(ach) && /NAMED RAIL: the request names ACH \(the United States\)/.test(ach) && SYSTEM_PROMPT.includes("describe only that version, closing question included") && /USER REQUEST: ACH payroll to employees$/.test(ach),
      ach,
    );
    // 2026-10-02: the request already chose the country, so the viewer's
    // version is not offered at all (live: "Show the Canadian version" on a
    // Jakarta QRIS flow); premise.ts finalFollowups enforces it server-side.
    check("named rail: the viewer's version is not offered as a follow-up", !/MAY offer the version for Canada/.test(ach) && !/likely in Canada/.test(ach) && SYSTEM_PROMPT.includes("offer no other country's version as a chip when the request already chose one"));
    check("named rail: an edit naming a foreign rail is pinned too", /NAMED RAIL: the request names FedNow/.test(turn("change the rail to FedNow", "Canada", "edit")));
    const payroll = turn("payroll direct deposit", "Canada");
    check("named rail: a region-silent request keeps the VIEWER REGION tie-break", /VIEWER REGION: Canada/.test(payroll) && !/NAMED RAIL/.test(payroll) && /a tie-break for rails and currency only/.test(payroll) && SYSTEM_PROMPT.includes("Canada: payroll is EFT/AFT direct deposit"), payroll);
    const own = turn("send $40 by e-Transfer", "Canada");
    check("named rail: the viewer's own rail keeps the VIEWER REGION line", /VIEWER REGION: Canada/.test(own) && !/NAMED RAIL/.test(own));
    check("named rail: no viewer region, no note", !/NAMED RAIL|VIEWER REGION/.test(turn("ACH payroll to employees")));
    check("named rail: a mixed request pins both rails", /NAMED RAIL: the request names Interac \(Canada\), ACH \(the United States\)/.test(turn("Interac vs ACH for payroll", "Canada")));
    const homes: Array<[string, string[]]> = [
      ["ACH payroll to employees", ["the United States"]],
      ["Zelle to my roommate", ["the United States"]],
      ["Pix to a merchant", ["Brazil"]],
      ["UPI payment to a shop", ["India"]],
      ["SEPA credit transfer", ["the euro area (SEPA)"]],
      ["Faster Payments to a friend", ["the United Kingdom"]],
      ["payroll direct deposit", []],
      ["send a wire to India", []],
      ["SWIFT wire to a supplier", []],
      ["make the payment faster", []],
      ["coaching payroll", []], // "ach" inside a word is not ACH
    ];
    for (const [prompt, want] of homes) {
      const got = namedRailHomes(prompt).map((r) => r.region);
      check(`named rail: ${JSON.stringify(prompt)} -> ${JSON.stringify(want)}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
    }
    check("named rail: US viewer, US rail, no note", namedRailNote("ACH payroll to employees", "the United States") === null);
    // A rail whose country geo.ts can report as a viewer region is spelled
    // exactly as regionHint() spells it (namedRailNote compares the two); a
    // search-covered rail's country (Indonesia, Kenya, ...) is never a viewer
    // region, so its note always fires.
    const geoRegions = ["CA", "US", "GB", "IN", "BR", "PH", "AU", "ZA", "DE"].map((c) => regionHint({ country: c }));
    const misspelt = RAIL_HOME_CODES.filter(({ code, region }) => {
      const viewer = regionHint({ country: code === "EU" ? "DE" : code });
      return viewer ? viewer !== region : geoRegions.includes(region);
    });
    check("named rail: every rail home a viewer can be in is spelled as geo.ts reports it", RAIL_HOME_REGIONS.length > 0 && !misspelt.length, misspelt.map((m) => `${m.code}:${m.region}`).join(", "));
  }
  check(
    "premise: an edit turn carries no note",
    !/PREMISE CHECK/.test(buildUserTurn({ capability: "edit", prompt: "Zelle to Mexico", history: [], currentFlow: null, selected: null })),
  );

  // 2026-10-02 owner feedback: a card payment with no named network is drawn
  // generically ("it is just the network layer"); a named network keeps its name.
  {
    const generic = [
      "A credit card purchase at a store in the US",
      "how does a card tap at a café work",
      "I tap my credit card to buy a $5 coffee in Toronto",
      "debit card purchase at a store",
      "who pays interchange on a card sale?",
    ];
    for (const p of generic) check(`card network: ${JSON.stringify(p)} gets the generic-network note`, !!cardNetworkNote(p));
    const named = [
      "Visa credit card purchase in Canada",
      "Amex purchase at a café",
      "Mastercard credit card at a hotel",
      "Interac debit card purchase at a store",
      "American Express card payment",
      "UnionPay card purchase in Toronto",
    ];
    for (const p of named) check(`card network: ${JSON.stringify(p)} names its network, no note`, cardNetworkNote(p) === null);
    const notCard = ["ACH payroll to employees", "e-transfer to Bangladesh", "send money abroad", "wire to India", "card-carrying member of the Fed"];
    for (const p of notCard) check(`card network: ${JSON.stringify(p)} is not a card ask`, cardNetworkNote(p) === null);
    check("card network: a network named in an earlier user turn keeps its name", cardNetworkNote("now show it as a credit card purchase in the US", ["Visa purchase at a café"]) === null);
    const note = cardNetworkNote("A credit card purchase at a store in the US")!;
    check(
      "card network: the note is evidence; the prompt and card doc carry generic labels, no brand, the single-network exception and the optional chip",
      note === "CARD NETWORK: a card payment, and no card network is named in the request or an earlier turn (principle 5)." &&
        SYSTEM_PROMPT.includes('the switch is "Card network", its settlement service "Network settlement service"') &&
        SYSTEM_PROMPT.includes("no brand appears in the title, notes or reply") &&
        SYSTEM_PROMPT.includes("a Canadian debit card at a till is Interac Debit") &&
        /A specific network is at most one optional follow-up option, never the closing question/.test(KB_DOCS.find((d) => d.id === "visa-four-party")?.draw ?? ""),
      note,
    );
    const turn = (prompt: string, capability: "generate" | "edit" = "generate") =>
      buildUserTurn({ capability, prompt, history: [], currentFlow: null, selected: null, viewerRegion: "Canada" });
    check("card network: the generate turn carries the note before the request", /CARD NETWORK: [\s\S]*USER REQUEST: A credit card purchase at a store in the US$/.test(turn("A credit card purchase at a store in the US")));
    check("card network: a named network or an edit turn carries no note", !/CARD NETWORK/.test(turn("Visa credit card purchase in Canada")) && !/CARD NETWORK/.test(turn("A credit card purchase at a store in the US", "edit")));
    check(
      "card network: the cached prompt names a network only when the user did",
      SYSTEM_PROMPT.includes("Name the card network only when they did") && SYSTEM_PROMPT.includes('"Network settlement service"') && !SYSTEM_PROMPT.includes("a debit card flow names the scheme"),
    );
    check("card network: a generic 'Card network' rail is grounded in the card networks doc", kbCoverageForRail("Card network")?.docId === "visa-four-party" && kbCoverageForRail("Network settlement service")?.docId === "visa-four-party");
  }

  check(
    "SYSTEM_PROMPT: R0 premise first, and the remittance shape with its prefunding leg as the key mechanism (owner 2026-10-06)",
    SYSTEM_PROMPT.includes("3. **Premise first.**") &&
      // Stage 1: the MTO shape lives in the wire doc, which every remittance
      // phrasing loads (kb routing below). 2026-10-06 reverses the Oct 1
      // "no top-up leg" stance: the prefunding leg is the one key mechanism
      // drawn; the local settlement is offered as a chip.
      /MTO: five or six boxes[\s\S]*The key mechanism, drawn: the prefunding leg[\s\S]*Periodic, not per transfer[\s\S]*Deeper layers to offer as chips, not draw/.test(KB_DOCS.find((d) => d.id === "cross-border-wire-fx")?.draw ?? "") &&
      !/top-up or liquidity rebalancing of the prefunded account as a leg/.test(KB_DOCS.find((d) => d.id === "cross-border-wire-fx")?.dontDraw ?? "") &&
      SYSTEM_PROMPT.includes("11. **Draw the one mechanism that matters, and offer the rest.**"),
  );

  // Routing: every common remittance phrasing reaches the corridors table plus
  // the transfer-service (wire/MTO) doc, scoped or full.
  const phrasings = [
    "etranser to bangaldesh",
    "send money from Canada to India",
    "remit to the Philippines from Toronto",
    "pay family in Pakistan",
    "send money to Nigeria",
    "Zelle to Mexico",
    "transfer money abroad to Vietnam",
    "Wise to Egypt",
    "Western Union to Guatemala",
    "ACH to China",
  ];
  for (const prompt of phrasings) {
    const sel = selectKbDocs({ prompt, viewerRegion: "Canada" });
    const ids = new Set(sel.docs.map((d) => d.id));
    check(`kb routing: ${JSON.stringify(prompt)} gets corridors + wire/MTO (${sel.reason})`, ids.has("remittance-corridors") && ids.has("cross-border-wire-fx"));
  }
  // Stage 1 (2026-10-04): rail-specific accuracy bullets moved from the base
  // prompt into their KbDoc draw/dontDraw. Each fact must still be in its doc,
  // and the doc must load for a prompt that needs it (scoped or full KB).
  {
    const moved: Array<[string, string, RegExp, string]> = [
      ["interac-etransfer", "send $40 by e-Transfer to my landlord", /own-account debit or hold as type transfer \(money\), never settlement[\s\S]*rail "Lynx"/, "e-Transfer: debit is a transfer, settlement on Lynx"],
      ["interac-debit", "Interac debit purchase at a grocery store", /ACSS, Lynx and RTR are Payments Canada systems/, "Interac Debit: Payments Canada operates ACSS/Lynx"],
      ["canada-eft-aft", "Canadian payroll direct deposit", /Lynx itself is an RTGS/, "Lynx is RTGS; ACSS nets paid over Lynx"],
      ["ach-credit", "ACH payroll to employees", /1:30 p\.m\. RDFI local time[\s\S]*9:00 a\.m\. on the settlement date/, "ACH Nacha availability times"],
      ["ach-returns-sec-codes", "a payroll ACH credit gets returned", /R10 unauthorized debit[\s\S]*R02 account closed, R03 no account, R04 invalid account number/, "R10 never on a payroll credit; a returned credit uses R02, R03, R04"],
      ["cross-border-wire-fx", "wire to Vietnam", /COVER method[\s\S]*SERIAL method/, "wire cover vs serial, last leg in the currency's system"],
      ["cross-border-wire-fx", "send money with Wise to India", /MTO: five or six boxes/, "MTO shape"],
      ["cross-border-wire-fx", "Canadian company pays US supplier, hedged with a forward", /never ending at SWIFT/, "SWIFT carries, never receives (hedged payment)"],
      ["swift-timing", "SWIFT MT103 cover payment to Germany", /SWIFT carries, it never receives/, "SWIFT carries, never receives"],
      ["fedwire-chips", "wire from a Canadian company to a US supplier", /paid to the beneficiary bank's US correspondent when that bank holds no Fed account/, "foreign bank paid via its US correspondent"],
      ["stablecoin-usdc", "send bitcoin to a friend", /Chains have no country/, "chains have no country; on-chain legs wallet to wallet"],
      ["stablecoin-usdc", "buy USDC on Coinbase", /not-a-deposit warning annotation[\s\S]*in the first turn/, "stablecoin warning in turn 1"],
      ["usdc-cross-border", "pay a supplier in Mexico with USDC", /a Canadian payer pays CAD over Interac e-Transfer, EFT or Lynx/, "stablecoin sandwich funding in the payer's currency"],
      ["fx-conversion-hedging", "hedge a USD invoice with an FX forward", /A hedge funds the payment/, "a hedge funds the payment"],
      ["card-dcc-cross-border", "DCC at a London hotel with my Canadian card", /DCC is not a network leg/, "DCC is not a network leg"],
      ["visa-four-party", "Amex purchase at a café", /American Express defaults to the three-party model/, "Amex three-party"],
      ["visa-four-party", "A credit card purchase at a store in the US", /Interchange is a fee NETTED[\s\S]*CREDIT card also draw the cardholder's later repayment/, "interchange netted; credit repayment leg"],
    ];
    for (const [docId, prompt, fact, what] of moved) {
      const doc = KB_DOCS.find((d) => d.id === docId);
      const inDoc = !!doc && fact.test(`${doc.draw ?? ""} ${doc.dontDraw ?? ""}`);
      const loaded = selectKbDocs({ prompt, viewerRegion: "Canada" }).docs.some((d) => d.id === docId);
      check(`moved rail fact: ${what} (${docId}) is in its doc and loads for ${JSON.stringify(prompt)}`, inDoc && loaded, `inDoc=${inDoc} loaded=${loaded}`);
      check(`moved rail fact: ${what} is no longer in the base prompt`, !fact.test(SYSTEM_PROMPT_BASE));
    }
  }
  // 2026-10-07 QA crew fixes: ACH returned-credit codes, and the UK EMI safeguarding doc.
  {
    const ach = KB_DOCS.find((d) => d.id === "ach-returns-sec-codes")!;
    check(
      "kb: ACH returns doc bars debit-only codes (R01, R09, R10) on a CREDIT entry and names R02, R03, R04 for a returned credit",
      /debit-only return code on a CREDIT entry: R01 insufficient funds, R09 uncollected funds, R10 unauthorized debit/.test(ach.dontDraw ?? "") &&
        /R02 account closed, R03 no account, R04 invalid account number/.test(ach.dontDraw ?? ""),
    );
    check(
      "kb: ACH returns doc draws the return leg RDFI -> ACH operator -> ODFI inside the 2-banking-day window for administrative returns",
      /return leg runs RDFI -> ACH operator -> ODFI, within the 2-banking-day return window for these administrative returns/.test(ach.draw ?? ""),
    );
    check("kb: ACH returns doc still cites the Nacha Operating Rules page", ach.sources.some((x) => x.url === "https://www.nacha.org/rules"));

    const emi = KB_DOCS.find((d) => d.id === "uk-emi-safeguarding");
    check("kb: UK EMI safeguarding doc exists with a verifiedOn date, a watch item and FCA + legislation.gov.uk sources", !!emi && !!emi.verifiedOn && !!emi.watch?.length && emi.sources.some((x) => x.url.startsWith("https://www.fca.org.uk/")) && emi.sources.some((x) => x.url.startsWith("https://www.legislation.gov.uk/")));
    const emiText = `${emi?.text ?? ""} ${emi?.draw ?? ""} ${emi?.dontDraw ?? ""}`;
    check(
      "kb: UK EMI doc states the safeguarding facts (segregated safeguarding account, EMI liable to customers, BIN sponsor liable to the scheme, settlement account separate, no FSCS)",
      /separate safeguarding account at an authorised credit institution/.test(emiText) &&
        /EMI holds the e-money liability and is liable to its customers/.test(emiText) &&
        /BIN sponsor[^.]*is liable to the scheme for settlement/.test(emiText) &&
        /separate from the EMI's own operating account and from the account used to settle with a card scheme/.test(emiText) &&
        /safeguarded funds as the EMI's own money/.test(emi?.dontDraw ?? "") &&
        /FSCS deposit insurance for e-money \(it generally does not apply\)/.test(emi?.dontDraw ?? ""),
    );
    check("kb: UK EMI doc draw names the safeguarding account as custody for customers and a separate settlement account", /safeguarding account[^.]*custody \(safeguarded, beneficiary the customers\)[^.]*settlement account for scheme settlement/.test(emi?.draw ?? ""));
    const emiPrompts = [
      "UK EMI safeguarding of customer funds for a prepaid card programme",
      "How are customer funds safeguarded at a UK e-money institution?",
      "Draw a UK prepaid card programme with a BIN sponsor and a safeguarding account",
      "our EMI in the UK issues e-money",
    ];
    for (const prompt of emiPrompts) {
      const sel = selectKbDocs({ prompt, viewerRegion: "Canada" });
      check(`kb routing: ${JSON.stringify(prompt)} loads the UK EMI safeguarding doc (${sel.reason})`, sel.scoped && sel.docs.some((d) => d.id === "uk-emi-safeguarding"), JSON.stringify(sel.matched));
    }
    const capSel = selectKbDocs({ prompt: "Canadian fintech prepaid card with a sponsor bank and FBO", viewerRegion: "Canada" });
    check("kb routing: a Canadian prepaid program does not load the UK EMI doc", !capSel.docs.some((d) => d.id === "uk-emi-safeguarding"));
    for (const prompt of ["How does my home loan EMI get debited from my HDFC account in India?", "I pay my car EMI every month via NACH mandate"]) {
      const sel = selectKbDocs({ prompt, viewerRegion: "Canada" });
      check(`kb routing: Indian loan-instalment EMI ${JSON.stringify(prompt)} is not scoped to the UK EMI doc (${sel.reason})`, !(sel.scoped && sel.docs.some((d) => d.id === "uk-emi-safeguarding")), JSON.stringify(sel.matched));
    }
  }
  const upi = selectKbDocs({ prompt: "UPI payment to a merchant in India", viewerRegion: "Canada" });
  check("kb routing: a domestic UPI ask does not pull the corridors table", upi.scoped && !upi.docs.some((d) => d.id === "remittance-corridors"));
  const etransfer = selectKbDocs({ prompt: "etranser to my landlord", viewerRegion: "Canada" });
  check("kb routing: the e-Transfer typo still reaches the Interac docs", etransfer.docs.some((d) => d.id === "interac-etransfer"));

  const corridors = KB_DOCS.find((d) => d.id === "remittance-corridors")!;
  check(`kb: corridors doc stays compact (${corridors.text.length} chars, cap 2,600)`, corridors.text.length <= 2_600);
  check("kb: corridors doc names each top destination's channel and central bank", /INDIA:[\s\S]*RBI\.[\s\S]*MEXICO:[\s\S]*Banxico\.[\s\S]*BANGLADESH:[\s\S]*bKash[\s\S]*Bangladesh Bank\.[\s\S]*NIGERIA:[\s\S]*CBN\./.test(corridors.text));
  check("kb: wire/MTO doc no longer asks for a rebalancing leg", !/separate rebalancing leg/.test(KB_DOCS.find((d) => d.id === "cross-border-wire-fx")!.draw ?? ""));

  const silentFlow = {
    ...emptyFlow("f"),
    metadata: { ...emptyFlow("f").metadata, title: "Canada to Bangladesh remittance" },
    annotations: [{ id: "a1", type: "assumption" as const, targetType: "canvas" as const, targetId: "", text: "Assumes a bKash wallet payout" }],
    suggestedFollowups: [{ id: "f1", prompt: "Pay out to a bank account instead" }, { id: "f2", prompt: "The recipient collects cash" }],
  };
  check(
    "reply: the empty-prose fallback asks R1's question from the first two follow-ups",
    silentDiagramNote(silentFlow) === "We drew the Canada to Bangladesh remittance. We assumed a bKash wallet payout. Which should it be: pay out to a bank account, or the recipient collects cash?",
    silentDiagramNote(silentFlow),
  );
  // 2026-10-08: with no pair of options, the question checks the assumption
  // instead of leaving the reply without one (principle 8).
  check("reply: fewer than two follow-ups checks the assumption instead", silentDiagramNote({ ...silentFlow, suggestedFollowups: [{ id: "f1", prompt: "Only one" }] }) === "We drew the Canada to Bangladesh remittance. We assumed a bKash wallet payout. Is that right for you?");
  check(
    "reply: follow-ups that are requests, not a pair of options, check the assumption instead",
    silentDiagramNote({ ...silentFlow, suggestedFollowups: [{ id: "f1", prompt: "Show the custody view" }, { id: "f2", prompt: "What could go wrong here?" }] }) === "We drew the Canada to Bangladesh remittance. We assumed a bKash wallet payout. Is that right for you?",
  );
  check("reply: an edit fallback stays one sentence", silentDiagramNote(silentFlow, "edit") === "We updated Canada to Bangladesh remittance.");
  const caught = premiseNote("etranser to bangaldesh")!.lead;
  check(
    "reply: a caught premise leads the empty-prose fallback, in place of the We drew line and the first assumption",
    silentDiagramNote(silentFlow, "generate", caught) ===
      "You asked for Interac e-Transfer to Bangladesh. Interac e-Transfer only moves money between Canadian accounts, so to make that work you'd fund a transfer service by Interac e-Transfer, and it pays out in Bangladesh. Which should it be: pay out to a bank account, or the recipient collects cash?",
    silentDiagramNote(silentFlow, "generate", caught),
  );
  check(
    "reply: the fallback names generic nouns in lower case, keeps names, and reads chips as options",
    silentDiagramNote({
      ...silentFlow,
      metadata: { ...silentFlow.metadata, title: "Canada to Kenya Remittance" },
      suggestedFollowups: [{ id: "f1", prompt: "Use a bKash wallet payout instead" }, { id: "f2", prompt: "Interac e-Transfer Payment" }],
    }) === "We drew the Canada to Kenya remittance. We assumed a bKash wallet payout. Which should it be: a bKash wallet payout, or Interac e-Transfer Payment?",
    silentDiagramNote({ ...silentFlow, metadata: { ...silentFlow.metadata, title: "Canada to Kenya Remittance" }, suggestedFollowups: [{ id: "f1", prompt: "Use a bKash wallet payout instead" }, { id: "f2", prompt: "Interac e-Transfer Payment" }] }),
  );
  check("reply: an edit fallback ignores the premise", silentDiagramNote(silentFlow, "edit", caught) === "We updated Canada to Bangladesh remittance.");
}
}
