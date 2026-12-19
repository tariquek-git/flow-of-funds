/**
 * Rough per-run cost estimate so spend is visible in the server logs and the
 * /admin System tab without external math. Prices are per 1M tokens. This is an
 * ESTIMATE for eyeballing only — the OpenAI dashboard (Usage) is the source of
 * truth for billing, and is where the hard spend ceiling should also be set.
 *
 * Priced per RUN against the model that run actually used, not a per-provider
 * average: routing sends generate/edit, explain, and critique to three different
 * models (see models.ts), so a session's cost depends on which capabilities were
 * exercised, not just how many prompts were sent.
 *
 * Two things make a naive estimate diverge from the real bill, both handled in
 * estimateUsd below: (1) most of our prompt is CACHED (the system prompt + KB
 * are stable across a session) and OpenAI bills cached input at ~0.1x; (2)
 * OpenAI's usage.prompt_tokens already INCLUDES the cached tokens, so the cached
 * portion must be billed once (at the cache rate), not twice. Skipping these
 * over-counts a mostly-cached run by ~10x — on top of any missing-price drift.
 */
export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };

/**
 * OpenRouter's EXACT charge for a run, accumulated from the `usage` object of
 * each response (the final stream chunk for streamed calls). `usage.cost` is
 * USD as billed; `usage.prompt_tokens_details.cache_write_tokens` is what the
 * provider billed as cache writes. Summed across agentic rounds and the scope
 * classifier call.
 *
 * `usageCalls` counts responses that reported token usage and `pricedCalls`
 * those that also reported a cost, so a run where some call lacked `cost` is
 * never passed off as fully priced (see realUsdOf).
 */
export type RealCost = { usd: number; cacheWrite: number; usageCalls: number; pricedCalls: number };

export const newRealCost = (): RealCost => ({ usd: 0, cacheWrite: 0, usageCalls: 0, pricedCalls: 0 });

/** The slice of a chat-completions `usage` object that carries the real charge. */
export type ProviderUsage = {
  cost?: unknown;
  prompt_tokens_details?: { cache_write_tokens?: unknown } | null;
};

const finiteNonNegative = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** Fold one response's `usage` into `real`. Missing/garbled `cost` counts as an
 *  unpriced call; a malformed `cache_write_tokens` is ignored. */
export function noteRealCost(real: RealCost, usage: ProviderUsage | null | undefined): void {
  if (!usage) return;
  real.usageCalls += 1;
  if (finiteNonNegative(usage.cost)) {
    real.usd += usage.cost;
    real.pricedCalls += 1;
  }
  const cw = usage.prompt_tokens_details?.cache_write_tokens;
  if (finiteNonNegative(cw)) real.cacheWrite += cw;
}

/**
 * The run's real USD, or null when it cannot stand in for the estimate: no
 * response reported a cost, or only some did (the partial sum would UNDER-count
 * and the daily cap must not under-count). Callers fall back to estimateUsd.
 */
export function realUsdOf(real: RealCost): number | null {
  if (real.pricedCalls === 0 || real.pricedCalls < real.usageCalls) return null;
  // 6 dp: OpenRouter reports sub-cent charges (e.g. 0.00042).
  return Math.round(real.usd * 1e6) / 1e6;
}

