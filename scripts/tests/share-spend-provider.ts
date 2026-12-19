// Unit tests: share links, spend wiring, op-vocabulary drift, prose repair, provider errors. Moved verbatim from scripts/test.ts; run by it in order.

import { applyOps, assessToolCall, emptyFlow, formatToolOutcome, OP_NAMES, parseOp } from "../../src/lib/schema/ops";
import type { FlowOp } from "../../src/lib/schema/ops";
import { FLOW_TOOLS } from "../../src/lib/agent/tools";
import { hasLiveAiKey } from "../../src/lib/agent/models";
import { readFileSync } from "node:fs";
import { validateFlow } from "../../src/lib/schema/validate";
import { estimateUsd } from "../../src/lib/agent/cost";
import { requireSharedStore } from "../../src/lib/budget";
import { encodeFlowToHash, decodeHashToFlow } from "../../src/lib/share";
import { appendAssistantDelta } from "../../src/lib/state/textStream";
import { runOpenAI } from "../../src/lib/agent/openai";
import { activeProvider } from "../../src/lib/agent/run";
import { friendlyProviderError, providerErrorKind } from "../../src/lib/agent/providerError";
import { looksPaused } from "../../src/lib/state/store";
import { newRunAccounting } from "../../src/lib/agent/types";
import type { AgentRequest } from "../../src/lib/agent/types";
import { claimDigestDay, composeDigest, conversationDiag, digestWindow, gatherDigestInput, releaseDigestDay, sendDigest, type DigestInput, type DigestMail } from "../../src/lib/digestMail";
import { capHitEventPayload, recordCapHit } from "../../src/lib/capAlert";
import { check } from "./harness";
import { deepEqual } from "./helpers";

