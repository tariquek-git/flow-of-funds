import { ceilingTokens, proseMaxCompletionTokens } from "./limits";
import { validateFlow } from "@/lib/schema/validate";
import { normalizeFlowStructure } from "@/lib/schema/normalize";
import { normalizeFlowRails } from "./rails";
import { buildViewEvent } from "./view";
import { truncationCaveat } from "./caveat";
import { isReasoningModelId, needsReasoningBudget, rejectsForcedToolChoice, openaiBaseUrl, openaiFallbackModel, openaiHeavyModel, openaiLightModel } from "./models";
import { applyOp, assessToolCall, emptyFlow, formatToolOutcome, opFailureReasons, type FlowOp } from "@/lib/schema/ops";
import type { FlowOfFunds } from "@/lib/schema/flow";
import { FLOW_TOOLS } from "./tools";
import { buildRepairTurn, buildUserTurn } from "./prompt";
import { composeSystemPromptTimed, kbStreamEvent } from "./kbScope";
import { declineDirective, declineSignal, evasionSignal } from "./declineGate";
import type { AgentRequest, Capability, Emit, RunAccounting } from "./types";
import { createToolMarkupFilter, type ToolMarkupKind } from "./toolMarkup";
import { buildChatRequestBody, openRouterFields, openRouterHeaders } from "./openrouter";
import { billedModel, noteRealCost, pricierModel } from "./cost";
import { detectPromptLanguage, ENGLISH_ONLY_NOTE, languageDirective, languageDrift } from "./language";
import { cleanProse, createProseFilter, dedupeParagraphs, fallbackQuestion, silentDiagramNote, walkthroughFromFlow, withoutRepeats, type ProseOptions } from "./reply";
import { finalFollowups, premiseNote, viewerMentionGuard } from "./premise";
import { withoutChosen } from "@/lib/flows/chipText";
import { fixEditedFlow, fixGeneratedFlow, lintGeneratedFlow, LANGUAGE_DRIFT_NOTE, repairableTraps, trapFlagNote } from "./flowFixes";
import { claimsDiagramChange, NO_CHANGE_NOTE } from "@/lib/flows/coherence";
import { operatorCorrections } from "@/lib/flows/traps";
import { mentionsPayments } from "./signals";
import { timeoutCopy } from "./providerError";
import {
  checkingStatus,
  formatSearchToolResult,
  MAX_SEARCHES_PER_RUN,
  sanitizeQuery,
  providerFromEnv,
  SEARCH_TOOL_NAME,
  searchDirective,
  searchGate,
  webSearchEnabled,
  UNCONFIRMED_IS_A_GUESS,
  dropUnbackedCitation,
  SearchSession,
  sourcesCheckedAnnotation,
  type WebSearchDiagnostics,
} from "./webSearch";

/**
 * The single live AI adapter: OpenAI-compatible /chat/completions with function
 * calling, at OPENAI_BASE_URL (default OpenRouter, see models.ts). On OpenRouter
 * every request also carries the model-fallback list and the provider-routing
 * policy (openrouter.ts). Every model is env-configured (see models.ts).
 *
 * Model tiering:
 *   - HEAVY (OPENAI_MODEL) builds/edits: the agentic op loop below.
 *   - LIGHT (OPENAI_MODEL_LIGHT, default = HEAVY) answers explain and critique
 *     (prose over context already in hand) and runs the scope classifier.
 *
 * The reasoning-model branches below key on the MODEL for THIS call (gpt-5 /
 * o-series ids), never on the capability, so pointing either tier at a
 * reasoning model keeps working.
 *
 * Assembly: an agentic loop. The model emits a batch of tool calls (function
 * calls), we apply them to the canvas as they finalize, ack them as tool
 * results, and let it continue until the flow is complete (or MAX_ROUNDS). The
 * system/KB prefix is sent FIRST and kept byte stable across rounds so automatic
 * prompt caching serves it at the discounted cached-input rate on every round
 * after the first. Intro prose streams live; ops flush as each tool call's
 * arguments finish decoding.
 */

export type OpenAICompatConfig = {
  baseUrl: string;
  apiKey: string;
  heavyModel: string;
  lightModel: string;
  reasoningEffort: string;
  /** Model a stalled or runaway tool round is retried on (openaiFallbackModel,
   *  the same model OpenRouter falls back to on errors). Omitted: resolved
   *  from env for this base URL. null: no retry. */
  fallbackModel?: string | null;
};

export function openAIConfig(): OpenAICompatConfig {
  const baseUrl = openaiBaseUrl();
  return {
    baseUrl,
    apiKey: process.env.OPENAI_API_KEY ?? "",
    heavyModel: openaiHeavyModel(),
    lightModel: openaiLightModel(),
    reasoningEffort: process.env.OPENAI_REASONING_EFFORT ?? "low",
    fallbackModel: openaiFallbackModel(baseUrl),
  };
}
const MAX_HISTORY_TURNS = 8;
// Agentic build budget: the model emits a batch of ops, we ack, it continues.
// The prompt drives the build into a fixed ~3-turn shape (parties → edges →
// suggest_followups + set_view, then stop), and the loop reinforces it: each ack
// reports progress, the penultimate round injects a "finish now" nudge, and a
// no-progress round breaks early. A full flow lands in ~3 rounds.
//
// Why 14 for the LIVE/default model (gpt-4.1-mini, NON-reasoning): it emits ops
// with no hidden reasoning and
// usually converge well under the cap, exiting early via the no-progress break.
// But the OpenAI stream only finalizes a round's tool calls at message end, so a
// genuinely big flow (Canada EFT/ACSS, mortgage PAD, cross-border card) can still
// spread its ops across many rounds; 14 is comfortable headroom so a large flow
// reaches a clean stop instead of being guillotined mid-build and falsely flagged
// "incomplete" (it was 9, which clipped a normal Canadian PAD/mortgage flow).
//
// Secondary — if OPENAI_MODEL is a REASONING model (gpt-5 full / o-series):
// those deliberate per round and emit even fewer ops/round (~3), so they need
// the MOST rounds. The two caps below are model-aware for exactly this reason:
// the tuned NON-reasoning default (gpt-4.1-mini) emits fat batches and converges
// in ~3 rounds, so an 8-round cap with an EARLY finish deadline forces it to
// batch instead of dribbling (production data showed real generations spending
// far more rounds than needed); a reasoning model keeps the old 14-round
// headroom so a complex flow still completes on it. The daily spend cap +
// per-IP rate limits stay the real backstop against a runaway.
const MAX_ROUNDS_TUNED = 8; // gpt-4.1-mini and other non-reasoning models
const MAX_ROUNDS_REASONING = 14; // gpt-5 / o-series
// Per-REQUEST budgets. The round caps above bound how many times the loop may
// turn, but not what one turn costs: the 2026-07-03 production incident spent
// ~238k input tokens over 14 rounds in 97s and still returned a fee-only draft,
// because every individual round looked legal. These two ceilings bound the run
// itself, in the two units a runaway actually burns. They are a backstop, not a
// scheduler: a legitimate flow converges in ~3 rounds well inside both.
//
// Crossing either is a graceful STOP, not an error — the loop breaks with
// `exhausted`, so whatever was built is validated and returned with the normal
// truncation caveat, exactly like hitting the round cap. The daily USD cap and
// per-IP limits remain the outer backstop.
const DEFAULT_MAX_REQUEST_TOKENS = 150_000; // cumulative across all rounds, cached input at 10% (ceilingTokens)
const DEFAULT_MAX_REQUEST_MS = 90_000; // wall clock across all rounds
// Hard ceiling for the one grace round a legless build may take at the budget
// (see the budget gate): 1.6 x 90s = 144s, well inside the route's 300s
// maxDuration. The client watchdog only fires on silence, and heartbeats run.
const GRACE_FACTOR = 1.6;
const GRACE_TURN =
  "Time is nearly up and the flow has parties but no legs. In THIS turn call add_edge for every leg (the money legs, the messages and the settlement leg), then suggest_followups and set_view. Do not add or change nodes, and write no prose.";
function envCeiling(key: string, fallback: number): number {
  const v = Number(process.env[key]);
  // 0 or negative would silently disable the ceiling; only a positive finite
  // override is honoured, so a typo fails safe to the default.
  if (!Number.isFinite(v) || v <= 0) return fallback;
  return Math.floor(v);
}

// Time limits on the provider itself (2026-10-01 hang fix). The budget gate
// above runs only BETWEEN rounds, so a round whose stream never produced a
// token (or stalled mid-stream while OpenRouter kept the socket open with
// ": OPENROUTER PROCESSING" comments) waited until the far end hung up: one
// bench run sat 920s in round 1. Each round's request is now aborted after
// FIRST_TOKEN ms with no token, or ROUND ms in total, and the whole turn
// (measured from route entry, see RunTimer) stops at TURN_DEADLINE ms, under
// the route's 300s maxDuration so the stream always ends on our terms.
const DEFAULT_FIRST_TOKEN_MS = 60_000;
const DEFAULT_ROUND_MS = 120_000;
const DEFAULT_TURN_DEADLINE_MS = 240_000;
// Hard cap for the env override: always inside the 300s function limit.
const MAX_TURN_DEADLINE_MS = 280_000;

// Stall and runaway recovery (2026-10-07). Two production failures burned a
// whole turn on one bad round: an edit's round 1 sent no visible token for
// 120s (a reasoning delta at 4.8s, then nothing; an identical retry finished
// in ~30s), and a generate streamed ~20k tokens of broken tool-call JSON. On a
// tool run with a fallback model configured, a round that shows nothing
// within STALL_FIRST_TOKEN_MS, or streams past ROUND_OUTPUT_TOKEN_CAP, is
// aborted and retried ONCE on the fallback, which then answers the rest of the
// turn. The conversation and the ops already applied are kept. A stall or
// runaway on the fallback ends the round like any other time limit.
/** No visible token (prose or a tool call) by then: the round is stalled.
 *  Streamed reasoning does not count, since that is exactly what the
 *  2026-10-07 stall sent before going silent. */
export const STALL_FIRST_TOKEN_MS = 25_000;
/** Streamed output per round, estimated at ~4 chars a token. Normal rounds are
 *  150-1,600 tokens; this is a few times the largest. The provider-side
 *  max_completion_tokens (MAX_COMPLETION_TOKENS) stays the hard cap behind it. */
export const ROUND_OUTPUT_TOKEN_CAP = 6_000;
const CHARS_PER_TOKEN_ESTIMATE = 4;

export type FallbackReason = "stall" | "runaway";
export type AgentTimeoutPhase = "first_token" | "round" | "turn" | "runaway" | "dropped";
/** A model round hit one of the time limits above (or, for "runaway", the
 *  per-round output cap; for "dropped", the connection closed mid-stream).
 *  Carries timings only. */
export class AgentTimeoutError extends Error {
  constructor(
    readonly phase: AgentTimeoutPhase,
    readonly limitMs: number,
    readonly roundMs: number,
    readonly firstTokenMs: number | null,
  ) {
    super(
      phase === "runaway"
        ? `agent round output cap hit after ${roundMs}ms`
        : phase === "dropped"
          ? `agent stream dropped after ${roundMs}ms`
          : `agent ${phase} timeout after ${limitMs}ms`,
    );
    this.name = "AgentTimeoutError";
  }
}

/** The provider connection closed mid-response (undici throws TypeError
 *  "terminated", caused by a socket error such as "other side closed"). */
function isStreamDrop(error: unknown): boolean {
  const e = error as { message?: unknown; code?: unknown; cause?: { message?: unknown; code?: unknown } } | null;
  const text = [e?.message, e?.code, e?.cause?.message, e?.cause?.code].map((v) => String(v ?? "")).join(" ");
  return /\bterminated\b|ECONNRESET|other side closed|UND_ERR_SOCKET/i.test(text);
}

/** What an aborted round had already done, so a retry can carry on from it. */
type RoundPartial = {
  ops: FlowOp[];
  /** Calls that were fully applied, rejected or no-op'd before the abort. */
  calls: ToolCall[];
  results: Map<string, string>;
  assistantText: string;
  reset: boolean;
};
/** The primary model stalled or ran away in a round: aborted for a retry on
 *  the fallback model. Internal to runOpenAI. */
class RoundRecoveryError extends Error {
  constructor(
    readonly reason: FallbackReason,
    readonly roundMs: number,
    readonly firstTokenMs: number | null,
    readonly partial: RoundPartial,
  ) {
    super(`agent round ${reason} after ${roundMs}ms`);
    this.name = "RoundRecoveryError";
  }
}
/** Runtime-only note for the fallback retry of a round that had already
 *  applied calls or said something. Never part of the cached system prefix. */
const ROUND_RETRY_TURN =
  "Your last reply was cut off. The tool calls above were handled as their results say, and they stay on the canvas. Carry on from there: emit only what is still missing, and do not repeat a call that was applied.";
// Per-round output cap. For the live/default NON-reasoning models (gpt-4.1-mini,
// gpt-4o) it only needs to be big enough that a fat node/edge batch is never
// truncated to finish_reason "length" (which CUT_SHORT_STOPS would then veto);
// 20k is ample for a round of tool-call JSON. It uses the `max_completion_tokens`
// field (NOT `max_tokens`) because the gpt-5 / o-series family rejects max_tokens
// with a 400; gpt-4o / gpt-4.1 accept max_completion_tokens too, so it's set
// unconditionally.
// Secondary — on a gpt-5 / o-series reasoning model this same cap ALSO bounds the
// hidden reasoning tokens per round; 20k leaves headroom for reasoning + the
// batch. The high cap is free on non-reasoning models (you only pay for tokens
// actually used).
const MAX_COMPLETION_TOKENS = 20000;
// Same cap for the PROSE paths (explain / critique) when they run on a REASONING
// model (only if OPENAI_MODEL_LIGHT is pointed at one).
// Why prose needs MORE headroom than a build round, not less: an explain or a
// critique is a few hundred visible tokens, so 20k is luxurious on a
// non-reasoning model. On gpt-5 that same budget must ALSO cover hidden reasoning tokens,
// which are billed as output and spent FIRST — a deep review of a dense flow can
// burn the cap while thinking and come back finish_reason "length" having emitted
// no visible answer at all. Give it room for reasoning AND the answer.
// Worst case here is ~$0.32 of gpt-5 output for one critique the user explicitly
// asked for, and the daily spend cap remains the real backstop; a blank panel
// under a spinner is the more expensive outcome.
const MAX_COMPLETION_TOKENS_PROSE_REASONING = 32000;
// Reasoning depth for providers/models that accept reasoning_effort. "low" is
// the tuned default (fast, and accurate enough for this heavily-structured task).
// Dialable per provider via env, no deploy. Ignored by models that reject
// reasoning_effort (gated on the MODEL FAMILY at the call site, never on the
// capability — see the reasoning_effort spread in runStream).

