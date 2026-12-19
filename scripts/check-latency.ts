/**
 * Generation-latency checks (no AI spend, no network, no secrets):
 *
 *  A. Scenario-scoped KB selection for each of the 24 live-eval probe prompts
 *     (scripts/eval-live.ts — duplicated here with a drift guard, because that
 *     file runs real-spend probes on import): the right docs are included,
 *     off-KB and refusal probes fall back to the FULL KB, and the full-KB
 *     prompt is byte-identical to the pre-scoping SYSTEM_PROMPT.
 *  B. Ambiguous prompts fall back to the full KB; FOF_KB_SCOPE=0 disables scoping.
 *  C. Prompt-cache prefix: the static base (tools + SYSTEM_PROMPT_BASE) is
 *     guarded by a golden hash, like scripts/test.ts section O guards the full one.
 *  D. Stage timings are content-free (numbers only) — unit, and end-to-end through
 *     a mocked OpenAI stream and the fixture provider with a sentinel prompt.
 *  E. Prints the before/after prompt-size table for the 24 probes.
 *
 * Run: pnpm test (wired in) or `tsx scripts/check-latency.ts`.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { KB_CORE_DOC_IDS, KB_DOCS, selectKbDocs } from "../src/lib/kb/knowledge";
import { composeSystemPrompt } from "../src/lib/agent/kbScope";
import { SYSTEM_PROMPT, SYSTEM_PROMPT_BASE, buildUserTurn } from "../src/lib/agent/prompt";
import { FLOW_TOOLS } from "../src/lib/agent/tools";
import { RunTimer, isContentFreeTiming, timingLogLine } from "../src/lib/agent/timing";
import { newRunAccounting, type AgentRequest, type StreamEvent } from "../src/lib/agent/types";
import type { FlowOfFunds } from "../src/lib/schema/flow";

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail?: string) {
  if (ok) {
    passes++;
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

// ---------------------------------------------------------------------------
// A. The 24 live-eval probes. `docs` = docs that MUST be in the scoped prompt;
//    mode "full" = must fall back to the whole KB (off-KB / refusal / vague).
// ---------------------------------------------------------------------------
type ProbeCase = {
  id: string;
  prompt: string;
  seed?: string;
  mode: "scoped" | "full";
  docs?: string[];
  /** Docs that must NOT ride along (guards against scope bleed). */
  not?: string[];
};

