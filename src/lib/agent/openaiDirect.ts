/**
 * The key that may be sent to OpenAI's OWN endpoints (api.openai.com), used only
 * by the optional moderation check (scope.ts moderateContent).
 *
 * OPENAI_API_KEY is the key for the configured OpenAI-COMPATIBLE provider, which
 * by default is OpenRouter. It is NOT an OpenAI key there, and sending it to
 * api.openai.com both fails and leaks another vendor's key to OpenAI.
 *
 * Moderation is EXPLICITLY OFF by default (owner decision: OpenRouter only, no
 * direct OpenAI calls). It runs only when BOTH are set:
 *   FOF_OPENAI_MODERATION=1         the opt-in switch
 *   OPENAI_MODERATION_API_KEY=...   a dedicated, real OpenAI key
 * A key alone does nothing. The scope classifier is the always-on guard.
 */
export function openaiModerationEnabled(): boolean {
  return process.env.FOF_OPENAI_MODERATION?.trim() === "1";
}

export function openaiDirectKey(): string {
  if (!openaiModerationEnabled()) return "";
  return process.env.OPENAI_MODERATION_API_KEY?.trim() ?? "";
}