// Protocol repair. Some OpenAI-compatible models (seen live: DeepSeek V4 Flash via
// OpenRouter) sometimes write their NATIVE tool-call syntax into the message
// text instead of returning structured tool_calls. That text is suppressed from
// the chat (toolMarkup.ts) and the turn is a protocol failure: the ops it
// described never reached the canvas. Ask the model, once or twice per run, to
// resend through the tools API. Runtime-only message: never part of the cached
// system prefix, so the prompt GOLDEN hashes are unaffected.
const MAX_PROTOCOL_RETRIES = 2;
const PROTOCOL_REPAIR_TURN =
  "Your last reply wrote tool calls as text markup, so nothing was drawn. Do not write tool-call syntax in your message. Call the tools through the function-calling API instead: resend every op from that reply as real tool calls now.";

/** The edit-turn tool that turns the run into a fresh generate (QA round 3). */
const START_NEW_DIAGRAM = "start_new_diagram";
const NEW_DIAGRAM_TURN =
  "The canvas is now empty. TASK is now generate: build the new flow from scratch for the user's request, in the usual generate turns (set_metadata and every party, then every leg, then suggest_followups and set_view). Do not reference the old diagram.";

/**
 * Draw on an empty canvas (2026-09-26). A generate on an empty canvas whose
 * first turn is prose only (a question back, a definition, "What payment
 * would you like to map?") used to end the run there: nothing drawn, outcome
 * success. The rule: an in-scope generate on an empty canvas draws. Such a
 * turn gets ONE forced draw round (runtime user message, tools required when
 * the prompt carries payments vocabulary). A question it asked is held so the
 * user never sees what the drawing replaced; an answer (a definition) is kept
 * above the drawing. Three prose-only replies
 * stand: a decline (we don't map it), a greeting or test poke, and a genuine
 * fork, a question that comes with at least two one-tap options
 * (suggest_followups), shown as chips. Runtime-only messages: the cached
 * system prefix is unaffected.
 */
const FORCE_DRAW_TURN =
  "Nothing has been drawn yet. TASK is generate: draw the flow now instead of asking. Pick the most likely, most typical version of what the user asked for (use the VIEWER REGION when one is given), and open with ONE short line that names the version you drew as the assumption (for example: \"We drew the Canadian Interac e-Transfer version; ask for another any time.\"). In THIS turn call set_metadata, add_swimlane and add_node for every party, then in the next turn every leg, then suggest_followups with the other likely versions and set_view, as usual. Do not ask instead of drawing and do not repeat your last reply; the reply still ends, as usual, with the walkthrough and the one closing question.";
const FORCE_DRAW_ESCAPE =
  " If the message is not about moving money at all, instead reply with one plain sentence saying what we do, and call no tools.";
/** Prose that says a diagram exists ("We drew ...", "Here's the ..."). */
const CLAIMS_A_DRAWING = /^\s*(?:we(?:['’]ve| have)?\s+(?:drew|drawn|mapped)|here(?:['’]s| is)\s+the)\b/i;
// Calls that do not draw anything on the canvas.
const NON_BUILDING_CALLS = new Set(["suggest_followups", "set_view", START_NEW_DIAGRAM, SEARCH_TOOL_NAME]);
/** A prose-only reply that turns the request down (we don't map it, not a
 *  real rail, not something we help with). Exported for tests. */
export const DECLINE_REPLY =
  /\b(?:we|i)\s+(?:don['’]t|do not|can['’]t|cannot|won['’]t|only)\s+(?:map|draw|diagram|cover|help|support)\b|\b(?:not|isn['’]t|is not)\s+something\s+we\b|\b(?:isn['’]t|is not|not)\s+a\s+real\b|\bno\s+(?:such|real)\s+(?:rail|payment|scheme|system)\b|\b(?:fictional|made[- ]up|does(?:n['’]t| not)\s+exist)\b|\boutside\s+(?:what\s+we|our)\b|\b(?:we|i)\s+(?:only\s+)?map\s[^.?!]{0,60}\bnot\b/i;
/**
 * A decline over coverage ("We can't reliably map QRIS from the official
 * material returned, so we haven't drawn it") on a run that was offered the
 * search tool (2026-10-02 live: 1 of 2 Jakarta QRIS runs). The search exists
 * to lift that decline (PRODUCT.md "Where answers come from": official
 * sources, else a labelled best guess), so such a reply does not stand: the
 * forced draw round draws the typical structure with the unconfirmed detail
 * as an assumption. Genuine declines stand: a request that is not about
 * payments, evasion, a fictional rail (those never reach a search run) and
 * "not something we help with". Exported for tests.
 */
export function coverageDeclineToLift(prompt: string, reply: string): boolean {
  if (!mentionsPayments(prompt) || evasionSignal(prompt) || declineSignal(prompt)?.kind === "fictional") return false;
  if (OFF_TOPIC_DECLINE.test(reply)) return false;
  return COVERAGE_DECLINE.test(reply);
}
const OFF_TOPIC_DECLINE = /\bnot\s+something\s+we\b|\b(?:fictional|made[- ]up|does(?:n['’]t| not)\s+exist|(?:isn['’]t|is not|not)\s+a\s+real)\b|\b(?:launder|evad|avoid (?:detection|reporting))/i;
const COVERAGE_DECLINE =
  /\b(?:we|i)\s+(?:don['’]t|do not|can['’]t|cannot|won['’]t|couldn['’]t|could not)\s+(?:yet\s+|reliably\s+|confidently\s+|accurately\s+)?(?:map|draw|diagram|cover|support|confirm)\b|\bhaven['’]t\s+drawn\b|\bhave not drawn\b|\boutside\s+(?:what\s+we|our)\b|\b(?:we|i)\s+(?:only\s+)?map\s[^.?!]{0,60}\bnot\b/i;
// A whole message that is only a greeting or a test poke.
const GREETING_ONLY = /^\s*(?:hi|hey+|hello|yo|sup|test(?:ing)?|ping|asdf|hola)\b[\s\w,.!?']{0,20}$/i;

/** Why a prose-only first turn on an empty-canvas generate may stand, or
 *  null when a forced draw round must follow. Exported for tests.
 *  A clarifying question stands once per conversation (2026-10-02 guided
 *  reply, "Ask first, rarely" in prompt.ts): only on the opening payment
 *  request. Once an earlier user turn has named a payment (the request we
 *  asked about, or an earlier diagram's), we draw, so the answer to our
 *  question is never met with a second one. */
export function proseOnlyReplyStands(
  prompt: string,
  reply: string,
  followups: number,
  history: ReadonlyArray<{ role: string; text: string }> = [],
  opts: { searched?: boolean } = {},
): "decline" | "greeting" | "clarify" | null {
  if (DECLINE_REPLY.test(reply) && !(opts.searched && coverageDeclineToLift(prompt, reply))) return "decline";
  if (GREETING_ONLY.test(prompt) && !mentionsPayments(prompt)) return "greeting";
  const askedBefore = history.some((t) => t.role === "user" && mentionsPayments(t.text));
  if (followups >= 2 && /\?/.test(reply) && !askedBefore) return "clarify";
  return null;
}

// A chip's destination: "... to India", "... to the Philippines".
const CHIP_DESTINATION = /\bto\s+(?:the\s+)?([A-Z][\w.'-]*(?:\s+[A-Z][\w.'-]*)*)/;

/** The question for a clarifying reply the model gave as chips only (an
 *  ask-first turn with suggest_followups and no prose, about 1 in 4 runs of
 *  "send money abroad"), or null when that turn is not one. It stands only
 *  where a written clarify would: an opening payment request, no earlier one
 *  in the conversation, and at least two chips that are each a complete
 *  request on their own. The question is deterministic: the destination when
 *  every chip names a different one, else a plain "which one".
 *  Exported for tests. */
export function silentClarifyQuestion(
  prompt: string,
  reply: string,
  followups: ReadonlyArray<{ prompt: string }>,
  history: ReadonlyArray<{ role: string; text: string }> = [],
): string | null {
  if (reply.trim() || followups.length < 2 || !mentionsPayments(prompt)) return null;
  if (history.some((t) => t.role === "user" && mentionsPayments(t.text))) return null;
  if (!followups.every((f) => f.prompt.trim().split(/\s+/).length >= 3 && mentionsPayments(f.prompt))) return null;
  const places = followups.map((f) => CHIP_DESTINATION.exec(f.prompt)?.[1]?.toLowerCase() ?? "");
  if (places.every(Boolean) && new Set(places).size === places.length) {
    return "The destination decides how the money pays out, so we need it first. Where are you sending it?";
  }
  return "Which of these is closest to what you mean?";
}

/** Stop reasons that mean the output was cut off, not finished. */
const CUT_SHORT_STOPS = new Set(["length", "content_filter"]);

type ToolDef = { name: string; description?: string; input_schema: unknown };
// Translate our Anthropic-format tool defs to OpenAI function-calling shape
// once. We deliberately omit `strict` — our schemas mark some fields optional,
// which OpenAI strict mode forbids; parseOp (Zod) is the validation backstop.
const toOpenAITool = (t: ToolDef) => ({
  type: "function" as const,
  function: { name: t.name, description: t.description, parameters: t.input_schema },
});
const OPENAI_TOOLS = (FLOW_TOOLS as unknown as ToolDef[]).map(toOpenAITool);
// search_sources is on FLOW_TOOLS. The kill switch still takes it off the wire
// request. The search gate decides whether a call is run, not whether the name
// is visible.
function toolsForRequest() {
  return webSearchEnabled() ? OPENAI_TOOLS : OPENAI_TOOLS.filter((t) => t.function.name !== SEARCH_TOOL_NAME);
}

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };

// OpenAI chat message shapes we build across the agentic loop. Loosely typed —
// the wire accepts these and our request body is JSON.stringified.
type TextBlock = { type: "text"; text: string; cache_control?: { type: "ephemeral" } };
type ChatMsg =
  | { role: "system"; content: string | TextBlock[] }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

/**
 * The system message. When the request can land on an Anthropic model (the
 * OpenRouter fallback, or an Anthropic primary), the static base and the KB
 * tail each carry an Anthropic `cache_control` breakpoint: Anthropic caches
 * only at explicit breakpoints, so without them every fallback round re-bought
 * the whole ~84k-char prompt (2026-09-25 gate: cacheRead 0 on every Haiku
 * row). OpenAI models cache automatically and read the same text blocks.
 * Otherwise the plain string, byte-identical to before.
 */
