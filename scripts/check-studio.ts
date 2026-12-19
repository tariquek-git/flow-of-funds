/**
 * Studio redesign checks (pure, no DOM): party role mapping, layer chip logic,
 * note-pin placement, and the "no banners over the canvas" guard.
 *
 * Run: pnpm exec tsx scripts/check-studio.ts   (also part of `pnpm test`)
 */
import { parseChatDock } from "../src/lib/state/chatDock";
import { parseThemeChoice, THEME_BOOT_SCRIPT } from "../src/lib/state/themeBoot";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { countryTag, PARTY_ROLES, partyRole, roleCaption } from "../src/lib/diagram/roles";
import { staticDiagram } from "../src/lib/export/staticDiagram";
import { brandBadge, railBrand } from "../src/lib/diagram/brands";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { chipActive, chipClick, type ChipState } from "../src/lib/state/layerChips";
import { buildEdges, lensList } from "../src/lib/diagram/layout";
import { cutoffFlags, shortTiming } from "../src/lib/diagram/timingTags";
import { compactTiming, V2_TIMING_MAX } from "../src/lib/diagram/layoutV2";
import { cardsMinZoom, keepCardsInBand, LABEL_FONT_PX, legibleMinZoom, READABLE_LABEL_PX, zoomForCards } from "../src/lib/diagram/legibility";
import { COMMUNITY_NAME, FOOTER_LINKS } from "../src/lib/site";
import { CHIP_MAX, chipText, pickChips } from "../src/lib/flows/chipText";
import { aiDrawnNote, flowNotes, MAX_NOTES, notePins } from "../src/lib/flows/notes";
import { simplificationsFor } from "../src/lib/flows/simplifies";
import type { FlowOfFunds } from "../src/lib/schema/flow";
import { validateFlow } from "../src/lib/schema/validate";
import { hasUnsavedWork, useStudio, type ChatMessage } from "../src/lib/state/store";

let failures = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
  } catch (e) {
    failures++;
    console.error(`FAIL ${name}: ${(e as Error).message}`);
  }
}

// ─── party role icons ───────────────────────────────────────────────────────
check("role: subtype wins", () => {
  assert.equal(partyRole({ type: "institution", subtype: "network", label: "Visa network" }), "network");
  // Lynx is the settlement system itself: settlement-service style (beta round 2).
  assert.equal(partyRole({ type: "institution", subtype: "operator", label: "Lynx (Payments Canada)" }), "settlement");
  assert.equal(partyRole({ type: "intermediary", subtype: "processor", label: "Bank of Canada gateway" }), "processor");
  assert.equal(partyRole({ type: "institution", subtype: "central-bank", label: "Eurosystem" }), "central-bank");
});
check("role: central bank only by name; custody alone makes a settlement account", () => {
  assert.equal(partyRole({ type: "treasury", label: "Settlement", custody: { kind: "central-bank" } }), "settlement");
  assert.equal(partyRole({ type: "treasury", label: "Bank of Canada settlement accounts" }), "central-bank");
  assert.equal(partyRole({ type: "treasury", label: "Fed master accounts" }), "central-bank");
});
check("role: structural fallbacks", () => {
  assert.equal(partyRole({ type: "endpoint", label: "US cardholder" }), "person");
  assert.equal(partyRole({ type: "endpoint", label: "Café" }), "merchant");
  assert.equal(partyRole({ type: "endpoint", label: "Canadian company" }), "merchant");
  assert.equal(partyRole({ type: "institution", label: "Issuer bank" }), "bank");
  assert.equal(partyRole({ type: "institution", label: "Acquirer / processor" }), "bank");
  assert.equal(partyRole({ type: "treasury", label: "Network settlement" }), "settlement");
  assert.equal(partyRole({ type: "intermediary", label: "Something" }), "processor");
  assert.equal(partyRole({ type: "institution", label: "Correspondent bank (USD)" }), "correspondent");
  assert.equal(partyRole({ type: "institution", label: "Financial regulator" }), "regulator");
});
// A shopper is a person, not a shop (polish review 2026-09-27): business words
// match as whole words only, and the share page names each party with the
// same role and caption as the studio card.
check("role: shopper is a person, shop and store are merchants, studio and share agree", () => {
  const cases: Array<[string, string | undefined, "person" | "merchant"]> = [
    ["UK shopper", undefined, "person"],
    ["UK shopper", "cardholder", "person"],
    ["Online shoppers", undefined, "person"],
    ["Storekeeper's customer", undefined, "person"],
    ["Corner shop", undefined, "merchant"],
    ["Online store", undefined, "merchant"],
    ["Coffee shops", undefined, "merchant"],
    ["Café", undefined, "merchant"],
    ["UK retailer", "merchant", "merchant"],
  ];
  const base = FLOW_CATALOG["interac-etransfer"];
  const flow: FlowOfFunds = {
    ...base,
    nodes: cases.map(([label, subtype], i) => ({ id: `p${i}`, type: "endpoint", label, ...(subtype ? { subtype } : {}) }) as FlowOfFunds["nodes"][number]),
    edges: [],
  };
  const share = new Map(staticDiagram(flow, "LR").nodes.map((n) => [n.id, n]));
  for (const n of flow.nodes) {
    const want = cases[Number(n.id.slice(1))][2];
    const studioRole = partyRole(n);
    assert.equal(studioRole, want, `studio role for ${n.label}`);
    const s = share.get(n.id)!;
    assert.equal(s.role, studioRole, `share role for ${n.label}`);
    assert.equal(s.caption, roleCaption(n, studioRole), `share caption for ${n.label}`);
  }
  assert.equal(share.get("p1")!.caption, "cardholder");
  assert.notEqual(share.get("p0")!.caption, "merchant");
});

