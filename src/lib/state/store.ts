import { normalizeFlowStructure } from "@/lib/schema/normalize";
import { chipClick, type ChipKey } from "./layerChips";
import { create } from "zustand";
import { nanoid } from "nanoid";
import { applyOp, emptyFlow, type FlowOp } from "@/lib/schema/ops";
import { validateFlow } from "@/lib/schema/validate";
import { isMobileNow } from "@/lib/state/useIsMobile";
import {
  upsertSlot,
  writeMyFlows,
  clearMyFlows as clearMyFlowsStorage,
  type SavedFlow,
} from "@/lib/flows/myflows";
import type { FlowOfFunds, FollowUp } from "@/lib/schema/flow";
import type { Capability, StreamEvent } from "@/lib/agent/types";
import { isLayerRequest, isNewTopic, mentionsOwnStack, paymentFamilies } from "@/lib/agent/signals";
import { track } from "@/lib/analytics";
import { trackDiagramRendered, trackFirstEdit } from "@/lib/analytics-funnel";
import { isOptedOut } from "@/lib/analytics-optout";
import { internalRequestHeaders } from "@/lib/analytics-context";
import { currentShareRef } from "@/lib/share-ref";
import { getTurnstileToken } from "@/lib/turnstile-client";
import { appendAssistantDelta } from "@/lib/state/textStream";
import { RUN_IN_PROGRESS_CODE } from "@/lib/agent/concurrency";
import { advanceAside, reduceThinking, startThinking, type ThinkingEvent, type ThinkingRun } from "@/lib/thinking/narration";

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  meta?: string;
  isError?: boolean;
};

type Selected = { kind: "node" | "edge"; id: string } | null;
export type StudioSelected = Selected;

/** How much information the diagram shows. The dial. */
export type DetailLevel = "overview" | "standard" | "full";

/** Which spatial layout the canvas renders. "map" = the dagre left-to-right
    graph (the default, compact view); "lanes" = the party-swimlane view (each
    party in its own horizontal lane, a sequence-diagram feel for beginners);
    "timeline" = the time-axis view (each leg placed by its settlement timing, so
    "feels instant" legs cluster left and where money actually settles sits
    right). */
export type ViewMode = "map" | "lanes" | "timeline";

/** Runtime allow-list for ViewMode, so an AI-driven `view` event can be validated
    against the same set the UI uses before it touches the canvas layout. */
const VIEW_MODES = new Set<ViewMode>(["map", "lanes", "timeline"]);

/** Runtime allow-lists for the OTHER AI-driven `view` event fields. SSE frames
    are JSON.parse-cast (not schema-validated), so a misbehaving provider can put
    ANY string in detail/lens/focus; each must pass the same set the UI offers
    before it touches the canvas — a bad value leaves the current view alone.
    "custody" is the "where it sits" lens (see FlowLens below and
    lib/diagram/layout.ts buildEdges for what it focuses). */
const DETAIL_LEVELS = new Set<DetailLevel>(["overview", "standard", "full"]);
const FLOW_LENSES = new Set<string>(["all", "money", "message", "exception", "custody", "settlement", "ledger"]);
/** Legend bucket keys — keep in lockstep with legendCategory()/EDGE_LEGEND in
    lib/diagram/layout.ts. An unknown focus key would isolate a category no leg
    matches, and visibleEdges would then render an EMPTY leg set (a hidden
    diagram) — exactly what this guard exists to prevent. */
const FOCUS_KEYS = new Set<string>(["auth", "settlement", "fee", "refund", "message"]);

export type PopoverId = "detail" | "export" | "developer" | "info" | "library" | null;

/** Story lens for focus+context (matches layout.ts FlowLens structurally). "all"
    shows the whole flow; money/message/exception trace one complete story,
    dimming the rest. "custody" is the "where it sits" lens: money legs touching
    a treasury node stay bright (where value actually rests between hops) and
    everything else dims to context. A lens change never re-runs layout. */
export type FlowLens = "all" | "money" | "message" | "exception" | "custody" | "settlement" | "ledger";

/** A diagram opens on All (PRODUCT principle 2: progressive disclosure), so
    its key mechanism and every holder's "Holds" line show at once; the Money,
    Messages and Settlement lenses narrow it. Loading from My flows, opening a
    shared link in the studio, undo and Start over all use this; only a view
    the model or the reader chose (set_view, a saved session) differs.
    2026-10-07 e2e QA: these opened on Money + Settlement and hid messages. */
export const DEFAULT_LAYERS: readonly FlowLens[] = ["all"];

/** Store fields for a layer set. `lens` stays the single-lens summary the
    agent, export and analytics read ("all" when several layers are showing);
    `layers` is the full set the canvas dims by. */
export function layerState(set: FlowLens | readonly FlowLens[]): { lens: FlowLens; layers: FlowLens[] } {
  const list = typeof set === "string" ? [set] : [...set];
  const layers: FlowLens[] = !list.length || list.includes("all") ? ["all"] : [...new Set(list)];
  return { lens: layers.length === 1 ? layers[0] : "all", layers };
}

