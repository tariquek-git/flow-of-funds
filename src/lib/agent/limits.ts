/**
 * Per-capability spend limits (security review H3, M4). Pure and dependency-
 * light so the route can price a run BEFORE spending and tests can pin the
 * numbers without a network.
 */
import { estimateUsd } from "./cost";
import { needsReasoningBudget, openaiHeavyModel, openaiLightModel } from "./models";

export type Capability = "generate" | "edit" | "explain" | "critique";

/** Whole-flow JSON ceiling for any request. Largest curated seed is ~20 KB. */
export const REQUEST_FLOW_MAX_BYTES = 60_000;
/** Tighter ceiling for critique (whole flow + review in one prose call). */
export const CRITIQUE_FLOW_MAX_BYTES = 40_000;
/** Longest prompt the agent route accepts (413 above it, before any model call). */
export const PROMPT_MAX_CHARS = 4_000;
export const PROMPT_TOO_LONG_MESSAGE = "That message is too long. Keep it under 4,000 characters.";
/** Explain forwards chat history to the model; cap each turn (M4). */
export const EXPLAIN_HISTORY_TURN_CHARS = 2_000;

/**
 * Output-token cap for the PROSE paths on the OpenAI-compatible provider.
 * Critique on a reasoning model used to get 32k (~$0.32 of gpt-5 output per
 * call); 12k still covers hidden reasoning plus a full review. Explain is a
 * short answer about a flow already on screen: 2k on a non-reasoning model,
 * 8k when a reasoning model has to think first.
 */
export function proseMaxCompletionTokens(capability: Capability, isReasoningModel: boolean): number {
  if (capability === "critique") return isReasoningModel ? 12_000 : 4_000;
  if (capability === "explain") return isReasoningModel ? 8_000 : 2_000;
  return 20_000;
}

/** Nominal total output budget for a tool-loop (generate/edit) run, used only
 *  for the pre-run estimate; real runs are priced from actual usage. */
const TOOL_RUN_OUTPUT_TOKENS = 24_000;
/** System prompt + KB overhead per model call, in tokens (rough, conservative). */
const SYSTEM_OVERHEAD_TOKENS = 12_000;
/** Typical agentic rounds re-sending the context on generate/edit. */
const TOOL_RUN_ROUNDS = 3;

/** The model a capability will run on for the active provider. Generate/edit
 *  run on the HEAVY model; explain/critique on the LIGHT one (models.ts). */
export function modelForCapability(provider: string, capability: Capability): string | null {
  if (provider !== "openai") return null; // fixture: no spend
  return capability === "generate" || capability === "edit" ? openaiHeavyModel() : openaiLightModel();
}

/**
 * Conservative worst-case USD for one run, priced before it starts. Input is
 * estimated from request size (~4 chars per token, uncached) plus a fixed
 * system-prompt overhead; output is the capability's cap. The route refuses a
 * run whose estimate exceeds today's remaining headroom, so one expensive run
 * can't blow through the cap on its own.
 */
export function estimateRunCeilingUsd(input: {
  provider: string;
  capability: Capability;
  requestChars: number;
}): number {
  const model = modelForCapability(input.provider, input.capability);
  if (!model) return 0;
  const isReasoning = needsReasoningBudget(model);
  const tool = input.capability === "generate" || input.capability === "edit";
  const perCallInput = Math.ceil(input.requestChars / 4) + SYSTEM_OVERHEAD_TOKENS;
  const inputTokens = tool ? perCallInput * TOOL_RUN_ROUNDS : perCallInput;
  const outputTokens = tool ? TOOL_RUN_OUTPUT_TOKENS : proseMaxCompletionTokens(input.capability, isReasoning);
  return estimateUsd(model, { input: inputTokens, output: outputTokens, cacheRead: 0, cacheWrite: 0 });
}

/**
 * Cached input's weight in the per-request token ceiling (openai.ts). A cached
 * prompt token is re-read every round at ~10% of the input price, so counting
 * it at full weight made the 150k ceiling a round counter on large-KB prompts:
 * ~31k tokens a round, ~85% cached, stopped after round 5, before the closing
 * turn that carries the prose and follow-ups (2026-10-02: "etranser to
 * bangaldesh" had no prose; "Zelle to Mexico" errored with 0 nodes).
 */
export const CACHED_INPUT_CEILING_WEIGHT = 0.1;

/**
 * Tokens a run has spent, as the per-request ceiling counts them. Uncached
 * input, output and cache writes count in full, so an uncached runaway stops
 * exactly where it always did; cached input counts at
 * CACHED_INPUT_CEILING_WEIGHT. OpenAI-shaped usage: `input` (prompt_tokens)
 * already includes the cached portion (`cacheRead` is a subset), so it is
 * clamped to `input` and never added twice. The daily USD cap and the round /
 * turn time limits stay the real backstops.
 */
export function ceilingTokens(u: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
  const cached = Math.min(Math.max(0, u.cacheRead), u.input);
  return u.input - cached + cached * CACHED_INPUT_CEILING_WEIGHT + u.output + u.cacheWrite;
}
