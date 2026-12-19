// Mirror a short list of product events to Vercel Web Analytics, so the Vercel
// dashboard shows draws, edits and exports next to page views. Everything else
// stays in GA and the first-party store only.
//
// Each event forwards at most two enum props. Never prompt text, labels, names,
// emails or URLs. Props are read from the payload track() already sanitized.

import { track as vercelTrack } from "@vercel/analytics";
import type { AnalyticsEvent } from "./analytics-events";

type Scalar = string | number | boolean | null;

// event -> the props allowed through (enums only).
export const VERCEL_EVENTS: Partial<Record<AnalyticsEvent, readonly string[]>> = {
  // A draw or edit turn finished. outcome: success | error | paused (daily cap)
  // | stopped | stalled | refused.
  agent_turn: ["outcome", "capability"],
  // A diagram drew. latency_bucket is the coarse duration.
  diagram_rendered: ["origin", "latency_bucket"],
  // A draw started from the landing prompt. source: input (typed) | starter
  // (an example chip) | prefill.
  landing_submit: ["source"],
  first_edit: ["surface"],
  share_opened: [],
  flow_link_copied: [],
  export_png: [],
  export_pdf: [],
  export_mermaid: [],
};

export function vercelEventProps(
  event: AnalyticsEvent,
  payload: Record<string, unknown>,
): Record<string, Scalar> | null {
  const keys = VERCEL_EVENTS[event];
  if (!keys) return null;
  const out: Record<string, Scalar> = {};
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "string" && /^[a-z0-9_-]{1,32}$/i.test(value)) out[key] = value;
    else if (typeof value === "boolean") out[key] = value;
  }
  return out;
}

export function forwardToVercel(event: AnalyticsEvent, payload: Record<string, unknown>): void {
  const props = vercelEventProps(event, payload);
  if (!props) return;
  try {
    vercelTrack(event, props);
  } catch {
    // Analytics must never break the app.
  }
}