export async function run(): Promise<void> {

// A real, non-trivial flow (built via the op reducer so it's representative of
// what the app actually produces): metadata + 3 nodes + 2 edges + a swimlane.
{
  const built = applyOps(emptyFlow("share-flow"), [
    {
      op: "set_metadata",
      title: "Acquirer settlement",
      description: "Card auth + settlement across two banks",
      jurisdiction: ["CA", "US"],
      primaryRails: ["Visa", "ACH"],
      currencies: ["CAD", "USD"],
      tags: ["cards", "settlement"],
    } as FlowOp,
    { op: "add_node", id: "card", type: "endpoint", label: "Cardholder" } as FlowOp,
    { op: "add_node", id: "acq", type: "institution", label: "Acquirer" } as FlowOp,
    { op: "add_node", id: "iss", type: "institution", label: "Issuer" } as FlowOp,
    {
      op: "add_edge",
      id: "e-auth",
      source: "card",
      target: "acq",
      type: "authorization",
      layers: ["message"],
      rail: "Visa",
      currency: "USD",
      direction: "unidirectional",
    } as FlowOp,
    {
      op: "add_edge",
      id: "e-settle",
      source: "acq",
      target: "iss",
      type: "settlement",
      layers: ["money"],
      rail: "Visa",
      currency: "USD",
      amount: { value: 100, unit: "fixed" },
      direction: "unidirectional",
    } as FlowOp,
  ]);

  // Sanity: our fixture is itself a valid flow before we ever encode it.
  const fixtureValid = validateFlow(built);
  check(
    "share fixture: built flow is schema-valid before encoding",
    fixtureValid.ok,
    fixtureValid.ok ? "" : fixtureValid.errors.join("; "),
  );

  const hash = await encodeFlowToHash(built);
  check("encodeFlowToHash: returns a non-empty string", typeof hash === "string" && hash.length > 0);
  check(
    "encodeFlowToHash: URL-safe base64url (no +, /, or = padding)",
    /^[A-Za-z0-9_-]+$/.test(hash),
    `hash=${hash.slice(0, 24)}…`,
  );

  const decoded = await decodeHashToFlow(hash);
  check("decodeHashToFlow: round-trips to a non-null flow", decoded !== null);
  // (1) deep-equal round-trip: encode → decode reproduces the flow EXACTLY.
  // Key-order-insensitive structural compare: the schema validator re-emits
  // object keys in declaration order, so a raw JSON.stringify compare would
  // spuriously differ even when every value round-trips perfectly.
  check(
    "share round-trip: decoded flow deep-equals the original",
    deepEqual(decoded, built),
  );

  // Compactness signal: the gzip+base64url hash should be no larger than the raw
  // JSON for a flow with this much structure (usually much smaller).
  const rawJsonLen = JSON.stringify(built).length;
  check(
    "encodeFlowToHash: encoded hash is not larger than raw JSON",
    hash.length <= rawJsonLen,
    `hash=${hash.length} rawJson=${rawJsonLen}`,
  );

  // (2) Pure garbage (outside the base64url alphabet) → null, no throw.
  check('decodeHashToFlow("garbage!!!") → null', (await decodeHashToFlow("garbage!!!")) === null);

  // (3) A truncated/tampered-but-still-valid-base64url hash → null. Lopping the
  // tail off a real hash corrupts the gzip body, which must fail closed (not
  // throw, not return a partial flow).
  const truncated = hash.slice(0, Math.max(2, Math.floor(hash.length / 2)));
  check("decodeHashToFlow: truncated valid hash → null", (await decodeHashToFlow(truncated)) === null);

  // Extra defensive cases: empty string and a syntactically-valid-but-not-a-flow
  // payload (valid base64url + valid JSON that fails the schema) both → null.
  check("decodeHashToFlow: empty string → null", (await decodeHashToFlow("")) === null);
  {
    // MAGIC_RAW (0x00) byte + JSON of a non-flow object: decodes & parses, then
    // validateFlow must reject it → null. Proves we validate, not just parse.
    const notFlow = new TextEncoder().encode(JSON.stringify({ not: "a flow" }));
    const framed = new Uint8Array(notFlow.length + 1);
    framed[0] = 0x00;
    framed.set(notFlow, 1);
    let bin = "";
    for (const b of framed) bin += String.fromCharCode(b);
    const evilHash = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    check(
      "decodeHashToFlow: valid base64url+JSON but not a flow → null (validated)",
      (await decodeHashToFlow(evilHash)) === null,
    );
  }
}

// ---------------------------------------------------------------------------
// N. Spend wiring — the daily-$ cap only works if the provider populates the
// shared RunAccounting (acct.model + acct.usage); the route's `finally` reads
// those to call addSpend(). Review finding sec-1/cost-1 shipped because the
// Claude path never received an acct, so the cap silently counted $0 on the
// default provider. These assert the contract per provider so it can't regress.
// ---------------------------------------------------------------------------
{
  // (0) Provider selection: the ONE live provider (OpenAI-compatible, default
  // OpenRouter) runs when OPENAI_API_KEY is configured; anything else is the
  // fixture. Leftover Anthropic/DeepSeek keys from the removed adapters are
  // inert. A keyed Vercel deploy without the gate degrades to fixture.
  const savedEnv = {
    AI_PROVIDER: process.env.AI_PROVIDER,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN,
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    AI_FALLBACK_PROVIDER: process.env.AI_FALLBACK_PROVIDER,
    VERCEL: process.env.VERCEL,
    FOF_GATE_SECRET: process.env.FOF_GATE_SECRET,
    FOF_REQUIRE_SHARED_CAP: process.env.FOF_REQUIRE_SHARED_CAP,
  };
  const resetProviderEnv = () => {
    for (const k of Object.keys(savedEnv) as (keyof typeof savedEnv)[]) {
      const v = savedEnv[k];
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    delete process.env.AI_PROVIDER;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.AI_FALLBACK_PROVIDER;
    delete process.env.VERCEL;
    delete process.env.FOF_GATE_SECRET;
    delete process.env.FOF_REQUIRE_SHARED_CAP;

    check("provider-select: no keys → fixture", activeProvider() === "fixture", activeProvider());

    process.env.ANTHROPIC_API_KEY = "anthropic-test-key";
    process.env.DEEPSEEK_API_KEY = "deepseek-test-key";
    process.env.AI_FALLBACK_PROVIDER = "deepseek";
    check("provider-select: leftover Anthropic/DeepSeek keys are inert → fixture", activeProvider() === "fixture", activeProvider());
    check("spend-cap: leftover Anthropic/DeepSeek keys are not a live key", hasLiveAiKey() === false);

    process.env.OPENAI_API_KEY = "openai-test-key";
    check("provider-select: OPENAI_API_KEY → openai", activeProvider() === "openai", activeProvider());

    process.env.AI_PROVIDER = "fixture";
    check("provider-select: explicit AI_PROVIDER=fixture wins", activeProvider() === "fixture", activeProvider());

    delete process.env.AI_PROVIDER;
    process.env.VERCEL = "1";
    delete process.env.FOF_GATE_SECRET;
    check("provider-select: keyed Vercel deploy without gate → fixture", activeProvider() === "fixture", activeProvider());

    delete process.env.AI_PROVIDER;
    process.env.FOF_GATE_SECRET = "gate-is-set";
    check(
      "spend-cap: Vercel live-key deploy requires shared store by default",
      requireSharedStore() === true,
      `requireSharedStore=${requireSharedStore()}`,
    );
    process.env.AI_PROVIDER = "fixture";
    check(
      "spend-cap: Vercel fixture mode does not require shared store",
      requireSharedStore() === false,
      `requireSharedStore=${requireSharedStore()}`,
    );
    process.env.FOF_REQUIRE_SHARED_CAP = "0";
    process.env.AI_PROVIDER = "openai";
    check(
      "spend-cap: explicit FOF_REQUIRE_SHARED_CAP=0 bypasses shared-store requirement",
      requireSharedStore() === false,
      `requireSharedStore=${requireSharedStore()}`,
    );
    process.env.FOF_REQUIRE_SHARED_CAP = "1";
    check(
      "spend-cap: explicit FOF_REQUIRE_SHARED_CAP=1 requires shared store",
      requireSharedStore() === true,
      `requireSharedStore=${requireSharedStore()}`,
    );
  } finally {
    resetProviderEnv();
  }

  // (a) The live provider REQUIRES acct as a positional arg, so run.ts cannot
  // invoke it without one — the exact omission that disabled the cap.
  check("spend-wiring: runOpenAI takes acct (arity 4)", runOpenAI.length === 4, `len=${runOpenAI.length}`);

  // (b) A completed run must populate acct.model + acct.usage so addSpend fires.
  // Mock the SSE wire so this is hermetic — no API key, no network. (OpenAI is
  // fetch-based and directly mockable.)
  const sse = [
    'data: {"choices":[{"delta":{"content":"ACH settles in batches."},"finish_reason":null}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5000,"completion_tokens":2000,"prompt_tokens_details":{"cached_tokens":4000}}}',
    "data: [DONE]",
  ].join("\n\n");
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(sse));
          c.close();
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    )) as typeof fetch;
  try {
    const acct = newRunAccounting();
    const req: AgentRequest = { capability: "explain", prompt: "what is ACH?", history: [] };
    await runOpenAI(req, async () => {}, undefined, acct);
    check("spend-wiring: openai run sets acct.model", acct.model !== null, `model=${acct.model}`);
    check("spend-wiring: openai run records input tokens", acct.usage.input > 0, `input=${acct.usage.input}`);
    check("spend-wiring: openai run records output tokens", acct.usage.output > 0, `output=${acct.usage.output}`);
    check(
      "spend-wiring: populated acct yields a chargeable estimate (addSpend would fire)",
      acct.model !== null && estimateUsd(acct.model, acct.usage) > 0,
    );
  } finally {
    globalThis.fetch = origFetch;
  }
}

