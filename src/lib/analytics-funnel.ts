// Launch-funnel helpers (docs/analytics.md). Thin, content-free wrappers over
// track() so the call sites in the store and components stay one line each.
// Nothing here reads or sends labels, titles, or prompt text: only enums,
// counts, and bucketed timings.

import { track } from "./analytics";
import { checkTraps } from "./flows/traps";
import { currentShareRef } from "./share-ref";
import type { FlowOfFunds } from "./schema/flow";

export type LatencyBucket = "lt_1s" | "1_3s" | "3_10s" | "10_30s" | "30_60s" | "gte_60s";

/** Coarse latency bucket for funnel breakdowns (exact ms also sent as ms_total). */
export function latencyBucket(ms: number): LatencyBucket {
  if (!Number.isFinite(ms) || ms < 1000) return "lt_1s";
  if (ms < 3000) return "1_3s";
  if (ms < 10_000) return "3_10s";
  if (ms < 30_000) return "10_30s";
  if (ms < 60_000) return "30_60s";
  return "gte_60s";
}

/** Content-free props for diagram_rendered. Exported for the check script. */
export function diagramRenderedProps(
  flow: FlowOfFunds,
  origin: "seed" | "ai",
  ms: number,
) {
  let trapViolations = -1; // -1 = the check itself threw; never block the event
  try {
    trapViolations = checkTraps(flow).length;
  } catch {
    // keep -1
  }
  return {
    origin,
    latency_bucket: latencyBucket(ms),
    ms_total: Math.round(ms),
    nodes: flow.nodes.length,
    edges: flow.edges.length,
    trap_violations: trapViolations,
  };
}

/** A diagram finished drawing and is on the canvas. When this tab arrived
    from a shared diagram, ref_share_id says which one (lib/share-ref), so
    new diagrams that started from a share can be counted. */
export function trackDiagramRendered(flow: FlowOfFunds | null, origin: "seed" | "ai", ms: number) {
  if (!flow || flow.nodes.length === 0) return;
  const ref = currentShareRef();
  track("diagram_rendered", { ...diagramRenderedProps(flow, origin, ms), ...(ref ? { ref_share_id: ref } : {}) });
}

export type EditSurface =
  | "editor_node"
  | "editor_edge"
  | "drag"
  | "title"
  | "add_party"
  | "connect"
  | "remove"
  | "chat";

const FIRST_EDIT_KEY = "fof-native-first-edit-v1";

/** First hand edit of a diagram in this tab session; later edits are ignored. */
export function trackFirstEdit(surface: EditSurface) {
  if (typeof window === "undefined") return;
  try {
    if (sessionStorage.getItem(FIRST_EDIT_KEY)) return;
    sessionStorage.setItem(FIRST_EDIT_KEY, surface);
  } catch {
    // Storage blocked: a rare duplicate is better than losing the signal.
  }
  track("first_edit", { surface });
}