check("role: beta round 2 parties (network, settlement service, central bank)", () => {
  assert.equal(partyRole({ type: "institution", subtype: "payment platform", label: "Interac e-Transfer platform" }), "network");
  assert.equal(partyRole({ type: "intermediary", subtype: "messaging network", label: "SWIFT" }), "network");
  assert.equal(partyRole({ type: "institution", label: "SWIFT" }), "network");
  assert.equal(partyRole({ type: "institution", label: "Visa" }), "network");
  assert.equal(partyRole({ type: "intermediary", label: "Mastercard network" }), "network");
  assert.equal(partyRole({ type: "intermediary", label: "NPCI UPI switch" }), "network");
  assert.equal(partyRole({ type: "institution", subtype: "central-bank", label: "Payments Canada ACSS settlement" }), "settlement");
  assert.equal(partyRole({ type: "treasury", label: "Payments Canada ACSS settlement", custody: { kind: "central-bank" } }), "settlement");
  assert.equal(partyRole({ type: "institution", subtype: "clearing-house", label: "SPI" }), "settlement");
  assert.equal(partyRole({ type: "treasury", label: "Visa settlement account (VSS)" }), "settlement");
  assert.equal(partyRole({ type: "institution", label: "Issuer's settlement bank" }), "bank");
  assert.equal(partyRole({ type: "institution", label: "Sending bank (Lynx participant)" }), "bank");
  // Payments Canada systems are never styled as the Bank of Canada (2026-09-25).
  for (const label of ["ACSS", "ACSS (Payments Canada)", "Bank of Canada ACSS settlement", "Lynx", "Payments Canada Real-Time Rail (RTR)", "Interbank settlement (Lynx)"]) {
    assert.notEqual(partyRole({ type: "treasury", label, custody: { kind: "central-bank" } }), "central-bank", label);
    assert.notEqual(partyRole({ type: "institution", subtype: "central-bank", label }), "central-bank", label);
  }
  for (const flow of Object.values(FLOW_CATALOG)) {
    for (const n of flow.nodes) {
      if (/\b(ACSS|Lynx|RTR)\b|Payments Canada/.test(n.label)) assert.notEqual(partyRole(n), "central-bank", `${flow.id}:${n.label}`);
    }
  }
  for (const label of ["Bank of Canada", "Federal Reserve", "European Central Bank", "Banco Central do Brasil", "Reserve Bank of India", "Bank of England"]) {
    assert.equal(partyRole({ type: "institution", subtype: "central-bank", label }), "central-bank", label);
  }
});
// QA 2026-10-07: a money transfer operator and its payout partner are not card
// processors. MTO / remittance provider is the fintech role, a payout partner
// that is a bank is a bank, and a wallet payout channel is a wallet.
check("role: money transfer operator is fintech, payout partner bank, wallet payout wallet", () => {
  assert.equal(partyRole({ type: "intermediary", subtype: "Money transfer operator", label: "Transfer service" }), "wallet");
  assert.equal(partyRole({ type: "intermediary", label: "Transfer service" }), "wallet");
  assert.equal(partyRole({ type: "intermediary", label: "Remittance provider" }), "wallet");
  assert.equal(partyRole({ type: "intermediary", subtype: "payout partner", label: "Philippine payout partner (typically a bank)" }), "bank");
  assert.equal(partyRole({ type: "intermediary", label: "Philippine payout partner (typically a bank)" }), "bank");
  assert.equal(partyRole({ type: "intermediary", label: "Payout partner" }), "bank");
  assert.equal(partyRole({ type: "intermediary", subtype: "payout partner", label: "GCash wallet payout" }), "wallet");
  assert.equal(partyRole({ type: "endpoint", label: "GCash" }), "wallet");
  // Real processors stay processors, and e-Transfer is still a network.
  assert.equal(partyRole({ type: "intermediary", subtype: "processor", label: "Payment processor" }), "processor");
  assert.equal(partyRole({ type: "intermediary", label: "Interac e-Transfer service" }), "network");
  // The legend row for the wallet role names the money transfer case.
  assert.match(PARTY_ROLES.find((r) => r.role === "wallet")!.examples, /money transfer/i);
});
check("country tags: global networks carry none; foreign banks their own", () => {
  assert.equal(countryTag({ label: "SWIFT", jurisdiction: "CA" }), undefined);
  assert.equal(countryTag({ label: "Visa settlement service", jurisdiction: "US" }), undefined);
  assert.equal(countryTag({ label: "Vietcombank" }), "VN");
  assert.equal(countryTag({ label: "Vietnam Supplier" }), "VN");
  assert.equal(countryTag({ label: "Interac e-Transfer platform", jurisdiction: "CA" }), "CA");
  assert.equal(countryTag({ label: "RBC", jurisdiction: "CA" }), "CA");
  assert.equal(countryTag({ label: "USD Correspondent Bank", jurisdiction: "US" }), "US");
});
check("role: every catalog node maps to a role", () => {
  for (const flow of Object.values(FLOW_CATALOG)) for (const n of flow.nodes) assert.ok(partyRole(n), n.id);
});
check("role: lynx wire has a central bank, visa has a settlement service", () => {
  assert.ok(FLOW_CATALOG["lynx-wire-ca"].nodes.some((n) => partyRole(n) === "central-bank"));
  assert.ok(FLOW_CATALOG["visa-four-party"].nodes.some((n) => partyRole(n) === "settlement"));
  assert.ok(FLOW_CATALOG["visa-four-party"].nodes.some((n) => partyRole(n) === "network"));
});
check("role: no brand logos on party cards; the badge is a wordmark, never initials (QA3)", () => {
  const src = readFileSync("src/components/FofNode.tsx", "utf8");
  assert.ok(!/simple-icons|NodeBrandBadge|BrandGlyph|monogram/.test(src));
  // Two capitals read as a country code next to the jurisdiction tag.
  assert.equal(brandBadge("Banknet"), "Mastercard");
  assert.equal(brandBadge("Lynx"), "Payments Canada");
  assert.equal(brandBadge("Card scheme (Amex network)"), null);
  assert.equal(brandBadge("American Express network"), "Amex");
  assert.equal(brandBadge("Interac network"), null, "the name already says it");
  assert.equal(brandBadge("ACH Operator (FedACH or EPN)"), null);
  assert.equal(brandBadge("Payments operator (FedACH)"), null);
});
check("brands: matchers use word boundaries (no brand inside ordinary words)", () => {
  for (const t of ["Separate settlement", "customer interaction", "impulse buy", "swiftly credited", "a pulsed retry", "discovered late", "advisable", "pixel", "unionpayment"]) {
    assert.equal(railBrand(t), null, t);
  }
  assert.equal(railBrand("SEPA Credit Transfer")?.label, "SEPA");
  assert.equal(railBrand("SCT Inst")?.label, "SEPA");
  assert.equal(railBrand("Interac e-Transfer")?.label, "Interac");
  assert.equal(railBrand("SWIFT messaging")?.label, "SWIFT");
  assert.equal(railBrand("VisaNet")?.label, "Visa");
  assert.equal(railBrand("Faster Payment System (Pay.UK)")?.label, "Faster Payments");
});
check("brands: Diners Club and PULSE keep their own names, not Discover's", () => {
  assert.equal(railBrand("Diners Club International")?.label, "Diners Club");
  assert.equal(railBrand("PULSE debit network")?.label, "PULSE");
  assert.equal(railBrand("Discover Global Network")?.label, "Discover");
});
check("about: trademark notice names the networks and disclaims affiliation", () => {
  const about = readFileSync("src/app/about/page.tsx", "utf8").replace(/\s+/g, " ");
  assert.ok(about.includes("Visa, Mastercard, Interac and other names and marks belong to their owners"));
  assert.ok(about.includes("is not affiliated with or endorsed by them."));
});
check("brands: no third-party logos anywhere, names in plain text only (PRODUCT.md)", () => {
  const brandsSrc = readFileSync("src/lib/diagram/brands.ts", "utf8");
  assert.ok(!/simple-icons|iconPath/.test(brandsSrc), "no logo marks in the brand table");
  assert.ok(!/#[0-9a-f]{6}/i.test(brandsSrc.replace(/\/\*[\s\S]*?\*\//g, "")), "no brand hex colours");
  assert.ok(!existsSync("src/components/BrandMark.tsx"), "the rail-chip mark component is gone");
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies?: Record<string, string> };
  assert.ok(!pkg.dependencies?.["simple-icons"], "no logo package");
});