type StudioState = {
  messages: ChatMessage[];
  flow: FlowOfFunds | null;
  followups: FollowUp[];
  /** The diagram this tab's assistant last drew or edited (a generate or edit
      turn that changed the canvas), with the capability that did it. The
      "Is this right?" prompt (FlowRating) asks about exactly this diagram, so a
      loaded example, a shared link or a restored session never triggers it.
      Not persisted: a reload is not "a diagram just finished". */
  lastDrawn: { flowId: string; capability: Capability } | null;
  selected: Selected;
  busy: boolean;
  /** Live phase of the in-flight agent turn ("Thinking…", "Drawing the flow…").
      Driven by `status` SSE events; null when idle. Read by the canvas overlay
      so a long thinking phase never reads as a frozen screen. */
  statusMessage: string | null;
  /** Live narration state for the in-flight agent turn (lib/thinking): the
      parties and legs that have actually streamed in, the latest beat, and the
      aside on screen. Null when idle and during a local seed replay. */
  thinking: ThinkingRun | null;
  /** Move the waiting aside to the slot `key` (idempotent per key). Called by
      the waiting surfaces on their clock tick. */
  advanceAside: (key: string, reducedMotion: boolean) => void;
  provider: "fixture" | "openai" | null;
  /** Set when live generation is unavailable — OpenAI quota exhausted, the daily
      AI budget cap was hit, or a provider outage. Drives a calm "live paused"
      banner that points users at templates + editing (which need no AI call).
      Cleared on the next successful turn. */
  paused: boolean;
  history: FlowOfFunds[];
  detail: DetailLevel;
  /** Spatial layout of the canvas — the map (dagre) or the party-swimlane view.
      Persisted/restored like `detail`; reset to "map" whenever a new flow loads
      so a fresh diagram always opens in the familiar compact view. */
  viewMode: ViewMode;
  /** UI surfaces — in the store so selection and popovers can stay mutually
      exclusive without setState-in-effect gymnastics. */
  popover: PopoverId;
  chatOpen: boolean;
  legendOpen: boolean;
  /** Mobile reading mode: "steps" = the vertical leg list (StepView), "diagram"
      = the spatial swimlane. Mobile-only (the Map/Steps toggle); desktop ignores
      it via the isMobile gate and always renders the canvas. */
  mobileView: "diagram" | "steps";
  /** On-canvas legend filter: isolate ONE leg category (a legendCategory key —
      settlement, auth, fee, refund, message) or null = show all. Composes on
      top of the detail dial's edge filtering. Reset to null whenever a new flow
      is generated/loaded so a fresh diagram opens showing everything. */
  edgeFilter: string | null;
  /** Story lens (money / message / exception) for focus+context — dims the legs
      outside the chosen story instead of removing them, so the full flow still
      reads. Composes with edgeFilter. "all" = no lens. Reset with a new flow. */
  lens: FlowLens;
  /** The active layer set (layer chips). Shift-click adds a layer, a plain
      click isolates one, "all" resets. Always kept in step with `lens`. */
  layers: FlowLens[];
  /** Time tags on the arrows (the Timing chip). A display overlay only. */
  timing: boolean;
  /** Layer chip click: plain isolates, `add` (shift or More menu) toggles.
      See lib/state/layerChips.ts. */
  chipClick: (key: ChipKey, add: boolean) => void;
  /** Arrival focus for a glossary "See it move" deep link: while set, buildEdges
      dims every leg except the target element's so the eye lands on the right
      leg. Cleared on the FIRST interaction (any select, lens/legend/detail/view
      change, or a new flow) — a one-beat landing cue, not a mode. */
  arrivalFocus: Selected;
  /** Guided walkthrough: when non-null, the index into the ordinal-sorted
      detail-visible legs that is currently spotlit. The canvas dims every other
      leg (same buildEdges focus the glossary deep-link uses) and a caption card
      shows the leg's plain-English description with Back/Next. Null = off.
      Cleared by a new flow, a detail change, or any explicit select. */
  walkStep: number | null;
  startWalk: () => void;
  stepWalk: (delta: number) => void;
  endWalk: () => void;
  /** Named save slots, persisted locally. Hydrated in startSessionPersistence. */
  myFlows: SavedFlow[];
  /** True for ~1.5s after a save — drives the "saved ✓" affordance. */
  savedFlash: boolean;
  /** Transient line shown after an export lands (e.g. the "nice — you made a
      thing" nudge with the contact email). Null when nothing is showing. */
  exportToast: string | null;
  /** Show a transient export toast; auto-clears after ~6s so a reader has time
      to catch the email. Re-firing resets the timer. */
  flashExportToast: (message: string) => void;
  setPopover: (popover: PopoverId) => void;
  setChatOpen: (open: boolean) => void;
  /** Text to place IN the chat composer without sending (e.g. an unproven
      ?q= handoff, security review M1). ChatDock consumes and clears it. */
  composerPrefill: string | null;
  setComposerPrefill: (text: string | null) => void;
  setLegendOpen: (open: boolean) => void;
  setMobileView: (v: "diagram" | "steps") => void;
  setEdgeFilter: (key: string | null) => void;
  setLens: (lens: FlowLens) => void;
  setArrivalFocus: (focus: Selected) => void;
  saveMyFlow: () => void;
  deleteMyFlow: (slotId: string) => void;
  clearMyFlows: () => void;
  /** Load a complete validated flow (template, JSON import) with undo. */
  loadFlow: (flow: FlowOfFunds, note?: string) => void;

  send: (prompt: string, capability?: Capability) => Promise<void>;
  /** Stop the in-flight generation (tool turns roll back). Safe to call when
      idle. */
  stop: () => void;
  select: (selected: Selected) => void;
  /** What a click on a party or arrow opens: a plain explanation first
      ("explain"), with editing one button away ("edit"). select() always resets
      to "explain"; adding a party or connection opens straight into "edit". */
  inspectMode: "explain" | "edit";
  setInspectMode: (mode: "explain" | "edit") => void;
  /** Owner-only QA view (?debug=1 with a valid admin cookie): shows model,
      token counts and internal provenance tiers. Always false for visitors. */
  debug: boolean;
  setDebug: (debug: boolean) => void;
  setDetail: (detail: DetailLevel) => void;
  setViewMode: (viewMode: ViewMode) => void;
  undo: () => void;
  setNodePosition: (id: string, position: { x: number; y: number }) => void;
  clear: () => void;
  /** Direct-manipulation edits — same op vocabulary the agent uses, with undo. */
  addParty: () => void;
  connectParties: (source: string, target: string) => void;
  hideOtherLayers: boolean;
  setHideOtherLayers: (hide: boolean) => void;
  editNode: (id: string, patch: Record<string, unknown>) => void;
  editEdge: (id: string, patch: Record<string, unknown>) => void;
  removeSelected: () => void;
  setTitle: (title: string) => void;
};


/** Anonymous, client-generated session id sent with each /api/agent request so
    the operator can group a visitor's questions in the conversation log (beta
    usage review). It is NOT an account and is tied to no name or email — just a
    random id.

    Stored in sessionStorage (per-tab), NOT localStorage: a new tab / fresh visit
    / next person on a shared device gets a fresh anonymous id, so one person's
    logged questions are never grouped under (or attributed to) another's. It
    survives an in-tab reload and "Start over" (which only wipes the session
    snapshot under fof-native-session-v1). Best-effort: if storage is unavailable
    we mint a per-load id so a request still carries one. */
const SESSION_ID_KEY = "fof-native-session-id-v1";
let memSessionId: string | null = null;
export function getSessionId(): string {
  if (memSessionId) return memSessionId;
  try {
    const existing = sessionStorage.getItem(SESSION_ID_KEY);
    if (existing) {
      memSessionId = existing;
      return existing;
    }
    const fresh = `s_${nanoid(16)}`;
    sessionStorage.setItem(SESSION_ID_KEY, fresh);
    memSessionId = fresh;
    return fresh;
  } catch {
    // sessionStorage blocked (private mode / SSR) — fall back to a per-load id.
    memSessionId = `s_${nanoid(16)}`;
    return memSessionId;
  }
}

/** True when a failure means live generation is unavailable (quota/cap/outage),
    as opposed to a one-off glitch. Drives the `paused` banner + template nudge.
    Checks both the HTTP status (503 daily cap) and the mid-stream provider error
    text (OpenAI 429 `insufficient_quota`, or an explicit "paused" message). */
export function looksPaused(status: number | null, message: string | null): boolean {
  if (status === 503) return true; // app daily-budget cap
  const m = (message ?? "").toLowerCase();
  return (
    m.includes("insufficient_quota") ||
    m.includes("quota") ||
    m.includes("exceeded your current quota") ||
    m.includes("generation is paused") ||
    m.includes("diagrams are paused") ||
    m.includes("daily ai budget") ||
    m.includes("daily generation limit") ||
    // Anthropic org spend cap leaks this phrasing if raw text ever reaches the
    // client ("You have reached your specified API usage limits. You will
    // regain access on …"). Backstop the server-side sanitize in providerError.ts.
    m.includes("usage limit") ||
    m.includes("regain access") ||
    m.includes("credit balance")
  );
}

/** Map a failed agent HTTP response to a calm, on-brand message a non-technical
    tester can act on. Raw status codes, stack traces, and provider internals
    never reach the chat. The server already writes friendly copy for the
    spend-protection statuses (429 rate-limit, 503 daily cap, 413 too-large), so
    we trust its text there; everything else gets a reassuring fallback that
    still points at a way forward. */
function friendlyHttpError(status: number, serverError: string | null): string {
  switch (status) {
    case 401:
      // Cookie expired mid-session — they're inside the app, so "unlock first"
      // is confusing. Tell them to reload, which routes through the gate.
      return "Your session timed out. Refresh the page to unlock the studio again. Your work is saved.";
    case 403:
      // Bot check / same-origin guard. For a real user in the studio this is a
      // failed or expired Turnstile challenge — a refresh mints a fresh token.
      return serverError ?? "The security check didn't pass. Refresh the page and try again.";
    case 429:
      // "Going a bit fast" — server already phrases this kindly; keep its copy.
      return serverError ?? "Too many requests in a short time. Wait a moment and try again.";
    case 503:
      // Honest daily-cap message comes from the server; keep it verbatim.
      return serverError ?? "New diagrams are paused for today. Saved flows, editing and sharing still work. Try again tomorrow.";
    case 413:
      return serverError ?? "That request is too large. Try a shorter prompt or a simpler flow.";
    case 400:
      // A nonsense / un-renderable ask: soft, plain, never a hard error.
      return "That request couldn't be turned into a diagram. Try rephrasing it.";
    default:
      if (status >= 500)
        return "The studio ran into a problem on our end. Try again in a moment.";
      return "That didn't go through. Try again.";
  }
}

/** A content edit over an audited seed means the canvas no longer matches the
    template — the exhibit footer must stop claiming operator-source grounding.
    Layout moves and retitles are presentation, not content, and stay exempt.

    Exported so the unit tests can assert the one invariant this product cannot
    get wrong: the instant an audited template is reshaped, sourceProvenance()
    must stop calling it grounded, on the badge AND in the exported footer. */