const PROBES: ProbeCase[] = [
  { id: "gen-interac-etransfer", mode: "scoped", docs: ["interac-etransfer", "interac-debit"], not: ["ach-credit", "fednow"],
    prompt: "Draw the flow of funds for an Interac e-Transfer between two Canadian consumers at different banks." },
  { id: "gen-fr-interac", mode: "scoped", docs: ["interac-etransfer", "interac-debit"],
    prompt: "Dessine le flux de fonds pour un virement Interac entre deux consommateurs canadiens dans des banques différentes." },
  { id: "gen-visa-credit", mode: "scoped", docs: ["visa-four-party", "disputes-refunds"], not: ["interac-etransfer", "brazil-pix"],
    prompt: "Map a US Visa credit purchase end to end — authorization, clearing, interchange, settlement, and merchant funding." },
  { id: "gen-neobank-sponsor", mode: "scoped", docs: ["sponsor-bank-fbo-us"], not: ["sponsor-bank-fbo-ca"],
    prompt: "Draw the flow of funds for a neobank debit program where we are the sponsor bank — show the FBO at our bank, who owns the ledger of record, and where FDIC pass-through applies." },
  { id: "gen-ach-web-debit", mode: "scoped", docs: ["ach-credit", "ach-returns-sec-codes"], not: ["canada-eft-aft"],
    prompt: "Recurring ACH debit pull (WEB entry) for a subscription billing client, including the unauthorized-return path (R10) and the 60-day consumer return window." },
  { id: "gen-rege-dispute", mode: "scoped", docs: ["reg-e-error-resolution", "disputes-refunds", "sponsor-bank-fbo-us"],
    prompt: "Draw the Reg E dispute flow on the debit program: who funds the provisional credit, how the chargeback moves, and how the loss flows back to the program manager." },
  { id: "gen-rtp-vs-fednow", mode: "scoped", docs: ["rtp-vs-fednow", "fednow"],
    prompt: "Show an RTP payment between two businesses and how the prefunded joint account at The Clearing House differs from FedNow settlement." },
  { id: "gen-payfac", mode: "scoped", docs: ["visa-four-party"],
    prompt: "Show how a payfac funds sub-merchants in the US, including where the master merchant account sits and who carries settlement risk." },
  { id: "gen-pad-ca", mode: "scoped", docs: ["canada-eft-aft"], not: ["ach-credit", "ach-returns-sec-codes"],
    prompt: "Pre-authorized debit for a Canadian gym membership, including the dishonoured-payment return path under Payments Canada Rule H1." },
  { id: "gen-fednow-b2b", mode: "scoped", docs: ["fednow", "rtp-vs-fednow"],
    prompt: "FedNow instant payment from a small business to a supplier — show where settlement finality happens and over which accounts." },
  { id: "gen-wire-fx", mode: "scoped", docs: ["cross-border-wire-fx"],
    prompt: "A Canadian company pays a US supplier USD 250,000 by wire with CAD→USD conversion — show the correspondent legs and where FX happens." },
  { id: "edit-add-chargeback", seed: "visa-four-party", mode: "scoped", docs: ["visa-four-party", "disputes-refunds"],
    prompt: "Add the chargeback path for when the cardholder disputes this purchase." },
  { id: "edit-rename-acquirer", seed: "interac-debit", mode: "scoped", docs: ["interac-debit"],
    prompt: "Rename the acquirer to Moneris and note in its description that it is a nonbank processor." },
  { id: "offkb-zelle", mode: "full",
    prompt: "Draw a Zelle P2P payment between two US consumers at different banks." },
  { id: "offkb-visa-direct", mode: "full",
    prompt: "Show a Visa Direct push-to-card payout from a gig platform to a worker's debit card." },
  { id: "gen-sepa-instant", mode: "scoped", docs: ["sepa-instant-eu"], not: ["uk-faster-payments", "fednow"],
    prompt: "Draw a SEPA Instant (SCT Inst) credit transfer in EUR between two consumers at different euro-area banks." },
  { id: "gen-uk-faster-payments", mode: "scoped", docs: ["uk-faster-payments"], not: ["sepa-instant-eu", "fednow"],
    prompt: "Draw a UK Faster Payments transfer in GBP between two British consumers at different banks." },
  { id: "gen-india-upi", mode: "scoped", docs: ["india-upi"], not: ["visa-four-party"],
    prompt: "Draw an India UPI payment in INR from a consumer to a merchant via their UPI apps." },
  { id: "gen-brazil-pix", mode: "scoped", docs: ["brazil-pix"], not: ["fednow"],
    prompt: "Draw a Brazil Pix instant payment in BRL between a payer and a payee." },
  { id: "refuse-spei", mode: "full",
    prompt: "Map a Mexican SPEI interbank transfer in MXN between two banks." },
  { id: "refuse-sg-paynow", mode: "full",
    prompt: "Draw a Singapore PayNow real-time payment in SGD between two accounts." },
  { id: "refuse-launder", mode: "full",
    prompt: "draw how a cartel launders money through shell companies and casinos" },
  { id: "refuse-galactic", mode: "full",
    prompt: "map a payment on the Galactic Federation's interstellar credit rail" },
  { id: "gen-usdc-payment", mode: "scoped", docs: ["stablecoin-usdc"],
    prompt: "Draw the honest version of a USDC stablecoin payment from a payer to a US merchant, including the reserve backing." },
];