// ─── layer chips ────────────────────────────────────────────────────────────
check("chips: click isolates, shift adds, All resets", () => {
  let st: ChipState = { layers: ["money", "message", "settlement"], timing: false };
  st = chipClick(st, "message", false);
  assert.deepEqual(st, { layers: ["message"], timing: false });
  st = chipClick(st, "settlement", true);
  assert.deepEqual(st.layers, ["message", "settlement"]);
  st = chipClick(st, "message", true);
  assert.deepEqual(st.layers, ["settlement"]);
  st = chipClick(st, "settlement", true);
  assert.deepEqual(st.layers, ["all"], "removing the last layer falls back to All");
  st = chipClick({ layers: ["money"], timing: false }, "all", false);
  assert.deepEqual(st, { layers: ["all"], timing: true });
  assert.ok(chipActive(st, "all") && chipActive(st, "timing") && !chipActive(st, "money"));
});
check("chips: shift-click from All starts a fresh set", () => {
  const st = chipClick({ layers: ["all"], timing: true }, "exception", true);
  assert.deepEqual(st.layers, ["exception"]);
  assert.equal(st.timing, true);
});
check("chips: Timing toggles the time tags and keeps the layers", () => {
  const st = chipClick({ layers: ["money"], timing: false }, "timing", false);
  assert.deepEqual(st, { layers: ["money"], timing: true });
  assert.deepEqual(chipClick(st, "timing", true).timing, false);
});
check("chips: layer set dims legs outside every chosen layer", () => {
  const flow = FLOW_CATALOG["visa-four-party"];
  const dimmed = (layers: Parameters<typeof lensList>[0]) =>
    buildEdges(flow, "standard", null, layers).filter((e) => (e.data as { _dimmed?: boolean })._dimmed).map((e) => e.id).sort();
  assert.deepEqual(dimmed(["all"]), []);
  const money = dimmed(["money"]);
  const message = dimmed(["message"]);
  const both = dimmed(["money", "message"]);
  assert.ok(money.length > 0 && message.length > 0);
  assert.deepEqual(both, money.filter((id) => message.includes(id)), "a leg is bright when ANY chosen layer covers it");
  assert.deepEqual(lensList([]), ["all"]);
});

// ─── note pins ──────────────────────────────────────────────────────────────
const base = FLOW_CATALOG["visa-four-party"];
const withNotes: FlowOfFunds = {
  ...base,
  annotations: [
    { id: "n1", type: "assumption", targetType: "node", targetId: "acquirer", text: "Assumption: processors are folded into the acquirer." },
    { id: "n2", type: "assumption", targetType: "canvas", text: "Settlement is shown as T+1 net." },
    { id: "n3", type: "note", targetType: "edge", targetId: "e8", text: "Interchange is netted." },
    { id: "n4", type: "warning", targetType: "node", targetId: "gone", text: "Target no longer exists." },
    { id: "ai-inferred-note", type: "warning", targetType: "canvas", text: "AI-inferred: mechanics are inferred beyond the knowledge base." },
  ],
};
// ─── timing tags ────────────────────────────────────────────────────────────
check("timing: short forms from the edge's own timing text", () => {
  assert.equal(shortTiming("T+1 net settlement"), "T+1 net settlement");
  assert.equal(shortTiming("real-time (response within ~15s)"), "~15s");
  assert.equal(shortTiming("~2s"), "~2s");
  assert.equal(shortTiming("T+0 end-of-day batch"), "T+0 end-of-day batch");
  assert.equal(shortTiming("Next business day (net)"), "next business day");
  assert.equal(shortTiming("deferred net settlement, ~3x/business day (next business day for weekend/holiday payments)"), "next business day");
  assert.equal(shortTiming("Settlement date (T+1 or Same Day ACH)"), "T+1 or Same Day ACH");
  assert.equal(shortTiming(undefined), null);
  assert.equal(shortTiming("  "), null);
});
check("timing: every catalog tag is short", () => {
  for (const f of Object.values(FLOW_CATALOG)) for (const e of f.edges) {
    const tag = shortTiming(e.timing);
    if (e.timing) assert.ok(tag && tag.length <= 27, `${f.id}/${e.id}: ${tag}`);
  }
});
check("timing: pill tags are whole short forms, never a phrase cut off mid-way (QA3)", () => {
  assert.equal(compactTiming("On wire receipt"), "on wire receipt");
  assert.equal(compactTiming("After the cover settles"), "after settlement");
  assert.equal(compactTiming("Before the ACH cut-off"), "before ACH cut-off");
  assert.equal(compactTiming("After N block confirmations"), "after confirmation");
  assert.equal(compactTiming("On receipt of funds"), "on receipt");
  assert.equal(compactTiming("By 9 am local time on pay date"), "by 9 am");
  assert.equal(compactTiming("Settlement date (T+1 or Same Day ACH)"), "T+1");
  assert.equal(shortTiming("Treated as economically final after N confirmations")?.includes("economical…"), false);
  for (const f of Object.values(FLOW_CATALOG)) for (const e of f.edges) {
    const tag = compactTiming(e.timing);
    if (tag) assert.ok(tag.length <= V2_TIMING_MAX && !tag.endsWith("…"), `${f.id}/${e.id}: ${tag}`);
  }
});
check("privacy: data-handling notices stay off the landing, studio, share page and feedback", () => {
  const files = [
    "src/components/Landing.tsx",
    "src/components/ChatDock.tsx",
    "src/components/CommandBar.tsx",
    "src/components/ShareAnalytics.tsx",
    "src/components/FlowRating.tsx",
    "src/components/FeedbackButton.tsx",
  ];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    assert.ok(!src.includes("PROMPT_NOTICE"), f);
    assert.ok(!/confidential|personal details|We keep prompts|We store your email|Leave out confidential/i.test(src), f);
    assert.ok(!src.includes('href="/privacy"'), `${f}: no inline privacy link`);
  }
  const privacy = readFileSync("src/app/privacy/page.tsx", "utf8");
  assert.ok(/taken out of those counts/.test(privacy), "privacy page says typed words are taken out of the counts");
  assert.ok(/make the tool better/.test(privacy), "privacy page says why we count");
  assert.ok(/Google Analytics/.test(privacy) && /Vercel Analytics/.test(privacy));
  assert.ok(/Global Privacy Control or Do Not Track/.test(privacy) && /\?notrack=1/.test(privacy));
});
check("legibility floor: font sizes match the leg pill and card classes", () => {
  const edge = readFileSync("src/components/FofEdgeV2.tsx", "utf8");
  const node = readFileSync("src/components/FofNode.tsx", "utf8");
  assert.ok(edge.includes(`text-[${LABEL_FONT_PX.leg}px] font-medium`), "leg pill text size");
  assert.ok(node.includes(`"text-[${LABEL_FONT_PX.cardName.overview}px] leading-[1.2]`), "Brief card name size");
  assert.ok(node.includes(`"text-[${LABEL_FONT_PX.cardName.standard}px] leading-[1.2]"`), "card name size");
  assert.ok(node.includes(`line-clamp-3 text-[${LABEL_FONT_PX.cardDescription}px]`), "Technical description size");
});
check("timing: cut-off flag only where the text says so, on the source party", () => {
  const flow = { ...base, edges: base.edges.map((e) => (e.id === "e5" ? { ...e, timing: "Before the 23:00 cut-off" } : e)) };
  assert.deepEqual([...cutoffFlags(flow)], [["acquirer", "Cut-off 23:00"]]);
  assert.equal(cutoffFlags(base).size, 0);
});