// ---------------------------------------------------------------------------
// P. Op-vocabulary drift guard — the model's tool list (FLOW_TOOLS, the cached
// prefix) and the Zod op schemas (OpSchemas/parseOp, the server validator) are
// declared independently and synced only by hand. If a tool exists with no Zod
// schema, the model can emit an op nothing validates; if a schema has no tool,
// the model can never emit it. set_view is the ONE deliberate exception (a view
// control, not a FlowOp), so it's allow-listed explicitly.
// ---------------------------------------------------------------------------
{
  // search_sources is a lookup, not a canvas op. set_view and start_new_diagram
  // are canvas controls: parsers must accept them, and applyOp leaves the flow.
  const NOT_A_FLOW_OP = new Set(["search_sources"]);
  const toolNames = FLOW_TOOLS.map((t) => (t as { name: string }).name);
  const opNames = OP_NAMES as readonly string[];

  const unexpected = toolNames.filter((n) => !opNames.includes(n) && !NOT_A_FLOW_OP.has(n));
  check(
    "op-drift: every FLOW_TOOLS entry is a known op or search_sources",
    unexpected.length === 0,
    `tools with no Zod op schema: ${unexpected.join(", ")}`,
  );

  const missingTool = opNames.filter((n) => !toolNames.includes(n));
  check(
    "op-drift: every op schema has a FLOW_TOOLS entry (model can emit it)",
    missingTool.length === 0,
    `op schemas with no tool: ${missingTool.join(", ")}`,
  );

  check("op-drift: parseOp accepts set_view", parseOp("set_view", { detail: "overview", lens: "money" }) !== null);
  check("op-drift: parseOp accepts start_new_diagram", parseOp("start_new_diagram", {}) !== null);
  check("op-drift: parseOp rejects an unknown view value", parseOp("set_view", { lens: "persona" }) === null);
  check("op-drift: search_sources is on the default tool list", toolNames.includes("search_sources"));
  check("op-drift: parseOp rejects unknown op names", parseOp("drop_table", {}) === null);
}

