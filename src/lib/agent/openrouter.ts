import { isOpenRouterBaseUrl, openaiBaseUrl, openaiFallbackModel } from "./models";

/**
 * OpenRouter request-body fields, added to EVERY chat-completions request when
 * OPENAI_BASE_URL's host is openrouter.ai (and never otherwise: another
 * OpenAI-compatible host would reject or ignore them).
 *
 *   models    Model fallback list, in priority order: the request's own model,
 *             then OPENAI_FALLBACK_MODEL when set. OpenRouter tries the next
 *             model when the first errors (rate limit, downtime, moderation),
 *             and prices the request at the model it actually used, returned
 *             in the response `model` field; cost.ts bills that reported model.
 *             https://openrouter.ai/docs/guides/routing/model-fallbacks
 *
 *   provider  Provider-routing policy:
 *             only               first-party hosts only (OPENROUTER_PROVIDERS,
 *                                comma list of provider slugs; default
 *                                "openai,anthropic")
 *             allow_fallbacks    false: never spill to a host outside `only`
 *             require_parameters true: only hosts that support every parameter
 *                                we send (tools, tool_choice, ...)
 *             data_collection    "deny": skip hosts that may store or train on
 *                                prompts
 *             https://openrouter.ai/docs/features/provider-routing
 *
 * `model` stays set to the primary too, so the request is still well formed if
 * the fallback list is ignored.
 *
 * Attribution headers (openRouterHeaders) are added on the same condition:
 * https://openrouter.ai/docs/app-attribution
 */

export const DEFAULT_OPENROUTER_PROVIDERS = ["openai", "anthropic"] as const;

export type OpenRouterProviderPolicy = {
  only: string[];
  allow_fallbacks: false;
  require_parameters: true;
  data_collection: "deny";
};

export type OpenRouterFields = {
  models: string[];
  provider: OpenRouterProviderPolicy;
};

/** Provider slugs allowed to serve requests (OPENROUTER_PROVIDERS, lowercase). */
export function openRouterProviders(): string[] {
  const raw = process.env.OPENROUTER_PROVIDERS?.trim();
  const list = raw
    ? raw
        .split(",")
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean)
    : [];
  return list.length ? [...new Set(list)] : [...DEFAULT_OPENROUTER_PROVIDERS];
}

/** The OpenRouter fields for a request on `model` sent to `baseUrl`, or null
 *  when that base URL is not OpenRouter. */
export function openRouterFields(model: string, baseUrl: string = openaiBaseUrl()): OpenRouterFields | null {
  if (!isOpenRouterBaseUrl(baseUrl)) return null;
  const fallback = openaiFallbackModel(baseUrl);
  const models = fallback && fallback !== model ? [model, fallback] : [model];
  return {
    models,
    provider: {
      only: openRouterProviders(),
      allow_fallbacks: false,
      require_parameters: true,
      data_collection: "deny",
    },
  };
}

/**
 * Build a chat-completions request body: the caller's body (which must carry
 * `model`) plus the OpenRouter fields when the base URL is OpenRouter. The one
 * place every call site (openai.ts, scope.ts, dailyAudit.ts) builds its body.
 */
export function buildChatRequestBody<T extends { model: string }>(
  body: T,
  baseUrl: string = openaiBaseUrl(),
): T & Partial<OpenRouterFields> {
  const extra = openRouterFields(body.model, baseUrl);
  return extra ? { ...body, ...extra } : body;
}

/** App attribution identity sent to OpenRouter. HTTP-Referer is the app's
 *  identifier in OpenRouter rankings and analytics; the title is its display name. */
export const OPENROUTER_APP_URL = "https://flows.fintechnorth.ca";
export const OPENROUTER_APP_TITLE = "Flow of Funds";

/**
 * Attribution headers for a request sent to `baseUrl`: {} unless that base URL
 * is OpenRouter (another OpenAI-compatible host would ignore or reject them).
 * `X-OpenRouter-Title` is the current header name; `X-Title` is its documented
 * backwards-compatible alias, sent too so either reader of the request sees it.
 * Spread into every OpenRouter fetch's headers (openai.ts, scope.ts, dailyAudit.ts).
 */
export function openRouterHeaders(baseUrl: string = openaiBaseUrl()): Record<string, string> {
  if (!isOpenRouterBaseUrl(baseUrl)) return {};
  return {
    "HTTP-Referer": OPENROUTER_APP_URL,
    "X-OpenRouter-Title": OPENROUTER_APP_TITLE,
    "X-Title": OPENROUTER_APP_TITLE,
  };
}
