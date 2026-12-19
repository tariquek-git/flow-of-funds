/**
 * Country checks (2026-10-02 c, from the live QA pass of 2 October). Hermetic:
 * no AI spend, no secrets; the live provider is driven against a loopback mock.
 *
 *  1. A Jakarta QRIS payment is Indonesia (ID), never India (IN): the schema
 *     and tool carry ID, and fixDomesticCountry repairs a domestic flow whose
 *     tags contradict its rails, currency and prompt. Cross-border flows are
 *     never touched.
 *  2. A named foreign rail or place replaces the VIEWER REGION line, and the
 *     reply never mentions the viewer's country unless the user did.
 *  3. The Interac e-Transfer doc says where the money sits as fact.
 *  4. An edit's suggestion chips are its own: the previous turn's never come
 *     back.
 *  6. Any country (2026-10-02 d): a jurisdiction is any ISO 3166-1 alpha-2
 *     code; GH/NG/NE and ID/IN look-alikes are repaired, an unknown-but-valid
 *     code (BT) survives, an invalid one is rejected or dropped.
 *
 * Run: tsx scripts/check-country.ts
 */
import { createServer } from "node:http";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { runOpenAI } from "../src/lib/agent/openai";
import { domesticCountry, fixDomesticCountry, fixGeneratedFlow, fixLookalikeCountry } from "../src/lib/agent/flowFixes";
import { cardNetworkNote, finalFollowups, isCardFlow, namedPlaces, namedRailNote, viewerMentionGuard } from "../src/lib/agent/premise";
import { flowToOps } from "../src/lib/flows/toOps";
import { buildUserTurn, SYSTEM_PROMPT_BASE } from "../src/lib/agent/prompt";
import { cleanProse, createProseFilter } from "../src/lib/agent/reply";
import { FLOW_TOOLS } from "../src/lib/agent/tools";
import { placeFor } from "../src/lib/flows/place";
import { countryTag } from "../src/lib/diagram/roles";
import { KB_DOCS } from "../src/lib/kb/knowledge";
import { JurisdictionSchema, type FlowOfFunds, type FoFEdge, type FoFNode } from "../src/lib/schema/flow";
import { validateFlow } from "../src/lib/schema/validate";
import { parseOp } from "../src/lib/schema/ops";
import { COUNTRY_CODES, countryName, isCountryCode } from "../src/lib/schema/countries";
import { newRunAccounting, type AgentRequest, type StreamEvent } from "../src/lib/agent/types";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${label}${detail && !ok ? ` (${detail})` : ""}`);
  if (!ok) failures++;
}

const QRIS_PROMPT =
  "I pay Rp100,000 to a Jakarta merchant by scanning a QRIS code in my Indonesian bank app. Show the issuer, acquirer, messages, merchant credit, and final settlement in IDR.";

// ── Fixtures ────────────────────────────────────────────────────────────────

const base = (): FlowOfFunds => {
  const any = structuredClone(FLOW_CATALOG[Object.keys(FLOW_CATALOG)[0]]);
  return { ...any, annotations: [], swimlanes: [], suggestedFollowups: [] };
};
const node = (id: string, type: FoFNode["type"], label: string, jurisdiction?: string): FoFNode =>
  ({ id, type, label, ...(jurisdiction ? { jurisdiction } : {}) }) as FoFNode;
const leg = (id: string, source: string, target: string, rail: string, currency: string, layers: FoFEdge["layers"] = ["money"]): FoFEdge =>
  ({ id, source, target, type: layers?.includes("message") ? "authorization" : "funding", rail, direction: "unidirectional", layers, currency, label: `${rail} leg` }) as FoFEdge;
const flowOf = (title: string, jurisdiction: string[], currencies: string[], primaryRails: string[], nodes: FoFNode[], edges: FoFEdge[]): FlowOfFunds => {
  const f = base();
  return { ...f, metadata: { ...f.metadata, title, jurisdiction: jurisdiction as never, currencies, primaryRails }, nodes, edges };
};

/** The QA output's shape: Indonesia understood, every party tagged IN. */
const qrisAsShipped = () =>
  flowOf(
    "Indonesia QRIS Merchant Payment",
    ["IN"],
    ["IDR"],
    ["QRIS"],
    [
      node("customer", "endpoint", "Customer", "IN"),
      node("issuer", "institution", "Customer's bank (issuer)", "IN"),
      node("switch", "intermediary", "QRIS switch (national payment gateway)", "IN"),
      node("acquirer", "institution", "Merchant's bank (acquirer)", "IN"),
      node("merchant", "endpoint", "Merchant", "IN"),
      node("settlement", "treasury", "Interbank settlement position", "IN"),
    ],
    [
      leg("e1", "customer", "issuer", "QRIS", "IDR", ["message"]),
      leg("e2", "issuer", "switch", "QRIS", "IDR", ["message"]),
      leg("e3", "switch", "acquirer", "QRIS", "IDR", ["message"]),
      leg("e4", "acquirer", "merchant", "Book transfer", "IDR"),
      leg("e5", "issuer", "settlement", "BI-RTGS", "IDR", ["money", "settlement"]),
      leg("e6", "settlement", "acquirer", "BI-RTGS", "IDR", ["money", "settlement"]),
    ],
  );

// ── Mock provider (as in check-reply-hygiene.ts) ─────────────────────────────────

function sse(calls: Array<{ name: string; args: unknown }>, text = ""): string {
  const tc = calls.map((c, index) => ({ index, id: `call_${index}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }));
  const chunks: unknown[] = [];
  if (text) chunks.push({ choices: [{ delta: { content: text }, finish_reason: null }] });
  if (tc.length) chunks.push({ choices: [{ delta: { tool_calls: tc }, finish_reason: null }] });
  chunks.push({ choices: [{ delta: {}, finish_reason: tc.length ? "tool_calls" : "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 100 } });
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

async function runMock(req: AgentRequest, script: (round: number) => string) {
  let round = 0;
  const server = createServer((r, res) => {
    round++;
    r.on("data", () => {});
    r.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(script(round));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  const events: StreamEvent[] = [];
  try {
    await runOpenAI(req, async (e) => void events.push(e), undefined, newRunAccounting(), {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "mock-key-not-a-secret",
      heavyModel: "gpt-4.1-mini",
      lightModel: "gpt-4.1-mini",
      reasoningEffort: "low",
    } as never);
  } finally {
    server.close();
  }
  const text = events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("");
  return { events, text };
}

async function main() {
  // ---------------------------------------------------------------------------
  // 1. Indonesia is ID.
  // ---------------------------------------------------------------------------
  check("schema: ID (Indonesia) is a jurisdiction", JurisdictionSchema.safeParse("ID").success);
  const jurFields: Array<{ enum?: string[]; description?: string }> = [];
  const walk = (v: unknown, key = "") => {
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (key === "jurisdiction") jurFields.push((o.items ?? o) as { enum?: string[]; description?: string });
    for (const [k, child] of Object.entries(o)) walk(child, k);
  };
  for (const t of FLOW_TOOLS) walk(t.input_schema);
  // 2026-10-02 d: no enum at all; any code, with the look-alikes in the hint.
  check("tools: every jurisdiction field is ^[A-Z]{2}$, no closed enum", jurFields.length >= 2 && jurFields.every((f) => !f.enum && (f as { pattern?: string }).pattern === "^[A-Z]{2}$"), String(jurFields.length));
  check("tools: every jurisdiction field separates IN India from ID Indonesia", jurFields.every((f) => /IN (is )?India/.test(f.description ?? "") && /ID (is )?Indonesia/.test(f.description ?? "")));
  for (const label of ["Jakarta merchant", "Bank Indonesia", "Indonesian issuing bank"]) {
    check(`placeFor("${label}") = ID`, placeFor(label) === "ID", String(placeFor(label)));
    check(`countryTag("${label}") = ID`, countryTag({ label, jurisdiction: undefined }) === "ID");
  }
  check("placeFor: India stays IN", placeFor("Mumbai acquirer") === "IN");

  {
    const shipped = qrisAsShipped();
    check("domesticCountry: the QA flow is pinned to ID (QRIS, IDR, Jakarta)", domesticCountry(shipped, QRIS_PROMPT) === "ID", String(domesticCountry(shipped, QRIS_PROMPT)));
    const fixed = fixGeneratedFlow(shipped, QRIS_PROMPT);
    const tags = fixed.nodes.map((n) => n.jurisdiction);
    check("repair: every party of the QA flow is ID, none IN", tags.every((j) => j === "ID"), tags.join(","));
    check("repair: the flow's jurisdiction is [ID]", JSON.stringify(fixed.metadata.jurisdiction) === '["ID"]', JSON.stringify(fixed.metadata.jurisdiction));
    check("repair: the repaired flow validates", validateFlow(fixed).ok);
    check("repair: currency stays IDR", fixed.edges.every((e) => e.currency === "IDR") && fixed.metadata.currencies.join() === "IDR");
    // A merchant label naming Jakarta is ID by its label; the rest follow.
    const mixed = qrisAsShipped();
    mixed.nodes[4] = node("merchant", "endpoint", "Jakarta merchant", "IN");
    const m = fixGeneratedFlow(mixed, QRIS_PROMPT);
    check("repair: a label-tagged ID party plus IN parties all end ID", m.nodes.every((n) => n.jurisdiction === "ID"), m.nodes.map((n) => n.jurisdiction).join(","));
    // A correct flow is returned untouched.
    const right = fixDomesticCountry(fixed, QRIS_PROMPT);
    check("repair: an already-correct flow is the same object", right === fixed);
  }

  {
    // The viewer pull the other way: an Indian UPI flow tagged CA.
    const upi = flowOf("UPI payment to a shop", ["CA"], ["INR"], ["UPI"], [node("payer", "endpoint", "Payer", "CA"), node("bank", "institution", "Payer's bank", "CA"), node("shop", "endpoint", "Shop", "CA")], [leg("e1", "payer", "bank", "UPI", "INR"), leg("e2", "bank", "shop", "UPI", "INR")]);
    const fixed = fixDomesticCountry(upi, "UPI payment to a shop");
    check("repair: a UPI/INR flow tagged CA becomes IN", fixed.nodes.every((n) => n.jurisdiction === "IN") && fixed.metadata.jurisdiction.join() === "IN", fixed.nodes.map((n) => n.jurisdiction).join(","));
    // Any country has its code now (2026-10-02 d): the wrong tag becomes TH.
    const thai = flowOf("PromptPay payment in Bangkok", ["IN"], ["THB"], ["PromptPay"], [node("payer", "endpoint", "Payer", "IN"), node("shop", "endpoint", "Shop", "IN")], [leg("e1", "payer", "shop", "PromptPay", "THB")]);
    const t = fixDomesticCountry(thai, "PromptPay payment to a shop");
    check("repair: a PromptPay/THB flow tagged IN becomes TH", t.nodes.every((n) => n.jurisdiction === "TH") && t.metadata.jurisdiction.join() === "TH", t.nodes.map((n) => n.jurisdiction ?? "-").join(","));
    check("repair: ... and still validates", validateFlow(t).ok);
  }

  {
    // Cross-border flows are never touched.
    const remit = flowOf("Canada to India remittance", ["CA", "IN"], ["CAD", "INR"], ["Interac e-Transfer", "IMPS"], [node("s", "endpoint", "Sender", "CA"), node("sb", "institution", "Sender's bank", "CA"), node("r", "endpoint", "Recipient", "IN")], [leg("e1", "s", "sb", "Interac e-Transfer", "CAD"), leg("e2", "sb", "r", "IMPS", "INR")]);
    check("no repair: two currencies (a CAD to INR remittance)", fixDomesticCountry(remit, "send money to India") === remit);
    const kes = flowOf("Remittance to Kenya", ["CA", "KE"], ["KES"], ["M-Pesa"], [node("s", "endpoint", "Sender", "CA"), node("svc", "intermediary", "Money transfer service", "CA"), node("r", "endpoint", "Recipient", "KE")], [leg("e1", "s", "svc", "Card", "KES"), leg("e2", "svc", "r", "M-Pesa", "KES")]);
    check("no repair: one currency but sent abroad (a transfer service, 'to Kenya')", fixDomesticCountry(kes, "send money to Kenya") === kes);
    const kesQuiet = { ...kes, nodes: kes.nodes.map((n) => (n.id === "svc" ? { ...n, label: "Payout partner" } : n)) };
    check("no repair: a prompt that reads as sending abroad", fixDomesticCountry(kesQuiet, "send money to Kenya") === kesQuiet);
    check("no repair: a prompt naming two countries", fixDomesticCountry(kesQuiet, "pay a Nairobi shop from Toronto") === kesQuiet);
    const usd = flowOf("USD wire", ["CA", "US"], ["USD"], ["Fedwire"], [node("p", "endpoint", "Payer", "CA"), node("pb", "institution", "Payer's bank", "CA"), node("b", "institution", "Beneficiary bank", "US")], [leg("e1", "pb", "b", "Fedwire", "USD")]);
    check("no repair: a USD flow with a correspondent-free Fedwire leg and a Canadian payer named", fixDomesticCountry(usd, "Wire USD from my Canadian account to a US supplier") === usd);
    const card = flowOf("Card purchase in Jakarta", ["ID"], ["IDR"], ["Card network"], [node("c", "endpoint", "Cardholder", "ID"), node("n", "intermediary", "Card network", "US"), node("m", "endpoint", "Merchant", "ID")], [leg("e1", "c", "n", "Card network", "IDR", ["message"]), leg("e2", "n", "m", "Card network", "IDR", ["message"])]);
    check("no repair: a global card network keeps its tag", fixDomesticCountry(card, "card purchase at a Jakarta shop").nodes[1].jurisdiction === "US");
  }

  // ---------------------------------------------------------------------------
  // 2. A named foreign rail or place pins the country; the viewer's stays out.
  // ---------------------------------------------------------------------------
  const turn = (prompt: string, viewerRegion = "Canada") => buildUserTurn({ capability: "generate", prompt, history: [], currentFlow: null, selected: null, viewerRegion });
  {
    const q = turn(QRIS_PROMPT);
    check("QRIS prompt: NAMED RAIL names QRIS (Indonesia)", /NAMED RAIL: the request names QRIS\/BI-FAST \(Indonesia\)/.test(q), q.slice(0, 300));
    check("QRIS prompt: no VIEWER REGION line", !/VIEWER REGION/.test(q));
    check("QRIS prompt: never compare with a country the request does not name", /NAMED RAIL: /.test(q) && SYSTEM_PROMPT_BASE.includes("never comparing it with a country the request does not name"));
    const place = turn("I pay a Jakarta merchant from my Indonesian bank app");
    check("a named place (Jakarta, Indonesian) pins the country too", /NAMED RAIL: the request puts the payment in Indonesia/.test(place) && !/VIEWER REGION/.test(place), place.slice(0, 200));
    check("namedPlaces: Jakarta and Indonesian are one place", JSON.stringify(namedPlaces(QRIS_PROMPT)) === '[{"region":"Indonesia","code":"ID"}]', JSON.stringify(namedPlaces(QRIS_PROMPT)));
    check("namedPlaces: 'Indiana' is not India, 'us' is not the US", namedPlaces("pay us from Indiana").length === 0, JSON.stringify(namedPlaces("pay us from Indiana")));
    const store = turn("A credit card purchase at a store in the US");
    check("a purchase made in the US pins the US for a Canadian viewer", /NAMED RAIL: the request puts the payment in the United States/.test(store) && !/VIEWER REGION/.test(store));
    for (const p of ["send money to Kenya", "send money to my mom in India", "pay a supplier in Japan", "e-transfer to Bangladesh", "payroll direct deposit", "send $40 by e-Transfer", "Visa credit card purchase in Canada", "pay at an Indian restaurant with my debit card", "American Express card purchase at a Thai place"]) {
      const t = turn(p);
      check(`keeps the VIEWER REGION tie-break: "${p}"`, /VIEWER REGION: Canada/.test(t) && !/NAMED RAIL/.test(t));
    }
    check("namedRailNote: no viewer region, no note", namedRailNote(QRIS_PROMPT, undefined) === null);
  }
  {
    const guard = viewerMentionGuard(QRIS_PROMPT, "Canada");
    check("guard: the QRIS prompt from Canada guards 'Canad...'", !!guard && guard.test("The Canadian version"));
    check("guard: off when the user mentioned Canada", viewerMentionGuard(QRIS_PROMPT, "Canada", [{ role: "user", text: "I live in Canada" }]) === null);
    check("guard: off when the request names a rail from the viewer's country", viewerMentionGuard("Interac vs ACH for payroll", "Canada") === null);
    check("guard: off for a region-silent or own-country request", viewerMentionGuard("send $40 by e-Transfer", "Canada") === null && viewerMentionGuard("payroll direct deposit", "Canada") === null);
    check("guard: off for a cross-border send", viewerMentionGuard("send money to Kenya", "Canada") === null);
    check("guard: ACH payroll from Canada guards 'Canad...'", !!viewerMentionGuard("ACH payroll to employees", "Canada"));

    // The live QA reply, verbatim.
    const qa =
      "We drew the issuer, acquirer, payment messages, merchant credit, and an inferred final-settlement path. Bank Indonesia defines QRIS as the national QR payment standard; the specific settlement route and timing are not established by the official material we found.\n\nThe Canadian version is not applicable here; we drew the Indonesian QRIS flow you specified. The issuer-to-acquirer settlement venue and merchant-credit timing remain unconfirmed, so does the merchant receive credit before interbank settlement or only after it?";
    const out = cleanProse(qa, { drop: guard });
    check("reply: the QA reply loses 'The Canadian version' clause", !/canad/i.test(out), out);
    check("reply: ... keeps the rest of that sentence, capitalised", /We drew the Indonesian QRIS flow you specified\./.test(out), out);
    check("reply: ... and the closing question", /only after it\?$/.test(out.trim()), out);
    check("reply: no guard, nothing dropped", cleanProse(qa) === qa);
    const f = createProseFilter({ drop: guard });
    const streamed = ["The Canadian ver", "sion is not applicable here. We drew QRIS in Jakarta. ", "Does the merchant get credit first?"].map((c) => f.push(c)).join("") + f.flush();
    check("reply: the streaming filter drops it too", !/canad/i.test(streamed) && /We drew QRIS in Jakarta\./.test(streamed) && /credit first\?$/.test(streamed.trim()), streamed);
  }

  // ---------------------------------------------------------------------------
  // 3. Interac e-Transfer: where the $75 sits is a documented fact.
  // ---------------------------------------------------------------------------
  {
    const doc = KB_DOCS.find((d) => d.id === "interac-etransfer");
    const text = doc?.text ?? "";
    check("KB: Interac does not hold the funds", /Interac does not hold the funds/.test(text));
    check("KB: the sending bank holds them until deposit, cancellation or expiry", /SENDING bank holds them/.test(text) && /deposited, cancelled or expires/.test(text));
    check("KB: only the sending bank's internal ledger account is unknown", /internal ledger or suspense account[^.]*not public/.test(text));
    // 2026-10-07 (fact-sheet pilot): the Facts block words it "deferred bilateral net settlement over Lynx"; same fact.
    check("KB: banks settle later, deferred net, bilateral over Lynx", /deferred bilateral net settlement over Lynx/.test(text));
    check("KB: dontDraw forbids the hold as an unknown or a question", /unknown location or a question/.test(doc?.dontDraw ?? ""));
    check("KB: cites Interac's e-Transfer FAQ", !!doc?.sources.some((s) => /personal-faq\/interac-e-transfer/.test(s.url)));
  }

  // ---------------------------------------------------------------------------
  // 4. An edit's chips are its own.
  // ---------------------------------------------------------------------------
  {
    const before = structuredClone(FLOW_CATALOG["interac-etransfer"] ?? FLOW_CATALOG[Object.keys(FLOW_CATALOG)[0]]);
    before.suggestedFollowups = [
      { id: "f1", prompt: "Autodeposit is enabled" },
      { id: "f2", prompt: "The recipient accepts by hand" },
    ];
    const edge = before.edges[0];
    const quiet = await runMock(
      { capability: "edit", prompt: "Autodeposit is enabled. Show me where the $75 sits", history: [], currentFlow: before, viewerRegion: "Canada" },
      (round) => (round === 1 ? sse([{ name: "update_edge", args: { id: edge.id, set: { label: "Autodeposit" } } }], "We relabelled the first step Autodeposit.") : sse([])),
    );
    const flowEvt = quiet.events.find((e) => e.type === "flow") as { flow: FlowOfFunds } | undefined;
    check("edit with no new chips: no followups event", !quiet.events.some((e) => e.type === "followups"), JSON.stringify(quiet.events.filter((e) => e.type === "followups")));
    check("edit with no new chips: the saved flow carries none of the old ones", !!flowEvt && !(flowEvt.flow.suggestedFollowups ?? []).some((f) => /Autodeposit is enabled/.test(f.prompt)), JSON.stringify(flowEvt?.flow.suggestedFollowups));
    const fresh = await runMock(
      { capability: "edit", prompt: "Autodeposit is enabled", history: [], currentFlow: before, viewerRegion: "Canada" },
      (round) =>
        round === 1
          ? sse([
              { name: "update_edge", args: { id: edge.id, set: { label: "Autodeposit" } } },
              { name: "suggest_followups", args: { followups: [{ id: "n1", prompt: "Show where the $75 sits" }, { id: "n2", prompt: "What if the deposit fails?" }] } },
            ], "We marked Autodeposit.")
          : sse([]),
    );
    const evt = fresh.events.filter((e) => e.type === "followups").at(-1) as { followups: Array<{ prompt: string }> } | undefined;
    check("edit with new chips: they replace the old ones", !!evt && evt.followups.map((f) => f.prompt).join("|") === "Show where the $75 sits|What if the deposit fails?", JSON.stringify(evt?.followups));
  }

  // ---------------------------------------------------------------------------
  // 5. Chips (2026-10-02 live, Jakarta QRIS from Canada): no "Show the
  //    Canadian version" when the request pinned Indonesia, no "Show the
  //    card-network version" on a QR flow.
  // ---------------------------------------------------------------------------
  {
    const chips = [
      { id: "c1", prompt: "The merchant is credited before interbank settlement" },
      { id: "c2", prompt: "The merchant is credited after interbank settlement" },
      { id: "c3", prompt: "Show the Canadian version", label: "Canadian version" },
      { id: "c4", prompt: "Show the card-network version" },
    ];
    const qris = qrisAsShipped();
    const guard = viewerMentionGuard(QRIS_PROMPT, "Canada");
    const kept = finalFollowups(chips, { viewerLeak: guard, flow: qris, prompt: QRIS_PROMPT }).map((c) => c.id).join(",");
    check("chips: QRIS from Canada keeps the two options, drops the Canadian and card-network versions", kept === "c1,c2", kept);
    check("chips: a QRIS flow is not a card flow", !isCardFlow(qris, QRIS_PROMPT));
    check("chips: the QRIS prompt's 'issuer, acquirer' gets no card-network note", cardNetworkNote(QRIS_PROMPT) === null);
    check("chips: a plain card ask still gets the card-network note", !!cardNetworkNote("A credit card purchase at a store, show the acquirer"));
    const card = flowOf("Card purchase", ["US"], ["USD"], ["Card network"], [node("a", "endpoint", "Cardholder"), node("b", "intermediary", "Card network")], []);
    const cardChips = finalFollowups([{ id: "v", prompt: "Show it as a Visa card" }, { id: "n", prompt: "Show the card-network settlement" }], { viewerLeak: null, flow: card, prompt: "A credit card purchase at a store in the US" });
    check("chips: a card flow keeps its network chips", cardChips.length === 2);
    check("chips: an empty flow (a clarifying turn) keeps every chip", finalFollowups(chips, { viewerLeak: null, flow: { ...qris, nodes: [], edges: [] }, prompt: "send money abroad" }).length === 4);
    check("chips: the viewer's country stays when the user named it", finalFollowups(chips, { viewerLeak: viewerMentionGuard(QRIS_PROMPT, "Canada", [{ role: "user", text: "I'm in Canada" }]), flow: qris, prompt: QRIS_PROMPT }).some((c) => c.id === "c3"));
    check("chips: a region-silent request keeps the viewer's version", finalFollowups([chips[2]], { viewerLeak: viewerMentionGuard("payroll direct deposit", "Canada"), flow: qris, prompt: "payroll direct deposit" }).length === 1);
    const achNote = namedRailNote("ACH payroll to employees", "Canada") ?? "";
    check("chips: the NAMED RAIL note no longer invites the viewer's version", !/MAY offer/.test(achNote) && SYSTEM_PROMPT_BASE.includes("offer no other country's version as a chip when the request already chose one"), achNote);

    // End to end: the finished flow and the followups event both lose them.
    const calls = flowToOps({ ...qrisAsShipped(), suggestedFollowups: chips }).map(({ op, ...args }) => ({ name: op, args }));
    const run = await runMock(
      { capability: "generate", prompt: QRIS_PROMPT, history: [], currentFlow: null, viewerRegion: "Canada" },
      (round) => (round === 1 ? sse(calls, "We drew the QRIS purchase in Jakarta. Is the merchant credited before or after interbank settlement?") : sse([])),
    );
    const flowEvt = run.events.find((e) => e.type === "flow") as { flow: FlowOfFunds } | undefined;
    const evt = run.events.filter((e) => e.type === "followups").at(-1) as { followups: Array<{ prompt: string }> } | undefined;
    const want = `${chips[0].prompt}|${chips[1].prompt}`;
    check("chips e2e: the flow's chips are filtered", !!flowEvt && (flowEvt.flow.suggestedFollowups ?? []).map((c) => c.prompt).join("|") === want, JSON.stringify(flowEvt?.flow.suggestedFollowups));
    check("chips e2e: the followups event is filtered", !!evt && evt.followups.map((c) => c.prompt).join("|") === want, JSON.stringify(evt?.followups));
  }

  // ---------------------------------------------------------------------------
  // 6. Any country (2026-10-02 d, live: "remit to Ghana mobile money" tagged
  //    the Ghana side NG, Nigeria). A jurisdiction is any ISO 3166-1 alpha-2
  //    code, validated against a static list; look-alikes are repaired.
  // ---------------------------------------------------------------------------
  {
    for (const c of ["GH", "NG", "NE", "ID", "IN", "BT", "VN", "TH", "EU", "CA", "US"]) check(`schema: ${c} (${countryName(c)}) is a jurisdiction`, JurisdictionSchema.safeParse(c).success);
    check("schema: ' gh ' is normalised to GH, 'uk' to GB", JurisdictionSchema.parse(" gh ") === "GH" && JurisdictionSchema.parse("uk") === "GB");
    for (const bad of ["XX", "ZZ", "QQ", "Ghana", "GHA", "G", "", "12"]) check(`schema: ${JSON.stringify(bad)} is rejected`, !JurisdictionSchema.safeParse(bad).success);
    check("names: GH Ghana, NG Nigeria, NE Niger", countryName("GH") === "Ghana" && countryName("NG") === "Nigeria" && countryName("NE") === "Niger");
    check("names: ID Indonesia, IN India, BT Bhutan, EU Euro area", countryName("ID") === "Indonesia" && countryName("IN") === "India" && countryName("BT") === "Bhutan" && countryName("EU") === "Euro area");
    check("names: an unknown code falls back to itself", countryName("QQ") === "QQ");
    check("names: 249 ISO codes plus EU and XK", COUNTRY_CODES.length === 251 && COUNTRY_CODES.every((c) => isCountryCode(c) && /^[A-Z]{2}$/.test(c)), String(COUNTRY_CODES.length));
    try {
      const dn = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
      const unknown = COUNTRY_CODES.filter((c) => !dn.of(c));
      check("names: every code is a region CLDR knows (no typo'd code)", !unknown.length, unknown.join(","));
    } catch {
      /* no Intl.DisplayNames: skip the cross-check */
    }
    check("editor options cover every code", JurisdictionSchema.options.length === COUNTRY_CODES.length);

    // Repair, not rejection: an invalid tag comes off; the party still draws.
    const withBad = flowOf("Bhutan supplier payment", ["CA", "XX" as never, "BT"], ["CAD", "BTN"], ["SWIFT"], [node("p", "endpoint", "Payer", "CA"), node("s", "endpoint", "Supplier", "XX"), node("b", "institution", "Supplier's bank", "BT")], [leg("e1", "p", "b", "SWIFT", "BTN")]);
    const v = validateFlow(withBad);
    check("repair: an invalid party tag (XX) still validates", v.ok, v.ok ? "" : JSON.stringify(v.errors).slice(0, 200));
    if (v.ok) {
      check("repair: ... the XX tag is dropped, BT kept", v.flow.nodes.find((n) => n.id === "s")?.jurisdiction === undefined && v.flow.nodes.find((n) => n.id === "b")?.jurisdiction === "BT");
      check("repair: ... the flow's list drops XX, keeps CA and BT", v.flow.metadata.jurisdiction.join() === "CA,BT", v.flow.metadata.jurisdiction.join());
    }
    const op = parseOp("add_node", { id: "w", type: "endpoint", label: "Recipient wallet", jurisdiction: "Ghana" });
    check("ops: add_node with an invalid code keeps the node, without the tag", !!op && op.op === "add_node" && op.jurisdiction === undefined);
    const op2 = parseOp("add_node", { id: "w", type: "endpoint", label: "Recipient wallet", jurisdiction: "gh" });
    check("ops: add_node with 'gh' is GH", !!op2 && op2.op === "add_node" && op2.jurisdiction === "GH");
    const meta = parseOp("set_metadata", { title: "t", jurisdiction: ["CA", "ZZ", "GH"], primaryRails: [], currencies: ["CAD", "GHS"] });
    check("ops: set_metadata drops an invalid code from the list", !!meta && meta.op === "set_metadata" && meta.jurisdiction?.join() === "CA,GH", JSON.stringify(meta));

    // Any code reaches the canvas and Steps (countryTag) as itself.
    check("countryTag: an unlabelled BT party shows BT", countryTag({ label: "Supplier", jurisdiction: "BT" }) === "BT");
    for (const [label, want] of [["Accra payout bank", "GH"], ["Ghanaian mobile money wallet", "GH"], ["Niamey bank", "NE"], ["Lagos payee bank", "NG"], ["Bank of Bhutan, Thimphu", "BT"]] as const) {
      check(`placeFor("${label}") = ${want}`, placeFor(label) === want, String(placeFor(label)));
      check(`countryTag("${label}") = ${want}`, countryTag({ label, jurisdiction: undefined }) === want, String(countryTag({ label, jurisdiction: undefined })));
    }
    check("placeFor: 'Nigeria' is never Niger", placeFor("Nigeria payout partner") === "NG");
    check("placeFor: another bank's correspondent names no place of its own", placeFor("Bhutanese bank's USD correspondent") === undefined && placeFor("Correspondent for the Ghanaian bank") === undefined);
    check("placeFor: a correspondent's own place still counts", placeFor("New York correspondent bank") === "US");

    // GH / NG / NE: the live Ghana remittance, Ghana side tagged NG.
    const GHANA = "remit to Ghana mobile money";
    const ghanaAsShipped = () =>
      flowOf(
        "Canada to Ghana mobile money remittance",
        ["CA", "NG"],
        ["CAD", "GHS"],
        ["Interac e-Transfer", "Mobile money"],
        [
          node("sender", "endpoint", "Sender", "CA"),
          node("sbank", "institution", "Sender's bank", "CA"),
          node("mto", "intermediary", "Money transfer service", "CA"),
          node("partner", "institution", "Payout partner", "NG"),
          node("wallet", "treasury", "Mobile money wallet provider", "NG"),
          node("recipient", "endpoint", "Recipient", "NG"),
        ],
        [
          leg("e1", "sender", "sbank", "Interac e-Transfer", "CAD"),
          leg("e2", "sbank", "mto", "Interac e-Transfer", "CAD"),
          leg("e3", "mto", "partner", "Book transfer", "GHS"),
          leg("e4", "partner", "wallet", "Mobile money", "GHS"),
          leg("e5", "wallet", "recipient", "Mobile money", "GHS"),
        ],
      );
    const gh = fixGeneratedFlow(ghanaAsShipped(), GHANA);
    const ghTag = (id: string) => gh.nodes.find((n) => n.id === id)?.jurisdiction;
    check("lookalike: the Ghana side (partner, wallet, recipient) becomes GH", ["partner", "wallet", "recipient"].every((id) => ghTag(id) === "GH"), gh.nodes.map((n) => `${n.id}:${n.jurisdiction}`).join(","));
    check("lookalike: the Canadian side stays CA", ["sender", "sbank", "mto"].every((id) => ghTag(id) === "CA"));
    check("lookalike: the flow's list is CA, GH (no NG)", gh.metadata.jurisdiction.join() === "CA,GH", gh.metadata.jurisdiction.join());
    check("lookalike: the repaired Ghana flow validates", validateFlow(gh).ok);
    check("lookalike: a correct Ghana flow is the same object", fixLookalikeCountry(gh, GHANA) === gh);
    const ne = ghanaAsShipped();
    ne.nodes = ne.nodes.map((n) => (n.jurisdiction === "NG" ? { ...n, jurisdiction: "NE" } : n));
    check("lookalike: NE (Niger) on the Ghana side becomes GH too", fixLookalikeCountry(ne, GHANA).nodes.filter((n) => n.id !== "sender" && !["sbank", "mto"].includes(n.id)).every((n) => n.jurisdiction === "GH"));
    // Evidence for Nigeria keeps NG: the prompt names it, an NGN leg, or a Lagos label.
    const both = ghanaAsShipped();
    check("lookalike: a prompt naming Nigeria keeps NG", fixLookalikeCountry(both, "remit to Nigeria and Ghana").nodes.some((n) => n.jurisdiction === "NG"));
    const ngn = ghanaAsShipped();
    ngn.edges = [...ngn.edges, leg("e6", "mto", "partner", "Book transfer", "NGN")];
    check("lookalike: an NGN leg keeps NG", fixLookalikeCountry(ngn, GHANA).nodes.some((n) => n.jurisdiction === "NG"));
    const lagos = ghanaAsShipped();
    lagos.nodes = lagos.nodes.map((n) => (n.id === "partner" ? { ...n, label: "Lagos payout partner" } : n));
    const lg = fixGeneratedFlow(lagos, GHANA);
    // A label naming Lagos is evidence for Nigeria: conservative, nothing swaps.
    check("lookalike: a party labelled Lagos is evidence for Nigeria, NG stays", lg.nodes.find((n) => n.id === "partner")?.jurisdiction === "NG" && lg.nodes.find((n) => n.id === "recipient")?.jurisdiction === "NG", lg.nodes.map((n) => `${n.id}:${n.jurisdiction}`).join(","));
    // A real Nigeria flow is untouched.
    const nigeria = flowOf("Canada to Nigeria remittance", ["CA", "NG"], ["CAD", "NGN"], ["NIBSS"], [node("s", "endpoint", "Sender", "CA"), node("r", "endpoint", "Recipient", "NG")], [leg("e1", "s", "r", "NIBSS", "NGN")]);
    check("lookalike: a Nigeria remittance keeps NG", fixLookalikeCountry(nigeria, "send money to Nigeria") === nigeria);

    // ID / IN on a cross-border flow, where fixDomesticCountry stays out.
    const jkt = flowOf("Canada to Indonesia transfer", ["CA", "IN"], ["CAD", "IDR"], ["SWIFT"], [node("s", "endpoint", "Sender", "CA"), node("b", "institution", "Recipient's bank", "IN"), node("r", "endpoint", "Recipient", "IN")], [leg("e1", "s", "b", "SWIFT", "IDR"), leg("e2", "b", "r", "Book transfer", "IDR")]);
    const j = fixLookalikeCountry(jkt, "send money to my family in Jakarta");
    check("lookalike: IN on the Indonesian side of a remittance becomes ID", j.nodes.filter((n) => n.id !== "s").every((n) => n.jurisdiction === "ID") && j.metadata.jurisdiction.join() === "CA,ID", j.nodes.map((n) => n.jurisdiction).join(","));
    const india = flowOf("Canada to India transfer", ["CA", "IN"], ["CAD", "INR"], ["IMPS"], [node("s", "endpoint", "Sender", "CA"), node("r", "endpoint", "Recipient", "IN")], [leg("e1", "s", "r", "IMPS", "INR")]);
    check("lookalike: a real India remittance keeps IN", fixLookalikeCountry(india, "send money to my mom in India") === india);

    // Domestic evidence for any country: a GHS-only GhIPSS flow tagged NG is GH.
    const ghDom = flowOf("GhIPSS instant transfer in Accra", ["NG"], ["GHS"], ["GhIPSS"], [node("a", "endpoint", "Payer", "NG"), node("b", "endpoint", "Payee", "NG")], [leg("e1", "a", "b", "GhIPSS", "GHS")]);
    check("domestic: GHS + GhIPSS pins GH", domesticCountry(ghDom, "instant transfer to a friend") === "GH");
    check("domestic: ... and the NG tags become GH", fixDomesticCountry(ghDom, "instant transfer to a friend").nodes.every((n) => n.jurisdiction === "GH"));
    for (const [cur, want] of [["KES", "KE"], ["NGN", "NG"], ["IDR", "ID"], ["PHP", "PH"], ["BTN", "BT"], ["TZS", "TZ"]] as const) {
      const f = flowOf("Local transfer", ["US"], [cur], ["Bank transfer"], [node("a", "endpoint", "Payer", "US")], [leg("e1", "a", "a", "Bank transfer", cur)]);
      check(`domestic: a ${cur}-only flow pins ${want}`, domesticCountry(f, "pay a shop") === want, String(domesticCountry(f, "pay a shop")));
    }

    // Bhutan: an unknown-to-the-KB but valid code survives the whole pipeline.
    const bt = flowOf("Payment to a supplier in Bhutan", ["CA", "BT"], ["CAD", "BTN"], ["SWIFT"], [node("p", "endpoint", "Payer", "CA"), node("pb", "institution", "Payer's bank", "CA"), node("sb", "institution", "Supplier's bank", "BT"), node("s", "endpoint", "Supplier", "BT")], [leg("e1", "p", "pb", "Book transfer", "CAD"), leg("e2", "pb", "sb", "SWIFT", "BTN"), leg("e3", "sb", "s", "Book transfer", "BTN")]);
    const btFixed = fixGeneratedFlow(bt, "pay a supplier in Bhutan");
    check("Bhutan: BT tags survive the generated-flow fixes", btFixed.nodes.filter((n) => n.id.startsWith("s")).every((n) => n.jurisdiction === "BT") && btFixed.metadata.jurisdiction.includes("BT"), btFixed.nodes.map((n) => n.jurisdiction).join(","));
    check("Bhutan: the flow validates", validateFlow(btFixed).ok);
    const btOps = flowToOps(btFixed);
    check("Bhutan: every op round-trips (BT in add_node and set_metadata)", btOps.every(({ op, ...args }) => parseOp(op, args) !== null));
  }

  if (failures) {
    console.log(`\n${failures} country check(s) FAILED`);
    process.exit(1);
  }
  console.log("\nAll country checks passed.");
}

void main();