{
  const flow = emptyFlow("outcome");
  flow.nodes.push({ id: "payer", type: "endpoint", label: "Payer" });
  const dangling = assessToolCall(flow, "add_edge", {
    id: "e-missing",
    source: "payer",
    target: "payee-bank",
    type: "settlement",
    rail: "FedNow",
    currency: "USD",
  });
  check(
    "tool outcome: a leg to a missing party is rejected and names that party",
    dangling.effect === "rejected" && /payee-bank/.test(dangling.reason ?? "") && formatToolOutcome(dangling.effect, dangling.reason).startsWith("rejected:"),
    dangling.reason,
  );
  check("tool outcome: the rejected leg is not applied", !flow.edges.some((e) => e.id === "e-missing"));
  const missingEdge = assessToolCall(flow, "update_edge", { id: "no-such-leg", set: { timing: "T+1" } });
  check(
    "tool outcome: updating a missing leg is a no-op",
    missingEdge.effect === "noop" && formatToolOutcome(missingEdge.effect, missingEdge.reason).startsWith("no-op:"),
    missingEdge.reason,
  );
  flow.edges.push({
    id: "e1",
    source: "payer",
    target: "payer",
    type: "transfer",
    rail: "Book",
    currency: "USD",
    direction: "unidirectional",
  });
  const retarget = assessToolCall(flow, "update_edge", { id: "e1", set: { target: "payee-bank" } });
  check("tool outcome: retargeting a leg onto a missing party is rejected", retarget.effect === "rejected" && /payee-bank/.test(retarget.reason ?? ""), retarget.reason);
  const applied = assessToolCall(flow, "update_node", { id: "payer", set: { label: "Sender" } });
  check("tool outcome: a real update is applied", applied.effect === "applied" && formatToolOutcome("applied") === "applied");
}

// ---------------------------------------------------------------------------
// Q. Streamed-prose sentence-boundary repair (appendAssistantDelta) — fixes the
// "path.The" / "Fed.Now" glue from raw delta concatenation without splitting
// initialisms or rail names.
// ---------------------------------------------------------------------------
{
  check(
    'appendAssistantDelta: "path." + "The" inserts a space',
    appendAssistantDelta("the settlement path.", "The funds move") ===
      "the settlement path. The funds move",
  );
  check(
    'appendAssistantDelta: "Fed." + "Now" inserts a space',
    appendAssistantDelta("clears over Fed.", "Now the bank") === "clears over Fed. Now the bank",
  );
  check(
    "appendAssistantDelta: a leading-space delta is left untouched",
    appendAssistantDelta("path.", " The next") === "path. The next",
  );
  check(
    "appendAssistantDelta: a trailing-space prev is left untouched",
    appendAssistantDelta("path. ", "The next") === "path. The next",
  );
  check(
    "appendAssistantDelta: rail names are never split (no boundary punctuation)",
    appendAssistantDelta("settles over Fed", "Now") === "settles over FedNow",
  );
  check(
    "appendAssistantDelta: an initialism (U.S.) is never split",
    appendAssistantDelta("a U.S.", "Bank") === "a U.S.Bank",
  );
  check(
    "appendAssistantDelta: lowercase-led next is not joined (only clear sentence starts)",
    appendAssistantDelta("step one.", "then two") === "step one.then two",
  );
  check(
    "appendAssistantDelta: empty operands concatenate cleanly",
    appendAssistantDelta("", "Hi") === "Hi" && appendAssistantDelta("Hi", "") === "Hi",
  );
}