export const withEditedSource = (flow: FlowOfFunds): FlowOfFunds =>
  flow.metadata.source === "seed"
    ? { ...flow, metadata: { ...flow.metadata, source: "user-edited" as const } }
    : flow;

/** A HAND edit (element editor, add party, connect, delete) changes the
    diagram's authorship whatever it started as: an AI-drawn flow the user has
    corrected is no longer only "Drawn by AI", so the header badge reads
    "Edited" (2026-10-01 audit: a rename left it on "Drawn by AI"). Agent ops
    keep using withEditedSource, so an AI edit of an AI flow stays AI. */
export const withHandEditedSource = (flow: FlowOfFunds): FlowOfFunds =>
  flow.metadata.source === "user-edited"
    ? flow
    : { ...flow, metadata: { ...flow.metadata, source: "user-edited" as const } };

/** Merge a `metadata.provenance = "user-edited"` stamp into an element patch,
    preserving any existing element metadata (emoji, source URL, overrides). The
    op reducer shallow-merges `set`, so the WHOLE metadata object is rebuilt here
    rather than left for it to clobber. Read back by elementProvenance() to flip a
    once-verified seed element to AI-inferred after a hand edit. */
const stampElementEdited = (
  existing: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
): Record<string, unknown> => {
  const mergedMeta = {
    ...(existing ?? {}),
    ...((patch.metadata as Record<string, unknown> | undefined) ?? {}),
    provenance: "user-edited",
  };
  return { ...patch, metadata: mergedMeta };
};

/** Appended when a new diagram replaced the one on the canvas. */
export const NEW_DIAGRAM_NOTE = "We started a new diagram for this. Undo brings back the previous one.";

/** Module-level abort plumbing — function values don't belong in zustand state. */
let activeAbort: AbortController | null = null;
let abortReason: "user" | "stalled" | null = null;
/** Auto-clear timer for the transient post-export toast (flashExportToast). */
let exportToastTimer: ReturnType<typeof setTimeout> | null = null;
// No-event timeout. A generate turn can reason silently for 60-90s before the
// first leg lands; the server sends ~10s heartbeats (openai.ts) to keep this
// from firing on a healthy run. This is the BACKSTOP for when heartbeats are
// delayed (a slow upstream connect before the heartbeat starts) — generous on
// purpose so a thinking model is never mistaken for a dead stream. A genuinely
// dead stream still surfaces, just a bit later. (Was 45s, which guillotined
// valid long generations.)
const WATCHDOG_MS = 120_000;

/**
 * Would "New diagram" throw away something the user can't get back?
 *  - an unedited library template (source "seed") can be reopened from the
 *    library, so only the user's own questions on it count as work;
 *  - any other diagram counts unless an identical copy is in My flows;
 *  - an empty canvas (for example after a refused first prompt) has nothing
 *    worth confirming.
 */
export function hasUnsavedWork(s: {
  flow: FlowOfFunds | null;
  messages: ChatMessage[];
  myFlows: SavedFlow[];
}): boolean {
  const { flow } = s;
  if (!flow) return false;
  const userTurns = s.messages.filter((m) => m.role === "user").length;
  if (flow.metadata.source === "seed") return userTurns > 1;
  const current = validateFlow(flow);
  const snapshot = JSON.stringify(current.ok ? current.flow : flow);
  return !s.myFlows.some((slot) => slot.flow.id === flow.id && JSON.stringify(slot.flow) === snapshot);
}