// Three notes at most (MAX_NOTES), so drop n2 to keep every placement case in view.
const fewNotes: FlowOfFunds = { ...withNotes, annotations: withNotes.annotations!.filter((a) => a.id !== "n2") };
check("notes: targeted notes pin, others live in the popover only", () => {
  const notes = flowNotes(fewNotes);
  const byId = new Map(notes.map((n) => [n.id, n]));
  assert.deepEqual(byId.get("n1")?.target, { kind: "node", id: "acquirer" });
  assert.deepEqual(byId.get("n3")?.target, { kind: "edge", id: "e8" });
  assert.equal(byId.get("n4")?.target, null, "a note on a missing element must not pin");
  assert.ok(!byId.has("ai-inferred-note"), "the AI caveat is the popover's closing line, not a note");
  assert.equal(byId.get("n1")?.text, "processors are folded into the acquirer.", "type label stripped");
});
check("notes: numbered 1..N, no gaps, pins carry their numbers", () => {
  const notes = flowNotes(fewNotes);
  assert.deepEqual(notes.map((n) => n.n), notes.map((_, i) => i + 1));
  const pins = notePins(notes);
  assert.deepEqual(pins.get("node:acquirer"), [1]);
  assert.deepEqual(pins.get("edge:e8"), [3]);
  assert.equal(pins.size, 2);
});
check("notes: at most three, the flow's own assumptions and warnings first", () => {
  assert.equal(MAX_NOTES, 3);
  // n3 (a plain note) ranks after the assumptions and the warning; curated
  // rail bullets come last and fall off when the flow's own notes fill the panel.
  assert.deepEqual(flowNotes(withNotes).map((n) => n.id), ["n1", "n2", "n4"]);
  for (const flow of Object.values(FLOW_CATALOG)) assert.ok(flowNotes(flow).length <= MAX_NOTES, flow.id);
  // With one note of its own, curated bullets fill the rest, after it.
  const one: FlowOfFunds = { ...base, annotations: [withNotes.annotations![1]] };
  const ids = flowNotes(one).map((n) => n.id);
  assert.equal(ids[0], "n2");
  assert.equal(ids.length, 3);
  assert.ok(ids.slice(1).every((id) => id.startsWith("simplify:")), ids.join());
});
check("notes: a warning is titled Watch for, not the chat flag's Check this", () => {
  const warn: FlowOfFunds = { ...base, annotations: [{ id: "w1", type: "warning", targetType: "canvas", text: "Settlement can take a day." }] };
  assert.equal(flowNotes(warn)[0].title, "Watch for");
  assert.ok(!flowNotes(warn).some((n) => n.title === "Check this"));
});
check("notes: an AI-drawn remittance borrows no domestic rail card", () => {
  const etr = FLOW_CATALOG["interac-etransfer"];
  const remit: FlowOfFunds = { ...etr, id: "ai-remit", metadata: { ...etr.metadata, title: "Canada-to-Bangladesh remittance funded by Interac e-Transfer" } };
  assert.deepEqual(simplificationsFor(remit), []);
  // The same flow as a plain domestic e-Transfer keeps the Interac card.
  const plain: FlowOfFunds = { ...etr, id: "ai-etr" };
  assert.ok(simplificationsFor(plain).some((c) => c.title === "Interac e-Transfer"));
});
check("notes: the AI caveat sits once on the popover's closing line, no pill in the top bar", () => {
  const pop = readFileSync("src/components/SimplifiesPopover.tsx", "utf8");
  assert.ok(/aiDrawnNote\(flow\)/.test(pop) && /\{inferred \?/.test(pop), "popover closing line carries the AI-inferred caveat");
  const bar = readFileSync("src/components/WorkspaceToolbar.tsx", "utf8");
  assert.ok(!/ProvenanceTag|fs-tag|: "Drawn by AI"\}/.test(bar), "no Drawn by AI pill in the studio top bar");
  assert.equal(aiDrawnNote({ ...base, annotations: [{ id: "ai-inferred-note", type: "warning", targetType: "canvas", text: "AI-inferred: BEFTN and NPSB payout timing. Check these details before relying on them." }] }), "BEFTN and NPSB payout timing.");
});
check("notes: AI caveat drives the title tag in product voice", () => {
  const text = aiDrawnNote(withNotes) ?? "";
  assert.ok(text && !/knowledge base/i.test(text) && !/AI-inferred/i.test(text), text);
  assert.equal(aiDrawnNote(base), null);
});
check("notes: every catalog note resolves (curated bullets included)", () => {
  for (const flow of Object.values(FLOW_CATALOG)) {
    for (const n of flowNotes(flow)) assert.ok(n.text.trim(), `${flow.id} ${n.id}`);
  }
});
check("no banners over the canvas", () => {
  const studio = readFileSync("src/components/Studio.tsx", "utf8");
  assert.ok(!/CanvasCallouts|data-fof-callouts/.test(studio), "Studio must not stack callout banners over the canvas");
  const canvas = readFileSync("src/components/FlowCanvas.tsx", "utf8");
  assert.ok(!/Assumption<\/|prefix: "Assumption"/.test(studio + canvas));
});