// ---------------------------------------------------------------------------
// R. providerError.ts — a THROWN provider error never leaks raw JSON to the chat,
// and a spend-cap/quota error maps to calm "paused" copy the client recognizes.
// Regression guard for the Anthropic org usage-limit error that was shown raw.
// ---------------------------------------------------------------------------
{
  // The exact APIError message the Anthropic SDK throws when the org spend cap
  // is hit (the string that leaked into the chat verbatim before this fix).
  const anthropicCap =
    '400 {"type":"error","error":{"type":"invalid_request_error","message":"You have reached your specified API usage limits. You will regain access on 2026-07-01 at 00:00 UTC."}}';
  const capMsg = friendlyProviderError(new Error(anthropicCap));
  check(
    "providerError: Anthropic spend cap → no raw JSON leaks",
    !capMsg.includes("{") && !capMsg.includes("invalid_request_error"),
    capMsg,
  );
  check(
    "providerError: Anthropic spend cap → calm 'paused' copy",
    capMsg.toLowerCase().includes("diagrams are paused"),
    capMsg,
  );
  check(
    "providerError: OpenAI insufficient_quota → calm 'paused' copy",
    friendlyProviderError(new Error("429 insufficient_quota: You exceeded your current quota"))
      .toLowerCase()
      .includes("diagrams are paused"),
  );
  check(
    "providerError: overloaded → calm transient copy, no raw text",
    (() => {
      const m = friendlyProviderError(new Error("529 Overloaded"));
      return m.toLowerCase().includes("busy") && !m.includes("529");
    })(),
  );
  check(
    "providerError: unknown error → calm generic copy, never raw text",
    (() => {
      const m = friendlyProviderError(new Error("ECONNRESET socket hang up"));
      return m.toLowerCase().includes("went wrong on our side") && !m.toLowerCase().includes("econnreset");
    })(),
  );
  check(
    "providerError: non-Error value is handled safely",
    typeof friendlyProviderError(null) === "string" &&
      friendlyProviderError(null).length > 0,
  );

  // 2026-09-26 final review: OpenRouter's own wording fell through to the
  // generic "Something went wrong". The exact errors openai.ts throws.
  const orKeyLimit = new Error(
    'OpenAI-compatible request failed (403): {"error":{"message":"Key limit exceeded (total limit). Manage it using https://openrouter.ai/settings/keys","code":403}}',
  );
  const orNoCredits = new Error(
    'OpenAI-compatible request failed (402): {"error":{"message":"Insufficient credits. This account never purchased credits.","code":402}}',
  );
  const orAdmission = new Error(
    'OpenAI-compatible request failed (429): {"error":{"message":"OpenRouter could not verify available credits for this request in time. Retry shortly.","code":429,"metadata":{"limit_source":"openrouter_admission_control"}}}',
  );
  const bare429 = new Error('OpenAI-compatible request failed (429): {"error":{"message":"Provider returned error","code":429}}');
  for (const [name, err, want] of [
    ["OpenRouter 403 key limit exceeded", orKeyLimit, "paused"],
    ["OpenRouter 402 insufficient credits", orNoCredits, "paused"],
    ["OpenRouter 429 could not verify credits", orAdmission, "busy"],
    ["a bare 429", bare429, "busy"],
  ] as const) {
    const kind = providerErrorKind(err);
    const msg = friendlyProviderError(err);
    check(
      `providerError: ${name} → ${want} copy, never generic or raw`,
      kind === want &&
        !/went wrong/i.test(msg) &&
        !/[{}]|openrouter|\b40[23]\b|\b429\b/i.test(msg) &&
        (want === "paused" ? looksPaused(null, msg) : /busy/i.test(msg) && !looksPaused(null, msg)),
      `${kind}: ${msg}`,
    );
  }
  // Mid-diagram: the copy says the drawing stopped and was taken down; paused
  // copy still flips the paused banner.
  const mid429 = friendlyProviderError(orAdmission, { midDiagram: true });
  check(
    "providerError: a 429 mid-diagram says the drawing stopped and was taken down",
    /partway/i.test(mid429) && /unfinished/i.test(mid429) && !/[{}]|429/.test(mid429),
    mid429,
  );
  check(
    "providerError: a key limit mid-diagram still reads as paused",
    looksPaused(null, friendlyProviderError(orKeyLimit, { midDiagram: true })),
  );
  // The route passes midDiagram once ops went out and stops the client's
  // silent retry for a busy or paused provider; the store says the half-drawn
  // first diagram was taken down.
  const routeSource = readFileSync(new URL("../../src/app/api/agent/route.ts", import.meta.url), "utf8");
  check(
    "route: a provider error after ops is mid-diagram and not silently retried",
    /friendlyProviderError\(error, \{ midDiagram: drewOps \}\)/.test(routeSource) &&
      /drewOps && kind !== "other" \? \{ retryable: false \}/.test(routeSource) &&
      /event\.type === "op"\) drewOps = true/.test(routeSource),
  );
  const storeSource = readFileSync(new URL("../../src/lib/state/store.ts", import.meta.url), "utf8");
  check(
    "store: a first diagram cut short says it was taken down",
    /!preRunFlow && sawOps && !busyRefusal/.test(storeSource) && /We took the unfinished diagram down\./.test(storeSource),
  );
}

