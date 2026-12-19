import type { FlowOfFunds, FollowUp } from "@/lib/schema/flow";
import type { FlowOp } from "@/lib/schema/ops";
import { newRealCost, type RealCost } from "./cost";
import type { SearchFinding } from "./searchFindings";
import { RunTimer, type RunTimings } from "./timing";

export type Capability = "generate" | "edit" | "explain" | "critique";

export type HistoryTurn = { role: "user" | "assistant"; text: string };

export type AgentRequest = {
  capability: Capability;
  prompt: string;
  history: HistoryTurn[];
  currentFlow?: FlowOfFunds | null;
  selected?: { kind: "node" | "edge"; id: string } | null;
  /** Legacy internal density passed while the Story/System migration lands.
      The prompt normalizes overview→Story and standard/full→System. */
  requestedDetail?: "overview" | "standard" | "full";
  /** Anonymous client-generated session id (localStorage), used only to group a
      visitor's questions in the owner's conversation log. Not an account, not
      tied to any name/email. Validated + capped server-side. */
  sessionId?: string | null;
  /** Friendly covered-region name inferred from the viewer's connection (e.g.
      "Canada"), set SERVER-SIDE from the geo headers — never trusted from the
      client. The agent uses it as the default region when a request doesn't name
      one. Omitted outside the covered regions. */
  viewerRegion?: string;
};

/** Server → client SSE events. The canvas applies `op` events live. */
export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "op"; op: FlowOp }
  | { type: "flow"; flow: FlowOfFunds }
  // Inline string-literal types (not an import of ReaderMode) to avoid a
  // circular import with the store, which imports StreamEvent from here.
  | {
      type: "view";
      detail?: "overview" | "standard" | "full";
      lens?: "all" | "money" | "message" | "exception" | "custody" | "settlement" | "ledger";
      focus?: string | null;
      // Spatial layout (mirrors ViewMode in state/store.ts, inlined to avoid a
      // circular import). Switches map / lanes / timeline without redrawing.
      viewMode?: "map" | "lanes" | "timeline";
    }
  | { type: "followups"; followups: FollowUp[] }
  /** An edit turned into a new diagram (start_new_diagram): clear the canvas
      and apply the ops that follow to an empty flow. The old flow stays in
      the client's undo history. */
  | { type: "reset" }
  | { type: "status"; message: string }
  /** Which knowledge-base notes the server loaded for this request, sent once
      before the first model round so the status line can say so honestly
      ("Checking our notes on Interac e-Transfer"). `notes` are short static
      rail names from the corpus (never any user text); empty when the full
      knowledge base was sent (`scoped: false`, an ambiguous request). */
  | { type: "kb"; scoped: boolean; notes: string[] }
  /** The first model round has started (the request to the model is out).
      Nothing in it; the client words it (src/content/thinking-lines.ts). */
  | { type: "round"; round: number }
  /** Content-free stage timings (numbers only — see timing.ts), sent once just
      before `done`. Informational; clients may ignore it. */
  | { type: "timing"; timing: RunTimings }
  | {
      type: "done";
      provider: "fixture" | "openai";
      model?: string;
      usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
      /** Honesty accounting from the live path — logged server-side per run. */
      diagnostics?: {
        droppedOps: number;
        stopReason: string | null;
        /** Turns where the model wrote tool-call markup as text and returned no
            structured tool_calls (content-free count; see toolMarkup.ts). */
        protocolFailures?: number;
        /** An empty-canvas generate answered in prose only, so one forced
            draw round ran (see FORCE_DRAW_TURN in openai.ts). */
        forcedDraw?: boolean;
        /** The one repair round ran, and the accuracy traps it was asked to
            fix (trap ids only; content-free). Lets the release gate tell "the
            trap fired but the repair failed" from "no repair ran". */
        repaired?: boolean;
        repairTraps?: string[];
        /** A round stalled (no visible token in time) or ran away (past the
            per-round output cap), or its connection dropped before any output
            ("dropped"), on the primary model and was retried on the
            fallback, which answered the rest of the turn: why, which round
            (0-based) and the fallback model id. Absent on a normal run. */
        fallbackReason?: "stall" | "runaway" | "dropped";
        fallbackRound?: number;
        fallbackModel?: string;
        /** Gated web search (FOF_WEB_SEARCH=1): counts, dollars, ms and the
            allowlisted hosts shown. Absent when the tool was not offered. */
        webSearch?: {
          provider: string;
          calls: number;
          results: number;
          cached: number;
          skipped: string[];
          usd: number;
          ms: number;
          sources: string[];
          queries: string[];
          /** Why search was offered: "agentic" (FOF_AGENTIC_SEARCH) or a regex gate reason. */
          gate?: string;
        };
      };
    }
  // retryable: false tells the client not to silently re-run (a build that ran
  // out of time or came out broken; a re-run redraws a different flow).
  | { type: "error"; message: string; retryable?: boolean };