// model -> [inputPerM, outputPerM, cacheHitInputPerM?] in USD
const PRICING: Record<string, [number, number, number?]> = {
  // Anthropic list prices per 1M tokens. Reached via OpenRouter ("anthropic/…"
  // ids resolve to these bare rows in resolvePrice, dots as dashes).
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-opus-5": [5, 25],
  "claude-sonnet-5": [2, 10],
  "claude-opus-4-8": [5, 25],
  "claude-opus-4-7": [5, 25],
  "claude-opus-4-6": [5, 25],
  "claude-fable-5": [10, 50],
  "claude-sonnet-4-6": [3, 15],
  "claude-haiku-4-5": [1, 5],
  // OpenAI standard-tier list prices per 1M tokens, verified against the OpenAI
  // pricing page (Jun 2026). Cached input bills at ~0.1x (applied in
  // estimateUsd); OpenAI does not bill cache writes.
  // IMPORTANT: whatever OPENAI_MODEL / OPENAI_MODEL_LIGHT / OPENAI_FALLBACK_MODEL
  // are set to MUST have a row here — a missing row silently falls back to the
  // priciest known rate and grossly over-estimates spend (this is exactly what
  // happened when gpt-5-mini shipped without a row). The fallback model is the
  // easiest one to forget: it bills only on the days the primary is down. Add
  // the row in the same change as the model swap.
  "gpt-5": [1.25, 10],
  "gpt-5-mini": [0.25, 2.0],
  "gpt-5-nano": [0.05, 0.4],
  "gpt-4.1": [2.0, 8.0],
  "gpt-4.1-mini": [0.4, 1.6],
  "gpt-4.1-nano": [0.1, 0.4],
  "gpt-4o": [2.5, 10],
  "gpt-4o-mini": [0.15, 0.6],
  // OpenRouter ids ("vendor/model") for the model-benchmark candidates, as listed
  // on OpenRouter (Sep 2026). Keyed by the exact id OPENAI_MODEL carries when
  // OPENAI_BASE_URL points at OpenRouter; resolvePrice() also falls back to the
  // bare id, so a direct-vendor row above still prices an unlisted OpenRouter id.
  // Before these rows existed, deepseek/deepseek-v4-flash (~$0.08/$0.17 per M)
  // missed PRICING and was billed at the Fable fallback ($10/$50): one generation
  // logged at $0.86 instead of well under a cent.
  "deepseek/deepseek-v4-flash": [0.082, 0.165],
  "qwen/qwen3.8-flash": [0.15, 0.47],
  "z-ai/glm-5.3-flash": [0.15, 0.5],
  "openai/gpt-6-luna": [0.1, 0.5],
  "google/gemini-3.8-flash": [0.75, 3.75],
  "openai/gpt-5.4-mini": [0.75, 4.5],
  "anthropic/claude-haiku-4.5": [1, 5],
  "anthropic/claude-sonnet-5": [2, 10],
  "anthropic/claude-opus-5.5": [4, 20],
  "anthropic/claude-sonnet-5.5": [2, 10],
  "anthropic/claude-haiku-5.5": [0.1, 0.5],
};

// Fail-safe rates for an UNKNOWN model name. OPENAI_MODEL / OPENAI_MODEL_LIGHT are free
// env overrides, so a rename or a newly-released model can drift out of PRICING.
// If that drift produced a null/0 estimate the caller would skip addSpend() and
// the daily cap would silently stop counting — i.e. the spend kill-switch turns
// itself off exactly when the model is unrecognized. So price the unknown model
// at the MOST EXPENSIVE known rates (currently Fable 5) and warn loudly. This
// over-counts rather than under-counts: the cap trips early, never never.
const FALLBACK_PRICING: [number, number] = Object.values(PRICING).reduce<[number, number]>(
  (max, [inM, outM]) => [Math.max(max[0], inM), Math.max(max[1], outM)],
  [0, 0],
);

// Only warn once per unknown model name so a hot path can't flood the logs.
const warnedModels = new Set<string>();

type Price = [number, number, number?];

/**
 * Optional per-deploy price for the ACTIVE build model (OPENAI_MODEL), in USD per
 * 1M tokens: FOF_MODEL_PRICE_IN / FOF_MODEL_PRICE_OUT. Lets a model swap be
 * priced correctly before its PRICING row ships. Both must be finite and >= 0 or
 * the override is ignored (a typo fails safe to the table / the fallback).
 */
function envOverride(model: string): Price | null {
  const active = process.env.OPENAI_MODEL;
  if (!active || active !== model) return null;
  const rawIn = process.env.FOF_MODEL_PRICE_IN;
  const rawOut = process.env.FOF_MODEL_PRICE_OUT;
  if (!rawIn || !rawOut) return null;
  const inM = Number(rawIn);
  const outM = Number(rawOut);
  if (!Number.isFinite(inM) || !Number.isFinite(outM) || inM < 0 || outM < 0) return null;
  return [inM, outM];
}

/**
 * Price row for a model id, or null when unknown. Lookup order: env override for
 * the active model, the exact id, then the bare id with any "vendor/" prefix
 * removed (OpenRouter ids), then that bare id with dots as dashes (OpenRouter
 * writes "claude-haiku-4.5" where Anthropic writes "claude-haiku-4-5").
 */
export function resolvePrice(model: string): Price | null {
  const override = envOverride(model);
  if (override) return override;
  if (PRICING[model]) return PRICING[model];
  const bare = model.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : model;
  if (PRICING[bare]) return PRICING[bare];
  const dashed = bare.replace(/\./g, "-");
  if (PRICING[dashed]) return PRICING[dashed];
  return null;
}