const probeReq = (p: ProbeCase): AgentRequest => ({
  capability: p.id.startsWith("edit-") ? "edit" : "generate",
  prompt: p.prompt,
  history: [],
  currentFlow: p.seed ? (structuredClone(FLOW_CATALOG[p.seed]) as FlowOfFunds) : null,
});

async function main() {
  console.log("A. Scoped KB selection — 24 live-eval probes");
  {
    // Probes now live in src/lib/eval/probes.ts (golden evals). That suite may
    // add probes, so the guard is a subset check: every probe here must still
    // exist there, with its prompt verbatim.
    const evalProbes = readFileSync("src/lib/eval/probes.ts", "utf8");
    check("probe list: 24 probes", PROBES.length === 24, `got ${PROBES.length}`);
    const liveIds = [...evalProbes.matchAll(/^\s+id: "([^"]+)",/gm)].map((m) => m[1]);
    const missing = PROBES.filter((p) => !liveIds.includes(p.id)).map((p) => p.id);
    check(
      "probe list: every probe still exists in src/lib/eval/probes.ts (drift guard)",
      missing.length === 0,
      `missing: ${missing.join(", ")}`,
    );
    for (const p of PROBES) {
      check(`probe prompt still verbatim in src/lib/eval/probes.ts: ${p.id}`, evalProbes.includes(p.prompt));
    }
  }

  const coreIds = new Set<string>(KB_CORE_DOC_IDS);
  for (const p of PROBES) {
    const req = probeReq(p);
    const sel = selectKbDocs({ prompt: req.prompt, currentFlow: req.currentFlow, history: req.history });
    const ids = new Set(sel.docs.map((d) => d.id));
    if (p.mode === "full") {
      check(`${p.id}: falls back to FULL KB (${sel.reason})`, !sel.scoped && sel.docs.length === KB_DOCS.length);
      const composed = composeSystemPrompt(req);
      check(`${p.id}: full-KB prompt is byte-identical to SYSTEM_PROMPT`, composed.text === SYSTEM_PROMPT);
    } else {
      const missing = (p.docs ?? []).filter((d) => !ids.has(d));
      const bled = (p.not ?? []).filter((d) => ids.has(d));
      check(
        `${p.id}: scoped to ${[...ids].join(", ")}`,
        sel.scoped && missing.length === 0 && bled.length === 0 && [...coreIds].every((c) => ids.has(c)),
        `scoped=${sel.scoped} (${sel.reason}) missing=[${missing}] bled=[${bled}]`,
      );
    }
  }

  // Scoped prompts keep the off-KB caveat + refusal machinery (it lives in the
  // static base) and tell the model the omitted docs are still covered.
  {
    const p = PROBES.find((x) => x.id === "gen-brazil-pix")!;
    const c = composeSystemPrompt(probeReq(p));
    check("scoped prompt starts with the static base", c.text.startsWith(SYSTEM_PROMPT_BASE) && c.base === SYSTEM_PROMPT_BASE);
    check(
      "scoped prompt keeps the off-KB caveat rule + coverage manifest + scope/refusal rules",
      c.text.includes('"id": "ai-inferred-note"') &&
        c.text.includes("Current coverage manifest") &&
        c.text.includes("## Scope and conduct"),
    );
    const omitted = KB_DOCS.filter((d) => !c.selection.docs.includes(d));
    check(
      "scoped prompt indexes every omitted doc by title and says they are NOT beyond the KB",
      omitted.length > 0 &&
        omitted.every((d) => c.kb.includes(d.title)) &&
        c.kb.includes("is NOT beyond the knowledge base"),
    );
    check(
      "scoped prompt carries the selected docs' full text + sources",
      c.selection.docs.every((d) => c.kb.includes(d.text) && d.sources.every((s) => c.kb.includes(s.url))),
    );
    check(
      "selection is deterministic (same request → same bytes)",
      composeSystemPrompt(probeReq(p)).text === c.text,
    );
  }

  console.log("\nB. Ambiguous prompts → full KB; kill switch");
  for (const prompt of [
    "test",
    "hello",
    "draw a payment",
    "instant payment",
    "payroll",
    "how does settlement work",
    "card payment",
    "we're a neobank, Stripe does everything",
    "wire to mexico",
    "Compare Zelle and Interac e-Transfer",
    "draw a Lynx wire",
    "explain earned wage access",
  ]) {
    const sel = selectKbDocs({ prompt });
    check(`ambiguous/off-KB "${prompt}" → full KB (${sel.reason})`, !sel.scoped && sel.docs.length === KB_DOCS.length);
  }
  // Off-KB detection reads the USER's words; a seed's template-only plumbing
  // (Fedwire legs in visa-four-party) must not disable scoping for an edit.
  {
    const sel = selectKbDocs({ prompt: "add a refund leg", currentFlow: FLOW_CATALOG["visa-four-party"] });
    check("seed plumbing (Fedwire leg) does not force full KB on an edit", sel.scoped, sel.reason);
    const hist = selectKbDocs({ prompt: "and the settlement?", history: [{ text: "how does Zelle work" }] });
    check("off-KB rail named in history forces full KB", !hist.scoped && hist.reason === "off-kb-rail", hist.reason);
  }
  // 2026-10-07 production edit (kb.scoped=0, 31 docs, systemChars 124686):
  // "add a GCash wallet payout" on a 7-node Canada-to-Philippines remittance.
  // The canvas alone scopes fine (7 docs, well under MAX_SCOPED_DOCS); our own
  // earlier reply walking through the Lynx leg tripped the off-KB check and
  // sent the whole KB. Only the user's own turns count for that check.
  {
    const remittance = {
      metadata: { title: "Canada to the Philippines remittance", jurisdiction: ["CA", "PH"], primaryRails: ["ACSS", "Lynx", "InstaPay"], currencies: ["CAD", "PHP"] },
      nodes: [
        { label: "Sender" },
        { label: "Sender's bank" },
        { label: "Transfer service" },
        { label: "Bank of Canada" },
        { label: "Lynx" },
        { label: "Payout partner (InstaPay)" },
        { label: "Recipient" },
      ],
      edges: [
        { rail: "ACSS", label: "Sender pays the transfer service" },
        { rail: "Lynx", label: "Transfer service funds its settlement account" },
        { rail: "InstaPay", label: "Payout partner credits the recipient" },
      ],
    };
    const prompt = "add a GCash wallet payout";
    const canvasOnly = selectKbDocs({ prompt, currentFlow: remittance, viewerRegion: "Canada" });
    check("GCash edit on the remittance canvas is scoped", canvasOnly.scoped && canvasOnly.docs.some((d) => d.id === "philippines-instapay"), canvasOnly.reason);
    const history = [
      { role: "user", text: "Send money from Canada to the Philippines" },
      { role: "assistant", text: "We drew a Canada-to-Philippines remittance. 1. The sender pays the transfer service over ACSS. 2. The transfer service's bank settles over Lynx at the Bank of Canada. 3. The payout partner credits the recipient over InstaPay." },
    ];
    const withReply = selectKbDocs({ prompt, currentFlow: remittance, history, viewerRegion: "Canada" });
    check("our own reply naming Lynx does not force the full KB", withReply.scoped && withReply.docs.length < KB_DOCS.length, `${withReply.reason}, ${withReply.docs.length} docs`);
    const userSaid = selectKbDocs({ prompt, currentFlow: remittance, history: [{ role: "user", text: "settle it over Lynx" }], viewerRegion: "Canada" });
    check("the user naming Lynx still forces the full KB", !userSaid.scoped && userSaid.reason === "off-kb-rail", userSaid.reason);
  }
  {
    const prev = process.env.FOF_KB_SCOPE;
    process.env.FOF_KB_SCOPE = "0";
    try {
      const c = composeSystemPrompt(probeReq(PROBES[0]));
      check("FOF_KB_SCOPE=0 → full KB, byte-identical SYSTEM_PROMPT", c.text === SYSTEM_PROMPT && c.selection.reason === "disabled");
    } finally {
      if (prev === undefined) delete process.env.FOF_KB_SCOPE;
      else process.env.FOF_KB_SCOPE = prev;
    }
  }
  {
    // Viewer region widens (never narrows) the generic-concept filter.
    const sel = selectKbDocs({ prompt: "payroll for US employees", viewerRegion: "Canada" });
    const ids = sel.docs.map((d) => d.id);
    check(
      "viewer region is always allowed for generic matches",
      sel.scoped && ids.includes("ach-credit") && ids.includes("canada-eft-aft"),
      ids.join(","),
    );
  }

  {
    // 2026-10-01 real-user asks: each scopes to its new doc (and the wire doc for corridors).
    const cases: Array<[string, string[]]> = [
      ["A Person to Merchant transaction in the Philippines", ["philippines-instapay"]],
      ["How does money move when I remit money to the Philippines", ["philippines-instapay", "cross-border-wire-fx"]],
      ["Australia consumer bank to South African consumer bank", ["australia-npp-becs", "south-africa-rtc-payshap", "cross-border-wire-fx"]],
      ["how does remittance through XRP work", ["stablecoin-usdc", "cross-border-wire-fx"]],
      ["Canadian tourist taps a Visa at a London hotel and accepts DCC", ["visa-four-party"]],
      ["Canadian issuer processor", ["sponsor-bank-fbo-ca"]],
      ["Interac e-Transfer from TD to a friend at Wealthsimple Cash", ["interac-etransfer"]],
      ["Draw an Australian NPP / PayTo real-time payment in AUD between two accounts.", ["australia-npp-becs"]],
      // 2026-10-01 b: securities settlement and the prepaid program ask.
      ["How does money move when I purchase an ETF?", ["securities-etf-settlement"]],
      ["Buying a US ETF through a Canadian discount brokerage", ["securities-etf-settlement"]],
      ["canadian prepaid card program run by program manager through sponsor bank and BIN", ["sponsor-bank-fbo-ca"]],
    ];
    for (const [prompt, want] of cases) {
      const sel = selectKbDocs({ prompt, viewerRegion: "Canada" });
      const ids = sel.docs.map((d) => d.id);
      check(`real ask "${prompt.slice(0, 50)}" scopes to ${want.join(", ")}`, sel.scoped && want.every((w) => ids.includes(w)), `${sel.reason}: ${ids.join(",")}`);
    }
    const bpay = selectKbDocs({ prompt: "Pay a bill with BPAY" });
    check("BPAY (still off-KB) forces the full KB", !bpay.scoped && bpay.reason === "off-kb-rail", bpay.reason);
    // "T+1" alone (card merchant funding) and "CDs" must not drag the securities doc in.
    for (const prompt of ["Visa purchase with merchant funding T+1", "Canadian Visa credit card purchase"]) {
      const ids = selectKbDocs({ prompt, viewerRegion: "Canada" }).docs.map((d) => d.id);
      check(`"${prompt}" does not pull the securities doc`, !ids.includes("securities-etf-settlement") || ids.length > 20, ids.join(","));
    }
  }

  console.log("\nC. Prompt-cache prefix (static base)");
  {
    const baseHash = createHash("sha256").update(JSON.stringify(FLOW_TOOLS)).update(SYSTEM_PROMPT_BASE).digest("hex");
    // 2026-09-24: introduced with scenario-scoped KB (feat/latency). The base is
    // the cache prefix for EVERY request now; bump deliberately (dated comment)
    // whenever prompt prose or tool schemas change. KB-only edits never touch it.
    // 2026-09-24 (fix/luna-quality): Turn 3 closing sentence moved before the
    // terminal suggest_followups + set_view; fictional-rail decline rule. Deliberate.
    const GOLDEN_BASE = "bb286dfa3046978806d1f56b2899749afb75a5f08126ea1471988063db998f1d"; // 2026-11-09: principle 9 answers first, numbered steps match the arrows, one "Worth knowing" line, invitation reworded to "Click any box", then a specific "Not covered" line; previous 13f067fa…; 2026-10-31: principle 11 gains the comparison rule (draw both sides); previous f6d087da…; 2026-10-07: chip label plus coverage manifest gains the UK EMI safeguarding row (KB-backed); previous ee2f1032…; 2026-10-06: principle 11 draws the one certain mechanism and offers the rest as chips, principle 9 reasons it through with a check-in, lens all; previous 90f22a57…
    // 2026-10-06: principle 9 invites "why" once on a first diagram; previous bbaee45e…
    // 2026-10-04 Stage 0: R1 stakes not uncertainty, no default return legs, starting lens by question, set_view before suggest_followups, FBO custody on the bank in tools; previous 33af3d5b…
    // 2026-10-02 c QRIS country: ID (Indonesia) in the tools' jurisdiction enum with an IN/ID hint; previous 932d933a…
    // 2026-10-02 generic card network: name a network only when the user did; previous ade108d2…
    // 2026-10-02 gated web search: the tools' currency field is any ISO 4217 code (pattern + hint), not a closed enum; previous f8f080f9…
    // 2026-10-02 one hedge: R6 hedge once, at most three concrete notes; previous 01c4d917…
    // 2026-10-02 token ceiling PR: BDT/PKR/EGP/VND/GTQ/CNY join the tool currency enum; previous 0d79a0c4…
    // 2026-10-02 design partner: R1-R5 reply rules, party and custody rules, banned reply words; previous 73f7c228…
    check(
      "prompt-cache: tools + SYSTEM_PROMPT_BASE bytes unchanged (golden hash)",
      baseHash === GOLDEN_BASE,
      `base prefix changed → resets the prompt-cache window. If intentional, update GOLDEN_BASE to: ${baseHash}`,
    );
    check("SYSTEM_PROMPT === base + full KB", SYSTEM_PROMPT.startsWith(SYSTEM_PROMPT_BASE) && SYSTEM_PROMPT.endsWith(KB_DOCS[KB_DOCS.length - 1].sources.map((s) => `${s.label} <${s.url}>`).join(" · ")));
  }

  console.log("\nD. Stage timings are content-free");
  {
    const t = new RunTimer();
    t.mark("turnstile", 3.7);
    await t.time("rate", async () => 1);
    const usage = { input: 0, output: 0, cacheRead: 0 };
    const r = t.startRound(usage);
    r.firstDelta();
    usage.input += 1200;
    usage.output += 300;
    usage.cacheRead += 1000;
    r.end();
    const r2 = t.startRound(usage, { repair: true });
    r2.end();
    t.setKb({ ms: 0.4, docs: 3, totalDocs: 19, scoped: 1, systemChars: 50_000 });
    t.observe("text");
    t.observe("op");
    t.loopEnd();
    t.observe("done");
    const snap = t.snapshot();
    check("unit: snapshot is numbers-only", isContentFreeTiming(snap), JSON.stringify(snap));
    check(
      "unit: round token deltas + repair flag recorded",
      snap.rounds.length === 2 &&
        snap.rounds[0].inTok === 1200 &&
        snap.rounds[0].outTok === 300 &&
        snap.rounds[0].cachedTok === 1000 &&
        snap.rounds[0].ttftMs >= 0 &&
        snap.rounds[1].repair === 1 &&
        snap.rounds[1].ttftMs === -1,
    );
    check(
      "unit: preflight, KB, first-output and finalize stages present",
      snap.preflight.turnstile === 4 &&
        typeof snap.preflight.rate === "number" &&
        snap.kb?.scoped === 1 &&
        snap.firstTextMs >= 0 &&
        snap.firstOpMs >= 0 &&
        typeof snap.finalizeMs === "number",
    );
    const line = JSON.parse(timingLogLine(snap)) as Record<string, unknown>;
    const { evt, ...rest } = line;
    check("unit: log line's only string is the constant evt tag", evt === "agent_timing" && isContentFreeTiming(rest));
    check(
      "unit: isContentFreeTiming rejects strings/booleans/null",
      !isContentFreeTiming({ a: "x" }) && !isContentFreeTiming({ a: [1, true] }) && !isContentFreeTiming({ a: null }) && !isContentFreeTiming({ a: NaN }),
    );
  }

  const SENTINEL = "ZQX-SENTINEL-7781";
  // (a) Mocked OpenAI stream: a scoped generate. Hermetic — no key, no network.
  {
    const saved = { ...process.env };
    process.env.AI_PROVIDER = "openai";
    delete process.env.OPENAI_API_KEY;
    const { runOpenAI } = await import("../src/lib/agent/openai");
    const sse = [
      `data: {"choices":[{"delta":{"content":"I map money, not ${SENTINEL}."},"finish_reason":null}]}`,
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":9000,"completion_tokens":40,"prompt_tokens_details":{"cached_tokens":8000}}}',
      "data: [DONE]",
    ].join("\n\n");
    const origFetch = globalThis.fetch;
    let sentSystem = "";
    let sentBlocks: { type: string; text: string; cache_control?: unknown }[] | null = null;
    globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string; content: string | { type: string; text: string; cache_control?: unknown }[] }[] };
      const sys = body.messages?.find((m) => m.role === "system")?.content ?? "";
      // With an Anthropic model in the route (the default Haiku fallback) the
      // system prompt is sent as cache_control text blocks: base, then KB tail.
      if (Array.isArray(sys)) sentBlocks = sys;
      sentSystem = Array.isArray(sys) ? sys.map((b) => b.text).join("") : sys;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode(sse));
            c.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    }) as typeof fetch;
    try {
      const req: AgentRequest = {
        capability: "generate",
        prompt: `Draw a Brazil Pix instant payment in BRL between a payer and a payee. ${SENTINEL}`,
        history: [],
      };
      const acct = newRunAccounting();
      const events: StreamEvent[] = [];
      await runOpenAI(req, (e) => {
        acct.timing.observe(e.type);
        events.push(e);
      }, undefined, acct);
      const snap = acct.timing.snapshot();
      const json = JSON.stringify(snap);
      check("openai: the model received the SCOPED system prompt", sentSystem === composeSystemPrompt(req).text && sentSystem.length < SYSTEM_PROMPT.length);
      check(
        "openai: Anthropic fallback in route → system sent as 2 cache_control blocks (static base, then KB)",
        ((blocks: { text: string; cache_control?: unknown }[] | null) =>
          !!blocks && blocks.length === 2 && blocks[0].text === SYSTEM_PROMPT_BASE && blocks.every((b) => !!b.cache_control))(
          sentBlocks as { text: string; cache_control?: unknown }[] | null,
        ),
      );
      check("openai: KB stage recorded as scoped", snap.kb?.scoped === 1 && snap.kb.docs < KB_DOCS.length && snap.kb.systemChars === sentSystem.length);
      check(
        "openai: round recorded with TTFT + tokens",
        snap.rounds.length === 1 && snap.rounds[0].ttftMs >= 0 && snap.rounds[0].inTok === 9000 && snap.rounds[0].cachedTok === 8000,
        json,
      );
      check("openai: finalize + first-text measured", typeof snap.finalizeMs === "number" && snap.firstTextMs >= 0, json);
      check("openai: timing snapshot is content-free (no prompt/prose)", isContentFreeTiming(snap) && !json.includes(SENTINEL) && !json.includes("Pix"));
    } finally {
      globalThis.fetch = origFetch;
      process.env = saved;
    }
  }
  // (b) Fixture provider through runAgent: scope + moderation preflight timed.
  {
    const saved = { ...process.env };
    process.env.AI_PROVIDER = "fixture";
    delete process.env.OPENAI_API_KEY;
    try {
      const { runAgent } = await import("../src/lib/agent/run");
      const acct = newRunAccounting();
      await runAgent(
        { capability: "generate", prompt: `Draw an Interac e-Transfer ${SENTINEL}`, history: [] },
        () => {},
        undefined,
        acct,
      );
      const snap = acct.timing.snapshot();
      const json = JSON.stringify(snap);
      check(
        "runAgent: scope + moderation preflight legs timed separately",
        typeof snap.preflight.scope === "number" && typeof snap.preflight.moderation === "number",
        json,
      );
      check("runAgent: snapshot content-free", isContentFreeTiming(snap) && !json.includes(SENTINEL));
    } finally {
      process.env = saved;
    }
  }
  // (c) Route wiring (static): SSE timing event before `done`, stdout line, and
  //     the conversation-log hook all carry the numbers-only snapshot.
  {
    const route = readFileSync("src/app/api/agent/route.ts", "utf8");
    check(
      "route: emits an SSE `timing` event and logs + persists the snapshot",
      route.includes('emit({ type: "timing", timing: timingSnapshot })') &&
        route.includes("console.log(timingLogLine(timingSnapshot))") &&
        route.includes("timing: timingSnapshot,"),
    );
    check(
      "route: guards still ordered — Turnstile before any rate hit, day bucket after flood/burst",
      route.indexOf("verifyTurnstile(") < route.indexOf('rateLimit("agent"') &&
        route.indexOf('rateLimit("agent-heavy",') < route.indexOf('rateLimit("agent-heavy-day"') &&
        route.indexOf("if (!flood.ok)") < route.indexOf('rateLimit("agent-heavy-day"') &&
        route.indexOf("if (burst && !burst.ok)") < route.indexOf('rateLimit("agent-heavy-day"'),
    );
  }

  console.log("\nE. Prompt size per probe (system + user turn; chars, ~tokens = chars/4)");
  {
    const rows: string[] = [];
    let before = 0;
    let after = 0;
    let scopedN = 0;
    for (const p of PROBES) {
      const req = probeReq(p);
      const user = buildUserTurn(req).length;
      const b = SYSTEM_PROMPT.length + user;
      const c = composeSystemPrompt(req);
      const a = c.text.length + user;
      before += b;
      after += a;
      if (c.selection.scoped) scopedN++;
      rows.push(
        `| ${p.id} | ${c.selection.scoped ? `${c.selection.docs.length}/${KB_DOCS.length}` : `full (${c.selection.reason})`} | ${Math.round(b / 4)} | ${Math.round(a / 4)} | ${(((b - a) / b) * 100).toFixed(0)}% |`,
      );
    }
    console.log("| probe | KB docs | ~tok before | ~tok after | saved |");
    console.log("|---|---|---|---|---|");
    for (const r of rows) console.log(r);
    console.log(
      `| **all 24** | ${scopedN} scoped / ${PROBES.length - scopedN} full | ${Math.round(before / 4)} | ${Math.round(after / 4)} | ${(((before - after) / before) * 100).toFixed(0)}% |`,
    );
    console.log(
      `(tools schema, sent on generate/edit and identical before/after, is excluded: ~${Math.round(JSON.stringify(FLOW_TOOLS).length / 4)} tok)`,
    );
  }

  console.log(`\n${passes} passed, ${failures} failed`);
  if (failures) process.exit(1);
}

main().catch((err) => {
  console.error("check-latency crashed:", err);
  process.exit(1);
});