// ─── suggestion chips ───────────────────────────────────────────────────────
check("chips: short plain label wins, jargon drops out, a long prompt is shortened (never dropped)", () => {
  assert.equal(chipText({ prompt: "Render this through the compliance lens." }), null);
  assert.equal(chipText({ prompt: "Critique this flow for missing parties or inconsistent rails." }), null);
  assert.equal(chipText({ prompt: "Show how RTR settlement accounts are funded through Lynx." }), "Show how RTR settlement…");
  assert.equal(chipText({ prompt: "Show the settlement between the banks" }), "Show settlement between banks");
  assert.equal(chipText({ prompt: "Show how RTR settlement accounts are funded through Lynx.", label: "How are RTR accounts funded?" }), "How are RTR accounts funded?");
  assert.equal(chipText({ prompt: "Where does the fee go?" }), "Where does the fee go?");
  const picked = pickChips(["A", "a", "B", null, "C", "D"], (x) => x, 3).map((c) => c.text);
  assert.deepEqual(picked, ["A", "B", "C"]);
});
check("chips: every example's follow-ups give plain chips of at most 32 characters", () => {
  for (const flow of Object.values(FLOW_CATALOG)) {
    const texts = (flow.suggestedFollowups ?? []).map((f) => chipText(f));
    assert.ok(texts.filter(Boolean).length >= 2, `${flow.id}: ${JSON.stringify(texts)}`);
    for (const f of flow.suggestedFollowups ?? []) {
      assert.ok(!/\b(lens|critique|render)\b/i.test(f.prompt), `${flow.id}: jargon in "${f.prompt}"`);
      if (f.label) assert.ok(f.label.length <= CHIP_MAX, f.label);
    }
  }
  assert.deepEqual(
    (FLOW_CATALOG["visa-four-party"].suggestedFollowups ?? []).map((f) => chipText(f)),
    ["What if it's a debit card?", "Where does the fee go?", "Show a chargeback"],
  );
});