// What a reader asks about a step: what happens, why, what is, whether money
// moves. "Does the money actually move" names a verb the edit check knows.
const STEP_QUESTION =
  /\b(?:what happens|what(?:'s| is| are| does| do)|why|when does|who (?:holds|pays|sends|gets|keeps)|(?:does|do|did) (?:any |the )?(?:money|funds|cash|value)(?: \w+)? (?:actually |really )?(?:move|go|leave|settle|change hands)|is (?:any |the )?money (?:actually |really )?(?:moving|moved))\b/i;
// An instruction to change the diagram somewhere in the message: an edit verb
// at the start, after punctuation, or after a request phrase. Bare "move" only
// counts with an object ("move step 3", "move it"), never "does money move".
const EDIT_INSTRUCTION =
  /(?:^|[.;:!?,]\s*|\b(?:and|then|also|please|pls|not|can you|could you|would you|let's|lets|should we|we should|i want to|i'd like to|i need to)\s+)(?:add|remove|rename|change|swap|insert|delete|retitle|relabel|reroute|update|split|merge|move (?:it|them|this|that|step|leg|the (?:\w+ )?(?:box|node|party|leg|step|arrow)))\b/i;

/** True for a question about the diagram's steps, with no edit instruction in it. */
export function isStepQuestion(prompt: string): boolean {
  const p = prompt.trim();
  if (!p || /^what if\b/i.test(p)) return false;
  return STEP_QUESTION.test(p) && !EDIT_INSTRUCTION.test(p);
}

/** True when `prompt` is one of the suggestion chips the current diagram
    offered (its follow-ups), tapped or typed word for word. */
export function isOwnFollowup(prompt: string, followups: ReadonlyArray<Pick<FollowUp, "prompt" | "label">>): boolean {
  const said = prompt.trim().toLowerCase();
  return !!said && followups.some((f) => f.prompt.trim().toLowerCase() === said || f.label?.trim().toLowerCase() === said);
}

/**
 * The capability a prompt runs as. With `followups` (the chips the diagram on
 * screen offered), a chip is about THAT diagram (2026-10-07 e2e QA: tapping
 * "Show the settlement between the banks" on a remittance ran as a generate
 * and replaced the diagram): it is answered, edited or re-viewed, never a new
 * diagram. The model can still start one (start_new_diagram) when the chip
 * really names another payment.
 */
export function inferCapability(prompt: string, flow: FlowOfFunds | null, followups?: ReadonlyArray<Pick<FollowUp, "prompt" | "label">>): Capability {
  const cap = inferFromWords(prompt, flow);
  if (cap === "generate" && flow && isOwnFollowup(prompt, [...(followups ?? []), ...(flow.suggestedFollowups ?? [])])) return "edit";
  return cap;
}

function inferFromWords(prompt: string, flow: FlowOfFunds | null): Capability {
  if (!flow) return "generate";
  if (/^(critique|review|check|audit|stress)/i.test(prompt)) return "critique";
  // A DIFFERENT payment than the one on the canvas (QA round 3: "pay a
  // supplier in Vietnam" after an e-Transfer, "how does payroll work?" after a
  // wire) is a new diagram, even when it is phrased as a question ("how does
  // money move when I tap my card?" used to hit the edit verb "move").
  // isNewTopic itself leaves edits ("change the rail to FedNow", "add a
  // USDC leg"), transforms ("make it instant"), definitions, comparisons with
  // the canvas and operator reshapes alone. The old diagram stays one undo
  // away (send() pushes it onto the history).
  if (isNewTopic(prompt, flow)) return "generate";
  // A question about a step on the canvas is answered, not drawn: "In step 3,
  // from RBC to TD, what happens, and does money actually move?" used to hit
  // the edit verb "move" below, ran as an edit that drew nothing, and was
  // logged as refused. Checked before the edit verbs; an actual instruction in
  // the same message ("why is it Visa? Change it to Mastercard") still edits.
  if (isStepQuestion(prompt)) return "explain";
  // Edit intent outranks question-shaped openings: "What if we add a refund
  // leg?" must reach the tools, not get answered in prose.
  if (/\b(add|remove|rename|change|swap|insert|delete|retitle|relabel|reroute|update|move|split|merge)\b/i.test(prompt))
    return "edit";
  // "What if it's a debit card?" asks for the variant drawn, not a lecture
  // (QA round 3: a prose answer about Visa Debit on a Canadian flow). The
  // model reshapes it, or starts a new diagram when it is another payment.
  if (/^what if\b/i.test(prompt) && paymentFamilies(prompt).size) return "edit";
  if (/^(explain|what|why|how|who|describe|tell|walk|narrate)/i.test(prompt)) return "explain";
  if (/\b(new flow|start over|from scratch|instead show|generate a)\b/i.test(prompt))
    return "generate";
  // An OPERATOR reshaping the loaded flow onto THEIR stack is an EDIT, even when
  // the sentence opens with a scene-setting verb ("Draw our stack with Column as
  // our sponsor bank", "Show our program, Peoples Trust is the issuer", "Map our
  // setup onto this"). Without this branch those fall to the generate check
  // below, and generate is total destruction: send() nulls the canvas, seeds a
  // brand-new flow id, and tells the model to build from scratch without
  // referencing the old parties. Every node id, every edge id, and the whole
  // layout are reissued — which is exactly what the surgical-ops doctrine in
  // prompt.ts ("Reshape through ops, never a redraw") exists to protect. The
  // detection is the SHARED one from @/lib/agent/signals, the same predicate the
  // scope gate and the system prompt key off, so the three can never drift.
  // Placed AFTER the explicit new-flow check above, so "start over" / "from
  // scratch" / "new flow" still escape to a genuine regenerate.
  if (mentionsOwnStack(prompt)) return "edit";
  // A deeper layer of the payment on screen ("Show the settlement between the
  // banks", "Show how the float gets topped up") is an edit of that diagram,
  // not a new one, though it opens with "Show" (signals.ts isLayerRequest).
  if (isLayerRequest(prompt, flow)) return "edit";
  // A prompt that OPENS with a "draw me a new diagram" verb is a fresh
  // generation, not an edit of the current canvas — even when a flow already
  // exists. This catches the frankenflow repro ("Show a US ACH payroll…" typed
  // after an Interac flow was generated): without it, the second ask fell to the
  // `edit` default and was built on top of the first flow, mixing both diagrams.
  // Placed AFTER the edit-verb check so "add/change/move…" stay edits; these
  // scene-setting verbs only win when no edit verb is present.
  if (/^(show|draw|generate|create|diagram|map|build|visuali[sz]e|illustrate|model|sketch)\b/i.test(prompt))
    return "generate";
  return "edit";
}

/** The opening density when a flow is loaded. The diagram is the deliverable:
    on desktop a flow always opens at "standard" showing the real network, no
    matter how many nodes or edges it has (density is managed with lanes,
    sequence numbers, and hierarchy, not by hiding information). "Simple"
    (overview) remains a reading choice via the detail dial or the 1/2/3 keys
    (setDetail), never the hidden default. */
function smartDetail(_flow: FlowOfFunds): DetailLevel {
  // On a phone, still open at the leanest level — overview nodes are ~half the
  // width of standard ones, so the diagram fits the screen far better. Users
  // can bump the detail dial up.
  return isMobileNow() ? "overview" : "standard";
}

export const useStudio = create<StudioState>((set, get) => ({
  hideOtherLayers: true,
  setHideOtherLayers: (hideOtherLayers) => set({ hideOtherLayers }),
  messages: [],
  flow: null,
  followups: [],
  lastDrawn: null,
  selected: null,
  busy: false,
  statusMessage: null,
  thinking: null,
  advanceAside: (key, reducedMotion) =>
    set((s) => {
      if (!s.thinking) return {};
      const next = advanceAside(s.thinking, key, reducedMotion);
      return next === s.thinking ? {} : { thinking: next };
    }),
  provider: null,
  paused: false,
  history: [],
  // Mobile opens lean so a shared-link first paint fits the screen instead of
  // overflowing (see smartDetail / FlowCanvas).
  detail: isMobileNow() ? "overview" : "standard",
  // Open in the familiar compact map; the swimlane view is one toggle away.
  viewMode: "map",
  popover: null,
  chatOpen: true,
  // Legend starts COLLAPSED everywhere (tier discipline: it's a pill until
  // asked for). The FlowCanvas legend pill makes expanding it one click, and
  // setLegendOpen honors whatever the user chooses from there.
  legendOpen: false,
  // The phone opens on the full-bleed canvas (a vertical layout with the
  // other layers hidden, so it reads at phone width); the Steps list opens as
  // a bottom sheet from the prompt bar or the top bar.
  mobileView: "diagram",
  edgeFilter: null,
  ...layerState(DEFAULT_LAYERS),
  arrivalFocus: null,
  myFlows: [],
  savedFlash: false,
  exportToast: null,

  // Any select (element click, canvas click-away, Esc) also ends the deep-link
  // arrival dim — it's the reader's first interaction. The deep-link effect sets
  // arrivalFocus AFTER its own select call, so the order there is deliberate.
  select: (selected) =>
    set(
      selected
        ? { selected, inspectMode: "explain", popover: null, arrivalFocus: null, walkStep: null }
        : { selected, arrivalFocus: null, walkStep: null },
    ),
  inspectMode: "explain",
  setInspectMode: (inspectMode) => set({ inspectMode }),
  debug: false,
  setDebug: (debug) => set({ debug }),

  // Guided walkthrough. The store only holds the index; the canvas derives the
  // ordinal-sorted visible legs, clamps, and ends the walk when the index runs
  // off either end. Starting clears any selection/popover so the spotlight is
  // the only focus on screen.
  walkStep: null,
  startWalk: () => set({ walkStep: 0, selected: null, popover: null, arrivalFocus: null }),
  stepWalk: (delta) => {
    const cur = get().walkStep;
    if (cur === null) return;
    set({ walkStep: cur + delta });
  },
  endWalk: () => set({ walkStep: null }),

  flashExportToast: (message) => {
    if (exportToastTimer) clearTimeout(exportToastTimer);
    set({ exportToast: message });
    exportToastTimer = setTimeout(() => {
      set({ exportToast: null });
      exportToastTimer = null;
    }, 6000);
  },

  setPopover: (popover) => {
    // The Save & share menu opening is the top of the share funnel. Fired from
    // here so every way in (the Share button, the overflow menu) counts once.
    if (popover === "export" && get().popover !== "export" && get().flow) track("share_opened");
    set(popover ? { popover, selected: null } : { popover });
  },

  setChatOpen: (chatOpen) => set({ chatOpen }),
  composerPrefill: null,
  setComposerPrefill: (composerPrefill) => set({ composerPrefill }),

  setLegendOpen: (legendOpen) => set({ legendOpen }),
  setMobileView: (mobileView) => set({ mobileView }),

  setEdgeFilter: (edgeFilter) => set({ edgeFilter, arrivalFocus: null, walkStep: null }),
  // Picking a lens is always a clean reset: it also clears any fine colour focus
  // the AI set (edgeFilter), so every caller — desktop legend AND mobile segments
  // — gets the same behaviour for free (was only done at the desktop call site).
  setLens: (lens) => {
    const from = get().lens;
    set({ ...layerState(lens), selected: null, edgeFilter: null, arrivalFocus: null, walkStep: null });
    if (from !== lens) track("layer_changed", { lens, from });
  },
  timing: false,
  chipClick: (key, add) => {
    const { lens: from, layers, timing } = get();
    const next = chipClick({ layers, timing }, key, add);
    const state = layerState(next.layers);
    set({ ...state, timing: next.timing, selected: null, edgeFilter: null, arrivalFocus: null, walkStep: null });
    if (key === "timing" || from !== state.lens || add) track("layer_changed", { lens: key, from });
  },
  setArrivalFocus: (arrivalFocus) => set({ arrivalFocus }),

  stop: () => {
    if (!get().busy) return;
    if (activeAbort) {
      abortReason = "user";
      activeAbort.abort();
    }
  },

  saveMyFlow: () => {
    const { flow, busy, myFlows } = get();
    if (!flow || busy) return;
    // Re-validate before persisting; Zod's parse also deep-copies, so the
    // saved slot can never alias the live canvas flow.
    const result = validateFlow(flow);
    if (!result.ok) {
      alert(`This flow can't be saved yet:\n${result.errors.slice(0, 3).join("\n")}`);
      return;
    }
    const upserted = upsertSlot(myFlows, result.flow);
    if ("full" in upserted) {
      alert(
        `My flows is full (${myFlows.length} saved). Delete one from the library to make room.`,
      );
      return;
    }
    if (!writeMyFlows(upserted.slots)) {
      alert("Couldn't save: browser storage is full or unavailable.");
      return;
    }
    set({ myFlows: upserted.slots, savedFlash: true });
    setTimeout(() => set({ savedFlash: false }), 1500);
    track("flow_saved", { slots: upserted.slots.length });
  },

  deleteMyFlow: (slotId) => {
    const next = get().myFlows.filter((s) => s.slotId !== slotId);
    writeMyFlows(next);
    set({ myFlows: next });
  },

  clearMyFlows: () => {
    clearMyFlowsStorage();
    set({ myFlows: [] });
    track("flows_cleared");
  },

  loadFlow: (flow, note) => {
    const result = validateFlow(flow);
    if (!result.ok) return;
    set((s) => ({
      history: s.flow ? [...s.history.slice(-19), s.flow] : s.history,
      flow: normalizeFlowStructure(result.flow),
      detail: smartDetail(result.flow),
      viewMode: "map",
      selected: null,
      edgeFilter: null,
      ...layerState(DEFAULT_LAYERS),
      arrivalFocus: null, walkStep: null,
      followups: result.flow.suggestedFollowups ?? [],
      messages: note
        ? [...s.messages, { id: nanoid(8), role: "assistant" as const, text: note }]
        : s.messages,
    }));
  },

  setDetail: (detail) => set({ detail, arrivalFocus: null, walkStep: null }),

  setViewMode: (viewMode) => set({ viewMode, arrivalFocus: null, walkStep: null }),

  undo: () => {
    const { history } = get();
    if (!history.length) return;
    const prev = history[history.length - 1];
    // The restored diagram brings back its own chips, never the undone turn's.
    set({ flow: prev, history: history.slice(0, -1), followups: prev.suggestedFollowups ?? [], selected: null, edgeFilter: null, ...layerState(DEFAULT_LAYERS), arrivalFocus: null, walkStep: null });
  },

  clear: () => {
    // Stash the outgoing session so "Start over" is recoverable WITHIN this tab,
    // then make the wipe RELIABLE: (a) remove the live session snapshot
    // synchronously (don't wait for the debounced persist, so a fast reload can't
    // restore what was just cleared), and (b) strip a lingering landing handoff +
    // any ?q=/#f= from the URL so a re-render or reload can't re-seed the prompt
    // or re-hydrate a shared flow. sessionStorage (not localStorage) so the stash
    // can't carry a prior person's flow/chat across sessions or to the next person.
    try {
      const { flow, messages } = get();
      if (flow || messages.length) {
        sessionStorage.setItem(
          "fof-native-session-prev",
          JSON.stringify({ flow, messages: messages.slice(-40), savedAt: new Date().toISOString() }),
        );
      }
      sessionStorage.removeItem("fof-native-session-v1");
    } catch {
      // best-effort — storage may be unavailable
    }
    if (typeof window !== "undefined") {
      try {
        if (window.__fofHandoff) window.__fofHandoff.q = null;
        if (window.location.search || window.location.hash) {
          window.history.replaceState(null, "", window.location.pathname);
        }
      } catch {
        // history/window unavailable — nothing to strip
      }
    }
    set({
      flow: null,
      messages: [],
      followups: [],
      lastDrawn: null,
      selected: null,
      edgeFilter: null,
      ...layerState(DEFAULT_LAYERS),
      arrivalFocus: null, walkStep: null,
      history: [],
      paused: false,
      popover: null,
      exportToast: null,
    });
  },

  setNodePosition: (id, position) => {
    const { flow, busy } = get();
    if (!flow || busy) return;
    const current = flow.nodes.find((n) => n.id === id);
    if (!current || (current.position?.x === position.x && current.position?.y === position.y)) return;
    set((s) => ({ history: [...s.history.slice(-19), flow], flow: { ...flow, nodes: flow.nodes.map((n) => n.id === id ? { ...n, position } : n) } }));
    trackFirstEdit("drag");
  },

  addParty: () => {
    const { flow, busy } = get();
    if (!flow || busy) return;
    const id = nanoid();
    const next = applyOp(flow, { op: "add_node", id, label: "New party", type: "institution" });
    next.nodes = next.nodes.map((n) => n.id === id ? { ...n, metadata: { provenance: "user-edited" } } : n);
    set((s) => ({ history: [...s.history.slice(-19), flow], flow: withHandEditedSource(next), selected: { kind: "node", id }, inspectMode: "edit" }));
    trackFirstEdit("add_party");
  },

  connectParties: (source, target) => {
    const { flow, busy, lens, layers } = get();
    if (!flow || busy || source === target || !flow.nodes.some((n) => n.id === source) || !flow.nodes.some((n) => n.id === target)) return;
    const id = nanoid();
    const message = lens === "message";
    const next = applyOp(flow, { op: "add_edge", id, source, target, type: message ? "notification" : "transfer", layers: [message ? "message" : "money"], rail: "Not specified", currency: flow.metadata.currencies[0] ?? "CAD", direction: "unidirectional", label: "New connection", ordinal: Math.max(0, ...flow.edges.map((e) => e.ordinal ?? 0)) + 1 });
    next.edges = next.edges.map((e) => e.id === id ? { ...e, metadata: { provenance: "user-edited" } } : e);
    set((s) => ({ history: [...s.history.slice(-19), flow], flow: withHandEditedSource(next), selected: { kind: "edge", id }, inspectMode: "edit", ...layerState(layers.includes("all") || layers.includes(message ? "message" : "money") ? layers : [...layers, message ? "message" : "money"]), edgeFilter: null, arrivalFocus: null, walkStep: null }));
    trackFirstEdit("connect");
  },

  editNode: (id, patch) => {
    const { flow, busy } = get();
    if (!flow || busy) return;
    // Stamp per-element provenance on the TOUCHED node only, in addition to the
    // flow-level seed→user-edited flip below. This is what elementProvenance()
    // reads to flip a once-verified seed element to AI-inferred on tap (a hand
    // edit can no longer claim the audited-seed guarantee). Merged into the
    // patch so it rides the SAME immutable op path and stays undoable.
    const set_ = stampElementEdited(flow.nodes.find((n) => n.id === id)?.metadata, patch);
    const op = { op: "update_node", id, set: set_ } as FlowOp;
    set((s) => ({
      history: [...s.history.slice(-19), flow],
      flow: normalizeFlowStructure(withHandEditedSource(applyOp(flow, op))),
    }));
    trackFirstEdit("editor_node");
  },

  editEdge: (id, patch) => {
    const { flow, busy } = get();
    if (!flow || busy) return;
    const set_ = stampElementEdited(flow.edges.find((e) => e.id === id)?.metadata, patch);
    const op = { op: "update_edge", id, set: set_ } as FlowOp;
    set((s) => ({
      history: [...s.history.slice(-19), flow],
      flow: normalizeFlowStructure(withHandEditedSource(applyOp(flow, op))),
    }));
    trackFirstEdit("editor_edge");
  },

  removeSelected: () => {
    const { flow, selected, busy } = get();
    if (!flow || !selected || busy) return;
    const op = {
      op: selected.kind === "node" ? "remove_node" : "remove_edge",
      id: selected.id,
    } as FlowOp;
    set((s) => ({
      history: [...s.history.slice(-19), flow],
      flow: normalizeFlowStructure(withHandEditedSource(applyOp(flow, op))),
      selected: null,
    }));
    trackFirstEdit("remove");
  },

  setTitle: (title) => {
    const { flow, busy } = get();
    if (!flow || busy || !title.trim() || title.trim() === flow.metadata.title) return;
    const m = flow.metadata;
    const op = {
      op: "set_metadata",
      title: title.trim(),
      description: m.description,
      narrative: m.narrative,
      jurisdiction: m.jurisdiction,
      primaryRails: m.primaryRails,
      currencies: m.currencies,
      tags: m.tags,
    } as FlowOp;
    set((s) => ({
      history: [...s.history.slice(-19), flow],
      flow: applyOp(flow, op),
    }));
    trackFirstEdit("title");
  },

  send: async (prompt, capability) => {
    const state = get();
    if (state.busy || !prompt.trim()) return;

    const cap = capability ?? inferCapability(prompt, state.flow, state.followups);
    // Funnel: a typed prompt left the composer. Enums only, never the text.
    // from_share: this tab arrived from a shared diagram (lib/share-ref).
    track("prompt_submitted", { capability: cap, has_flow: !!state.flow, ...(currentShareRef() ? { from_share: true } : {}) });

    const usesTools = cap === "generate" || cap === "edit";
    // A generate is a fresh diagram, never an addition to the current one. The
    // server already builds every generate from an empty draft (openai.ts),
    // so the client must mirror that: blow away the rendered flow
    // up front so NO prior nodes can survive into the new diagram. Without this,
    // a generate-over-an-existing-flow left the old canvas standing until the
    // first op landed and — worse, when a prompt was misrouted to a clone-based
    // path — stitched the old nodes into the new flow (the "frankenflow" bug:
    // US ACH nodes bleeding into an Interac e-Transfer diagram). Edit/critique
    // are unchanged: they correctly build on the current flow.
    const snapshot = cap === "generate" ? null : state.flow;
    // The flow as it stood BEFORE this run, regardless of capability. `snapshot`
    // is deliberately null for a generate (fresh builds start from an empty
    // canvas, including the mid-loop retry reset), but a FAILED run must roll
    // back to what the user actually had — restoring `snapshot` there blanked
    // the canvas while claiming it "was restored to its previous state".
    const preRunFlow = state.flow;

    const historyTurns = state.messages
      .filter((m) => m.text.trim())
      .slice(-8)
      .map((m) => ({ role: m.role, text: m.text }));

    const assistantId = nanoid(8);
    const modeLabel =
      cap === "generate" ? "drawing the flow…" :
      cap === "edit" ? "editing the diagram…" :
      cap === "critique" ? "reviewing…" : "answering…";
    set((s) => ({
      busy: true,
      statusMessage: null,
      thinking: { ...startThinking(prompt, Date.now()), drawing: cap === "generate" },
      followups: [],
      popover: null,
      chatOpen: true,
      // On a generate, clear the rendered canvas NOW (before any op streams) so
      // the previous diagram can't linger or leak into the fresh one. The old
      // flow is still captured into history just below, so undo restores it.
      // Edit/critique leave the canvas in place — they build on it.
      ...(cap === "generate" ? { flow: null, selected: null, edgeFilter: null, ...layerState(DEFAULT_LAYERS), arrivalFocus: null, walkStep: null, viewMode: "map" as const } : {}),
      history:
        usesTools && s.flow ? [...s.history.slice(-19), s.flow] : s.history,
      messages: [
        ...s.messages,
        { id: nanoid(8), role: "user", text: prompt },
        { id: assistantId, role: "assistant", text: "", meta: modeLabel },
      ],
    }));
    const patchAssistant = (patch: Partial<ChatMessage> | ((m: ChatMessage) => ChatMessage)) =>
      set((s) => ({
        messages: s.messages.map((m) =>
          m.id !== assistantId ? m : typeof patch === "function" ? patch(m) : { ...m, ...patch },
        ),
      }));

    // Fold a stream event into the live narration (lib/thinking/narration).
    const think = (event: ThinkingEvent) =>
      set((s) => (s.thinking ? { thinking: reduceThinking(s.thinking, event, Date.now()) } : {}));

    // Per-run state that survives across the (at most one) automatic retry.
    let working: FlowOfFunds | null = null;
    let failed = false;
    let sawOps = false;
    let sawTerminal = false; // a final `flow` or `error` event arrived
    // Classification of the LAST attempt's failure, used to decide whether a
    // single silent retry is worthwhile and whether to flip the `paused` banner.
    let retryable = false; // transient glitch (dropped op / schema rollback / 5xx / dropped stream)
    let pausedFailure = false; // live generation unavailable (quota/cap/outage)
    // The server refused because this session already has a run in flight
    // (429 + code run_in_progress). Shown as a calm note, never retried, and
    // never followed by the "canvas was restored" line.
    let busyRefusal = false;
    // The server said the message is too long (413): hand the text back to the
    // composer so the user can trim it instead of retyping it.
    let tooLong = false;
    // Doctrine guard for the FIRST view event of a fresh generation: on desktop
    // a new flow always opens at "standard" (the diagram is the deliverable),
    // so an AI-supplied detail of "overview" on that first event is ignored —
    // lens/focus/viewMode still apply as sent. Later view events in the same
    // conversation (the user asked for "simpler" mid-chat) apply verbatim.
    // EXCEPTION: when the generating prompt itself is an explicit keep-it-simple
    // ask ("keep it simple", "just the basics", "the short version"), the prompt
    // doctrine tells the model to open at overview — honour that instead of
    // silently forcing Standard under prose that describes a Simple view.
    // Reset per attempt in runOnce, consumed by the "view" case below.
    let firstViewOfGenerate = false;
    // The server turned this edit into a new diagram (a `reset` event, from
    // the model's start_new_diagram). Reset per attempt in runOnce.
    let turnedNew = false;
    const explicitSimple =
      cap === "generate" &&
      /\b(simple|simply|simpler|basics?|short version|high[- ]level|keep it (simple|short))\b/i.test(
        prompt,
      );
    let attempts = 0;
    // Why the turn was aborted, if it was — carried out to the agent_turn event
    // so a deliberate user Stop never inflates the
    // "error" outcome bucket the owner watches. runOnce's own finally nulls
    // abortReason before the outer finally runs, so this captures it in time.
    let abortKind: "user" | "stalled" | null = null;
    // Wall-clock start of the whole send (survives the one silent retry). Feeds
    // ms_total on agent_turn so the beta can measure perceived generation speed —
    // the core "type a sentence, a diagram builds" promise. Rounded ms only.
    const t0 = Date.now();

    // One automatic retry on a TRANSIENT generation failure. Occasionally a
    // generate/edit drops an op, fails schema validation (canvas rolls back), or
    // the stream drops mid-flight — a first-timer shouldn't see that glitch. We
    // retry the request ONCE, silently, then surface the honest error. Spend for
    // BOTH attempts is counted server-side (correct/safe — the cap can't be
    // gamed); the bound of two total attempts means no spend loop. We never retry
    // an abort/stop, a rate-limit/cap/quota ("paused") refusal, or a scope
    // refusal — those are deliberate, and retrying would waste a call.
    const MAX_ATTEMPTS = 2;

    /** A single network request + stream consume. Mutates the shared per-run
        flags above. Returns nothing; the loop reads the flags + `retryable`. */
    const runOnce = async (): Promise<void> => {
      // Reset per-attempt result flags (a retry starts clean).
      failed = false;
      sawOps = false;
      sawTerminal = false;
      retryable = false;
      pausedFailure = false;
      busyRefusal = false;
      tooLong = false;
      firstViewOfGenerate = cap === "generate";
      turnedNew = false;

      // Fresh abort plumbing per attempt: the Stop button aborts this controller,
      // and the watchdog aborts it if the stream goes silent — a generation must
      // never be able to lock the studio mid-meeting.
      const controller = new AbortController();
      activeAbort = controller;
      abortReason = null;
      let lastEventAt = Date.now();
      const watchdog = setInterval(() => {
        if (Date.now() - lastEventAt > WATCHDOG_MS) {
          abortReason = "stalled";
          controller.abort();
        }
      }, 5_000);

      try {
        // Inside the try: structuredClone can throw (e.g. RangeError on
        // pathologically deep node metadata) and the finally below must still
        // clear the watchdog.
        working =
          cap === "generate" || !snapshot
            ? emptyFlow(`flow-${nanoid(6)}`)
            : structuredClone(snapshot);
        // Fresh single-use Turnstile token for THIS submit (null when dormant).
        // Obtained per-attempt — inside runOnce, which the retry loop re-invokes —
        // so a silent retry mints its own token instead of replaying a consumed
        // one (Cloudflare rejects a reused token as `timeout-or-duplicate`).
        const turnstileToken = await getTurnstileToken();
        // The request is going out: a real event for the status line.
        think({ type: "request" });
        const res = await fetch("/api/agent", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            // Opted-out browser: tell the server to skip the conversation log so
            // the owner's own test generations don't land in /admin (or its cost
            // stats). Rate limits + the spend kill-switch still apply.
            ...(isOptedOut() ? { "x-fof-notrack": "1" } : {}),
            // Internal browser (?internal=1, preview, dev, automation): the run
            // is still logged but tagged, so /admin stats leave it out.
            ...internalRequestHeaders(),
            // Owner QA view only; the server re-checks the admin cookie.
            ...(get().debug ? { "x-fof-debug": "1" } : {}),
          },
          signal: controller.signal,
          body: JSON.stringify({
            capability: cap,
            prompt,
            history: historyTurns,
            currentFlow: snapshot,
            selected: state.selected,
            // Anonymous session id so the operator can group a visitor's questions
            // in the conversation log (see getSessionId). Not an account.
            sessionId: getSessionId(),
            // Bot-check token; null when Turnstile is dormant → server skips it.
            turnstileToken,
          }),
        });
        if (!res.ok) {
          // Calm, on-brand failures for non-technical testers — never a raw
          // status code or stack. Prefer the server's own friendly message where
          // it writes one (429 rate-limit, 503 daily-budget, 413 too-large), and
          // fall back to a reassuring sentence per status family otherwise.
          const body = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
          const serverError = body && typeof body.error === "string" ? body.error : null;
          if (res.status === 429 && body?.code === RUN_IN_PROGRESS_CODE) busyRefusal = true;
          if (res.status === 413 && /too long/i.test(serverError ?? "")) tooLong = true;
          // A 5xx is a transient server-side snag worth one retry; 4xx (rate
          // limit, too-large, locked) is deliberate and must not be retried.
          // 503 (daily cap) + any quota signal flips the "paused" banner.
          if (looksPaused(res.status, serverError)) pausedFailure = true;
          else if (res.status >= 500) retryable = true;
          throw new Error(friendlyHttpError(res.status, serverError));
        }
        if (!res.body) {
          // No stream at all — a transport hiccup; one retry is reasonable.
          retryable = true;
          throw new Error(
            "The studio didn't send anything back. Give it another try.",
          );
        }

        // The server answered and the stream is open: another real event.
        think({ type: "opened" });
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          lastEventAt = Date.now();
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const line = frame.split("\n").find((l) => l.startsWith("data: "));
            if (!line) continue;
            // Guard the per-frame parse: one malformed frame must not throw into
            // the outer catch and roll back a generation that already applied
            // (and was already paid for) this turn. Skip the bad frame, continue.
            let event: StreamEvent;
            try {
              event = JSON.parse(line.slice(6)) as StreamEvent;
            } catch {
              continue;
            }
            switch (event.type) {
              case "text":
                patchAssistant((m) => ({ ...m, text: appendAssistantDelta(m.text, event.delta) }));
                break;
              case "op":
                sawOps = true;
                // Demote provenance on the FIRST op, not at settle. Reshaping a
                // loaded template is a stream of surgical update_node patches
                // that can run for a minute, and for that whole minute the
                // canvas was showing the operator's own party names underneath
                // a badge reading "Grounded in operator & regulator sources".
                // An edited template masquerading as audited is the worst
                // failure this audience can hit, so the badge has to demote the
                // moment the first name changes, not once the turn lands.
                // withEditedSource is a no-op after the source has left "seed",
                // and it touches `working` only — `preRunFlow` keeps the clean
                // seed for the rollback path, so an aborted turn restores an
                // honestly-audited canvas. The settle-time flip below stays as
                // the backstop for a turn that ends without a fresh op event.
                working = withEditedSource(applyOp(working, event.op as FlowOp));
                set({ flow: working });
                think({ type: "op", op: event.op as FlowOp });
                break;
              case "flow":
                sawOps = true;
                sawTerminal = true;
                working = withEditedSource(event.flow);
                set({ flow: working });
                think({ type: "flow" });
                break;
              case "view":
                // AI-driven view control: change what the canvas shows (detail
                // dial + story lens + legend focus + spatial layout) without
                // redrawing the diagram. Each field is independent — omitted
                // fields leave that piece untouched. lens picks WHICH story
                // (money/message/exception); focus narrows to one fine colour
                // type within it; viewMode switches the layout (map/lanes/timeline).
                //
                // Client-side altitude floor: on desktop, the first view event of
                // a fresh generation may not open the new flow at "overview" —
                // standard is the starting altitude (see smartDetail). The AI's
                // lens/focus/viewMode choices still apply. A later view event in
                // the same conversation (the user explicitly asked to simplify)
                // applies verbatim, as does everything on mobile (where overview
                // is the lean default that fits the screen).
                // Every view field is validated against the same allow-list the
                // UI uses (VIEW_MODES / DETAIL_LEVELS / FLOW_LENSES / FOCUS_KEYS);
                // an out-of-set value from a misbehaving provider leaves that
                // piece of the current view untouched.
                if (event.detail && DETAIL_LEVELS.has(event.detail)) {
                  const suppressOverview =
                    firstViewOfGenerate &&
                    !isMobileNow() &&
                    !explicitSimple &&
                    event.detail === "overview";
                  if (!suppressOverview) set({ detail: event.detail });
                }
                firstViewOfGenerate = false;
                if (event.lens && FLOW_LENSES.has(event.lens)) set(layerState(event.lens as FlowLens));
                if (event.focus !== undefined) {
                  // null / "all" clear the legend focus; a known bucket key sets
                  // it; anything else is ignored (an unknown key would dim/hide
                  // every leg — never let a stream do that).
                  if (event.focus === null || event.focus === "all") set({ edgeFilter: null });
                  else if (FOCUS_KEYS.has(event.focus)) set({ edgeFilter: event.focus });
                }
                // Validate against the same ViewMode union the UI uses; a bad
                // value from a misbehaving provider leaves the current layout alone.
                if (event.viewMode && VIEW_MODES.has(event.viewMode)) {
                  set({ viewMode: event.viewMode });
                }
                break;
              case "followups":
                set({ followups: event.followups });
                break;
              case "reset":
                // A different payment than the one on the canvas (QA round
                // 3): build on an empty canvas. The old flow was pushed onto
                // the undo history at run start, so Undo brings it back.
                turnedNew = true;
                firstViewOfGenerate = true;
                working = emptyFlow(`flow-${nanoid(6)}`);
                set({ flow: null, selected: null, edgeFilter: null, ...layerState(DEFAULT_LAYERS), arrivalFocus: null, walkStep: null, viewMode: "map" });
                think({ type: "reset" });
                break;
              case "status":
                // Show the actual server phase in both waiting surfaces.
                set({ statusMessage: event.message });
                think({ type: "status", message: event.message });
                patchAssistant((m) => ({ ...m, meta: event.message }));
                break;
              case "kb":
                // Which knowledge-base notes the server loaded (static rail
                // names). Only feeds the status line; nothing is stored.
                think({ type: "kb", scoped: event.scoped, notes: event.notes });
                break;
              case "round":
                think({ type: "round" });
                break;
              case "done": {
                const u = event.usage;
                const usageNote = u
                  ? ` · ${u.input + u.cacheRead + u.cacheWrite} in (${u.cacheRead} cached) / ${u.output} out`
                  : "";
                set({ provider: event.provider });
                // Model and token counts are owner QA detail, not product copy
                // (beta 2026-09-24). Visitors see no footer at all; the admin
                // debug view (?debug=1 + admin cookie) keeps the full line.
                patchAssistant((m) => ({
                  ...m,
                  meta: get().debug
                    ? `${event.provider}${event.model ? ` · ${event.model}` : ""}${usageNote}`
                    : undefined,
                }));
                break;
              }
              case "error": {
                failed = true;
                sawTerminal = true;
                // A mid-stream provider error: a dropped-op / schema-validation
                // failure is the intermittent glitch we want to retry; a quota
                // signal means live generation is unavailable (paused, no retry).
                const isPaused = looksPaused(null, event.message);
                if (isPaused) pausedFailure = true;
                // The server marks build failures it knows a re-run won't fix
                // (ran out of time, broken flow) as retryable: false.
                else retryable = event.retryable !== false;
                // The server already maps raw provider JSON to calm copy via
                // friendlyProviderError(). Preserve that specific reason here
                // (daily app budget vs provider quota vs outage) instead of
                // flattening every paused state to the generic banner text.
                patchAssistant((m) => ({
                  ...m,
                  isError: true,
                  text: m.text + (m.text ? "\n\n" : "") + `⚠ ${event.message}`,
                }));
                break;
              }
            }
          }
        }
        // Transport honesty: a stream that ends cleanly mid-diagram (proxy cut,
        // network drop) must not leave a partial flow standing as if complete.
        if (usesTools && sawOps && !sawTerminal) {
          failed = true;
          retryable = true; // a dropped stream is exactly the transient case to retry
          patchAssistant((m) => ({
            ...m,
            isError: true,
            text:
              m.text +
              (m.text ? "\n\n" : "") +
              "⚠ The connection dropped before the flow was finalized.",
          }));
        }
      } catch (error) {
        failed = true;
        const aborted =
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === "AbortError");
        // A user/stalled abort is never retried (deliberate stop / dead stream).
        if (aborted) {
          retryable = false;
          abortKind = abortReason ?? "user";
        }
        // A bare fetch rejection (offline, DNS, CORS, connection reset) is a
        // TypeError with terse, technical text ("Failed to fetch") — never show
        // it, and treat it as transient (worth one retry). friendlyHttpError
        // already produced calm copy for !res.ok cases and re-throws Error, so
        // those flow through error.message untouched (retryable already set above).
        else if (error instanceof TypeError) retryable = true;
        const message = aborted
          ? abortReason === "stalled"
            ? `No response from the studio for ${Math.round(WATCHDOG_MS / 1000)} seconds, so it stopped. Try again.`
            : "Stopped."
          : error instanceof TypeError
            ? "Couldn't reach the studio. Check your connection and try again. Your work is saved."
            : error instanceof Error
              ? error.message
              : "Something went wrong. Try again.";
        if (busyRefusal) {
          // Calm, not an error: nothing broke, a run is still in flight.
          patchAssistant((m) => ({ ...m, isError: false, meta: undefined, text: message }));
        } else {
          patchAssistant((m) => ({
            ...m,
            isError: true,
            text: m.text + (m.text ? "\n\n" : "") + `⚠ ${message}`,
          }));
        }
      } finally {
        clearInterval(watchdog);
        if (activeAbort === controller) activeAbort = null;
        abortReason = null;
      }
    };

    try {
      for (attempts = 1; attempts <= MAX_ATTEMPTS; attempts++) {
        await runOnce();
        // Retry exactly once, and only for a transient glitch: not on success,
        // not on an abort/stop, not on a paused (quota/cap) state, not on a
        // scope refusal (which completes as a non-failed prose turn). On the
        // retry, blank the error bubble + reset the canvas to the snapshot so the
        // second attempt starts clean and the glitch is never shown.
        if (failed && retryable && !pausedFailure && attempts < MAX_ATTEMPTS) {
          patchAssistant((m) => ({ ...m, isError: false, text: "", meta: modeLabel }));
          // The retry starts drawing from scratch: reset the narration's parties
          // and legs, but keep the clock, the asides already used and the count.
          set((s) => ({
            statusMessage: null,
            thinking: s.thinking
              ? { ...startThinking(prompt, s.thinking.startedAt), linesShown: s.thinking.linesShown, usedLines: s.thinking.usedLines, drawing: s.thinking.drawing }
              : null,
          }));
          if (usesTools) set({ flow: snapshot });
          continue;
        }
        break;
      }
    } finally {
      // Live-paused banner: flip it on when generation is unavailable, and clear
      // it on any non-paused outcome (a later success, or a different failure)
      // so a transient cap doesn't strand the user in the degraded state.
      set({ paused: pausedFailure });
      // Keep the user's words after a "too long" refusal: back into the composer.
      if (tooLong) set({ composerPrefill: prompt });
      if (failed && usesTools) {
        // Roll the canvas back to the pre-run flow — and say so. This must be
        // preRunFlow, not snapshot: on a failed generate, snapshot is null, so
        // restoring it blanked the canvas. Pop the history entry pushed at run
        // start (gated on the same non-null flow) so undo depth stays consistent.
        set((s) => ({
          flow: preRunFlow,
          history: preRunFlow ? s.history.slice(0, -1) : s.history,
        }));
        // Only say so when there was a diagram AND the user saw it change. With
        // no diagram (a first prompt refused as too long, or a busy refusal)
        // the line was false comfort (beta 2026-09-24).
        if (preRunFlow && sawOps && !busyRefusal) {
          patchAssistant((m) => ({
            ...m,
            text: m.text + "\n\nWe put your diagram back the way it was.",
          }));
        } else if (!preRunFlow && sawOps && !busyRefusal) {
          // A first diagram cut short part-way (a provider limit mid-build):
          // the half-drawn canvas is cleared, and the chat says so rather than
          // leaving the user to wonder where it went (2026-09-26 final review).
          patchAssistant((m) =>
            /unfinished (drawing|diagram)/i.test(m.text) ? m : { ...m, text: m.text + "\n\nWe took the unfinished diagram down." },
          );
        }
      } else if (!failed && !sawOps && cap === "generate" && preRunFlow) {
        // A generate that drew nothing (a scope refusal, or a prose-only
        // answer) must not leave a blank canvas (beta 2 LOW): the canvas was
        // cleared up front for the fresh draw, so put the previous diagram
        // back and drop the history entry pushed at run start.
        set((s) => ({ flow: preRunFlow, history: s.history.slice(0, -1) }));
      } else if (!failed && sawOps) {
        // A new diagram replaced the one on the canvas: say how to get the
        // old one back (routed here by inferCapability, or by the model).
        if (preRunFlow && (turnedNew || (cap === "generate" && capability === undefined))) {
          patchAssistant((m) => ({ ...m, text: `${m.text.trimEnd()}\n\n${NEW_DIAGRAM_NOTE}` }));
        }
        // Agent ops over an audited seed mean the canvas no longer matches
        // the template — drop the "seed" provenance so the exhibit footer
        // stops claiming operator-source grounding (see export/exhibit.ts).
        const settled = get().flow;
        if (settled && settled.metadata.source === "seed") {
          set({
            flow: {
              ...settled,
              metadata: { ...settled.metadata, source: "user-edited" },
            },
          });
        }
      }
      // A turn that changed the diagram invalidates any open editor panel —
      // its uncontrolled fields would silently re-commit pre-edit values.
      // Clear the live status either way — the turn is over.
      const thinkingLines = get().thinking?.linesShown ?? 0;
      set(sawOps ? { busy: false, selected: null, statusMessage: null, thinking: null } : { busy: false, statusMessage: null, thinking: null });
      // outcome disambiguates the one signal a beta most needs: WHY a turn didn't
      // draw. `ok:false` alone conflated three very different drop-offs — a real
      // error, a cap/quota "paused", and a scope refusal (a tool-capable turn that
      // answered in prose but emitted no ops). All values are already in scope;
      // still content-free (enums/booleans/rounded ms, never the prompt text).
      track("agent_turn", {
        capability: cap,
        ok: !failed,
        usedTools: usesTools,
        attempts,
        // Aborts get their own outcomes so the owner's error rate stays honest:
        // "stopped" = a deliberate user Stop, "stalled" = the silent-stream
        // watchdog fired. Neither is the app erroring.
        outcome: failed
          ? abortKind === "user"
            ? "stopped"
            : abortKind === "stalled"
              ? "stalled"
              : pausedFailure
                ? "paused"
                : "error"
          : usesTools && !sawOps
            ? "refused"
            : "success",
        retryable,
        ms_total: Date.now() - t0,
        // Waiting asides shown during this turn (a count, content-free).
        thinking_lines: thinkingLines,
      });
      // Funnel: a live AI draw landed on the canvas, or a chat turn edited the
      // diagram.
      if (!failed && sawOps) {
        const drawn = get().flow;
        if (drawn && (cap === "generate" || cap === "edit")) set({ lastDrawn: { flowId: drawn.id, capability: cap } });
        if (cap === "generate") trackDiagramRendered(get().flow, "ai", Date.now() - t0);
        else if (cap === "edit") trackFirstEdit("chat");
      }
    }
  },
}));
