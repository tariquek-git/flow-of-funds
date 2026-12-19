/**
 * AI endpoint + model resolution, single-sourced.
 *
 * The app speaks ONE protocol: OpenAI-compatible chat completions at
 * OPENAI_BASE_URL, authenticated with OPENAI_API_KEY. The standing deploy points
 * that at OpenRouter (the default below), where the owner holds credit; OpenRouter
 * then reaches the first-party OpenAI / Anthropic hosts (see openrouter.ts).
 *
 * The (env var -> default) mapping lives ONLY here so no call site (openai.ts,
 * scope.ts, limits.ts, dailyAudit.ts, the admin status route) can drift onto a
 * different model than the rest. The cost table (cost.ts) is a separate
 * per-model REGISTRY and deliberately not folded in.
 *
 * Functions, not consts, so a caller that mutates process.env between invocations
 * (tests) sees the change; in production env is fixed at boot, so this is free.
 */

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** Primary + fallback defaults on OpenRouter (owner decision, 2026-09-24). */
export const OPENROUTER_DEFAULT_MODEL = "openai/gpt-6-luna";
export const OPENROUTER_DEFAULT_FALLBACK_MODEL = "anthropic/claude-haiku-4.5";
/** Default when OPENAI_BASE_URL points at some other OpenAI-compatible host
 *  (e.g. api.openai.com directly), where OpenRouter "vendor/model" ids and the
 *  OpenRouter-only fallback list do not exist. */
const NON_OPENROUTER_DEFAULT_MODEL = "gpt-4.1-mini";

const env = (name: string): string | undefined => process.env[name]?.trim() || undefined;

/** Base URL of the OpenAI-compatible provider, without a trailing slash. */
export function openaiBaseUrl(): string {
  return (env("OPENAI_BASE_URL") ?? OPENROUTER_BASE_URL).replace(/\/+$/, "");
}

/** Chat-completions URL for the configured provider. */
export function chatCompletionsUrl(): string {
  return `${openaiBaseUrl()}/chat/completions`;
}

/** True when the configured base URL's host is openrouter.ai. A malformed URL
 *  is not OpenRouter (fail safe: no OpenRouter-only fields are sent). */
export function isOpenRouterBaseUrl(raw: string = openaiBaseUrl()): boolean {
  try {
    return new URL(raw).hostname === "openrouter.ai";
  } catch {
    return false;
  }
}

/** HEAVY tier: generate/edit (the agentic op loop). OPENAI_MODEL. */
export function openaiHeavyModel(): string {
  return env("OPENAI_MODEL") ?? (isOpenRouterBaseUrl() ? OPENROUTER_DEFAULT_MODEL : NON_OPENROUTER_DEFAULT_MODEL);
}

/** LIGHT tier: explain, critique and the scope classifier. Same as the primary
 *  unless OPENAI_MODEL_LIGHT is set. */
export function openaiLightModel(): string {
  return env("OPENAI_MODEL_LIGHT") ?? openaiHeavyModel();
}

/** OpenRouter model fallback (the request's `models` list), or null when none.
 *  Defaults to Claude Haiku 4.5 on OpenRouter; has no default elsewhere, since
 *  only OpenRouter understands the fallback list. OPENAI_FALLBACK_MODEL=none
 *  turns it off. */
export function openaiFallbackModel(baseUrl: string = openaiBaseUrl()): string | null {
  const explicit = env("OPENAI_FALLBACK_MODEL");
  if (explicit && /^(none|off)$/i.test(explicit)) return null;
  if (explicit) return explicit;
  return isOpenRouterBaseUrl(baseUrl) ? OPENROUTER_DEFAULT_FALLBACK_MODEL : null;
}

/** True when a live (paid) AI key is configured. With none, every path runs the
 *  zero-spend fixture provider. Single-sourced for the route, middleware,
 *  budget and status/health checks. */
export function hasLiveAiKey(): boolean {
  return !!process.env.OPENAI_API_KEY?.trim();
}

