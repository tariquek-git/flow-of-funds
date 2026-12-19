/**
 * OpenRouter-only AI (2026-09-24). Offline, hermetic (fetch is mocked; no key,
 * no network, no spend). Guards:
 *   1. the request-body builder adds OpenRouter's `models` + `provider` fields
 *      ONLY when the base URL host is openrouter.ai, and keeps `model`;
 *   2. every live call site (generation, scope classifier) sends them, and the
 *      daily audit builds its body the same way;
 *   3. spend is billed at the model OpenRouter REPORTS as used, so a fallback
 *      answer is priced at the fallback's rate;
 *   4. no references remain to the removed Anthropic / DeepSeek adapters;
 *   5. OpenRouter app-attribution headers go on every OpenRouter fetch and only
 *      there;
 *   6. OpenRouter's exact charge (usage.cost, plus cache_write_tokens) is read
 *      from the final chunk, summed across rounds and the scope call.
 *   7. the credit-runway read (GET /credits) reports total - usage, flags it
 *      under $5, caches ~10 min, and fails quietly to null.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildChatRequestBody, openRouterFields, openRouterHeaders, openRouterProviders } from "../src/lib/agent/openrouter";
import { billedModel, estimateUsd, newRealCost, noteRealCost, pricierModel, realUsdOf } from "../src/lib/agent/cost";
import { runOpenAI, type OpenAICompatConfig } from "../src/lib/agent/openai";
import { classifyScope } from "../src/lib/agent/scope";
import { newRunAccounting, type AgentRequest, type StreamEvent } from "../src/lib/agent/types";
import { getCreditBalance, resetCreditCache } from "../src/lib/agent/credits";
import { notifyLowCredit, resetCapAlert } from "../src/lib/capAlert";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failed++;
};

const ENV_KEYS = [
  "OPENAI_BASE_URL",
  "OPENAI_API_KEY",
  "OPENAI_MODEL",
  "OPENAI_MODEL_LIGHT",
  "OPENAI_FALLBACK_MODEL",
  "OPENROUTER_PROVIDERS",
  "OPENAI_MODERATION_API_KEY",
  "AI_PROVIDER",
  "VERCEL",
  "FOF_GATE_SECRET",
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const setEnv = (e: Partial<Record<(typeof ENV_KEYS)[number], string>>) => {
  for (const k of ENV_KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(e)) if (v !== undefined) process.env[k] = v;
};
const restoreEnv = () => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
};

const PRIMARY = "openai/gpt-6-luna";
const FALLBACK = "anthropic/claude-haiku-4.5";
const OR = "https://openrouter.ai/api/v1";

// ── 1. Request-body builder ────────────────────────────────────────────────
function builderChecks() {
  setEnv({});
  const body = buildChatRequestBody({ model: PRIMARY, messages: [] });
  check("builder: default base URL (OpenRouter) adds models + provider", !!body.models && !!body.provider);
  check("builder: keeps `model` set to the primary", body.model === PRIMARY, body.model);
  check(
    "builder: models = [primary, default fallback]",
    JSON.stringify(body.models) === JSON.stringify([PRIMARY, FALLBACK]),
    JSON.stringify(body.models),
  );
  check(
    "builder: provider policy is first-party only, no fallbacks, all params, no data collection",
    JSON.stringify(body.provider) ===
      JSON.stringify({
        only: ["openai", "anthropic"],
        allow_fallbacks: false,
        require_parameters: true,
        data_collection: "deny",
      }),
    JSON.stringify(body.provider),
  );

  setEnv({ OPENAI_BASE_URL: `${OR}/` });
  check("builder: explicit OpenRouter URL (trailing slash) adds the fields", !!buildChatRequestBody({ model: PRIMARY }).provider);

  for (const [label, url] of [
    ["api.openai.com", "https://api.openai.com/v1"],
    ["a lookalike host", "https://openrouter.ai.evil.example/api/v1"],
    ["a local server", "http://127.0.0.1:11434/v1"],
    ["a malformed URL", "not a url"],
  ] as const) {
    setEnv({ OPENAI_BASE_URL: url });
    const b = buildChatRequestBody({ model: "gpt-4.1-mini" }) as Record<string, unknown>;
    check(`builder: ${label} gets NO OpenRouter fields`, !("models" in b) && !("provider" in b), JSON.stringify(b));
  }
  // The explicit baseUrl argument wins over env (openai.ts passes config.baseUrl).
  setEnv({});
  const mock = buildChatRequestBody({ model: PRIMARY }, "http://mock.invalid/v1") as Record<string, unknown>;
  check("builder: explicit non-OpenRouter baseUrl argument gets no fields", !("provider" in mock));

  setEnv({ OPENAI_FALLBACK_MODEL: "none" });
  check(
    "builder: fallback disabled → models is just the request model",
    JSON.stringify(openRouterFields(PRIMARY)?.models) === JSON.stringify([PRIMARY]),
  );
  setEnv({ OPENAI_FALLBACK_MODEL: PRIMARY });
  check(
    "builder: fallback equal to the model is not duplicated",
    JSON.stringify(openRouterFields(PRIMARY)?.models) === JSON.stringify([PRIMARY]),
  );
  setEnv({ OPENAI_FALLBACK_MODEL: "anthropic/claude-sonnet-5" });
  check(
    "builder: OPENAI_FALLBACK_MODEL overrides the default fallback",
    JSON.stringify(openRouterFields(PRIMARY)?.models) === JSON.stringify([PRIMARY, "anthropic/claude-sonnet-5"]),
  );
  setEnv({ OPENROUTER_PROVIDERS: " OpenAI , anthropic,, google-vertex,openai " });
  check(
    "builder: OPENROUTER_PROVIDERS is parsed (trimmed, lowercased, deduped)",
    JSON.stringify(openRouterProviders()) === JSON.stringify(["openai", "anthropic", "google-vertex"]),
    JSON.stringify(openRouterProviders()),
  );
  setEnv({ OPENROUTER_PROVIDERS: " , " });
  check("builder: an empty OPENROUTER_PROVIDERS falls back to the default", openRouterProviders().join() === "openai,anthropic");
}

// ── 2 + 3. Live call sites send the fields; spend bills the reported model ──
type Captured = { url: string; body: Record<string, unknown>; headers: Record<string, string> };

function sse(frames: object[]): string {
  return frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("") + "data: [DONE]\n\n";
}

async function withMockFetch<T>(handler: (url: string, body: Record<string, unknown>) => Response, fn: () => Promise<T>) {
  const captured: Captured[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: { body?: string; headers?: Record<string, string> }) => {
    const u = String(url);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    captured.push({ url: u, body, headers: { ...(init?.headers ?? {}) } });
    return handler(u, body);
  }) as typeof fetch;
  try {
    return { result: await fn(), captured };
  } finally {
    globalThis.fetch = orig;
  }
}

async function explainOn(
  reportedModel: string,
  opts: { baseUrl?: string; finalUsage?: Record<string, unknown> } = {},
) {
  const events: StreamEvent[] = [];
  const acct = newRunAccounting();
  const config: OpenAICompatConfig = {
    baseUrl: opts.baseUrl ?? OR,
    apiKey: "mock-key-not-a-secret",
    heavyModel: PRIMARY,
    lightModel: PRIMARY,
    reasoningEffort: "low",
  };
  const req = { capability: "explain", prompt: "how does ach settle?", history: [] } as unknown as AgentRequest;
  const frames = [
    { model: reportedModel, choices: [{ delta: { content: "ACH settles in batches." } }] },
    { model: reportedModel, choices: [{ delta: {}, finish_reason: "stop" }] },
    { model: reportedModel, choices: [], usage: opts.finalUsage ?? { prompt_tokens: 1_000_000, completion_tokens: 0 } },
  ];
  const { captured } = await withMockFetch(
    () => new Response(sse(frames), { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    () => runOpenAI(req, (e) => void events.push(e), undefined, acct, config),
  );
  const done = events.find((e) => e.type === "done") as Extract<StreamEvent, { type: "done" }> | undefined;
  return { acct, captured, done };
}

async function callSiteChecks() {
  setEnv({});
  // Generation / explain path on OpenRouter, answered by the FALLBACK.
  const fb = await explainOn(FALLBACK);
  const sent = fb.captured[0]?.body ?? {};
  check("openai.ts: request goes to OpenRouter chat completions", fb.captured[0]?.url === `${OR}/chat/completions`, fb.captured[0]?.url);
  check("openai.ts: request keeps model = primary", sent.model === PRIMARY, String(sent.model));
  check(
    "openai.ts: request carries models [primary, fallback]",
    JSON.stringify(sent.models) === JSON.stringify([PRIMARY, FALLBACK]),
    JSON.stringify(sent.models),
  );
  check(
    "openai.ts: request carries the provider policy",
    (sent.provider as { data_collection?: string } | undefined)?.data_collection === "deny",
    JSON.stringify(sent.provider),
  );
  check("cost: a fallback answer is billed at the fallback model", fb.acct.model === FALLBACK, String(fb.acct.model));
  check("done: reports the model that actually answered", fb.done?.model === FALLBACK, String(fb.done?.model));
  const fbUsd = estimateUsd(fb.acct.model ?? "", fb.acct.usage);
  check("cost: 1M input on the Haiku fallback ≈ $1 (not the $0.10 primary rate)", Math.abs(fbUsd - 1) < 1e-6, `got $${fbUsd}`);

  // Primary answered: priced at the primary.
  const pr = await explainOn(PRIMARY);
  check("cost: a primary answer is billed at the primary", pr.acct.model === PRIMARY, String(pr.acct.model));
  const prUsd = estimateUsd(pr.acct.model ?? "", pr.acct.usage);
  check("cost: 1M input on the primary ≈ $0.10", Math.abs(prUsd - 0.1) < 1e-6, `got $${prUsd}`);

  // A dated/versioned slug with no PRICING row maps to the same-vendor candidate.
  const dated = await explainOn("anthropic/claude-4.5-haiku-20251001");
  check("cost: an unpriced versioned fallback slug bills as the fallback", dated.acct.model === FALLBACK, String(dated.acct.model));

  // Scope classifier on OpenRouter: same fields; bills the reported model.
  setEnv({ OPENAI_API_KEY: "mock-key-not-a-secret" });
  const acct = newRunAccounting();
  const scope = await withMockFetch(
    () =>
      new Response(
        JSON.stringify({ model: FALLBACK, choices: [{ message: { content: "IN" } }], usage: { prompt_tokens: 10, completion_tokens: 1 } }),
      ),
    () => classifyScope("please look into this unusual thing for me about something else entirely", {}, acct),
  );
  const sb = scope.captured.find((c) => c.url.endsWith("/chat/completions"))?.body ?? {};
  check("scope.ts: classifier request goes to OpenRouter", scope.captured.some((c) => c.url === `${OR}/chat/completions`));
  check(
    "scope.ts: classifier request carries models + provider policy",
    JSON.stringify(sb.models) === JSON.stringify([PRIMARY, FALLBACK]) &&
      (sb.provider as { only?: string[] } | undefined)?.only?.join() === "openai,anthropic",
    JSON.stringify({ models: sb.models, provider: sb.provider }),
  );
  check("scope.ts: classifier tokens bill the reported model", acct.model === FALLBACK, String(acct.model));
  // 2026-09-25 release gate: gpt-6-luna rejects a custom temperature, so with
  // require_parameters every classifier call fell over to the fallback; and a
  // 24-token cap was eaten by hidden reasoning. Reasoning primaries get neither.
  check(
    "scope.ts: reasoning primary gets no temperature, reasoning headroom",
    !("temperature" in sb) && !("max_tokens" in sb) && Number(sb.max_completion_tokens) >= 256 && sb.reasoning_effort === "minimal",
    JSON.stringify({ temperature: sb.temperature, max_tokens: sb.max_tokens, max_completion_tokens: sb.max_completion_tokens, reasoning_effort: sb.reasoning_effort }),
  );

  // Daily audit: builds its body through the same builder and endpoint.
  const audit = readFileSync("src/lib/agent/dailyAudit.ts", "utf8");
  check(
    "dailyAudit.ts: uses chatCompletionsUrl + buildChatRequestBody, never api.openai.com",
    audit.includes("chatCompletionsUrl()") &&
      audit.includes("buildChatRequestBody(") &&
      !/fetch\(\s*["'`]https:\/\/api\.openai\.com/.test(audit),
  );
}

// ── 5. Attribution headers ──────────────────────────────────────────────────
async function headerChecks() {
  setEnv({});
  const h = openRouterHeaders(OR);
  check("headers: OpenRouter base sends HTTP-Referer", h["HTTP-Referer"] === "https://flows.fintechnorth.ca", JSON.stringify(h));
  check("headers: OpenRouter base sends X-OpenRouter-Title", h["X-OpenRouter-Title"] === "Flow of Funds", JSON.stringify(h));
  check("headers: OpenRouter base also sends the legacy X-Title", h["X-Title"] === "Flow of Funds", JSON.stringify(h));
  check("headers: default base URL (OpenRouter) sends them", "HTTP-Referer" in openRouterHeaders());
  check("headers: api.openai.com sends none", Object.keys(openRouterHeaders("https://api.openai.com/v1")).length === 0);
  check("headers: a malformed base URL sends none (fail safe)", Object.keys(openRouterHeaders("not a url")).length === 0);

  // Generation path (openai.ts).
  const on = await explainOn(PRIMARY);
  const sentOn = on.captured[0]?.headers ?? {};
  check(
    "openai.ts: OpenRouter request carries the attribution headers",
    sentOn["HTTP-Referer"] === "https://flows.fintechnorth.ca" && sentOn["X-OpenRouter-Title"] === "Flow of Funds" && sentOn["X-Title"] === "Flow of Funds",
    JSON.stringify(Object.keys(sentOn)),
  );
  check("openai.ts: request still carries Authorization + Content-Type", !!sentOn.Authorization && !!sentOn["Content-Type"]);
  const off = await explainOn(PRIMARY, { baseUrl: "https://api.openai.com/v1" });
  const sentOff = off.captured[0]?.headers ?? {};
  check(
    "openai.ts: a non-OpenRouter base URL sends no attribution headers",
    !("HTTP-Referer" in sentOff) && !("X-OpenRouter-Title" in sentOff) && !("X-Title" in sentOff),
    JSON.stringify(Object.keys(sentOff)),
  );

  // Scope classifier.
  setEnv({ OPENAI_API_KEY: "mock-key-not-a-secret" });
  const ambiguous = "please look into this unusual thing for me about something else entirely";
  const scopeBody = () =>
    new Response(JSON.stringify({ model: PRIMARY, choices: [{ message: { content: "IN" } }], usage: { prompt_tokens: 10, completion_tokens: 1 } }));
  const sOn = await withMockFetch(scopeBody, () => classifyScope(ambiguous, {}, newRunAccounting()));
  const sh = sOn.captured.find((c) => c.url.endsWith("/chat/completions"))?.headers ?? {};
  check(
    "scope.ts: OpenRouter classifier request carries the attribution headers",
    sh["HTTP-Referer"] === "https://flows.fintechnorth.ca" && sh["X-OpenRouter-Title"] === "Flow of Funds" && sh["X-Title"] === "Flow of Funds",
    JSON.stringify(Object.keys(sh)),
  );
  setEnv({ OPENAI_API_KEY: "mock-key-not-a-secret", OPENAI_BASE_URL: "https://api.openai.com/v1" });
  const sOff = await withMockFetch(scopeBody, () => classifyScope(ambiguous, {}, newRunAccounting()));
  const shOff = sOff.captured.find((c) => c.url.endsWith("/chat/completions"))?.headers ?? {};
  check("scope.ts: a non-OpenRouter classifier request sends none", !("HTTP-Referer" in shOff) && !("X-Title" in shOff), JSON.stringify(Object.keys(shOff)));

  const audit = readFileSync("src/lib/agent/dailyAudit.ts", "utf8");
  check("dailyAudit.ts: spreads openRouterHeaders() into its request", /\.\.\.openRouterHeaders\(\)/.test(audit));
}

// ── 6. Real cost (usage.cost) ───────────────────────────────────────────────
async function realCostChecks() {
  setEnv({});
  // A fake FINAL stream chunk, shaped like OpenRouter's: exact charge + cache writes.
  const final = {
    prompt_tokens: 12_000,
    completion_tokens: 800,
    cost: 0.01234,
    prompt_tokens_details: { cached_tokens: 9_000, cache_write_tokens: 2_500 },
  };
  const run = await explainOn(FALLBACK, { finalUsage: final });
  check("realUsd: final-chunk usage.cost is captured", realUsdOf(run.acct.real) === 0.01234, String(realUsdOf(run.acct.real)));
  check("realUsd: cache_write_tokens is captured", run.acct.real.cacheWrite === 2_500, String(run.acct.real.cacheWrite));
  check("realUsd: token tallies are unchanged (cacheWrite stays inside input)", run.acct.usage.input === 12_000 && run.acct.usage.cacheWrite === 0 && run.acct.usage.cacheRead === 9_000, JSON.stringify(run.acct.usage));
  const est = estimateUsd(run.acct.model ?? "", run.acct.usage);
  check("realUsd: sits next to, and differs from, the token estimate", est > 0 && est !== 0.01234, `estimate $${est}`);

  // No cost reported (non-OpenRouter host, older API): no real figure, estimate stands.
  const none = await explainOn(PRIMARY);
  check("realUsd: absent when the provider reports no cost", realUsdOf(none.acct.real) === null);
  check("realUsd: cacheWrite stays 0 when absent", none.acct.real.cacheWrite === 0);

  // Summed across rounds and the scope call.
  const real = newRealCost();
  noteRealCost(real, { cost: 0.01, prompt_tokens_details: { cache_write_tokens: 100 } });
  noteRealCost(real, { cost: 0.02, prompt_tokens_details: { cache_write_tokens: 50 } });
  noteRealCost(real, { cost: 0.0004 });
  check("realUsd: sums across rounds", realUsdOf(real) === 0.0304, String(realUsdOf(real)));
  check("realUsd: cache writes sum across rounds", real.cacheWrite === 150, String(real.cacheWrite));

  // A call with usage but no cost makes the sum partial: fall back to the estimate.
  noteRealCost(real, { cost: undefined });
  check("realUsd: a round without cost voids the partial sum (under-count guard)", realUsdOf(real) === null);
  const garbled = newRealCost();
  noteRealCost(garbled, { cost: "0.5", prompt_tokens_details: { cache_write_tokens: -3 } });
  noteRealCost(garbled, { cost: Number.NaN });
  check("realUsd: non-numeric / NaN cost is ignored", realUsdOf(garbled) === null && garbled.cacheWrite === 0);
  const free = newRealCost();
  noteRealCost(free, { cost: 0 });
  check("realUsd: a genuine $0 charge is present, not missing", realUsdOf(free) === 0);

  // The scope call folds into the same turn accounting as the agent rounds.
  setEnv({ OPENAI_API_KEY: "mock-key-not-a-secret" });
  const turn = run.acct;
  await withMockFetch(
    () =>
      new Response(
        JSON.stringify({
          model: PRIMARY,
          choices: [{ message: { content: "IN" } }],
          usage: { prompt_tokens: 300, completion_tokens: 2, cost: 0.00006, prompt_tokens_details: { cache_write_tokens: 0 } },
        }),
      ),
    () => classifyScope("please look into this unusual thing for me about something else entirely", {}, turn),
  );
  check("realUsd: the scope call's cost joins the turn total", realUsdOf(turn.real) === 0.0124, String(realUsdOf(turn.real)));

  // Wiring: the route charges realUsd (falling back to the estimate) and logs it.
  const route = readFileSync("src/app/api/agent/route.ts", "utf8");
  check("route: daily cap is charged realUsd ?? estimate", /addSpend\(realUsd \?\? usd\)/.test(route));
  check("route: conversation log payload carries realUsd + cacheWrite", /realUsd, cacheWrite: acct\.real\.cacheWrite/.test(route));
}

function billingUnitChecks() {
  check("billedModel: no reported model → the requested model", billedModel(undefined, [PRIMARY, FALLBACK]) === PRIMARY);
  check("billedModel: a priced reported model is billed as-is", billedModel(FALLBACK, [PRIMARY]) === FALLBACK);
  check(
    "billedModel: an unknown slug with no same-vendor candidate stays (priced fail-safe high)",
    billedModel("acme/new-model", [PRIMARY, FALLBACK]) === "acme/new-model",
  );
  check("pricierModel: a mixed run bills the pricier model", pricierModel(PRIMARY, FALLBACK) === FALLBACK);
  check("pricierModel: order does not matter", pricierModel(FALLBACK, PRIMARY) === FALLBACK);
}

// ── 4. No references remain to the removed adapters ─────────────────────────
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

function removedAdapterChecks() {
  check("removed: src/lib/agent/claude.ts is gone", !existsSync("src/lib/agent/claude.ts"));
  check("removed: src/lib/deepseekBalance.ts is gone", !existsSync("src/lib/deepseekBalance.ts"));
  const pkg = readFileSync("package.json", "utf8");
  check("removed: @anthropic-ai/sdk is not a dependency", !pkg.includes("@anthropic-ai/sdk"));

  const FORBIDDEN: [string, RegExp][] = [
    ["claude adapter import", /agent\/claude["']|from ["']\.\/claude["']|import\(["']\.\/claude["']\)/],
    ["runClaude", /\brunClaude\b/],
    ["Anthropic SDK", /@anthropic-ai\/sdk/],
    ["Anthropic keys", /ANTHROPIC_(API_KEY|AUTH_TOKEN)/],
    ["DeepSeek env", /DEEPSEEK_[A-Z_]+/],
    ["DeepSeek fallback", /AI_FALLBACK_PROVIDER|deepSeekConfig|activeFallbackProvider|deepseekBalance|getDeepSeekBalance/],
    ["claude/deepseek model resolvers", /claude(Heavy|Light|Critique)Model|deepseek(Heavy|Light)Model/],
    ["old model env", /\bAI_MODEL(_LIGHT|_CRITIQUE)?\b|OPENAI_MODEL_CRITIQUE/],
    ["provider literal", /provider === ["'](claude|deepseek)["']/],
  ];
  const files = [...walk("src"), ".env.example", "README.md", "docs/operations.md"];
  for (const [label, re] of FORBIDDEN) {
    const hits = files.filter((f) => re.test(readFileSync(f, "utf8")));
    check(`removed: no ${label} references in src/ or the env docs`, hits.length === 0, hits.join(", "));
  }
}

// ── 7. Credit runway (GET /credits) ─────────────────────────────────────────
async function creditChecks() {
  const calls: { url: string; auth: string }[] = [];
  const fakeFetch = (reply: () => Response) =>
    (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      calls.push({ url: String(url), auth: init?.headers?.Authorization ?? "" });
      return reply();
    }) as unknown as typeof fetch;
  const body = (total: number, used: number) => () =>
    new Response(JSON.stringify({ data: { total_credits: total, total_usage: used } }));

  setEnv({ OPENAI_API_KEY: "mock-key-not-a-secret" });
  resetCreditCache();
  calls.length = 0;
  const ok = await getCreditBalance({ fetch: fakeFetch(body(100.5, 25.75)), now: 1_000 });
  check("credits: remaining = total_credits - total_usage", ok?.remainingUsd === 74.75 && ok.low === false, JSON.stringify(ok));
  check("credits: GET {base}/credits with the server key", calls[0]?.url === `${OR}/credits` && calls[0]?.auth === "Bearer mock-key-not-a-secret", JSON.stringify(calls));
  check("credits: result carries no key", !JSON.stringify(ok).includes("mock-key"));
  const again = await getCreditBalance({ fetch: fakeFetch(body(1, 0)), now: 1_000 + 9 * 60_000 });
  check("credits: cached for ~10 minutes", calls.length === 1 && again?.remainingUsd === 74.75);
  const fresh = await getCreditBalance({ fetch: fakeFetch(body(10, 6.5)), now: 1_000 + 11 * 60_000 });
  check("credits: under $5 is low", fresh?.remainingUsd === 3.5 && fresh.low === true, JSON.stringify(fresh));

  resetCreditCache();
  const denied = await getCreditBalance({ fetch: fakeFetch(() => new Response("{}", { status: 401 })) });
  check("credits: an HTTP error reads as unavailable (null)", denied === null);
  resetCreditCache();
  const thrown = await getCreditBalance({ fetch: (async () => { throw new Error("network"); }) as unknown as typeof fetch });
  check("credits: a thrown fetch reads as unavailable (null)", thrown === null);
  resetCreditCache();
  const junk = await getCreditBalance({ fetch: fakeFetch(() => new Response(JSON.stringify({ data: {} }))) });
  check("credits: a malformed body reads as unavailable (null)", junk === null);

  setEnv({ OPENAI_API_KEY: "mock-key-not-a-secret", OPENAI_BASE_URL: "https://api.openai.com/v1" });
  resetCreditCache();
  calls.length = 0;
  const offRouter = await getCreditBalance({ fetch: fakeFetch(body(100, 0)) });
  check("credits: a non-OpenRouter base URL makes no call", offRouter === null && calls.length === 0);
  setEnv({});
  resetCreditCache();
  const noKey = await getCreditBalance({ fetch: fakeFetch(body(100, 0)) });
  check("credits: no key makes no call", noKey === null && calls.length === 0);
  resetCreditCache();

  // Low-credit alert: once per UTC day.
  resetCapAlert();
  const quiet = (async () => new Response("{}")) as unknown as typeof fetch;
  const origError = console.error;
  console.error = () => {};
  try {
    const day = new Date("2026-10-02T12:00:00Z");
    const first = await notifyLowCredit({ remainingUsd: 3.5, thresholdUsd: 5 }, { fetch: quiet, now: day });
    const second = await notifyLowCredit({ remainingUsd: 3.4, thresholdUsd: 5 }, { fetch: quiet, now: day });
    check("credits: low-credit alert fires once per UTC day", first.fired === true && second.fired === false, JSON.stringify({ first, second }));
  } finally {
    console.error = origError;
    resetCapAlert();
  }
}

async function main() {
  try {
    builderChecks();
    billingUnitChecks();
    await callSiteChecks();
    await headerChecks();
    await realCostChecks();
    removedAdapterChecks();
    await creditChecks();
  } finally {
    restoreEnv();
  }
  if (failed) {
    console.log(`\n${failed} OpenRouter check(s) failed.`);
    process.exit(1);
  }
  console.log("✓ OpenRouter routing, fallback billing and adapter removal: all checks passed.");
}

void main();