// Daily digest email (src/lib/digestMail.ts): composer, privacy, sender, latch.
{
  const window = digestWindow(new Date("2031-06-02T13:07:00Z"));
  check("digest window: previous UTC day", window.day === "2031-06-01" && window.from === "2031-06-01T00:00:00.000Z" && window.to === "2031-06-02T00:00:00.000Z");
  check("digest window: just after midnight UTC is still the previous day", digestWindow(new Date("2031-06-02T00:00:01Z")).day === "2031-06-01");

  // Hostile fixture: every slot that could carry text holds some.
  const hostile = "Pay my landlord 1200 from jane.doe@example.com at 203.0.113.7";
  const base: DigestInput = {
    window,
    raw: {
      conversations: {
        total: 7,
        by_outcome: { success: 5, error: 1, refused: 1, [hostile]: 9 },
        by_capability: { generate: 4, edit: 2, explain: 1, [hostile]: 3 },
        success_by_capability: { generate: 3, edit: 2 },
        sessions: 4,
        countries: [{ country: "CA", count: 4 }, { country: "US", count: 2 }, { country: "203.0.113.7", count: 1 }, { country: hostile, count: 1 }],
        rails: [{ rail: "Interac e-Transfer", count: 3 }, { rail: hostile, count: 2 }, { rail: "ACH", count: 1 }],
        latency_ms: { n: 5, p50: 14000, p90: 52000 },
        fallbacks: { dropped: 1, stall: 2, [hostile]: 4 },
        timeouts: { turn: 1, [hostile]: 1 },
        web_search_calls: 3,
        web_search_usd: 0.06,
        internal_excluded: 11,
      },
      events: {
        total: 40,
        sessions: 5,
        by_event: { landing_view: 9, studio_entered: 6, prompt_submitted: 7, diagram_rendered: 8, first_edit: 2, flow_link_copied: 2, export_pdf: 1, export_png: 3, cap_hit: 2, [hostile]: 5 },
        internal_excluded: 30,
      },
      feedback: { total: 3, up: 2, down: 1, with_note: 1, internal_excluded: 4, comment: hostile } as NonNullable<DigestInput["raw"]>["feedback"],
      sessions: 6,
    },
    spendUsd: 4.5,
    capUsd: 20,
    credit: { remainingUsd: 38.2, low: false },
    adminUrl: "https://flows.fintechnorth.ca/admin",
  };
  const mail = composeDigest(base);
  const all = `${mail.subject}\n${mail.text}\n${mail.html}`;
  check("digest: states the previous UTC day", mail.text.includes("2031-06-01 (UTC day, 00:00 to 24:00)") && mail.subject.includes("2031-06-01"));
  check("digest: not a quiet day", mail.quiet === false);
  check("digest: says internal traffic is left out, with the counts", mail.text.includes("11 conversations, 30 events and 4 ratings not counted"));
  check(
    "digest: sessions, diagrams, edits, shares, exports",
    ["Sessions (browser tabs): 6", "Diagrams generated: 3", "Edits: 2 by AI, 2 sessions edited by hand", "2 links copied", "PDF 1", "PNG 3"].every((t) => mail.text.includes(t)),
    mail.text,
  );
  check("digest: feedback counts", mail.text.includes("Thumbs up 2, thumbs down 1, with a note 1"));
  check(
    "digest: top countries and catalogue rails, the rest as other",
    mail.text.includes("Countries: CA 4, US 2, other 2") && mail.text.includes("Rails drawn: Interac e-Transfer 3, ACH 1, other 2"),
    mail.text,
  );
  check(
    "digest: errors, timeouts, fallbacks incl. dropped, latency",
    ["Errors 1, refused 1", "Timeouts: turn 1, dropped 0", "Fallback model used: stall 2, runaway 0, dropped 1", "p50 14.0 s, p90 52.0 s"].every((t) => mail.text.includes(t)),
    mail.text,
  );
  check(
    "digest: spend vs cap, cap hits, web searches, credit",
    ["AI spend: $4.50 of the $20.00 daily cap (23%)", "Daily cap hits: 2", "Web searches: 3 ($0.06)", "OpenRouter credit left: $38.20"].every((t) => mail.text.includes(t)),
    mail.text,
  );
  check(
    "digest: review count links to /admin",
    mail.text.includes("Conversations waiting for review: 7 new (2 failed or refused). Read them at https://flows.fintechnorth.ca/admin") &&
      mail.html.includes('<a href="https://flows.fintechnorth.ca/admin">'),
  );
  check(
    "digest PRIVACY: no typed text, emails, labels or IP addresses anywhere in the message",
    !all.includes("landlord") && !all.includes("jane.doe") && !/[\w.+-]+@[\w-]+\.[\w.]+/.test(all) && !/\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(all),
    all,
  );
  check("digest: html is plain markup", mail.html.startsWith("<div") && !mail.html.includes("<script"));

  const quiet = composeDigest({ ...base, raw: { conversations: { total: 0, internal_excluded: 5 }, events: { total: 0 }, feedback: { total: 0 }, sessions: 0 } });
  check(
    "digest: a quiet day is one line naming the day",
    quiet.quiet && !quiet.text.includes("\n") && quiet.text.startsWith("Quiet day on 2031-06-01 (UTC)") && quiet.subject.endsWith("quiet day"),
    quiet.text,
  );
  const missing = composeDigest({ ...base, raw: null, spendUsd: null, credit: null });
  check(
    "digest: missing figures are said, not silent",
    !missing.quiet && missing.text.includes("Activity figures unavailable") && missing.text.includes("AI spend: unavailable"),
    missing.text,
  );

  // Gathering: the window and the admin secret reach the RPC; nothing is read without a database.
  const keepSecret = process.env.FOF_ADMIN_SECRET;
  process.env.FOF_ADMIN_SECRET = "digest-test-secret";
  const seen: Array<[string, Record<string, unknown>]> = [];
  const rpc = async <T,>(fn: string, args: Record<string, unknown>): Promise<T | null> => {
    seen.push([fn, args]);
    return (fn === "fof_spend_peek" ? "2.5" : {}) as T;
  };
  const gathered = await gatherDigestInput(window, { rpc, db: true, credit: async () => null });
  check(
    "digest gather: asks fof_admin_digest for [from, to) with the admin secret",
    seen.some(([fn, a]) => fn === "fof_admin_digest" && a.p_from === window.from && a.p_to === window.to && a.p_secret === "digest-test-secret"),
  );
  check("digest gather: an empty {} reads as unavailable; spend parsed", gathered.raw === null && gathered.spendUsd === 2.5);
  seen.length = 0;
  const noDb = await gatherDigestInput(window, {
    rpc,
    db: false,
    credit: async () => {
      throw new Error("down");
    },
  });
  check("digest gather: no database, no reads, never throws", seen.length === 0 && noDb.raw === null && noDb.credit === null);
  if (keepSecret === undefined) delete process.env.FOF_ADMIN_SECRET;
  else process.env.FOF_ADMIN_SECRET = keepSecret;

  // Run diagnostics stored on the conversation row.
  check(
    "conversationDiag: dropped fallback, timeout, web search",
    deepEqual(conversationDiag({ fallbackReason: "dropped", webSearch: { calls: 2 } }, { timedOut: "turn", searchUsd: 0.012345 }), {
      fallbackReason: "dropped",
      timedOut: "turn",
      webSearchCalls: 2,
      webSearchUsd: 0.0123,
    }),
  );
  check(
    "conversationDiag: plain run -> null; unknown reason ignored",
    conversationDiag(undefined, { searchUsd: 0 }) === null && conversationDiag({ fallbackReason: "made up" }, { searchUsd: 0 }) === null,
  );

  // Cap hits are counted as a server-written event with no session or text.
  const capEvt = capHitEventPayload("cap_reached", { isInternal: true, internalReason: "flag" }, new Date("2031-06-01T05:00:00Z"));
  check(
    "cap_hit event: reason and internal flag only",
    deepEqual(capEvt, { event: "cap_hit", props: { reason: "cap_reached", is_internal: true, internal_reason: "flag" }, sessionId: null, ts: "2031-06-01T05:00:00.000Z" }),
  );
  const capCalls: string[] = [];
  const capRpc = (async (fn: string) => {
    capCalls.push(fn);
    return 7;
  }) as unknown as NonNullable<Parameters<typeof recordCapHit>[2]>["rpc"];
  const stored = await recordCapHit("run_would_exceed_cap", { isInternal: false }, { rpc: capRpc });
  check("recordCapHit writes one fof_log_event", stored && capCalls.length === 1 && capCalls[0] === "fof_log_event");
  const capBoom = (async () => {
    throw new Error("db");
  }) as unknown as NonNullable<Parameters<typeof recordCapHit>[2]>["rpc"];
  check("recordCapHit never throws", (await recordCapHit("cap_reached", { isInternal: false }, { rpc: capBoom })) === false);

  // Sender: Resend, else the alert webhook, else one log line. Never throws.
  const env = ["RESEND_API_KEY", "FOF_DIGEST_TO", "FOF_DIGEST_FROM", "FOF_ALERT_WEBHOOK_URL"] as const;
  const keepEnv = Object.fromEntries(env.map((k) => [k, process.env[k]]));
  const posts: Array<{ url: string; init: RequestInit }> = [];
  const okFetch = (async (url: string, init: RequestInit) => {
    posts.push({ url: String(url), init });
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  const badFetch = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
  const throwFetch = (async () => {
    throw new TypeError("network");
  }) as unknown as typeof fetch;
  const logs: string[] = [];
  const keepLog = console.log;
  const keepErr = console.error;
  const sample: DigestMail = mail;
  try {
    console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    console.error = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    for (const k of env) delete process.env[k];
    process.env.RESEND_API_KEY = "re_test_only_key";
    process.env.FOF_DIGEST_TO = "owner@example.test, second@example.test";
    process.env.FOF_ALERT_WEBHOOK_URL = "https://hooks.example.test/T0/secret-token";
    const r1 = await sendDigest(sample, { fetch: okFetch });
    const body = JSON.parse(String(posts[0]?.init.body ?? "{}")) as Record<string, unknown>;
    const r1ok = r1.channel === "resend" && r1.ok && posts.length === 1 && posts[0].url === "https://api.resend.com/emails";
    const bodyOk =
      body.from === "Flow of Funds <onboarding@resend.dev>" &&
      deepEqual(body.to, ["owner@example.test", "second@example.test"]) &&
      body.subject === sample.subject &&
      body.text === sample.text &&
      body.html === sample.html;
    const authOk = (posts[0]?.init.headers as Record<string, string> | undefined)?.Authorization === "Bearer re_test_only_key";
    process.env.FOF_DIGEST_FROM = "Digest <digest@example.test>";
    posts.length = 0;
    await sendDigest(sample, { fetch: okFetch });
    const fromOk = (JSON.parse(String(posts[0]?.init.body ?? "{}")) as { from?: string }).from === "Digest <digest@example.test>";
    const r2 = await sendDigest(sample, { fetch: badFetch });
    const r3 = await sendDigest(sample, { fetch: throwFetch });

    delete process.env.RESEND_API_KEY;
    posts.length = 0;
    const r4 = await sendDigest(sample, { fetch: okFetch });
    const hook = JSON.parse(String(posts[0]?.init.body ?? "{}")) as Record<string, unknown>;
    const r5 = await sendDigest(sample, { fetch: badFetch });

    delete process.env.FOF_ALERT_WEBHOOK_URL;
    logs.length = 0;
    posts.length = 0;
    const r6 = await sendDigest(sample, { fetch: okFetch });
    const line = JSON.parse(logs.find((l) => l.includes("fof.daily_digest")) ?? "{}") as Record<string, unknown>;
    const leaked = logs.some((l) => /re_test_only_key|owner@example\.test|secret-token/.test(l));

    // Once per report day, shared across instances through the rate-limit store.
    const day = "2031-06-01-test";
    const first = await claimDigestDay(day);
    await releaseDigestDay(day); // the send failed
    const afterRelease = await claimDigestDay(day);
    const second = await claimDigestDay(day);

    console.log = keepLog;
    console.error = keepErr;
    check("sender: Resend wins when key and recipient are set", r1ok);
    check("sender: Resend body has from (default), to, subject, text and html", bodyOk);
    check("sender: Resend key goes in the Authorization header", authOk);
    check("sender: FOF_DIGEST_FROM overrides the sender", fromOk);
    check("sender: a failed Resend send returns a status, never throws", r2.channel === "resend" && !r2.ok && r2.status === 500 && r3.channel === "resend" && !r3.ok);
    check(
      "sender: without Resend, posts to the alert webhook in capAlert's shape",
      r4.channel === "webhook" && r4.ok && hook.evt === "fof.daily_digest" && hook.message === sample.text && hook.text === sample.text && hook.content === sample.text,
    );
    check("sender: a failed webhook returns ok false", r5.channel === "webhook" && !r5.ok);
    check("sender: otherwise one structured log line, no network", r6.channel === "log" && r6.ok && posts.length === 0 && line.evt === "fof.daily_digest" && line.day === "2031-06-01");
    check("sender: never logs the key, recipients or webhook URL", !leaked);
    check("digest latch: one send per day; a failed send frees the day", first && !second && afterRelease);
  } finally {
    console.log = keepLog;
    console.error = keepErr;
    for (const k of env) {
      if (keepEnv[k] === undefined) delete process.env[k];
      else process.env[k] = keepEnv[k];
    }
  }
}
}
