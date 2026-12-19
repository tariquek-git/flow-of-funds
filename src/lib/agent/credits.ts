import { isOpenRouterBaseUrl, openaiBaseUrl } from "./models";
import { openRouterHeaders } from "./openrouter";

/**
 * OpenRouter credit runway (added after 2026-09-27, when the balance ran out
 * unnoticed and the site paused). Reads GET /credits on the configured
 * OpenRouter base URL with the existing server key (OPENAI_API_KEY) and reports
 * total_credits - total_usage. Server-side only: the key is sent to OpenRouter
 * and nowhere else, and only the dollar figure leaves this module.
 *
 * Cached per instance for ~10 minutes (both answers and failures), so /admin
 * reloads don't hammer the endpoint. Never throws: any error, a non-OpenRouter
 * base URL, a missing key or a malformed body reads as `null` ("unavailable").
 */

/** Below this many dollars of credit left, /admin warns and the daily cron alerts. */
export const LOW_CREDIT_USD = 5;

const CACHE_MS = 10 * 60 * 1000;

export type CreditBalance = { remainingUsd: number; low: boolean };

let cached: { at: number; value: CreditBalance | null } | null = null;

export async function getCreditBalance(deps: { fetch?: typeof fetch; now?: number } = {}): Promise<CreditBalance | null> {
  const now = deps.now ?? Date.now();
  if (cached && now - cached.at < CACHE_MS) return cached.value;
  const value = await fetchCreditBalance(deps.fetch ?? fetch);
  cached = { at: now, value };
  return value;
}

async function fetchCreditBalance(doFetch: typeof fetch): Promise<CreditBalance | null> {
  const key = process.env.OPENAI_API_KEY?.trim() ?? "";
  const base = openaiBaseUrl();
  if (!key || !isOpenRouterBaseUrl(base)) return null;
  try {
    const res = await doFetch(`${base}/credits`, {
      headers: { Authorization: `Bearer ${key}`, ...openRouterHeaders(base) },
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { total_credits?: unknown; total_usage?: unknown } };
    const total = json.data?.total_credits;
    const used = json.data?.total_usage;
    if (typeof total !== "number" || typeof used !== "number" || !Number.isFinite(total) || !Number.isFinite(used)) {
      return null;
    }
    const remainingUsd = Math.round((total - used) * 100) / 100;
    return { remainingUsd, low: remainingUsd < LOW_CREDIT_USD };
  } catch {
    return null;
  }
}

/** Test hook. */
export function resetCreditCache(): void {
  cached = null;
}