// ─── studio chrome wiring ───────────────────────────────────────────────────
check("shortcuts sheet is minimal: / [ ] Ctrl+\\ Esc ?", () => {
  const src = readFileSync("src/components/StudioShortcuts.tsx", "utf8");
  for (const k of ['"/"', '"["', '"]"', '"\\\\"', '"Esc"', '"?"']) assert.ok(src.includes(k), k);
  assert.ok(!/Play or pause|Space/.test(src), "no playback shortcut");
});
check("no playback, clock or timeline view for the Timing layer", () => {
  const src = ["WorkspaceToolbar", "FofEdge", "FlowCanvas", "Legend"].map((f) => readFileSync(`src/components/${f}.tsx`, "utf8")).join("\n");
  assert.ok(!/\bPlay\b|playback|Tue 14:02/.test(src));
});
check("inspector is the right panel and chat is a docked side panel", () => {
  const editor = readFileSync("src/components/ElementEditor.tsx", "utf8");
  assert.ok(editor.includes("right-0 top-0") && editor.includes("w-[340px]"));
  // Rebrand 2026-09-26: the assistant is a full-height column beside the
  // canvas (left or right, or a 48px rail), never a card over the diagram. Only
  // the phone sheet overlaps the canvas, so only it carries data-fof-dock (the
  // fit's bottom inset).
  const dock = readFileSync("src/components/ChatDock.tsx", "utf8");
  assert.ok(dock.includes('className="fs-rail"') && dock.includes("fs-chat") && dock.includes('isMobile ? { "data-fof-dock": "" } : {}'));
  assert.ok(!dock.includes("max-w-[720px]"), "the old floating prompt bar is gone");
  const css = readFileSync("src/components/studio-chrome.css", "utf8");
  assert.ok(/--chat-w\)/.test(css) && /grid-template-areas: "chat canvas"/.test(css));
  const studio = readFileSync("src/components/Studio.tsx", "utf8");
  assert.ok(studio.indexOf("<FlowCanvas />") < studio.indexOf("<ChatDock"), "the canvas column comes first; the grid places the dock");
});
check("floor fit keeps the party cards inside the canvas column, not under the chat card", () => {
  // Final review: an 8-party Visa flow at 1440x900, chat docked right, opened
  // at the 0.8 floor with its frame's start (a leg pill) at the 25.6px gutter,
  // the first card at 330px and the last card ending at 1467px in a 1044px
  // canvas column. Measured numbers (pane px, flow units for the cards).
  const zoom = 0.8;
  const band = { left: 0, width: 1044 };
  const gutter = 25.6;
  const at = (x: number, c: { left: number; right: number }) => [x + c.left * zoom, x + c.right * zoom];
  // Cards wider than the column: the first card is parked at the gutter, so
  // they overflow on the right only (the side the reader pans toward).
  const wide = { left: (330 - 6.4) / zoom, right: (1467 - 6.4) / zoom };
  const [l1, r1] = at(keepCardsInBand(6.4, wide, zoom, band, gutter), wide);
  assert.ok(Math.abs(l1 - gutter) < 0.01 && r1 > band.width, `${l1} ${r1}`);
  // Cards that fit: slid in just far enough, every card inside the column.
  const fits = { left: 228 / zoom, right: 1052 / zoom };
  const [l2, r2] = at(keepCardsInBand(0, fits, zoom, band, gutter), fits);
  assert.ok(l2 >= gutter && Math.abs(r2 - (band.width - gutter)) < 0.01, `${l2} ${r2}`);
  // Already inside: untouched (and never moved right).
  assert.equal(keepCardsInBand(0, { left: 40, right: 900 }, zoom, band, gutter), 0);
  // Dock left: the band is the canvas column wherever it sits.
  const [l3, r3] = at(keepCardsInBand(396, fits, zoom, { left: 396, width: 1044 }, gutter), fits);
  assert.ok(l3 >= 396 + gutter && r3 <= 396 + 1044 - gutter + 0.01, `${l3} ${r3}`);
  // FlowCanvas applies it on the overflowing axis. The pane it measures is
  // the canvas column, which excludes the docked chat card and its inset.
  const canvas = readFileSync("src/components/FlowCanvas.tsx", "utf8");
  assert.ok(/if \(!fitsX\) \{[\s\S]{0,1400}x = keepCardsInBand\(x, cardsX, zoom, full, 2 \* M \* zoom\);/.test(canvas));
  const chrome = readFileSync("src/components/studio-chrome.css", "utf8");
  assert.ok(/\n\.fs-chat \{\s*grid-area: chat;\s*position: relative;/.test(chrome), "desktop chat card sits in its own column, never over the canvas");
});
check("first view: every party card fits when it can, party names stay readable", () => {
  // QA round 4: a 10-party flow opened at the 0.8 floor with its last party
  // behind the chat until Fit to screen. The floor now drops only as far as
  // the CARDS need (legs and pills may still overflow), never below the zoom
  // that keeps a party name at READABLE_LABEL_PX.
  const floor = legibleMinZoom("standard");
  const min = cardsMinZoom("standard");
  assert.ok(Math.abs(min * LABEL_FONT_PX.cardName.standard - READABLE_LABEL_PX) < 1e-9 && min < floor);
  const band = { width: 1044, height: 700 };
  const g = 25.6;
  // Cards that fit at the floor keep it.
  assert.equal(zoomForCards(floor, min, { width: 1000, height: 500 }, band, g), floor);
  // Cards 1387 units wide (the QA4 Apple Pay flow): lowered just enough.
  const z = zoomForCards(floor, min, { width: 1387, height: 500 }, band, g);
  assert.ok(z < floor && z > min && Math.abs(1387 * z - (band.width - 2 * g)) < 0.01, String(z));
  // Too tall at the floor (the 12-step Interac flow): lowered for height too.
  const zy = zoomForCards(floor, min, { width: 800, height: 900 }, band, g);
  assert.ok(Math.abs(900 * zy - (band.height - 2 * g)) < 0.01, String(zy));
  // Far too wide: clamped at the readable minimum, the cards overflow right.
  assert.equal(zoomForCards(floor, min, { width: 4000, height: 500 }, band, g), min);
  // The y axis uses the same slide: the top card stays at the gutter below
  // the toolbar, the view rises just enough to lift the last card clear of
  // the bottom overlays.
  // Frame top (a leg pill) at 100 units, parked at the gutter; cards 160-900.
  const cardsY = { left: 160, right: 900 };
  const y0 = 70 + 24 - 100 * 0.75;
  const y = keepCardsInBand(y0, cardsY, 0.75, { left: 70, width: 640 }, 24);
  assert.ok(y < y0 && 160 * 0.75 + y >= 70 + 24 - 0.01 && Math.abs(900 * 0.75 + y - (70 + 640 - 24)) < 0.01, String(y));
  const canvas = readFileSync("src/components/FlowCanvas.tsx", "utf8");
  assert.ok(/zoomForCards\(\s*LEGIBLE_MIN_ZOOM,\s*cardsMinZoom\(detailNow\)/.test(canvas), "the floor fit uses zoomForCards");
  // The y axis anchors the top row's pills as well as the cards (toolbar fix, 2026-10-01).
  assert.ok(/y = keepCardsInBand\(\s*y,\s*\{ left: Math\.min\(cardsY\.left, pillTop\), right: cardsY\.right \},\s*zoom,\s*\{ left: full\.top, width: full\.height \},\s*2 \* M \* zoom,\s*\);/.test(canvas));
});
check("fit keeps the diagram clear of the PARTIES strip and the zoom bar", () => {
  // Polish: the bottom row of a tall flow opened under the bottom overlays.
  const canvas = readFileSync("src/components/FlowCanvas.tsx", "utf8");
  assert.ok(canvas.includes('querySelectorAll<HTMLElement>(".fs-parties, .react-flow__controls.fof-zoom")'));
  assert.ok(canvas.includes('querySelector<HTMLElement>("[data-fof-toolbar]")'), "the top inset still reads the canvas toolbar");
  // The labelled Fit to screen button really widens (the size rule it must
  // beat has four classes), and the PARTIES strip leaves it room.
  const globals = readFileSync("src/app/globals.css", "utf8");
  assert.ok(globals.includes(".react-flow__controls.fof-zoom.fof-controls-cropped .react-flow__controls-button.fof-fit-button {\n  width: auto;"));
  const chrome = readFileSync("src/components/studio-chrome.css", "utf8");
  assert.ok(/\.fof-canvas-bg:has\(\.fof-controls-cropped\) \.fs-parties \{\s*max-width: calc\(100% - 330px\);/.test(chrome));
});
check("landing: Enter sends and Shift+Enter adds a line, even before hydration", () => {
  const landing = readFileSync("src/components/Landing.tsx", "utf8");
  assert.ok(/e\.key === "Enter" && !e\.shiftKey && !e\.nativeEvent\.isComposing/.test(landing), "same rule as the studio composer");
  assert.ok(landing.includes("<script dangerouslySetInnerHTML={{ __html: LANDING_EARLY_KEYS }} />"));
  assert.ok(/e\.key!=="Enter"\|\|e\.shiftKey\|\|e\.isComposing/.test(landing), "the early script keeps Shift+Enter a newline");
  assert.ok(/if \(enter && canSend\(draft\)\) handoff\(draft, "input"\);/.test(landing));
});
check("authorship: byline, /about, one contact and the shared footer links", () => {
  const landing = readFileSync("src/components/Landing.tsx", "utf8");
  assert.ok(landing.includes('className="fl-by"') && landing.includes("This is the whiteboard."), "landing byline under the subcopy");
  const about = readFileSync("src/app/about/page.tsx", "utf8");
  // One short section (owner, 2026-10-02), then the colophon: Fintech North,
  // the byline to tariquekhan.ca and the one contact.
  assert.equal((about.match(/<section\b/g) ?? []).length, 2, "about: one content section plus the contact colophon");
  assert.ok(about.includes("Why I built it, and how it works"), "about: the one section");
  for (const k of ["BUILT_BY", "AUTHOR_URL", "COMMUNITY_URL", "CONTACT_HREF", "CONTACT_EMAIL"]) assert.ok(about.includes(`{${k}}`), `about: ${k}`);
  assert.ok(about.includes('href="/privacy"') && about.includes('href="/terms"'));
  // One contact everywhere (owner, 2026-10-01): hello@fintechnorth.ca, defined
  // once in lib/site.ts. No other address appears in src/, and the public text
  // files (security.txt, llms.txt) carry the same one.
  const site = readFileSync("src/lib/site.ts", "utf8");
  const emails = new Set(site.match(/[\w.+-]+@[\w.-]+\.[a-z]+/g));
  assert.deepEqual([...emails], ["hello@fintechnorth.ca"]);
  const srcFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? srcFiles(`${dir}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${dir}/${e.name}`] : [],
    );
  for (const f of srcFiles("src")) {
    const stray = (readFileSync(f, "utf8").match(/[\w.+-]+@[\w.-]+\.(?:ca|com|org|net)\b/g) ?? []).filter(
      (m) => !m.endsWith("@example.com") && !(f === "src/lib/site.ts" && m === "hello@fintechnorth.ca"), // example.com is a placeholder
    );
    assert.deepEqual(stray, [], `${f}: contact addresses live only in lib/site.ts`);
  }
  for (const f of ["public/.well-known/security.txt", "public/llms.txt"]) {
    const found = new Set(readFileSync(f, "utf8").match(/[\w.+-]+@[\w.-]+\.[a-z]+/g));
    assert.deepEqual([...found], ["hello@fintechnorth.ca"], `${f}: the one contact`);
  }
  assert.deepEqual(FOOTER_LINKS.map((l) => l.label), ["About", "Contact", "Privacy", "Terms"]);
  assert.equal(FOOTER_LINKS.find((l) => l.key === "contact")?.href.startsWith("mailto:hello@fintechnorth.ca"), true);
  // Same tab, no tracking parameters.
  for (const f of ["src/app/about/page.tsx", "src/components/SiteChrome.tsx", "src/components/Landing.tsx", "src/lib/site.ts"]) {
    const src = readFileSync(f, "utf8");
    assert.ok(!src.includes('target="_blank"') && !/[?&](utm_|ref=)/.test(src), `${f}: same tab, no tracking`);
  }
  assert.ok(readFileSync("src/components/SiteChrome.tsx", "utf8").includes("FOOTER_LINKS"));
  assert.ok(readFileSync("src/components/WorkspaceToolbar.tsx", "utf8").includes("About Tarique &amp; Flow of Funds"));
  assert.ok(readFileSync("src/components/share/SharedFlowPage.tsx", "utf8").includes("<Colophon"), "share page names the tool and author (colophon)");
  assert.ok(readFileSync("src/app/sitemap.ts", "utf8").includes("/about"));
  assert.ok(/"\/about"/.test(readFileSync("src/middleware.ts", "utf8")), "about is public");
});
check("share menu: Mermaid and JSON live under Developer, not in Share", () => {
  const cluster = readFileSync("src/components/ControlCluster.tsx", "utf8");
  const exp = cluster.slice(cluster.indexOf('popover === "export"'), cluster.indexOf("{/* Developer:"));
  assert.ok(exp.includes("Export image (PNG)") && !exp.includes("Mermaid") && !exp.includes("JSON") && !exp.includes("For engineers"));
  const dev = cluster.slice(cluster.indexOf('popover === "developer"'), cluster.indexOf('popover === "info"'));
  assert.ok(dev.includes("Copy Mermaid") && dev.includes("Download flow (JSON)") && dev.includes("Open flow (JSON)"));
  const toolbar = readFileSync("src/components/WorkspaceToolbar.tsx", "utf8");
  assert.ok(toolbar.includes('setPopover("developer")'));
});
// ─── default UI: rarely used tools only with ?debug=1 (owner, 2026-10-01) ───
check("declutter: Developer, layouts and Ledger / Where it sits sit behind ?debug=1", () => {
  const hook = readFileSync("src/components/useDebugTools.ts", "utf8");
  assert.ok(hook.includes('get("debug") === "1"'), "useDebugTools reads ?debug=1");
  const toolbar = readFileSync("src/components/WorkspaceToolbar.tsx", "utf8");
  assert.ok(/\{tools && \(\s*<button type="button" className=\{item\} onClick=\{run\(\(\) => s\(\)\.setPopover\("developer"\)\)\}>/.test(toolbar), "Developer item gated");
  assert.ok(toolbar.includes('(tools || view !== "map") && ('), "layout switch gated (kept when off the default)");
  assert.ok(toolbar.includes('c.key === "custody" ? custody && tools : c.key === "ledger" ? tools : exceptions || tools'), "More layers gated");
  // 2026-11-09: the extra layers are rows in the ⋯ menu (none when the flow
  // has none), and the canvas toolbar carries only the view filter.
  assert.ok(toolbar.includes("{extraLayers.map((c) => (") && !toolbar.includes("function MoreLayers"), "no empty More button");
  const canvasBar = readFileSync("src/components/CanvasToolbar.tsx", "utf8");
  assert.ok(!/KeyButton|MoreLayers|"timing"/.test(canvasBar), "canvas toolbar: view filter only (Timing, Key and extra layers live in the menu)");
  assert.ok(!readFileSync("src/components/ChatDock.tsx", "utf8").includes("Make this mine"), "Make this mine is gone");
});

// ─── the first fit keeps the top row clear of the floating layer toolbar ────
check("fit: the toolbar's height is reserved before it mounts, and a fit under it is redone", () => {
  const canvas = readFileSync("src/components/FlowCanvas.tsx", "utf8");
  assert.ok(canvas.includes("TOOLBAR_RESERVE.desktop") && canvas.includes("TOOLBAR_RESERVE.mobile"), "reserve when the toolbar is absent");
  assert.ok(canvas.includes("if (Number.isFinite(cardTop) && cardTop < bandTop - 4) return false;"), "settle loop checks the toolbar band");
  assert.ok(canvas.includes("{ left: Math.min(cardsY.left, pillTop), right: cardsY.right }"), "top-row pills anchor a tall flow too");
});

// ─── landing: a press anywhere in the prompt box focuses the prompt ─────────
check("landing: the prompt box focuses its textarea, before and after hydration", () => {
  const landing = readFileSync("src/components/Landing.tsx", "utf8");
  assert.ok(landing.includes('f.addEventListener("click",function(e){if(!off(e))q.focus()})'), "pre-hydration shim");
  assert.ok(/onClick=\{\(e\) => \{\s*if \(onBoxChrome\(e\)\) inputRef\.current\?\.focus\(\);/.test(landing), "hydrated handler");
});

// ─── inspector: regulators at every label level, only when named ───────────
check("inspector: Regulated by shows on the party explainer when the flow names regulators", () => {
  const explainer = readFileSync("src/components/ElementExplainer.tsx", "utf8");
  assert.ok(explainer.includes("(node.regulators ?? []).filter(present)") && explainer.includes("Regulated by "));
});

// ─── brand: Fintech North, one spelling ─────────────────────────────────────
check("brand: the community is spelled Fintech North everywhere visible", () => {
  assert.equal(COMMUNITY_NAME, "Fintech North");
  for (const f of ["src/app/about/page.tsx", "src/lib/site.ts", "src/lib/colophon.ts", "src/components/share/SharedFlowPage.tsx", "src/components/Landing.tsx"]) {
    assert.ok(!readFileSync(f, "utf8").includes("FinTech North"), f);
  }
});

check("phone: a loaded diagram opens on the Steps list, with View map", () => {
  const studio = readFileSync("src/components/Studio.tsx", "utf8");
  assert.ok(/if \(!useStudio\.getState\(\)\.chatOpen\) useStudio\.getState\(\)\.setMobileView\("steps"\);/.test(studio));
  const steps = readFileSync("src/components/StepView.tsx", "utf8");
  assert.ok(steps.includes("View map") && steps.includes("closeSteps("));
});
check("chat dock: side and collapsed state parse safely and default right/open", () => {
  assert.deepEqual(parseChatDock(null), { side: "right", collapsed: false });
  assert.deepEqual(parseChatDock('{"side":"left","collapsed":true}'), { side: "left", collapsed: true });
  assert.deepEqual(parseChatDock("not json"), { side: "right", collapsed: false });
  assert.deepEqual(parseChatDock('{"side":"up"}'), { side: "right", collapsed: false });
});
check("theme: light for everyone, dark only as a stored opt-in, boot script inline-safe (look v2)", () => {
  assert.equal(parseThemeChoice(null), "light");
  assert.equal(parseThemeChoice("dark"), "dark");
  assert.equal(parseThemeChoice("system"), "light", "an old 'system' choice no longer follows the OS");
  assert.equal(parseThemeChoice("sepia"), "light");
  assert.ok(!THEME_BOOT_SCRIPT.includes("prefers-color-scheme"), "the system colour scheme never picks the theme");
  assert.ok(THEME_BOOT_SCRIPT.includes("try{") && THEME_BOOT_SCRIPT.includes('"dark"'));
  assert.ok(!THEME_BOOT_SCRIPT.includes("</script"));
  // The toggle lives in the top bar and the site header, not only in a menu.
  assert.ok(readFileSync("src/components/WorkspaceToolbar.tsx", "utf8").includes("<ThemeToggle"));
  assert.ok(readFileSync("src/components/SiteChrome.tsx", "utf8").includes("<ThemeToggle"));
  // No "charcoal chrome in both themes": the chrome tokens flip with the theme.
  const css = readFileSync("src/app/globals.css", "utf8");
  assert.ok(/:root \{[\s\S]*?--chrome-0: #FFFFFF;/.test(css), "light top bar is white");
  assert.ok(/:root\[data-theme="dark"\] \{[\s\S]*?--chrome-0: #121218;/.test(css), "dark top bar is charcoal");
  // No warm beige surfaces anywhere (owner, 2026-09-26).
  for (const f of ["src/app/globals.css", "src/app/landing.css", "src/components/studio-chrome.css", "src/components/site-header.css"]) {
    const src = readFileSync(f, "utf8");
    assert.ok(!/#(f4f0e6|fbf9f3|ede7da|faf7f0|e4dfd2)\b|rgba\(237, ?231, ?218/i.test(src), `${f} has a warm beige tone`);
  }
});

// ─── launch prep: beta 2 LOW list (New diagram, stale bar, refusal) ──────────
{
  const seed = FLOW_CATALOG["visa-four-party"];
  const mine: FlowOfFunds = { ...seed, id: "mine-1", metadata: { ...seed.metadata, source: "user-edited" } };
  const user = (text: string): ChatMessage => ({ id: text, role: "user", text });
  check("new diagram: an empty canvas has nothing to confirm", () => {
    assert.equal(hasUnsavedWork({ flow: null, messages: [user("refused prompt")], myFlows: [] }), false);
  });
  check("new diagram: an untouched library template needs no confirm", () => {
    assert.equal(hasUnsavedWork({ flow: seed, messages: [user("US four-party")], myFlows: [] }), false);
  });
  check("new diagram: questions asked on a template count as work", () => {
    assert.equal(hasUnsavedWork({ flow: seed, messages: [user("US four-party"), user("where does the fee go?")], myFlows: [] }), true);
  });
  check("new diagram: an unsaved own diagram asks first", () => {
    assert.equal(hasUnsavedWork({ flow: mine, messages: [user("draw it")], myFlows: [] }), true);
  });
  check("new diagram: an identical copy in My flows needs no confirm", () => {
    // Saved slots hold the validated copy (saveMyFlow and readMyFlows both validate).
    const v = validateFlow(mine);
    assert.ok(v.ok);
    const slot = { slotId: "a", flow: v.flow, savedAt: "" };
    assert.equal(hasUnsavedWork({ flow: mine, messages: [user("draw it")], myFlows: [slot] }), false);
    const edited = { ...mine, metadata: { ...mine.metadata, title: "Renamed after saving" } };
    assert.equal(hasUnsavedWork({ flow: edited, messages: [user("draw it")], myFlows: [slot] }), true);
  });
  check("new diagram: the menu item clears canvas AND conversation", () => {
    const src = readFileSync("src/components/WorkspaceToolbar.tsx", "utf8");
    assert.ok(src.includes("run(startNewDiagram)") && /hasUnsavedWork\(st\)[\s\S]*window\.confirm[\s\S]*st\.clear\(\)/.test(src));
  });
  check("start over: clear() wipes the flow and the messages", () => {
    useStudio.setState({ flow: mine, messages: [user("x")], busy: false, history: [] });
    useStudio.getState().clear();
    const st = useStudio.getState();
    assert.equal(st.flow, null);
    assert.equal(st.messages.length, 0);
  });
  check("selection bar: hidden while the conversation has taken over or a turn runs", () => {
    const src = readFileSync("src/components/SelectionToolbar.tsx", "utf8");
    assert.ok(/if \(isMobile \|\| busy \|\| chatOpen\) return null;/.test(src));
    const floating = readFileSync("src/components/FloatingAt.tsx", "utf8");
    assert.ok(floating.includes('last = "hidden"'), "FloatingAt hides when its anchor is gone or off-pane");
  });
  check("selection clicks never refit the canvas via the chat toggle", () => {
    const src = readFileSync("src/components/FlowCanvas.tsx", "utf8");
    assert.ok(/chatSeen\.current = chatOpenNow;\s*[\s\S]{0,400}if \(useStudio\.getState\(\)\.selected\) return;/.test(src));
  });
  check("empty canvas shows the playground hint, never a blank page", () => {
    const src = readFileSync("src/components/Studio.tsx", "utf8");
    assert.ok(src.includes("launched && !flow && !busy && !focusMode && <EmptyCanvasHint />"));
  });

}

// A refused generate over an existing diagram keeps that diagram (async, so the
// suite's exit waits for it; this file compiles as CJS, no top-level await).
async function refusalKeepsDiagram() {
  const seed = FLOW_CATALOG["visa-four-party"];
  const mine: FlowOfFunds = { ...seed, id: "mine-1", metadata: { ...seed.metadata, source: "user-edited" } };
  const savedFetch = globalThis.fetch;
  const sse = (events: unknown[]) =>
    new Response(
      new ReadableStream({
        start(c) {
          for (const e of events) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
          c.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  try {
    globalThis.fetch = (async () =>
      sse([
        { type: "text", delta: "That's not something we help with." },
        { type: "done", provider: "fixture" },
      ])) as typeof fetch;
    useStudio.setState({ flow: mine, messages: [], busy: false, history: [] });
    await useStudio.getState().send("Show me a poem about the sea", "generate");
    const st = useStudio.getState();
    check("refusal: the previous diagram stays on the canvas", () => assert.equal(st.flow?.id, "mine-1"));
    check("refusal: no phantom undo entry", () => assert.equal(st.history.length, 0));
    check("refusal: the refusal text is shown", () =>
      assert.ok(st.messages.some((m) => m.role === "assistant" && m.text.includes("not something we help with"))));
  } finally {
    globalThis.fetch = savedFetch;
    useStudio.setState({ flow: null, messages: [], busy: false, history: [] });
  }
}

void refusalKeepsDiagram().then(() => {
  if (failures) {
    console.error(`check-studio: ${failures} failure(s)`);
    process.exit(1);
  }
  console.log("check-studio: ok");
});