export type Emit = (event: StreamEvent) => void | Promise<void>;

/**
 * Mutable run accounting the route hands to the provider so spend is recorded
 * REGARDLESS of how the run ends (clean finish, client abort, mid-stream error,
 * timeout). The provider updates `usage` live as token-usage chunks arrive and
 * sets `model` once known; the route's `finally` reads whatever was consumed and
 * (a) charges it to the daily cap and (b) feeds the conversation log. Before this
 * existed, spend was only counted on the `done` event, so an errored/aborted run
 * dropped its consumed tokens from the cap — a cap-evasion path (audit RED-1).
 *
 * `responseText` accumulates the AI prose (for the conversation log); `flow` holds
 * the final validated flow when one is produced. Both are best-effort capture.
 */
export type RunAccounting = {
  model: string | null;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** OpenRouter's exact charge (usage.cost) summed across every round and the
      scope call, plus the cache-write tokens it reported. Empty on other hosts. */
  real: RealCost;
  responseText: string;
  flow: FlowOfFunds | null;
  /** Set true the moment a provider emits its FIRST `op` to the client. The
      DeepSeek fallback retry keys on this so it never re-draws on top of ops the
      OpenAI run already rendered live (usage + flow only land at the very end —
      too late to detect a mid-stream failure that already streamed canvas ops). */
  anyOpsEmitted: boolean;
  /** Sequential agentic rounds this build took. Persisted to the conversation
      log so latency (wall-clock is dominated by round count) is measurable per
      run — including tab-closed runs the client-side agent_turn event misses. */
  rounds: number;
  /** Per-stage latency instrumentation (content-free). The route creates the
      timer at request entry so preflight guards are timed too; providers add
      KB-selection and per-round timings. */
  timing: RunTimer;
  /** Turns where the model wrote tool-call markup as TEXT and returned no
      structured tool_calls (a protocol failure; content-free count). */
  protocolFailures: number;
  /** Set when a model round hit a time limit, or ran past the per-round
      output cap on the last model it could try, or the provider connection
      dropped after ops were drawn (openai.ts). The route then hands back the
      visitor's daily quota token. */
  timedOut?: "first_token" | "round" | "turn" | "runaway" | "dropped";
  /** Dollars spent on gated web searches this run (webSearch.ts), charged to
      the daily cap by the route alongside the token estimate. */
  searchUsd: number;
  /** What each gated web search returned (rail, sanitised query, hosts, title
      and scrubbed snippet; never user text), for the owner-review log
      (searchFindings.ts). The route writes them after the run. */
  searchFindings: SearchFinding[];
};

export function newRunAccounting(timer: RunTimer = new RunTimer()): RunAccounting {
  return {
    model: null,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    real: newRealCost(),
    responseText: "",
    flow: null,
    anyOpsEmitted: false,
    rounds: 0,
    timing: timer,
    protocolFailures: 0,
    searchUsd: 0,
    searchFindings: [],
  };
}
