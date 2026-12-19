import type { StreamEvent } from "./types";

type ViewEvent = Extract<StreamEvent, { type: "view" }>;

const DETAILS = new Set(["overview", "standard", "full"]);
const LENSES = new Set(["all", "money", "message", "exception", "custody", "settlement", "ledger"]);
const FOCI = new Set(["all", "auth", "settlement", "fee", "refund", "message"]);
// Must stay in sync with the ViewMode union in state/store.ts and the set_view
// tool's viewMode enum in tools.ts — the spatial layouts the canvas can render.
const VIEW_MODES = new Set(["map", "lanes", "timeline"]);

/**
 * Parse a `set_view` tool call's raw JSON args into a whitelisted `view` SSE event.
 *
 * set_view is a VIEW control (the detail dial + legend lens/focus + spatial
 * layout) — NOT a flow op: it changes what the canvas SHOWS without touching the
 * diagram, so it must never count as a dropped op or trigger "Drawing the flow…".
 * Unknown / out-of-range values are dropped. Kept out of openai.ts so the
 * allow-lists live in ONE place.
 */
export function buildViewEvent(rawArgs: string): ViewEvent {
  let args: { detail?: unknown; lens?: unknown; focus?: unknown; viewMode?: unknown } = {};
  try {
    args = rawArgs.trim() ? (JSON.parse(rawArgs) as typeof args) : {};
  } catch {
    args = {};
  }
  const view: ViewEvent = { type: "view" };
  if (typeof args.detail === "string" && DETAILS.has(args.detail)) {
    // The model never opens "full" (2026-10-07 owner decision): at full every
    // card shows its description, licence and regulators and every leg its
    // subline, and a deeper-layer ask (one that names mechanics) tipped the
    // whole diagram into it. Cards stay at name, role and HOLDS; the detail
    // lives one layer down in "About this party". "full" (Technical) is the
    // reader's own choice, on the detail dial, which never passes through here.
    view.detail = (args.detail === "full" ? "standard" : args.detail) as ViewEvent["detail"];
  }
  if (typeof args.lens === "string" && LENSES.has(args.lens)) {
    view.lens = args.lens as ViewEvent["lens"];
  }
  if (typeof args.focus === "string" && FOCI.has(args.focus)) {
    view.focus = args.focus;
  }
  if (typeof args.viewMode === "string" && VIEW_MODES.has(args.viewMode)) {
    view.viewMode = args.viewMode as ViewEvent["viewMode"];
  }
  return view;
}