/** A model id without any OpenRouter "vendor/" prefix ("openai/gpt-5" -> "gpt-5"). */
export function bareModelId(model: string): string {
  return model.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : model;
}

/** OpenAI reasoning families: gpt-5 onward (gpt-6-luna included) and the
 *  o-series. They take reasoning_effort, reject a custom temperature, and
 *  spend hidden reasoning tokens out of the completion budget. */
export function isOpenAIReasoningFamily(model: string): boolean {
  return /^(gpt-([5-9]|\d{2,})|o[0-9])/i.test(bareModelId(model));
}

/** Anthropic Claude ids ("anthropic/claude-…" on OpenRouter, or bare). */
export function isClaudeModel(model: string): boolean {
  return /^claude-/i.test(bareModelId(model));
}

/** Claude families that think by default (adaptive thinking): every Claude 5
 *  model. They need reasoning-sized loops and output budgets like the OpenAI
 *  reasoning family, but take no reasoning_effort field. */
export function isClaudeThinkingFamily(model: string): boolean {
  return /^claude-(opus|sonnet|haiku|fable|mythos)-5/i.test(bareModelId(model));
}

/** Claude models that return a 400 on a forced tool choice (tool_choice
 *  "required" / a named tool): Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable /
 *  Mythos 5.1. They get "auto" plus the prompt's draw instruction instead. */
export function rejectsForcedToolChoice(model: string): boolean {
  return /^claude-((opus|sonnet|haiku)-5[.-]5|(fable|mythos)-5[.-]1)/i.test(bareModelId(model));
}

/** Loop sizing (round caps, output budgets): OpenAI reasoning models and the
 *  Claude thinking family. Not the reasoning_effort gate: that stays
 *  isReasoningModelId, since only OpenAI ids take the field. */
export function needsReasoningBudget(model: string): boolean {
  return isOpenAIReasoningFamily(model) || isClaudeThinkingFamily(model);
}

/** Reasoning models for loop sizing and the reasoning_effort gate. Until
 *  2026-09-25 this matched only gpt-5 / o-series, so the gpt-6-luna primary ran
 *  with no reasoning_effort (the provider's slower default) and the
 *  non-reasoning caps. Bench on 4 slow gate probes x 2 (release gate round 2):
 *  mean 77-108s, max 91-229s before; with reasoning_effort "low" mean 35s,
 *  max 43s, same deterministic rubric score. */
export function isReasoningModelId(model: string): boolean {
  return isOpenAIReasoningFamily(model);
}

/**
 * Budget and sampling fields for a short one-shot verdict call (the scope
 * classifier, the daily audit critique). `visibleTokens` is the answer length.
 *
 * On an OpenAI reasoning model two things break the classic
 * `{ max_tokens: 24, temperature: 0 }` body (found 2026-09-25, release gate):
 *  - it rejects a custom temperature, and with OpenRouter's
 *    require_parameters no endpoint is left, so EVERY call silently fell
 *    over to the fallback model;
 *  - hidden reasoning is paid out of the completion budget, so a 24-token cap
 *    returns no text at all (finish_reason "length"), which the classifier
 *    reads as a fail-open IN.
 * So reasoning models get minimal effort, no temperature, and headroom for the
 * reasoning tokens. Claude models get the same headroom and no temperature
 * (the Anthropic API rejects sampling fields on every model since 2026-10-21,
 * and Claude 5 thinks by default). Everything else keeps the deterministic body.
 */
export function shortVerdictParams(
  model: string,
  visibleTokens: number,
):
  | { max_tokens: number; temperature: number }
  | { max_tokens: number }
  | { max_completion_tokens: number; reasoning_effort: "minimal" } {
  if (isOpenAIReasoningFamily(model)) {
    return { max_completion_tokens: visibleTokens + 512, reasoning_effort: "minimal" };
  }
  if (isClaudeModel(model)) return { max_tokens: visibleTokens + 1024 };
  return { max_tokens: visibleTokens, temperature: 0 };
}