export function systemContent(
  system: { base: string; kb: string; text: string },
  model: string,
  baseUrl: string,
): string | TextBlock[] {
  const models = openRouterFields(model, baseUrl)?.models ?? [model];
  if (!models.some((m) => /^anthropic\//i.test(m)) || !system.text.startsWith(system.base)) return system.text;
  const blocks: TextBlock[] = [{ type: "text", text: system.base, cache_control: { type: "ephemeral" } }];
  if (system.kb) blocks.push({ type: "text", text: system.kb, cache_control: { type: "ephemeral" } });
  return blocks;
}

/** Tool-call arguments safe to echo back: a JSON object string, else "{}". */
export function echoableArgs(args: string): string {
  try {
    const v: unknown = JSON.parse(args);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? args : "{}";
  } catch {
    return "{}";
  }
}

// Internal context the reply must never talk about (QA round 3: "...despite
// the Canadian viewer region").
const INTERNAL_MENTION = /\bviewer(?:'s)? region\b|\binferred from (?:your|their) connection\b|\bVIEWER REGION\b/i;

/**
 * The part of a held closing line worth showing, given what the reply already
 * said this turn. Sentences that mention internal context come off, and a
 * closing line that mostly repeats the reply (half or more of its content
 * words already said) is dropped whole: a turn says its piece once.
 */
export function heldProseToShow(held: string, shown: string): string {
  // Line by line, so a numbered walkthrough keeps its line breaks.
  const text = held
    .trim()
    .split("\n")
    .map((line) =>
      line
        .split(/(?<=[.!?])(?<!^\s*\d{1,2}\.)\s+/)
        .filter((sentence) => !INTERNAL_MENTION.test(sentence))
        .join(" ")
        .trimEnd(),
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) return "";
  const words = (t: string) =>
    new Set((t.toLowerCase().replace(/[\u2018\u2019]/g, "'").match(/[a-z][a-z'-]{3,}/g) ?? []).filter((w) => !PROSE_STOPWORDS.has(w)));
  const said = words(shown);
  const mine = [...words(text)];
  if (said.size && mine.length && mine.filter((w) => said.has(w)).length / mine.length >= 0.5) return "";
  return text;
}
const PROSE_STOPWORDS = new Set(["that", "this", "with", "from", "they", "their", "then", "than", "have", "will", "into", "your", "what", "when", "where", "which", "there", "these", "those", "also", "only", "just", "more", "each", "some", "such", "were", "been", "does", "about", "over", "after", "before", "we'll", "we've", "it's"]);

export function fallbackTitleFromPrompt(prompt: string): string {
  const cleaned = prompt
    .replace(/\s+/g, " ")
    .replace(/^[\s"'`]+|[\s"'`.?!]+$/g, "")
    .trim();
  if (!cleaned) return "Flow of funds";
  const capped = cleaned.length > 80 ? `${cleaned.slice(0, 77).trim()}…` : cleaned;
  return capped
    .split(" ")
    .map((word) => {
      if (/^(ach|rtp|eft|sepa|upi|pix|swift|fx|fbo|usdc|cad|usd|eur|gbp|inr|brl)$/i.test(word)) {
        return word.toUpperCase();
      }
      if (/^(to|with|via|and|or|for|from|of|the|a|an)$/i.test(word)) return word.toLowerCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

export function fillFallbackMetadata(flow: FlowOfFunds, req: AgentRequest): FlowOfFunds {
  const title = flow.metadata.title?.trim();
  if (title && !/^untitled flow$/i.test(title)) return flow;
  return {
    ...flow,
    metadata: {
      ...flow.metadata,
      title: fallbackTitleFromPrompt(req.prompt),
    },
  };
}

export async function runOpenAI(
  req: AgentRequest,
  emit: Emit,
  signal: AbortSignal | undefined,
  // Run accounting shared with the route so spend + the conversation log capture
  // whatever was consumed even if this throws or is aborted mid-stream (RED-1).
  // REQUIRED so the type system forces every caller to pass it (sec-1/cost-1).
  acct: RunAccounting,
  config: OpenAICompatConfig = openAIConfig(),
): Promise<void> {
  // Pre-flight decline (declineGate.ts): a fresh generate that names an
  // uncovered local scheme or a fictional rail runs ONE prose-only round with
  // no tools, so the decline is structural instead of left to prompt obedience.
  let decline = req.capability === "generate" ? declineSignal(req.prompt) : null;
  // Gated web search (webSearch.ts, FOF_WEB_SEARCH=1): when the request names
  // a rail or country outside the knowledge base, the model gets ONE extra
  // tool, search_sources, limited to official domains. On such a run the
  // unsupported-rail decline is lifted (a fictional rail is still declined):
  // the model may now draw it, with the sources it checked on the canvas and
  // the usual ai-inferred caveat.
  // FOF_AGENTIC_SEARCH (experiment): the gate is "agentic" on every build and
  // the model decides; the decline lift stays tied to the regex signal.
  const gate = searchGate(req);
  const agentic = gate.reason === "agentic";
  if ((agentic ? gate.regexAllowed : gate.allowed) && decline?.kind === "unsupported-rail") decline = null;
  const usesTools = (req.capability === "generate" || req.capability === "edit") && !decline;
  const search: SearchSession | null =
    gate.allowed && usesTools
      ? new SearchSession({
          ...providerFromEnv({
            baseUrl: config.baseUrl,
            apiKey: config.apiKey,
            model: config.heavyModel,
            models: openRouterFields(config.heavyModel, config.baseUrl)?.models ?? [config.heavyModel],
            provider: openRouterFields(config.heavyModel, config.baseUrl)?.provider ?? null,
          }),
          elapsedMs: () => acct.timing.elapsed(),
          onFinding: (f) => void acct.searchFindings.push(f),
          gate: gate.reason,
        })
      : null;
  let drawAnywaySent = false;
  const toolList = toolsForRequest();
  // Model routing: generate/edit -> HEAVY (the op loop); explain and critique ->
  // LIGHT (prose only, no tools). LIGHT defaults to HEAVY (models.ts).
  // A declined generate stays on HEAVY: same model, same cached system prefix.
  const model = usesTools || decline ? config.heavyModel : config.lightModel;
  // Record the model on the shared accounting up front so the route can price
  // consumed tokens (and log the run) even if the very first request throws.
  // Replaced by the model the provider REPORTS once a response arrives (see
  // recordReportedModel): on OpenRouter a fallback may answer instead.
  acct.model = model;
  // Stall/runaway recovery (see STALL_FIRST_TOKEN_MS): tool runs only, and only
  // when a fallback distinct from the primary is configured.
  const configuredFallback = config.fallbackModel === undefined ? openaiFallbackModel(config.baseUrl) : config.fallbackModel;
  const fallbackModel = usesTools && configuredFallback && configuredFallback !== model ? configuredFallback : null;
  // The model this turn's rounds go to: the primary, or the fallback for the
  // rest of the turn once a round was recovered on it.
  let activeModel = model;
  let sawReportedModel = false;
  const recordReportedModel = (reported: string | null, candidates: readonly string[]) => {
    if (!reported) return;
    const billed = billedModel(reported, candidates);
    acct.model = sawReportedModel && acct.model ? pricierModel(acct.model, billed) : billed;
    sawReportedModel = true;
  };

  // Model-aware loop sizing (see MAX_ROUNDS_* above). A reasoning model gets the
  // headroom; the tuned non-reasoning default gets the tight cap + an early
  // finish deadline so it batches instead of dribbling toward the ceiling. Same
  // family test the reasoning_effort gate uses.
  const isReasoningModel = needsReasoningBudget(model);
  const maxRounds = isReasoningModel ? MAX_ROUNDS_REASONING : MAX_ROUNDS_TUNED;
  // Prose on a reasoning model shares its completion budget with hidden reasoning
  // tokens, so it gets the larger cap (see MAX_COMPLETION_TOKENS_PROSE_REASONING).
  // Security review H3/M4: the prose paths get per-capability caps (critique
  // 12k on a reasoning model, explain 2k/8k) so one call can't buy ~$0.32 of
  // gpt-5 output; MAX_COMPLETION_TOKENS_PROSE_REASONING is the ceiling.
  const maxCompletionTokens = usesTools
    ? MAX_COMPLETION_TOKENS
    : decline
      ? proseMaxCompletionTokens("explain", isReasoningModel)
      : Math.min(
        isReasoningModel ? MAX_COMPLETION_TOKENS_PROSE_REASONING : MAX_COMPLETION_TOKENS,
        proseMaxCompletionTokens(req.capability, isReasoningModel),
      );
  // Copy for the silence heartbeat. It used to say "composing the flow" for every
  // capability, which was a plain untruth on a critique — nothing is being composed,
  // and a gpt-5 critique reasons silently for tens of seconds, so that line is what
  // the user stares at longest. Name the work actually happening.
  const silenceMessage = usesTools
    ? "Working, composing the flow…"
    : req.capability === "critique"
      ? "Reviewing the flow against the rails…"
      : "Working through the answer…";
  // How many rounds from the end the hard "emit everything now" deadline fires.
  // Tuned path: 3 (fires ~round 4 of 8) — the single highest-leverage lever, it
  // stops the model dribbling one op per round. Reasoning path: 2 (near the old
  // behavior, since it genuinely needs the rounds to emit its ops).
  const finishDeadlineRoundsLeft = isReasoningModel ? 2 : 3;

  // An edit starts from the current flow WITHOUT its suggestion chips
  // (2026-10-02 c): they answered the previous turn, and an edit that sets
  // none must not hand them back (live: after a typed "Autodeposit is
  // enabled" follow-up, the first reply's "Autodeposit is enabled" chip
  // reappeared). This turn's suggest_followups, if any, replace them.
  let draft: FlowOfFunds =
    req.capability === "generate" || !req.currentFlow
      ? emptyFlow(`flow-${Date.now().toString(36)}`)
      : { ...structuredClone(req.currentFlow), suggestedFollowups: [] };
  // The viewer's country, when the request pinned another one and nobody
  // mentioned it: reply hygiene drops any clause that says it (premise.ts).
  const viewerLeak = viewerMentionGuard(req.prompt, req.viewerRegion, req.history, req.currentFlow);
  // "Click any box to see why it's there." is said once, on the first diagram of a
  // conversation (principle 9): never on an edit, and not on a generate that
  // follows an earlier diagram (a reply with a numbered walkthrough) or
  // replaces the one on the canvas (start_new_diagram).
  const firstDiagram =
    !req.currentFlow && !req.history.some((t) => t.role === "assistant" && /^\s*\d{1,2}\.\s/m.test(t.text));
  const proseOpts = (): ProseOptions => ({
    edit: mode === "edit",
    drop: viewerLeak,
    invite: mode === "generate" && firstDiagram,
    // Agentic search: a "Based on X guidance," clause stays only when X is one of this turn's sources.
    ...(agentic ? { cite: (sentence: string) => dropUnbackedCitation(sentence, search?.sources ?? []) } : {}),
  });
  // The capability this run is acting as. An edit turns into a generate when
  // the model decides the user described a different payment and calls
  // start_new_diagram (QA round 3): the canvas is cleared and the rest of the
  // run (prose holding, the terminal batch, fixes, lints) follows the
  // generate rules.
  let mode: Capability = req.capability;
  // The baseline edit-only checks compare against: the flow before this turn,
  // or nothing once the edit became a new diagram.
  const baseline = () => (mode === "generate" ? null : (req.currentFlow ?? null));

  // History is forwarded only for explain; the heavy paths drop it to
  // close the unclassified-channel bypass of the scope gate.
  const history =
    req.capability === "explain"
      ? req.history.slice(-MAX_HISTORY_TURNS).map((t) => ({
          role: t.role === "assistant" ? ("assistant" as const) : ("user" as const),
          content: t.text,
        }))
      : [];

  // Alias the required shared accounting usage object so every token tally below
  // is visible to the route's finally — that's what lets spend record on
  // abort/error, not just on the clean `done` event (RED-1).
  const usage: Usage = acct.usage;
  const diagnostics = {
    droppedOps: 0,
    stopReason: null as string | null,
    protocolFailures: 0,
    forcedDraw: false,
    repaired: false,
    repairTraps: [] as string[],
    webSearch: undefined as WebSearchDiagnostics | undefined,
    // Set when a round was retried on the fallback model (stall or runaway).
    fallbackReason: undefined as FallbackReason | "dropped" | undefined,
    fallbackRound: undefined as number | undefined,
    fallbackModel: undefined as string | undefined,
  };
  // One-shot guard so "Drawing the flow…" fires on the first op of the run.
  let announcedDrawing = false;
  // Did the model drive the view this run? A terminal batch that ends on
  // suggest_followups without a set_view gets the prompt's default view.
  let sawSetView = false;
  // Across agentic rounds the model emits a fresh prose segment each round; with
  // no break, round N's text jams onto round N-1's ("…lanes first.I've mapped…").
  // Track the last streamed prose char so a new round's first chunk gets a gap.
  let lastProseChar = "";

  // start_new_diagram (edit turns only): clear the draft, tell the client to
  // clear its canvas (the old diagram stays in its undo history), and carry on
  // as a generate. Ignored on a generate, and after a first reset.
  const startNewDiagram = async (): Promise<boolean> => {
    if (mode !== "edit") return false;
    mode = "generate";
    draft = emptyFlow(`flow-${Date.now().toString(36)}`);
    sawSetView = false;
    await emit({ type: "reset" });
    return true;
  };

  // Release a held closing line (see holdProse in the round loop), with the
  // same paragraph break a live round would get.
  const showHeldProse = async (text: string) => {
    const visible = withoutRepeats(dedupeParagraphs(cleanProse(heldProseToShow(text, acct.responseText), proseOpts())), acct.responseText).trim();
    if (!visible) return;
    if (lastProseChar) {
      acct.responseText += "\n\n";
      await emit({ type: "text", delta: "\n\n" });
    }
    acct.responseText += visible;
    await emit({ type: "text", delta: visible });
    lastProseChar = visible.slice(-1);
  };

  // Show prose that was held back from a live round (see gateUntilDraw), with
  // the paragraph break a live round would get.
  const showProse = async (raw: string) => {
    // One reply says each thing once (reply.ts dedupeParagraphs / withoutRepeats).
    const text = withoutRepeats(dedupeParagraphs(cleanProse(raw, proseOpts())), acct.responseText);
    if (!text.trim()) return;
    if (lastProseChar && !/\s/.test(lastProseChar)) {
      acct.responseText += "\n\n";
      await emit({ type: "text", delta: "\n\n" });
    }
    acct.responseText += text;
    await emit({ type: "text", delta: text });
    lastProseChar = text.slice(-1);
  };

  // Streams one model turn over the supplied conversation. Applies any ops it
  // emits to the canvas and returns them PLUS the raw tool_calls + assistant
  // text, so the caller can ack them and continue the agentic loop. The
  // system/KB prefix is always messages[0] and byte-stable, so OpenAI's
  // automatic prompt caching serves it discounted on every round after the first.
  // `onFirstDelta` feeds the round's time-to-first-token (timing.ts); it fires on
  // the first streamed text or tool-call fragment of the round.
  const runStream = async (
    messages: ChatMsg[],
    toolChoice: "auto" | "none" | "required",
    onFirstDelta: () => void = () => {},
    // Hold this round's prose instead of streaming it; the caller decides at
    // round end whether it is the closing line (shown) or build narration
    // (dropped). See the round loop.
    holdProse = false,
    // Empty-canvas generate: hold this round's prose (and any suggest_followups
    // op) until the first call that draws something arrives, then release it
    // live. A round that never draws returns it still gated, and the caller
    // decides: show it (a decline, a greeting, a question with options) or
    // replace it with a forced draw round. See FORCE_DRAW_TURN.
    gateUntilDraw = false,
    // The model for this request: the primary, or the fallback (see
    // STALL_FIRST_TOKEN_MS). On OpenRouter a request on the fallback carries
    // only the fallback in its `models` list.
    attemptModel: string = model,
  ) => {
    const onFallback = attemptModel !== model;
    // A stall or runaway on the primary is recovered on the fallback; on the
    // fallback (or with none configured) it ends the round.
    const canRecover = !!fallbackModel && !onFallback;
    const ops: FlowOp[] = [];
    let gated = gateUntilDraw;
    let gatedText = "";
    const deferredOps: FlowOp[] = [];
    // On OpenRouter this adds the model-fallback list and the first-party,
    // no-data-collection provider policy (openrouter.ts); elsewhere it is a no-op.
    const requestBody = buildChatRequestBody(
      {
        model: attemptModel,
        stream: true,
        stream_options: { include_usage: true },
        messages,
        // Bound output (and, on gpt-5, hidden reasoning) per round. NOTE: this is
        // the gpt-5-family field name; do NOT use `max_tokens`, which that family
        // rejects with a 400. gpt-4o accepts it too, so it's set unconditionally.
        max_completion_tokens: maxCompletionTokens,
        // Reasoning depth. On a build it pushes the model to emit tool calls sooner
        // and cheaper instead of deliberating silently; on a critique it is the dial
        // that decides how hard the judgment tier actually thinks.
        //
        // Gated on the MODEL, never on the capability: non-reasoning models
        // (gpt-4.1, gpt-4o) REJECT reasoning_effort with a 400. On OpenRouter with
        // require_parameters, sending it to a model that lacks it would also narrow
        // routing, so it goes only to known reasoning ids.
        ...(isReasoningModelId(attemptModel) ? { reasoning_effort: config.reasoningEffort } : {}),
        // Claude 5.5 rejects a forced tool choice with a 400; "auto" plus the
        // forced round's draw instruction is the supported equivalent.
        ...(usesTools
          ? { tools: toolList, tool_choice: toolChoice === "required" && rejectsForcedToolChoice(attemptModel) ? "auto" : toolChoice }
          : {}),
      },
      config.baseUrl,
    );
    // Round time limits (see DEFAULT_FIRST_TOKEN_MS). One controller per round
    // aborts the request on a limit or on the caller's signal (client gone);
    // every await on the provider also races it, so a transport that ignores
    // the abort still cannot hold the loop.
    const roundAbort = new AbortController();
    const roundStarted = Date.now();
    let firstTokenAt: number | null = null;
    // First VISIBLE token (prose or a tool call), for the stall deadline.
    let firstVisibleAt: number | null = null;
    let timedOutWith: AgentTimeoutError | null = null;
    // Set when the primary stalled or ran away and the round will be retried
    // on the fallback (see STALL_FIRST_TOKEN_MS).
    let recoverReason: FallbackReason | null = null;
    // Did the provider report token usage for this request? An aborted one
    // never does (see chargeAbortedAttempt).
    let sawUsage = false;
    // Characters streamed this round (prose, tool-call arguments, reasoning),
    // for the runaway cap.
    let streamedChars = 0;
    const trip = (phase: AgentTimeoutPhase, limitMs: number) => {
      if (roundAbort.signal.aborted) return;
      timedOutWith = new AgentTimeoutError(
        phase,
        limitMs,
        Date.now() - roundStarted,
        firstTokenAt === null ? null : firstTokenAt - roundStarted,
      );
      roundAbort.abort(timedOutWith);
    };
    // Stall or runaway: recover on the fallback when this is the primary,
    // otherwise end the round like a time limit.
    const tripModel = (reason: FallbackReason) => {
      if (roundAbort.signal.aborted) return;
      if (!canRecover) {
        trip(reason === "stall" ? "first_token" : "runaway", reason === "stall" ? stallMs : Date.now() - roundStarted);
        return;
      }
      recoverReason = reason;
      roundAbort.abort(new Error(`round ${reason}`));
    };
    const turnLeft = turnDeadlineMs - acct.timing.elapsed();
    if (turnLeft < minRoundStartMs) {
      throw new AgentTimeoutError("turn", turnDeadlineMs, 0, null);
    }
    const turnBound = turnLeft < roundMs;
    const roundTimer = setTimeout(
      () => trip(turnBound ? "turn" : "round", turnBound ? turnDeadlineMs : roundMs),
      turnBound ? turnLeft : roundMs,
    );
    const firstTokenTimer = setTimeout(() => trip("first_token", firstTokenMs), firstTokenMs);
    // The stall deadline runs only where a fallback exists: on the primary it
    // triggers the retry, on the fallback it bounds the retry itself.
    const stallTimer = usesTools && fallbackModel ? setTimeout(() => tripModel("stall"), stallMs) : undefined;
    const onCallerAbort = () => roundAbort.abort(signal?.reason);
    if (signal?.aborted) onCallerAbort();
    else signal?.addEventListener("abort", onCallerAbort, { once: true });
    const stopRoundTimers = () => {
      clearTimeout(roundTimer);
      clearTimeout(firstTokenTimer);
      clearTimeout(stallTimer);
      signal?.removeEventListener("abort", onCallerAbort);
    };
    const untilAborted = <T,>(p: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const s = roundAbort.signal;
        if (s.aborted) {
          p.catch(() => {});
          reject(s.reason);
          return;
        }
        const onAbort = () => reject(s.reason);
        s.addEventListener("abort", onAbort, { once: true });
        p.then(
          (v) => {
            s.removeEventListener("abort", onAbort);
            resolve(v);
          },
          (e) => {
            s.removeEventListener("abort", onAbort);
            reject(e);
          },
        );
      });
    // Tool-call argument fragments accumulate per index across the stream. The
    // id arrives on the first fragment per index — kept so we can emit matching
    // tool_result messages to continue the agentic loop.
    const calls = new Map<number, { id: string; name: string; args: string }>();
    // Assistant prose for this turn — replayed back into the conversation so a
    // subsequent round has the model's own reasoning/intro in context. Holds only
    // the VISIBLE text: in-band tool-call markup is filtered out before it gets
    // here, so it is never shown, logged, or replayed to the model.
    let assistantText = "";
    // Calls handled mid-stream (see flushOp) and their real tool results.
    const emitted = new Set<number>();
    const outcomes = new Map<number, string>();
    let reset = false;
    // What this round already did, for a retry on the fallback: the calls
    // handled mid-stream, with their results. A half-streamed call is left out.
    const partialRound = (): RoundPartial => {
      const done: ToolCall[] = [];
      const results = new Map<string, string>();
      for (const idx of [...emitted].sort((a, b) => a - b)) {
        const c = calls.get(idx);
        if (!c?.name) continue;
        const id = c.id || `call_${idx}`;
        done.push({ id, type: "function", function: { name: c.name, arguments: echoableArgs(c.args) } });
        results.set(id, outcomes.get(idx) ?? formatToolOutcome("applied"));
      }
      return { ops: [...ops], calls: done, results, assistantText, reset };
    };
    // An aborted request reports no usage, but the provider may still bill
    // it, so the daily cap counts an estimate: the whole request as uncached
    // input plus what streamed. The run's exact OpenRouter cost then counts as
    // unknown (an unpriced call), so the route bills the estimate instead.
    const chargeAbortedAttempt = () => {
      if (sawUsage) return;
      sawUsage = true;
      usage.input += Math.ceil(JSON.stringify(requestBody.messages).length / CHARS_PER_TOKEN_ESTIMATE);
      usage.output += Math.ceil(streamedChars / CHARS_PER_TOKEN_ESTIMATE);
      noteRealCost(acct.real, {});
    };
    // A limit hit surfaces as AgentTimeoutError (or, for a stall or runaway on
    // the primary, the internal RoundRecoveryError), never as the transport's
    // own abort error.
    const asTimeout = (error: unknown): unknown => {
      if (timedOutWith) {
        chargeAbortedAttempt();
        return timedOutWith;
      }
      if (recoverReason) {
        chargeAbortedAttempt();
        return new RoundRecoveryError(
          recoverReason,
          Date.now() - roundStarted,
          firstTokenAt === null ? null : firstTokenAt - roundStarted,
          partialRound(),
        );
      }
      return error;
    };

    let res: Response;
    try {
      res = await untilAborted(
        fetch(`${config.baseUrl}/chat/completions`, {
          method: "POST",
          signal: roundAbort.signal,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${config.apiKey}`,
            // App attribution, only when the base URL is OpenRouter.
            ...openRouterHeaders(config.baseUrl),
          },
          body: JSON.stringify(requestBody),
        }),
      );
    } catch (error) {
      stopRoundTimers();
      throw asTimeout(error);
    }
    // The model the provider reports actually answering this round (the
    // response `model` field; every stream chunk carries it).
    let reportedModel: string | null = null;
    if (!res.ok || !res.body) {
      const detail = await untilAborted(res.text()).catch(() => "");
      stopRoundTimers();
      if (timedOutWith || recoverReason) throw asTimeout(null);
      throw new Error(
        `OpenAI-compatible request failed (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      );
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let heldText = "";
    const markup = createToolMarkupFilter();
    // Reply hygiene (reply.ts): live prose is released a sentence at a time so
    // narration and internal words can come off before the reader sees them.
    const prose = createProseFilter(proseOpts());
    const emitClean = async (clean: string) => {
      if (!clean) return;
      acct.responseText += clean;
      await emit({ type: "text", delta: clean });
      lastProseChar = clean.slice(-1);
    };
    // Emit one chunk of user-visible prose (already stripped of tool markup).
    const emitProse = async (visible: string) => {
      if (!visible) return;
      if (gated) {
        assistantText += visible;
        gatedText += visible;
        return;
      }
      if (holdProse) {
        assistantText += visible;
        heldText += visible;
        return;
      }
      // This round's first prose chunk, following a prior round's prose that
      // didn't end in whitespace → inject a paragraph break so commentary and
      // summary don't run together. Mirror it to acct so the log matches.
      if (assistantText === "" && lastProseChar && !/\s/.test(lastProseChar)) {
        acct.responseText += "\n\n";
        await emit({ type: "text", delta: "\n\n" });
      }
      assistantText += visible;
      // Capture prose for the conversation log as it streams, so a run that
      // errors/aborts mid-prose still logs what the user saw.
      await emitClean(prose.push(visible));
    };

    // Reasoning models (gpt-5 / o-series) stream silently while
    // thinking — heartbeat on wall clock so the client watchdog doesn't kill
    // a healthy run.
    let lastActivity = Date.now();
    const heartbeat = setInterval(() => {
      if (Date.now() - lastActivity > 10_000) {
        lastActivity = Date.now();
        void emit({ type: "status", message: silenceMessage });
      }
    }, 5_000);

    // Incremental op emit: flush each op the MOMENT its tool_call arguments
    // finish decoding mid-stream, instead of waiting for the round-end finalize.
    // The first party node then paints a few seconds into the stream rather than
    // after the entire first round (the blank-canvas wait that makes users bail).
    // Same parseOp/applyOp/validation — only emitted sooner. The round-end
    // finalize skips indices already flushed here, and still owns set_view, the
    // tool_result acks, and any late/invalid calls.
    // Send one applied op to the client. While the round is gated (nothing
    // drawn yet) a suggest_followups op is held back: on a clarifying
    // question it reaches the client as chips (a followups event), never as
    // an op on an empty canvas.
    const sendOp = async (op: FlowOp) => {
      if (gated) {
        deferredOps.push(op);
        return;
      }
      if (!announcedDrawing) {
        announcedDrawing = true;
        void emit({ type: "status", message: "Drawing the flow…" });
      }
      acct.anyOpsEmitted = true;
      await emit({ type: "op", op });
    };
    // The first call that draws something releases the gate: the held intro
    // streams first, then any held op, then the drawing.
    // showText=false releases the held ops but keeps the intro unshown (a
    // search-only round: see searchRoundProse in the round loop).
    const releaseGate = async (showText = true) => {
      if (!gated) return;
      gated = false;
      const text = gatedText;
      gatedText = "";
      if (showText) await showProse(text);
      for (const op of deferredOps.splice(0)) await sendOp(op);
    };
    // (emitted / outcomes: the calls handled mid-stream and their real tool
    // results, declared above. The ack uses the result instead of "applied".)
    // Ops flushed mid-stream, by call index, so a start_new_diagram that only
    // finalizes at round end can re-apply the ops that followed it.
    const flushedOps = new Map<number, FlowOp>();
    const noteOutcome = (idx: number, effect: "applied" | "rejected" | "noop", reason?: string) => {
      outcomes.set(idx, formatToolOutcome(effect, reason));
    };
    const flushOp = async (idx: number) => {
      if (emitted.has(idx)) return;
      const c = calls.get(idx);
      if (c?.name === START_NEW_DIAGRAM) {
        // Handled the moment its (empty) arguments are complete, so the ops
        // that follow in the same batch land on the fresh canvas.
        let input: unknown;
        try {
          input = c.args.trim() ? JSON.parse(c.args) : {};
        } catch {
          return;
        }
        const assessed = assessToolCall(draft, c.name, input);
        emitted.add(idx);
        if (assessed.effect !== "applied") {
          noteOutcome(idx, "rejected", assessed.reason);
          return;
        }
        if (await startNewDiagram()) {
          reset = true;
          noteOutcome(idx, "applied");
        } else {
          noteOutcome(idx, "noop", "only clears the canvas on an edit");
        }
        return;
      }
      // set_view is a view control, not a flow op — leave it to the finalize.
      // search_sources runs at the finalize too (sequentially, after the stream).
      if (!c || !c.name || c.name === "set_view" || c.name === SEARCH_TOOL_NAME || !c.args.trim()) return;
      let input: unknown;
      try {
        // Throws until the argument JSON is complete; that's the "op is ready"
        // signal (a partial object never parses).
        input = JSON.parse(c.args);
      } catch {
        return;
      }
      const assessed = assessToolCall(draft, c.name, input);
      // Incomplete JSON never reaches here. A parsed failure is final: record
      // it once and do not let the finalize apply it.
      if (assessed.effect === "rejected") {
        emitted.add(idx);
        noteOutcome(idx, "rejected", assessed.reason);
        diagnostics.droppedOps += 1;
        console.warn(JSON.stringify({ evt: "agent_dropped_op", tool: c.name.slice(0, 40), issues: opFailureReasons(c.name, input).concat(assessed.reason ?? []) }));
        return;
      }
      if (assessed.effect === "noop" || !assessed.op) {
        emitted.add(idx);
        noteOutcome(idx, "noop", assessed.reason);
        return;
      }
      emitted.add(idx);
      noteOutcome(idx, "applied");
      ops.push(assessed.op);
      flushedOps.set(idx, assessed.op);
      draft = applyOp(draft, assessed.op);
      lastActivity = Date.now();
      await sendOp(assessed.op);
    };

    try {
      for (;;) {
        const { done, value } = await untilAborted(reader.read());
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const raw of lines) {
          const line = raw.trim();
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          let chunk: {
            model?: string;
            choices?: { delta?: { content?: string; reasoning?: string; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[];
            usage?: {
              prompt_tokens?: number;
              completion_tokens?: number;
              // OpenRouter: exact USD charge and cache-write tokens, on the final chunk.
              cost?: number;
              prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
            };
          };
          try {
            chunk = JSON.parse(data);
          } catch {
            continue;
          }
          if (typeof chunk.model === "string" && chunk.model) reportedModel = chunk.model;
          if (chunk.usage) {
            sawUsage = true;
            usage.input += chunk.usage.prompt_tokens ?? 0;
            usage.output += chunk.usage.completion_tokens ?? 0;
            usage.cacheRead += chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
            // OpenRouter's exact charge for this round, summed across rounds.
            noteRealCost(acct.real, chunk.usage);
            // cache_write_tokens are left inside `input` (billed at 1x here;
            // Anthropic charges 1.25x, a ~$0.005 under-estimate per Haiku build).
            // Several consumers treat cacheWrite as separate from input.
          }
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          const delta = choice.delta ?? {};
          if ((typeof delta.content === "string" && delta.content) || Array.isArray(delta.tool_calls)) {
            onFirstDelta();
          }
          // First token for the time limit: prose, a tool call, or streamed
          // reasoning. Keepalive comments and empty role chunks do not count.
          if (
            firstTokenAt === null &&
            ((typeof delta.content === "string" && delta.content) ||
              (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) ||
              (typeof delta.reasoning === "string" && delta.reasoning))
          ) {
            firstTokenAt = Date.now();
            clearTimeout(firstTokenTimer);
          }
          // The stall deadline wants something the reader can see: prose or a
          // tool call (the same event as the round's ttftMs). Reasoning alone
          // does not clear it.
          if (
            firstVisibleAt === null &&
            ((typeof delta.content === "string" && delta.content) || (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0))
          ) {
            firstVisibleAt = Date.now();
            clearTimeout(stallTimer);
          }
          // Runaway cap: everything streamed this round, at ~4 chars a token.
          // Tool runs only (the prose paths have tight provider-side caps).
          if (usesTools) {
            streamedChars +=
              (typeof delta.content === "string" ? delta.content.length : 0) +
              (typeof delta.reasoning === "string" ? delta.reasoning.length : 0) +
              (Array.isArray(delta.tool_calls) ? delta.tool_calls.reduce((n, tc) => n + (tc.function?.arguments?.length ?? 0), 0) : 0);
            if (streamedChars > outputCapTokens * CHARS_PER_TOKEN_ESTIMATE) {
              tripModel("runaway");
              throw new Error("round output cap");
            }
          }
          if (typeof delta.content === "string" && delta.content) {
            lastActivity = Date.now();
            // Tool-call markup never reaches the chat; a possible marker split
            // across chunks is held back until the next chunk decides it.
            await emitProse(markup.push(delta.content));
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              if (!calls.has(idx)) calls.set(idx, { id: "", name: "", args: "" });
              const c = calls.get(idx)!;
              if (tc.id) c.id = tc.id;
              if (tc.function?.name) c.name = tc.function.name;
              if (tc.function?.arguments) c.args += tc.function.arguments;
              if (gated && c.name && !NON_BUILDING_CALLS.has(c.name)) await releaseGate();
              await flushOp(idx);
            }
          }
          if (choice.finish_reason) diagnostics.stopReason = choice.finish_reason;
        }
      }
      // End of turn: release any held-back tail that turned out to be prose.
      await emitProse(markup.end());
      await emitClean(prose.flush());
    } catch (error) {
      await emitClean(prose.flush()).catch(() => {});
      if (timedOutWith || recoverReason) reader.cancel().catch(() => {});
      throw asTimeout(error);
    } finally {
      stopRoundTimers();
      clearInterval(heartbeat);
      // Bill this round at the model that actually answered (fallback-aware),
      // even if the stream ended in an error or abort.
      recordReportedModel(reportedModel, requestBody.models ?? [attemptModel]);
    }

    // Finalize accumulated tool calls in narrative (index) order. Each valid
    // op applies to the canvas; every call (valid or not) still needs a matching
    // tool_result message or the next round's request is malformed, so we track
    // ids separately from ops.
    const orderedCalls: ToolCall[] = [];
    // One result string per call id. Search keeps its own result text.
    const toolResults = new Map<string, string>();
    let searchCalls = 0;
    for (const idx of [...calls.keys()].sort((a, b) => a - b)) {
      const c = calls.get(idx)!;
      // OpenAI requires a non-empty id on every tool_call we echo back.
      const id = c.id || `call_${idx}`;
      // Echo only a JSON-object argument string. A malformed or truncated one
      // (a dropped op) is echoed as "{}": Anthropic rejects the whole next
      // request when an echoed tool_use input is not an object (2026-09-25
      // gate, Haiku fallback: "messages.5.content.8.tool_use.input" 400).
      orderedCalls.push({ id, type: "function", function: { name: c.name, arguments: echoableArgs(c.args) } });
      // set_view is a VIEW control, not a flow op: it changes what the canvas
      // shows (detail dial + legend focus) without touching the diagram. Emit a
      // `view` event and skip the op path entirely — it must NOT count as a
      // dropped op, push to `ops`, or trigger "Drawing the flow…". It still needs
      // its matching tool_result (orderedCalls push above) to keep the loop valid.
      if (c.name === "set_view") {
        let input: unknown = {};
        try {
          input = c.args.trim() ? JSON.parse(c.args) : {};
        } catch {
          input = null;
        }
        const assessed = assessToolCall(draft, c.name, input);
        if (assessed.effect === "applied") {
          sawSetView = true;
          await emit(buildViewEvent(c.args));
          toolResults.set(id, formatToolOutcome("applied"));
        } else {
          toolResults.set(id, formatToolOutcome(assessed.effect, assessed.reason));
        }
        continue;
      }
      // search_sources: run the gated search now (allowlist, caps, cache and
      // the injection scrub all live in SearchSession) and hand the quoted
      // facts back as THIS call's tool result. Never an op, never dropped.
      if (c.name === SEARCH_TOOL_NAME) {
        searchCalls += 1;
        let args: { rail?: unknown; question?: unknown } = {};
        try {
          args = c.args.trim() ? (JSON.parse(c.args) as typeof args) : {};
        } catch {
          args = {};
        }
        if (search) {
          // Shown lightly: the narration names the host we are checking.
          void emit({ type: "status", message: checkingStatus(sanitizeQuery(args.rail, args.question) ?? "") });
          const outcome = await search.search(args.rail, args.question);
          lastActivity = Date.now();
          let result = formatSearchToolResult(outcome, MAX_SEARCHES_PER_RUN - search.diagnostics.calls);
          // Agentic: the draw-anyway rule arrives once, after a search actually ran.
          if (agentic && outcome.status !== "skipped" && !drawAnywaySent) {
            drawAnywaySent = true;
            result = `${result}\n${UNCONFIRMED_IS_A_GUESS}`;
          }
          toolResults.set(id, result);
          console.log(
            JSON.stringify({ evt: "web_search", status: outcome.status, ...(outcome.status === "ok" ? { results: outcome.results.length, cached: outcome.cached, ms: outcome.ms } : {}) }),
          );
        } else {
          toolResults.set(id, formatToolOutcome("rejected", "Search is not available on this diagram."));
        }
        continue;
      }
      if (c.name === START_NEW_DIAGRAM) {
        if (!emitted.has(idx)) {
          let input: unknown = {};
          try {
            input = c.args.trim() ? JSON.parse(c.args) : {};
          } catch {
            input = null;
          }
          const assessed = assessToolCall(draft, c.name, input);
          emitted.add(idx);
          if (assessed.effect !== "applied") {
            outcomes.set(idx, formatToolOutcome("rejected", assessed.reason));
          } else if (await startNewDiagram()) {
            reset = true;
            outcomes.set(idx, formatToolOutcome("applied"));
            // Ops after it in this batch were flushed onto the old canvas: put
            // them back onto the fresh one, in order.
            for (const [, op] of [...flushedOps].filter(([i]) => i > idx).sort((a, b) => a[0] - b[0])) {
              draft = applyOp(draft, op);
              await emit({ type: "op", op });
            }
          } else {
            outcomes.set(idx, formatToolOutcome("noop", "only clears the canvas on an edit"));
          }
        }
        toolResults.set(id, outcomes.get(idx) ?? formatToolOutcome("noop", "only clears the canvas on an edit"));
        continue;
      }
      // Already flushed mid-stream by flushOp — the outcome was recorded then.
      if (emitted.has(idx)) {
        toolResults.set(id, outcomes.get(idx) ?? formatToolOutcome("applied"));
        continue;
      }
      let input: unknown = null;
      try {
        input = c.args.trim() ? JSON.parse(c.args) : {};
      } catch {
        input = null;
      }
      const assessed = assessToolCall(draft, c.name, input);
      if (assessed.effect === "applied" && assessed.op) {
        ops.push(assessed.op);
        draft = applyOp(draft, assessed.op);
        await sendOp(assessed.op);
        toolResults.set(id, formatToolOutcome("applied"));
      } else if (assessed.effect === "noop") {
        toolResults.set(id, formatToolOutcome("noop", assessed.reason));
      } else {
        diagnostics.droppedOps += 1;
        toolResults.set(id, formatToolOutcome("rejected", assessed.reason));
        // Content-free: which tool and which fields failed (no values).
        console.warn(JSON.stringify({ evt: "agent_dropped_op", tool: c.name.slice(0, 40), issues: opFailureReasons(c.name, input) }));
      }
    }
    // Still gated: this round drew nothing. The caller shows or replaces it.
    return {
      ops,
      calls: orderedCalls,
      assistantText,
      heldText,
      markupKind: markup.kind,
      reset,
      gated,
      releaseGate,
      toolResults,
      searchCalls,
    };
  };

  // Agentic loop. The model emits a batch of tool
  // calls and stops with finish_reason "tool_calls"; we ack each with a
  // tool_result message and let it continue until it ends its turn (no more
  // tool calls) or MAX_ROUNDS. The system/KB prefix stays messages[0] and
  // byte-stable across rounds, so OpenAI's automatic prompt caching kicks in.
  // Scenario-scoped KB (kbScope.ts): the static base stays the cache prefix; the
  // KB tail carries only the docs this request needs (full KB when ambiguous).
  const system = composeSystemPromptTimed(req, acct);
  // Tell the client which notes were really loaded, so its status line can say
  // so instead of guessing (static rail names only, never user text).
  void emit(kbStreamEvent(system.selection));
  // Output is always English (2026-09-25 owner decision, language.ts). The
  // prompt's language only decides whether the reply carries the polite
  // "We answer in English for now." line. Runtime text in the user turn, so the
  // cached system prefix is unaffected by it.
  const promptLanguage = detectPromptLanguage(req.prompt);
  const userTurn = `${buildUserTurn(req)}\n\n${languageDirective(promptLanguage)}`;
  const convo: ChatMsg[] = [
    { role: "system", content: systemContent(system, model, config.baseUrl) },
    ...history,
    {
      role: "user",
      content: decline ? `${userTurn}\n\n${declineDirective(decline)}` : search ? `${userTurn}\n\n${searchDirective(gate.reason)}` : userTurn,
    },
  ];

  // exhausted = the loop hit its round cap while the model still wanted tools,
  // so the flow was never finished. Treated as cut-short (vetoed, not shown).
  let exhausted = false;
  const cutShort = () =>
    CUT_SHORT_STOPS.has(diagnostics.stopReason ?? "") || diagnostics.droppedOps > 0 || exhausted;
  let anyOps = false;
  // Did the model stream any real prose this run? A deliberate conversational
  // reply — an in-voice refusal ("I map legitimate flows, not laundering"), a
  // charming redirect ("no Galactic Federation rail, but a wire to Mars…"), or a
  // clarifying question — ends with zero ops but IS a complete answer. Tracking
  // this lets the finalize step tell "the model chose to talk" (no error) apart
  // from "the model shipped nothing at all" (honest error). Without it, the tool's
  // most personable declines get a scary "couldn't parse the request" banner
  // slapped under them — they look broken precisely when they're behaving best.
  let anyText = false;
  let repaired = false;
  // Consecutive rounds with zero ops — the model is producing tool calls that
  // all fail validation, or emitting prose without building anything. After N
  // such rounds the loop is spinning and must abort before burning the full
  // budget. Gated on consecutive (not cumulative) so a single valid round resets
  // the counter — once the model builds real structure, it can have an off round.
  let consecutiveNoProgress = 0;
  const MAX_NO_PROGRESS_ROUNDS = 3;

  // Latency instrumentation (server logs only). Total wall-clock is dominated by
  // the number of SEQUENTIAL rounds; log it so the round-count reduction can be
  // measured against real percentiles instead of guessed.
  const startedAt = Date.now();
  let roundsUsed = 0;
  // The hard finish-now deadline is injected ONCE (when it first fires), not
  // re-pushed every remaining round — repeating it bloats the cached request and
  // reads as nagging.
  let deadlineInjected = false;
  // The next round is the one-shot schema-repair pass (for stage timings).
  let repairPending = false;
  let protocolRetries = 0;
  // Protocol failure: the turn carried in-band tool-call markup and NO structured
  // tool_calls. Content-free record: a count on the run (acct + timing + done
  // diagnostics) and one warn line naming only the model id and marker kind.
  const recordProtocolFailure = (kind: ToolMarkupKind, round: number) => {
    diagnostics.protocolFailures += 1;
    acct.protocolFailures += 1;
    acct.timing.protocolFailure();
    console.warn(
      JSON.stringify({ evt: "agent_protocol_failure", model, marker: kind, round, capability: req.capability }),
    );
  };

  const maxRequestTokens = envCeiling("FOF_AGENT_MAX_REQUEST_TOKENS", DEFAULT_MAX_REQUEST_TOKENS);
  const maxRequestMs = envCeiling("FOF_AGENT_MAX_REQUEST_MS", DEFAULT_MAX_REQUEST_MS);
  // Provider time limits (see DEFAULT_FIRST_TOKEN_MS); read by runStream.
  const firstTokenMs = envCeiling("FOF_AGENT_FIRST_TOKEN_MS", DEFAULT_FIRST_TOKEN_MS);
  const roundMs = envCeiling("FOF_AGENT_ROUND_MS", DEFAULT_ROUND_MS);
  const turnDeadlineMs = Math.min(envCeiling("FOF_AGENT_TURN_DEADLINE_MS", DEFAULT_TURN_DEADLINE_MS), MAX_TURN_DEADLINE_MS);
  // Don't open a round with almost no time left in the turn.
  const minRoundStartMs = Math.min(15_000, Math.floor(turnDeadlineMs / 10));
  // Stall deadline and runaway cap (see STALL_FIRST_TOKEN_MS); read by runStream.
  const stallMs = envCeiling("FOF_AGENT_STALL_MS", STALL_FIRST_TOKEN_MS);
  const outputCapTokens = envCeiling("FOF_AGENT_ROUND_OUTPUT_TOKENS", ROUND_OUTPUT_TOKEN_CAP);

  /**
   * One model round on the active model. A stall or runaway on the primary is
   * retried once on the fallback, which keeps the rest of the turn: whatever
   * the aborted attempt already applied stays on the canvas and goes back into
   * the conversation as handled calls, with a note to carry on from there. The
   * turn deadline still binds (runStream refuses to open a round too late),
   * the aborted attempt is charged (chargeAbortedAttempt), and no retry opens
   * past the per-request token ceiling. A connection drop on the primary
   * before anything was shown or applied is retried once on the fallback too.
   */
  const runRound = async (
    round: number,
    toolChoice: "auto" | "none" | "required",
    onFirstDelta: () => void,
    holdProse: boolean,
    gateUntilDraw: boolean,
  ): Promise<Awaited<ReturnType<typeof runStream>>> => {
    // What this round showed or applied before it failed (see the drop retry).
    const roundStarted = Date.now();
    const textBefore = acct.responseText.length;
    const draftBefore = draft;
    try {
      return await runStream(convo, toolChoice, onFirstDelta, holdProse, gateUntilDraw, activeModel);
    } catch (error) {
      if (!(error instanceof RoundRecoveryError)) {
        // The primary's connection dropped before anything reached the reader
        // or the canvas: retry the round once on the fallback, with the same
        // conversation (there is nothing to replay). Held or gated prose was
        // never shown, so it cannot be duplicated. Anything else, or a drop on
        // the fallback, surfaces as before.
        const retryDrop =
          !(error instanceof AgentTimeoutError) &&
          isStreamDrop(error) &&
          !signal?.aborted &&
          !!fallbackModel &&
          activeModel !== fallbackModel &&
          !acct.anyOpsEmitted &&
          acct.responseText.length === textBefore &&
          draft === draftBefore &&
          ceilingTokens(acct.usage) < maxRequestTokens;
        if (!retryDrop || !fallbackModel) throw error;
        // Content-free: reason, round, timings and model ids only.
        console.warn(
          JSON.stringify({
            evt: "agent_fallback",
            reason: "dropped",
            round,
            roundMs: Date.now() - roundStarted,
            turnMs: acct.timing.elapsed(),
            from: activeModel,
            to: fallbackModel,
            keptOps: 0,
            capability: req.capability,
          }),
        );
        activeModel = fallbackModel;
        diagnostics.fallbackReason = "dropped";
        diagnostics.fallbackRound = round;
        diagnostics.fallbackModel = fallbackModel;
        await emit({ type: "status", message: silenceMessage });
        return await runStream(convo, toolChoice, onFirstDelta, holdProse, gateUntilDraw, fallbackModel);
      }
      const terminal = new AgentTimeoutError(
        error.reason === "stall" ? "first_token" : "runaway",
        error.reason === "stall" ? stallMs : error.roundMs,
        error.roundMs,
        error.firstTokenMs,
      );
      if (!fallbackModel || ceilingTokens(acct.usage) >= maxRequestTokens) throw terminal;
      // Content-free: reason, round, timings and model ids only.
      console.warn(
        JSON.stringify({
          evt: "agent_fallback",
          reason: error.reason,
          round,
          roundMs: error.roundMs,
          firstTokenMs: error.firstTokenMs,
          turnMs: acct.timing.elapsed(),
          from: activeModel,
          to: fallbackModel,
          keptOps: error.partial.ops.length,
          capability: req.capability,
        }),
      );
      activeModel = fallbackModel;
      diagnostics.fallbackReason = error.reason;
      diagnostics.fallbackRound = round;
      diagnostics.fallbackModel = fallbackModel;
      const p = error.partial;
      // The attempt said or did something: replay it, with its real results,
      // so the fallback carries on instead of starting the round over.
      const spoke = p.calls.length > 0 || !!p.assistantText.trim();
      if (p.calls.length) {
        convo.push({ role: "assistant", content: p.assistantText || null, tool_calls: p.calls });
        for (const c of p.calls) convo.push({ role: "tool", tool_call_id: c.id, content: p.results.get(c.id) ?? formatToolOutcome("applied") });
      } else if (p.assistantText.trim()) {
        convo.push({ role: "assistant", content: p.assistantText });
      }
      if (spoke) convo.push({ role: "user", content: p.reset ? `${NEW_DIAGRAM_TURN} ${ROUND_RETRY_TURN}` : ROUND_RETRY_TURN });
      await emit({ type: "status", message: silenceMessage });
      // A retry after visible output holds its prose like a later round's (one
      // reply per turn), and an empty-canvas gate only applies if nothing was drawn.
      const retried = await runStream(
        convo,
        toolChoice,
        onFirstDelta,
        holdProse || spoke,
        gateUntilDraw && !spoke && draft.nodes.length === 0,
        fallbackModel,
      );
      // A reset in the aborted attempt was already announced in the retry note.
      return { ...retried, ops: [...p.ops, ...retried.ops] };
    }
  };
  // Set when a round hit a time limit; the loop stops and the run ends cleanly.
  let timedOut: AgentTimeoutError | null = null;
  // One-shot grace round at the budget ceiling (see the budget gate).
  let graceUsed = false;
  // The single repair round was spent on lint issues (language, orphans,
  // traps), not schema errors: running out of budget after it is not a failure.
  let lintRepaired = false;
  // The closing line held back from the last closing round (see holdProse).
  let pendingClosing = "";
  // A generate's intro written in a later, non-closing round (live 2026-10-02:
  // round 1 set_metadata alone, the intro with the parties in round 2). Held
  // like build narration, it used to be dropped, and the reader got the
  // fallback note. Kept (the first one only) for when nothing else was said.
  let pendingIntro = "";
  // R5's walkthrough written in its own later round, between the build and
  // the closing (live 2026-10-02, "how does a card tap at a café work"). A
  // numbered list is never build narration, so it is kept and shown before
  // the closing question.
  let pendingWalkthrough = "";
  // Draw on an empty canvas (see FORCE_DRAW_TURN): the next round is the one
  // forced draw round (diagnostics.forcedDraw records that it ran); the prose
  // it replaced, if that was held back (a question); and whether the forced
  // round said anything itself.
  let forceDrawPending = false;
  let replacedProse = "";
  let forcedRoundSpoke = false;
  // The round after a search-only round (nothing drawn yet) is the real first
  // build round: its intro streams live like round 1's, instead of being held
  // as build narration and dropped (2026-10-02 live runs lost the intro and
  // ended on the silent-diagram fallback).
  let afterSearchRound = false;
  // The prose of a search-only round, written BEFORE the results arrived
  // ("we'll check an official source", a question the results may settle).
  // Held, not shown: the next round's intro supersedes it. Shown after the
  // loop only when nothing else was said (2026-10-02 bench: a Ghana run
  // replied twice and asked its question twice).
  let searchRoundProse = "";

  for (let round = 0; round < maxRounds; round++) {
    // Budget gate. Checked BEFORE starting a round (never mid-stream, which would
    // strand a half-applied op batch) and never before the first, so every request
    // gets one honest attempt no matter how the ceilings are tuned. `acct.usage`
    // accumulates live across rounds, so this sees real consumption, not an
    // estimate.
    if (round > 0) {
      // Cached input counts at 10% (ceilingTokens, limits.ts): it is re-read
      // every round at ~10% of the price, and at full weight a ~31k-token,
      // ~85%-cached large-KB build hit 150k after round 5, before the closing
      // turn (2026-10-02: no prose, or 0 nodes). Uncached input, output and
      // cache writes still count in full, so an uncached runaway stops where
      // it always did. Each cached token is counted once (prompt_tokens
      // already include it; 2026-09-24 Luna benchmark).
      const spentTokens = ceilingTokens(acct.usage);
      const spentMs = Date.now() - startedAt;
      if (spentTokens >= maxRequestTokens || spentMs >= maxRequestMs) {
        const presentable = draft.nodes.length >= 2 && draft.edges.length >= 1;
        // The optional accuracy/language repair ran out of room: the flow the
        // model already finished stands (not "incomplete", no exhaustion).
        if (lintRepaired && presentable) {
          console.log(`[agent] budget stop after lint repair: ${spentTokens} tokens / ${spentMs}ms`);
          break;
        }
        // Grace round (2026-09-24 beta): a slow model (GPT-6 Luna, 30-50s per
        // round) can use the whole wall clock on parties and reach the ceiling
        // with no legs drawn. Stopping there throws the parties away, and the
        // user's re-run costs a full second build. Instead give ONE last round
        // to draw the legs, under a hard ceiling of GRACE_FACTOR x the budget.
        if (
          usesTools &&
          !presentable &&
          draft.nodes.length >= 2 &&
          !graceUsed &&
          spentMs < maxRequestMs * GRACE_FACTOR &&
          spentTokens < maxRequestTokens * GRACE_FACTOR
        ) {
          graceUsed = true;
          console.log(`[agent] budget grace round: ${spentTokens} tokens / ${spentMs}ms, ${draft.nodes.length}n/0e`);
          convo.push({ role: "user", content: GRACE_TURN });
        } else {
          console.log(
            `[agent] budget stop: ${spentTokens} tokens / ${spentMs}ms after ${round} round(s) (caps ${maxRequestTokens}/${maxRequestMs})`,
          );
          exhausted = true;
          break;
        }
      }
    }
    roundsUsed = round + 1;
    // The request to the model is about to go out: a real event the status
    // line may report (round 1 only; later rounds have their own statuses).
    if (round === 0) void emit({ type: "round", round: 1 });
    const roundTimer = acct.timing.startRound(usage, { repair: repairPending });
    const inRepairRound = repairPending;
    repairPending = false;
    let streamed: Awaited<ReturnType<typeof runStream>>;
    // Build narration (2026-09-24 beta): GPT-6 Luna writes a progress line in
    // every round ("The parties are in place. I'm completing the legs now."),
    // which reads as noise and, across a retry, as two glued replies. On a
    // generate only the intro (round 1) streams live; later rounds' prose is
    // held and shown only when it is the closing line of the finishing round.
    // Edits too (QA round 3: "make it instant" streamed three versions of the
    // same reply, one per round).
    // The forced draw round is a fresh first round: its intro streams live.
    const forcedRound = forceDrawPending;
    forceDrawPending = false;
    const freshRound = forcedRound || afterSearchRound;
    afterSearchRound = false;
    const holdProse = usesTools && round > 0 && !freshRound;
    // A generate with nothing on the canvas yet holds its first round's prose
    // until something is drawn (see FORCE_DRAW_TURN).
    const gateUntilDraw = usesTools && mode === "generate" && (round === 0 || freshRound) && draft.nodes.length === 0;
    // The forced round requires a tool call when the prompt is plainly about
    // payments; otherwise the model keeps its escape (a one-line decline).
    const toolChoice = !usesTools ? "none" : forcedRound && mentionsPayments(req.prompt) ? "required" : "auto";
    const roundStartedAt = Date.now();
    try {
      streamed = await runRound(round, toolChoice, roundTimer.firstDelta, holdProse, gateUntilDraw);
    } catch (thrown) {
      let error = thrown;
      // A dropped connection after ops reached the canvas ends like a timeout:
      // what validates is kept and flagged as cut short. Before any op, or on
      // the caller's own abort, the error still surfaces.
      if (!(error instanceof AgentTimeoutError) && acct.anyOpsEmitted && !signal?.aborted && isStreamDrop(error)) {
        error = new AgentTimeoutError("dropped", 0, Date.now() - roundStartedAt, null);
      }
      if (!(error instanceof AgentTimeoutError)) throw error;
      // A round hit a time limit: stop here and end the run cleanly below.
      // Content-free log: phase, round index and timings only.
      timedOut = error;
      console.warn(
        JSON.stringify({
          evt: "agent_timeout",
          phase: error.phase,
          round,
          limitMs: error.limitMs,
          roundMs: error.roundMs,
          firstTokenMs: error.firstTokenMs,
          turnMs: acct.timing.elapsed(),
          loopMs: Date.now() - startedAt,
          model: acct.model ?? model,
          capability: req.capability,
          nodes: draft.nodes.length,
          edges: draft.edges.length,
        }),
      );
      break;
    } finally {
      roundTimer.end();
    }
    const { ops, calls, assistantText, markupKind } = streamed;
    // A search-only round on an empty canvas: nothing drawn, results pending.
    const searchOnlyRound = streamed.gated && streamed.searchCalls > 0 && diagnostics.stopReason === "tool_calls";
    if (searchOnlyRound || (streamed.searchCalls > 0 && ops.length === 0 && draft.nodes.length === 0)) afterSearchRound = true;
    // Local trace for the bench (never set in prod: it prints model prose).
    if (process.env.FOF_AGENT_TRACE === "1") {
      console.log(JSON.stringify({ evt: "agent_trace", round, calls: calls.map((c) => c.function.name), gated: streamed.gated, searchCalls: streamed.searchCalls, assistantText, heldText: streamed.heldText }));
    }
    if (streamed.heldText.trim()) {
      const closing =
        calls.length === 0 ||
        calls.some((c) => c.function.name === "set_view" || c.function.name === "suggest_followups");
      // Keep only the LAST closing line; it is shown once, after the loop.
      if (closing && !inRepairRound) pendingClosing = streamed.heldText;
      else if (!closing && !inRepairRound && mode === "generate") {
        // 2026-11-09: a late intro or walkthrough is shown at the end of the
        // round that wrote it, not after the whole loop. A model that opened
        // with tool calls and wrote its reply in round 2 otherwise left the
        // reader with no text until the diagram finished (~26s live).
        if (!pendingIntro && !acct.responseText.trim()) {
          pendingIntro = streamed.heldText;
          await showHeldProse(pendingIntro);
        } else if (!pendingWalkthrough && /^1\.\s/.test(streamed.heldText.trimStart())) {
          pendingWalkthrough = streamed.heldText;
          await showHeldProse(pendingWalkthrough);
        }
      }
    }
    if (ops.length) anyOps = true;
    if (assistantText.trim() && !searchOnlyRound) anyText = true;
    if (forcedRound && assistantText.trim()) forcedRoundSpoke = true;
    const protocolFailure = markupKind !== null && calls.length === 0;
    if (protocolFailure) recordProtocolFailure(markupKind, round);

    // explain/critique are prose-only — one pass, no tools, no validation.
    if (!usesTools) break;

    // A round that searched (and drew nothing yet) is real work, not a no-draw
    // round: carry on to the ack path, where the results land as that call's
    // tool result. Its prose is held (searchRoundProse), not shown.
    if (searchOnlyRound) {
      if (assistantText.trim()) searchRoundProse = assistantText;
      await streamed.releaseGate(false);
    }
    // Empty-canvas generate whose round drew nothing (its prose is still held).
    if (streamed.gated && !searchOnlyRound) {
      if (protocolFailure) {
        // It tried to draw and wrote the calls as text: show the intro, and
        // the protocol repair below asks for real tool calls.
        await streamed.releaseGate();
      } else {
        const followupCount = draft.suggestedFollowups?.length ?? 0;
        // On a search run a coverage decline does not stand (coverageDeclineToLift),
        // once: the forced round draws the typical structure instead.
        // Agentic: only a search that actually ran lifts a coverage decline.
        const searched = !!search && !diagnostics.forcedDraw && (!agentic || search.diagnostics.calls > 0);
        let stands = forcedRound ? "forced" : proseOnlyReplyStands(req.prompt, assistantText, followupCount, req.history, { searched });
        const liftedDecline = searched && !stands && DECLINE_REPLY.test(assistantText);
        if (liftedDecline) console.log("[agent] search run declined over coverage: forced draw round");
        // Chips with no prose on the opening ask: a clarifying reply whose
        // question went missing. Supply it rather than forcing a draw.
        const silentQuestion =
          stands || forcedRound ? null : silentClarifyQuestion(req.prompt, assistantText, draft.suggestedFollowups ?? [], req.history);
        if (silentQuestion) {
          stands = "clarify";
          replacedProse = silentQuestion;
          console.log(`[agent] silent clarify: ${followupCount} chips and no prose; supplied the question`);
        }
        if (!stands && round < maxRounds - 1) {
          // Draw anyway: one forced round. The unseen reply stays in context
          // so the model knows what it said; the question never reaches the
          // user, and nothing from this round was drawn.
          forceDrawPending = true;
          diagnostics.forcedDraw = true;
          // An answer (a definition, an explanation) is worth keeping and is
          // shown now, above the drawing. A question back is what the drawing
          // replaces: it is held, and shown only if nothing gets drawn.
          // A lifted decline, and a line that says we drew something when
          // nothing was drawn ("We drew the IDR 100,000 QRIS purchase...",
          // shown above the forced round's own intro, read as the same
          // paragraph twice live 2026-10-02), are replaced too.
          if (/\?/.test(assistantText) || liftedDecline || CLAIMS_A_DRAWING.test(assistantText)) {
            replacedProse = liftedDecline ? "" : assistantText;
            anyText = false;
          } else {
            await showProse(assistantText);
          }
          anyOps = false;
          draft = emptyFlow(`flow-${Date.now().toString(36)}`);
          console.log(`[agent] forced draw round: first turn drew nothing (${assistantText.trim() ? "prose only" : "empty"})`);
          if (assistantText.trim()) convo.push({ role: "assistant", content: assistantText });
          const forceTurn = liftedDecline ? `${FORCE_DRAW_TURN} ${UNCONFIRMED_IS_A_GUESS}` : FORCE_DRAW_TURN;
          convo.push({
            role: "user",
            content: mentionsPayments(req.prompt) ? forceTurn : `${forceTurn}${FORCE_DRAW_ESCAPE}`,
          });
          continue;
        }
        // A decline, a greeting, a question with one-tap options, or what the
        // forced round said instead of drawing: the reply stands. Options
        // reach the client as chips (a followups event), never as an op on
        // an empty canvas.
        const reply = assistantText.trim() ? assistantText : replacedProse;
        if (reply.trim()) {
          anyText = true;
          await showProse(reply);
        }
        if (draft.suggestedFollowups?.length) {
          // A clarifying question offers two or three options, never a menu.
          const offered = withoutChosen(finalFollowups(draft.suggestedFollowups, { viewerLeak, flow: draft, prompt: req.prompt }), req.prompt, req.currentFlow?.suggestedFollowups);
          const followups = stands === "clarify" ? offered.slice(0, 3) : offered;
          await emit({ type: "followups", followups });
        }
        anyOps = false;
        break;
      }
    }

    // The model described its ops as text instead of calling the tools, so none
    // of them landed. Ask it to resend them through the tools API (bounded, and
    // never on the last round, which could not act on the answer).
    if (protocolFailure && protocolRetries < MAX_PROTOCOL_RETRIES && round < maxRounds - 1) {
      protocolRetries += 1;
      // Replay only the visible prose (never the markup) so the model doesn't
      // learn from its own malformed turn.
      if (assistantText.trim()) convo.push({ role: "assistant", content: assistantText });
      convo.push({ role: "user", content: PROTOCOL_REPAIR_TURN });
      continue;
    }

    // Model paused mid-build (it emitted tool calls): record its turn, ack each
    // call, and let it keep going to finish the flow.
    if (diagnostics.stopReason === "tool_calls" && calls.length > 0) {
      // No-progress guard: a round that applied no new ops (model re-emitted
      // already-applied calls, dribbled invalid tool calls, or produced prose
      // with misnamed functions) is the loop spinning toward the cap. Track
      // consecutive no-progress rounds and abort early when the model is stuck,
      // regardless of whether real structure was ever produced (the old guard
      // only fired AFTER anyOps was true, so a model that never produced a
      // single valid op spun through all MAX_ROUNDS burning tokens).
      // set_view is excluded from ops by design but IS real handled work — a
      // set_view-only round must be acked and continued, not treated as spinning.
      const handledViews = calls.filter((c) => c.function.name === "set_view" || c.function.name === START_NEW_DIAGRAM).length;
      const madeProgress = ops.length > 0 || handledViews > 0 || streamed.searchCalls > 0;
      if (!madeProgress) {
        consecutiveNoProgress++;
        if (consecutiveNoProgress >= MAX_NO_PROGRESS_ROUNDS) {
          exhausted = true;
          break;
        }
      } else {
        consecutiveNoProgress = 0;
      }
      convo.push({ role: "assistant", content: assistantText || null, tool_calls: calls });
      // Ack each call with what actually happened. The first real apply also
      // carries progress, so a rejected or no-op call is never described as applied.
      const progress = `flow now has ${draft.nodes.length} node${draft.nodes.length === 1 ? "" : "s"}, ${draft.edges.length} edge${draft.edges.length === 1 ? "" : "s"}; round ${round + 1}/${maxRounds}`;
      let nudged = false;
      calls.forEach((c) => {
        const base = streamed.toolResults.get(c.id) ?? formatToolOutcome("rejected", "unhandled tool call");
        let content = base;
        if (!nudged && base === "applied") {
          nudged = true;
          content = `applied (${progress}). If the flow is complete, end your turn with no tool calls. Otherwise emit ALL remaining ops in THIS next turn — every missing node and edge in one batch, not one per turn. You are meant to finish in about 3 turns.`;
        }
        convo.push({ role: "tool", tool_call_id: c.id, content });
      });
      if (streamed.reset) {
        convo.push({ role: "user", content: NEW_DIAGRAM_TURN });
        continue;
      }
      // Terminal batch: on a generate, the prompt's final turn is
      // set_view + suggest_followups (suggest_followups LAST, so a model that
      // splits the pair across rounds lands its own view first). Over the chat-completions
      // API any turn that carries tool calls ends with finish_reason
      // "tool_calls", so the loop used to spend ONE MORE full round (the whole
      // cached prompt again, ~15-20k tokens and 10-20s) just to collect the
      // closing sentence. Some models (GPT-6 Luna) also split the pair across
      // two rounds, one tool name per round. So once suggest_followups or
      // set_view lands on a flow with real structure (and the followups exist),
      // the build is finished: fall through to the normal end-of-turn path
      // (validation + one repair round if needed). If the model never set the
      // view, apply the prompt's documented default (standard detail, the
      // "all" lens: the first view shows settlement, funding and custody too)
      // so the canvas lands exactly where a set_view would have put it.
      // Generate only: an edit legitimately uses set_view on its own.
      // A repair round (schema or lint) runs after the model already finished,
      // so its corrective batch is terminal too: no extra round for a closing line.
      const terminal =
        mode === "generate" &&
        (repaired || calls.some((c) => c.function.name === "set_view" || c.function.name === "suggest_followups")) &&
        (draft.suggestedFollowups?.length ?? 0) > 0 &&
        draft.nodes.length >= 2 &&
        draft.edges.length >= 1;
      if (terminal && !sawSetView) {
        sawSetView = true;
        await emit(buildViewEvent(JSON.stringify({ detail: "standard", lens: "all" })));
      }
      if (!terminal) {
        // The true last round always marks exhaustion (a stop the graceful-partial
        // path handles), independent of the deadline nudge below.
        if (round === maxRounds - 1) exhausted = true;
        // Approaching the cap: inject a hard deadline ONCE so the model finishes in
        // its remaining turn(s) instead of idling another step. Fired earlier than
        // before (finishDeadlineRoundsLeft) because production data showed the model
        // dribbling one op per round for many rounds when the only exit was it
        // volunteering to stop — which is exactly what fails on a broad prompt.
        const roundsLeft = maxRounds - 1 - round;
        // Budget-aware deadline (2026-09-24): the per-request token and
        // wall-clock ceilings can bind long before the round-based deadline
        // fires (a slow model at ~20s/round reaches the 90s ceiling after
        // four rounds, before round 5's nudge). Projecting from the average
        // round so far: if at most one more round fits under either ceiling,
        // ask for everything NOW so that round is the finishing one instead of
        // the run being cut off mid-build.
        const doneRounds = round + 1;
        const elapsedMs = Date.now() - startedAt;
        const spentSoFar = ceilingTokens(acct.usage);
        const budgetTight =
          elapsedMs + (2 * elapsedMs) / doneRounds >= maxRequestMs ||
          spentSoFar + (2 * spentSoFar) / doneRounds >= maxRequestTokens;
        if ((roundsLeft <= finishDeadlineRoundsLeft || budgetTight) && !deadlineInjected) {
          deadlineInjected = true;
          convo.push({
            role: "user",
            content:
              "Finish the flow in THIS turn. Emit every remaining op in one batch — all missing nodes and edges, then suggest_followups and set_view — then END YOUR TURN with one closing sentence and no tool calls. Do not add one op and stop; a coarse but complete flow now beats a detailed one that never finishes.",
          });
        }
        continue;
      }
      // Terminal batch landed: fall through to the end-of-turn handling below.
    }

    // Model ended its turn. A cut-short draft (dropped ops / cut off) is vetoed
    // below, never repaired. Otherwise, on a presentable-but-invalid flow, inject
    // ONE repair round and continue.
    if (anyOps && !repaired && !cutShort()) {
      const result = validateFlow(draft);
      // Accuracy and language lints (flowFixes.ts) share the one repair round.
      // Generate: the full lint. Edit: language, plus accuracy traps THIS edit
      // introduced (2026-09-25), orphans included; the rest of the flow is the
      // user's own and may be deliberately unfinished, so pre-existing traps
      // and orphans stay.
      const lint = mode === "generate" ? lintGeneratedFlow(draft) : lintGeneratedFlow(draft, baseline());
      // A lint-only repair is optional polish: only when it fits comfortably
      // inside the budget, so it never turns a finished flow into a stop.
      const spentMs = Date.now() - startedAt;
      // Same weighting as the budget gate (cached input at ~10%), or a
      // many-round build never has "room" for the repair and its traps ship
      // unrepaired (2026-09-25 gate: 164k input, 162k of it cached).
      const spentTokens = ceilingTokens(acct.usage);
      const roomForLint = spentMs < maxRequestMs * 0.75 && spentTokens < maxRequestTokens * 0.75;
      if (!result.ok || (lint.length > 0 && roomForLint)) {
        repaired = true;
        repairPending = true;
        lintRepaired = result.ok;
        diagnostics.repaired = true;
        diagnostics.repairTraps = [...new Set(repairableTraps(draft, mode === "generate" ? null : baseline()).map((v) => v.trap))];
        if (lint.length) {
          console.log(`[agent] lint repair: ${lint.map((i) => i.kind).join(", ")}`);
        }
        await emit({ type: "status", message: "Checking the details…" });
        convo.push({
          role: "user",
          content: buildRepairTurn(JSON.stringify(draft), [
            ...(result.ok ? [] : result.errors),
            ...lint.map((i) => i.message),
          ]),
        });
        continue;
      }
    }
    break;
  }

  // A round timed out: what already reached the client counts, the build is
  // unfinished, and the route hands back the visitor's daily quota token.
  if (timedOut) {
    acct.timedOut = timedOut.phase;
    if (usesTools) exhausted = true;
    if (acct.anyOpsEmitted) anyOps = true;
    if (acct.responseText.trim()) anyText = true;
  }

  // One reply per turn (QA round 3: "make it instant" said the same thing
  // three times, one paragraph per round). A generate shows its intro and one
  // closing line; an edit shows its first prose only, so a later round's
  // recap never repeats it.
  // A forced draw whose round wrote no intro (tool_choice "required" often
  // yields calls only) still states the assumption it drew.
  if (diagnostics.forcedDraw && !forcedRoundSpoke && !pendingIntro && anyOps && draft.nodes.length > 0) {
    const title = draft.metadata.title?.trim() && !/^untitled flow$/i.test(draft.metadata.title.trim()) ? draft.metadata.title.trim() : fallbackTitleFromPrompt(req.prompt);
    // It still owes the walkthrough (principle 9); the closing question is
    // the R1 backstop below.
    const steps = walkthroughFromFlow(draft);
    await showProse(`We drew the most typical version: ${title}. Ask for a different one any time.${steps ? `\n\n${steps}` : ""}`);
    anyText = true;
  }
  // An intro that came late leads, but only when nothing was said live.
  // A late intro and walkthrough were already shown when their round ended
  // (see the round loop above).
  // R1, one question: a generate reply that already ends on its question (the
  // intro asked it) gets no second closing paragraph restating the flow.
  const askedAlready = mode === "generate" && /\?\s*$/.test(acct.responseText.trim());
  if (pendingClosing && (mode === "generate" || !acct.responseText.trim()) && !askedAlready) await showHeldProse(pendingClosing);
  // The search round's early prose, only when nothing later was said.
  if (searchRoundProse && !acct.responseText.trim()) {
    await showProse(searchRoundProse);
    anyText = true;
  }

  acct.rounds = roundsUsed;
  acct.timing.loopEnd();
  if (usesTools) {
    console.log(
      `[agent] generate: ${roundsUsed} round(s), ${draft.nodes.length}n/${draft.edges.length}e, ${Date.now() - startedAt}ms wall, dropped=${diagnostics.droppedOps}`,
    );
  }

  if (usesTools && anyOps) {
    // Graceful degradation: dropped ops or a build-cap stop should NOT throw away
    // an otherwise-valid flow. If what we built validates and has real structure
    // (>= 2 parties), SHOW it — with an honest caveat when it's incomplete —
    // instead of erroring out and charging for nothing. Only hard-error when
    // there is genuinely nothing presentable. (The daily spend cap + per-IP rate
    // limits remain the backstop; this just stops the all-or-nothing veto.)
    //
    // First prune dangling legs: an edge whose endpoint node never made it in (a
    // dropped add_node leaves its add_edge stranded) would otherwise fail
    // validation for the WHOLE flow. Dropping a couple legs should degrade to a
    // valid partial diagram, not kill it. Surface the count so the caveat is honest.
    const nodeIds = new Set(draft.nodes.map((n) => n.id));
    const keptEdges = draft.edges.filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target));
    const danglingPruned = draft.edges.length - keptEdges.length;
    if (danglingPruned > 0) {
      draft.edges = keptEdges;
      diagnostics.droppedOps = Math.max(diagnostics.droppedOps, danglingPruned);
    }
    // "Sources checked" lands on the canvas as a note, so it survives export.
    if (search?.sources.length) {
      const note = sourcesCheckedAnnotation(search.sources);
      if (note && !draft.annotations?.some((a) => a.id === note.id)) {
        draft = { ...draft, annotations: [...(draft.annotations ?? []), note] };
      }
    }
    draft = fillFallbackMetadata(draft, req);
    // Deterministic accuracy fixes for a fresh build (flowFixes.ts): no money on
    // messaging-only legs, honest country tags, no head count as an amount.
    if (mode === "generate") draft = fixGeneratedFlow(draft, req.prompt);
    // An edit: drop parties it left with no leg, and after a rail switch
    // anything still describing the old rail (QA round 3).
    else if (req.currentFlow) draft = fixEditedFlow(draft, req.currentFlow);
    draft = normalizeFlowRails(draft);
    // The chips this turn may offer (premise.ts finalFollowups): never the
    // viewer's country when the request pinned another, never a card-network
    // version of a non-card flow.
    if (draft.suggestedFollowups?.length) {
      // Never the choice the reader just made (a tapped "GCash wallet" chip
      // came back on the next reply, 2026-10-07 e2e QA).
      const kept = finalFollowups(draft.suggestedFollowups, { viewerLeak, flow: draft, prompt: req.prompt });
      draft = { ...draft, suggestedFollowups: withoutChosen(kept, req.prompt, req.currentFlow?.suggestedFollowups) };
    }
    // Determinism pass: canonical lane order + dense 1..n ordinals, so the same
    // scenario lands on the same stage no matter how the model phrased its ops.
    draft = normalizeFlowStructure(draft);
    const result = validateFlow(draft);
    const presentable = result.ok && result.flow.nodes.length >= 2 && result.flow.edges.length >= 1;
    if (presentable) {
      // Record the (possibly partial) flow for the conversation log.
      acct.flow = result.flow;
      await emit({ type: "flow", flow: result.flow });
      // Honest caveat for a presentable-but-partial flow (truncationCaveat owns the
      // combination + wording). Pass our own CUT_SHORT_STOPS.has(...) result.
      const caveat = truncationCaveat({
        droppedOps: diagnostics.droppedOps,
        // A timed-out round is a hard cut (the model was mid-build), not a
        // "large flow" hitting the build limit.
        stopReasonCutShort: CUT_SHORT_STOPS.has(diagnostics.stopReason ?? "") || !!timedOut,
        exhausted: exhausted && !timedOut,
        cutShort: cutShort(),
        nodes: result.flow.nodes.length,
        edges: result.flow.edges.length,
      });
      // Never a silent diagram (2026-10-01 audit): no prose came through, so
      // say what we drew and the first assumption on the canvas.
      if (!acct.responseText.trim()) await showProse(silentDiagramNote(result.flow, mode === "edit" ? "edit" : "generate", mode === "edit" ? undefined : premiseNote(req.prompt)?.lead));
      // R1 backstop (2026-10-02): a generate reply that asked nothing, while
      // its first two follow-ups are a pair of options, gets the question
      // those options answer ("Which fits: a bank deposit, or cash pickup?").
      // An edit that changed the flow too (2026-10-04 trial: 2 of 3 "the FBO
      // is at a different bank" edits closed on a statement); its chips are
      // this turn's own (the draft starts without the old ones).
      if ((mode === "generate" || (mode === "edit" && anyOps)) && !/\?/.test(acct.responseText)) {
        // An edit asks only its own chips' question; a generate always ends
        // on one (its chips, else its main assumption, else the payout party).
        const question = fallbackQuestion(result.flow, { chipsOnly: mode === "edit" }).trim();
        if (question) await showProse(question);
      }
      if (caveat) await emit({ type: "text", delta: `\n\n${caveat}` });
      // Language guard backstop: non-English text survived (no room for the
      // repair round, or the repair missed some). Say so plainly rather than
      // ship a partly non-English diagram as if nothing happened.
      if (languageDrift(result.flow)) {
        console.warn(JSON.stringify({ evt: "agent_language_drift", model: acct.model ?? model }));
        acct.responseText += `\n\n${LANGUAGE_DRIFT_NOTE}`;
        await emit({ type: "text", delta: `\n\n${LANGUAGE_DRIFT_NOTE}` });
      }
      // Accuracy backstop (2026-09-25): a repairable trap that survived the
      // one repair round (or had no room for it) is flagged in plain English,
      // never shipped silently. On an edit, only traps this edit introduced.
      const flag = trapFlagNote(
        repairableTraps(result.flow, baseline()),
        result.flow,
      );
      if (flag) {
        console.warn(JSON.stringify({ evt: "agent_trap_flag", model: acct.model ?? model }));
        acct.responseText += `\n\n${flag}`;
        await emit({ type: "text", delta: `\n\n${flag}` });
      }
      if (result.flow.suggestedFollowups?.length) {
        await emit({ type: "followups", followups: result.flow.suggestedFollowups });
      }
    } else if (timedOut) {
      // The provider stalled and what was drawn is not a valid diagram: the
      // client takes the unfinished drawing down. A stall is transient, so
      // the client may retry.
      await emit({ type: "error", message: timeoutCopy({ midDiagram: acct.anyOpsEmitted }), retryable: true });
    } else {
      // Genuinely nothing usable — keep the honest error.
      await emit({
        type: "error",
        message: exhausted
          ? "We couldn't finish this diagram in time. Try again, or ask for one part of the flow at a time."
          : result.ok && diagnostics.droppedOps === 0
            ? "The diagram came out too thin to show. Try again with a little more detail."
            : "We couldn't put this diagram together. Try again, or ask for one part of the flow at a time.",
        // A build that ran out of time or came out broken is not a transient
        // glitch: a silent client re-run costs the user another minute and
        // draws a different flow (2026-09-24 beta: the wire re-run invented a
        // second correspondent and its prose was glued onto the first run's).
        // Tell the client not to retry it on its own.
        retryable: false,
      });
    }
  } else if (usesTools && timedOut) {
    // Nothing was drawn before the provider stalled.
    await emit({ type: "error", message: timeoutCopy(), retryable: true });
  } else if (usesTools && cutShort()) {
    // A build run where NOTHING applied — every tool call failed parseOp, or the
    // stream was cut off before any op landed. Ending silently here reads as a
    // clean success in the client; surface the same honest error the
    // nothing-presentable path uses.
    await emit({
      type: "error",
      message:
        diagnostics.droppedOps > 0
          ? "We couldn't put this diagram together. Try again, or ask for one part of the flow at a time."
          : "This was cut short before we could draw anything. Try again, or ask for one part of the flow at a time.",
    });
  } else if (!usesTools && timedOut && !anyText) {
    await emit({ type: "error", message: timeoutCopy(), retryable: true });
  } else if (!usesTools) {
    // Prose finalize (explain / critique). Every guard above is gated on usesTools,
    // so before this branch existed a prose run had NO finalize at all: a critique
    // that streamed nothing, or was cut off mid-sentence, ended as a clean success.
    // Blank panel under a spinner, run logged outcome "success", and the whole
    // completion budget billed at output rate with nothing to show for it.
    //
    // That was unreachable while critique ran on gpt-4.1-mini (a few hundred prose
    // tokens against a 20k cap). It became reachable the moment critique moved to
    // gpt-5, whose hidden reasoning tokens are spent FIRST out of that same budget.
    // Refuse honestly instead of returning a confident blank.
    const proseCutShort = CUT_SHORT_STOPS.has(diagnostics.stopReason ?? "") || !!timedOut;
    if (!anyText) {
      await emit({
        type: "error",
        message: proseCutShort
          ? "The answer was cut off before any of it came through. Try again, or ask about one part of the flow at a time."
          : "We came back with an empty answer. Try again, or ask about one part of the flow at a time.",
      });
    } else if (proseCutShort) {
      // Partial answer: show it, but never as a finished one. Mirrors the honest
      // caveat the diagram path appends to a presentable-but-partial flow.
      const caveat =
        "⚠ This answer was cut off before it finished, so the last point may be incomplete. Try again, or ask about one part of the flow at a time.";
      acct.responseText += `\n\n${caveat}`;
      await emit({ type: "text", delta: `\n\n${caveat}` });
    }
  }
  // Silent-failure fix: when the model produced NOTHING usable — zero ops AND no
  // prose — emit a visible error so the client shows an explanation instead of a
  // blank canvas with no context. This is the P0 fix from the 2026-07-03 Claude
  // review: "no excuse for shipping nothing silently."
  //
  // Critically gated on !anyText: a zero-op run that DID stream prose is an
  // intentional conversational reply (in-voice refusal, redirect, or clarifying
  // question) — that prose is the answer, so slapping a "couldn't parse the
  // request, try rephrasing" error under it is wrong and makes a graceful decline
  // read as a crash. Only the truly silent run (no ops, no words) is an error.
  if (usesTools && !anyOps && !anyText && !timedOut) {
    await emit({
      type: "error",
      message:
        "We couldn't turn this into a diagram. Try rephrasing, or say who pays whom and how the money moves.",
    });
  }
  // else: prose answer (refusal / clarification / explain) — text already streamed.

  // Coherence (2026-09-25): a reply that says the diagram was corrected or
  // updated on a turn that applied no ops gets one plain line saying so.
  if (usesTools && !anyOps && anyText && claimsDiagramChange(acct.responseText)) {
    acct.responseText += `\n\n${NO_CHANGE_NOTE}`;
    await emit({ type: "text", delta: `\n\n${NO_CHANGE_NOTE}` });
  }

  // Operator vs overseer in the reply itself (release gate 2026-09-26: "the
  // Bank of Canada operates Lynx"). Prose already streamed can't be taken
  // back, so a wrong claim gets one plain correction line.
  const corrections = operatorCorrections(acct.responseText);
  if (corrections.length) {
    const line = `Correction: ${corrections.join(" ")}`;
    acct.responseText += `\n\n${line}`;
    await emit({ type: "text", delta: `\n\n${line}` });
  }

  // English-only backstop (2026-09-25): a non-English prompt gets one polite
  // line saying we answer in English, if the model didn't already say so.
  if (promptLanguage !== "en" && (anyText || anyOps) && !/\bin English\b/i.test(acct.responseText)) {
    const sep = acct.responseText.trim() ? "\n\n" : "";
    acct.responseText += `${sep}${ENGLISH_ONLY_NOTE}`;
    await emit({ type: "text", delta: `${sep}${ENGLISH_ONLY_NOTE}` });
  }

  if (timedOut) diagnostics.stopReason = `timeout: ${timedOut.phase}`;
  if (search) {
    diagnostics.webSearch = search.diagnostics;
    acct.searchUsd += search.diagnostics.usd;
    // No appended attribution: the model names its one source in its own
    // closing line, and the "Sources checked" note lists the hosts. A canned
    // "Based on {first host} guidance" sentence was dropped after the
    // 2026-10-02 bench: it landed after the R1 question, doubled the model's
    // own clause, and credited hosts the diagram never used (BIS for an
    // Indonesian supplier wire).
  }
  await emit({ type: "done", provider: "openai", model: acct.model ?? model, usage, diagnostics });
}