/** The conservative rates an unknown model is billed at (see FALLBACK_PRICING). */
export const fallbackPrice = (): [number, number] => [FALLBACK_PRICING[0], FALLBACK_PRICING[1]];

/**
 * Estimated USD for one run. NEVER returns null: an unknown model falls back to
 * the most expensive known rates (and warns once) so spend is ALWAYS recorded
 * and the daily cap can never be silently disabled by a model-name drift.
 */
export function estimateUsd(model: string, u: Usage): number {
  let price = resolvePrice(model);
  if (!price) {
    price = FALLBACK_PRICING;
    if (!warnedModels.has(model)) {
      warnedModels.add(model);
      // Content-free: the model id is deploy config, never user content. One
      // greppable line per unknown id, so a fallback-priced deploy is visible.
      console.warn(
        JSON.stringify({
          evt: "cost_price_fallback",
          model: model.slice(0, 120),
          inPerM: price[0],
          outPerM: price[1],
          fix: "add a PRICING row in src/lib/agent/cost.ts or set FOF_MODEL_PRICE_IN/OUT",
        }),
      );
    }
  }
  const [inM, outM, cacheHitInM] = price;
  // OpenAI-shaped usage reports prompt_tokens as the TOTAL prompt INCLUDING
  // cached tokens, so the cached portion must be billed once (at the cache-hit
  // rate below), not again at the full input rate. OpenRouter ("vendor/model")
  // normalizes every vendor, Anthropic included, to that shape. Only a bare
  // Anthropic id keeps the native uncached-only input semantics. Clamp at 0.
  const separatesCacheRead =
    /^(gpt-|o[0-9]|chatgpt)/i.test(model) || model.includes("/") || cacheHitInM != null;
  const fullInput = separatesCacheRead ? Math.max(0, u.input - u.cacheRead) : u.input;
  const cacheReadRate = cacheHitInM ?? inM * 0.1;
  const usd =
    (fullInput * inM +
      u.cacheRead * cacheReadRate +
      u.cacheWrite * inM * 1.25 +
      u.output * outM) /
    1_000_000;
  // 4 dp. On gpt-5-mini a generate runs a few agentic rounds over a mostly-
  // cached prompt, so it lands around $0.006–0.03; an edit less; explain ~$0.001.
  return Math.round(usd * 10000) / 10000;
}

/** Vendor prefix of an OpenRouter id ("openai/gpt-6-luna" -> "openai"), or "". */
function vendorOf(model: string): string {
  return model.includes("/") ? model.slice(0, model.indexOf("/")).toLowerCase() : "";
}

/**
 * The model id to BILL a response at, from the model the provider reports it
 * actually used (the response `model` field). On OpenRouter a model fallback
 * (openrouter.ts `models` list) answers on a different model than requested, and
 * OpenRouter prices it at that model, so we must too.
 *
 * OpenRouter may report a versioned slug that has no PRICING row (for example a
 * dated snapshot of the requested model). When the reported id is unknown but
 * exactly one requested candidate shares its vendor prefix, bill that candidate
 * (the primary and fallback come from different vendors by default). Otherwise
 * bill the reported id as-is, which estimateUsd prices fail-safe HIGH. With no
 * reported model, bill the first candidate (what was requested).
 */
export function billedModel(reported: string | null | undefined, candidates: readonly string[]): string {
  const r = reported?.trim();
  if (!r) return candidates[0] ?? "";
  if (resolvePrice(r)) return r;
  const vendor = vendorOf(r);
  const sameVendor = vendor ? candidates.filter((c) => vendorOf(c) === vendor) : [];
  if (sameVendor.length === 1) return sameVendor[0];
  return r;
}

/** Of two model ids, the one with the higher list price (unknown = the fail-safe
 *  maximum). Used when one run spans several responses (agentic rounds) that may
 *  have landed on different models: the run is billed at the pricier one, so a
 *  mixed run over-counts rather than under-counts. Ties keep `a`. */
export function pricierModel(a: string, b: string): string {
  const [ai, ao] = resolvePrice(a) ?? FALLBACK_PRICING;
  const [bi, bo] = resolvePrice(b) ?? FALLBACK_PRICING;
  return bi + bo > ai + ao ? b : a;
}
