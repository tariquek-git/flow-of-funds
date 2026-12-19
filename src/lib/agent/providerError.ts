/**
 * Turn a THROWN provider/SDK error into calm, on-brand copy a non-technical
 * tester can act on. Raw provider JSON must NEVER reach the chat — e.g. the
 * Anthropic SDK throws an APIError whose `.message` is the literal
 *   `400 {"type":"error","error":{"type":"invalid_request_error",
 *        "message":"You have reached your specified API usage limits.
 *        You will regain access on 2026-07-01 at 00:00 UTC."}}`
 * which is technical and alarming when shown verbatim.
 *
 * Spend caps / quota exhaustion (org usage limit, low credit balance,
 * insufficient_quota) map to calm "paused" copy — the phrase
 * "generation is paused" is what the client's looksPaused() keys on, so the
 * client flips the paused banner + template nudge and does NOT retry. A busy /
 * overloaded provider is transient (the client may retry once). Everything else
 * gets a reassuring generic line that still points at a way forward.
 *
 * Only thrown exceptions reach this — the deterministic mid-stream `error`
 * events (dropped-op, schema-repair failure) are emitted directly with their own
 * honest copy and never pass through here.
 */
export type ProviderErrorKind = "paused" | "busy" | "other";

/** Classify a thrown provider error. OpenRouter wording (2026-09-26 final
 *  review): a key's own spend limit is "Key limit exceeded" (403), an empty
 *  balance is 402 "Insufficient credits", and its admission control answers
 *  429 "could not verify available credits for this request in time. Retry
 *  shortly." The first two mean live generation is unavailable; the last is a
 *  busy provider. */
export function providerErrorKind(error: unknown): ProviderErrorKind {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const m = raw.toLowerCase();
  // Spend cap / quota exhausted / billing → live generation is unavailable, not
  // a transient glitch. Covers Anthropic ("usage limits", "regain access",
  // "credit balance"), OpenAI-compatible ("insufficient_quota", "quota") and
  // OpenRouter ("key limit exceeded", "insufficient credits", 402).
  if (
    m.includes("usage limit") ||
    m.includes("regain access") ||
    m.includes("credit balance") ||
    m.includes("insufficient_quota") ||
    m.includes("exceeded your current quota") ||
    m.includes("quota") ||
    m.includes("billing") ||
    m.includes("key limit exceeded") ||
    m.includes("insufficient credits") ||
    m.includes("requires more credits") ||
    /\(402\)/.test(m)
  ) {
    return "paused";
  }
  // Provider busy / overloaded / upstream rate limit → transient. Any 429 that
  // is not a quota lands here, OpenRouter's "could not verify available
  // credits ... Retry shortly" included.
  if (
    m.includes("overloaded") ||
    m.includes("rate limit") ||
    m.includes("rate_limit") ||
    m.includes("rate-limited") ||
    m.includes("too many requests") ||
    m.includes("could not verify available credits") ||
    m.includes("admission_control") ||
    m.includes("retry shortly") ||
    /\(429\)|^429\b/.test(m)
  ) {
    return "busy";
  }
  return "other";
}

/** The provider-side paused copy (the AI provider refused on credits, quota or
 *  its key). It is the provider, not our daily budget: that one has its own
 *  "daily AI budget" copy in the agent route. The client's looksPaused() keys
 *  on "diagrams are paused". */
export const PAUSED_COPY =
  "Our AI provider is unavailable right now, so new diagrams are paused. Saved flows, editing and sharing still work. Try again later.";

export function friendlyProviderError(error: unknown, opts: { midDiagram?: boolean } = {}): string {
  const kind = providerErrorKind(error);
  // A failure after parts of the diagram were already drawn says so: the
  // client takes the unfinished drawing down rather than leaving it standing.
  const cut = opts.midDiagram;
  if (kind === "paused") {
    return cut
      ? "Our AI provider became unavailable partway through, so new diagrams are paused and this one stopped before it was finished. Saved flows, editing and sharing still work. Try again later."
      : PAUSED_COPY;
  }
  if (kind === "busy") {
    return cut
      ? "The AI service got busy partway through this diagram, so it stopped before it was finished and we took the unfinished drawing down. Give it a moment and try again."
      : "The studio is busy right now. Give it a moment and try again.";
  }
  // Anything else (timeout, 5xx, malformed upstream) — never the raw text.
  return cut
    ? "Something went wrong on our side partway through this diagram, so it stopped before it was finished. Try again in a moment."
    : "Something went wrong on our side while drawing that. Try again in a moment.";
}

/** A model round that hit a time limit (no first token in time, or the round
 *  or turn ran too long; see openai.ts). Same calm style as the busy copy:
 *  transient, so the client may retry. Mid-diagram, the client adds its own
 *  "We took the unfinished diagram down." (or, on an edit, puts the diagram
 *  back), so this copy does not repeat it. */
export function timeoutCopy(opts: { midDiagram?: boolean } = {}): string {
  return opts.midDiagram
    ? "The AI service took too long to answer partway through this diagram, so it stopped before it was finished. Give it a moment and try again."
    : "The AI service took too long to answer, so we stopped waiting. Give it a moment and try again.";
}
