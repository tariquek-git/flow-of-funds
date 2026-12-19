// The one-tap "Is this right?" prompt beside the diagram title (FlowRating).
// Pure rules shared by the component, the /api/feedback route and the check
// scripts: when the prompt shows, what it sends, and what analytics may see.
//
// Privacy contract: the POST body may carry the comment, the optional email
// and the last prompt (the feedback row is the owner's review copy, see
// /privacy). Analytics props never do: rating, booleans and a stage only.

import type { Capability } from "./agent/types";
import type { FlowOfFunds } from "./schema/flow";

export const FEEDBACK_COMMENT_MAX = 500;
export const FEEDBACK_EMAIL_MAX = 254;

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[A-Za-z]{2,}$/;

/** A trimmed, plausible email, or null. Anything else is dropped, never stored. */
export function cleanFeedbackEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v || v.length > FEEDBACK_EMAIL_MAX || !EMAIL_RE.test(v)) return null;
  return v;
}

export type LastDrawn = { flowId: string; capability: Capability } | null;

/**
 * Should the prompt show for this diagram? Only right after this tab's
 * assistant drew or edited it, or after a hand edit (which turns an example
 * into "user-edited"). Never on an unedited example, a shared link or a
 * restored session, never mid-turn, and never twice for one diagram.
 */
export function ratingEligible(input: {
  flow: Pick<FlowOfFunds, "id" | "nodes" | "metadata"> | null;
  busy: boolean;
  lastDrawn: LastDrawn;
  answered: ReadonlySet<string> | readonly string[];
}): boolean {
  const { flow } = input;
  if (!flow || input.busy || flow.nodes.length === 0) return false;
  const answered = input.answered instanceof Set ? input.answered : new Set(input.answered as readonly string[]);
  if (answered.has(flow.id)) return false;
  if (input.lastDrawn?.flowId === flow.id) return true;
  return flow.metadata.source === "user-edited";
}

/** The capability to store with the rating: what last changed this diagram. */
export function ratingCapability(flowId: string, lastDrawn: LastDrawn): string {
  return lastDrawn?.flowId === flowId ? lastDrawn.capability : "hand_edit";
}

export type Rating = "up" | "down";
export type FeedbackStage = "rating" | "detail";

/** The /api/feedback body for one rating or note. */
export function feedbackBody(input: {
  rating: Rating;
  stage: FeedbackStage;
  feedbackId: string;
  flow: FlowOfFunds;
  capability: string;
  lastPrompt: string;
  sessionId: string;
  detail: string | null;
  path: string | null;
  comment?: string;
  email?: string;
}) {
  const comment = (input.comment ?? "").trim().slice(0, FEEDBACK_COMMENT_MAX);
  const email = cleanFeedbackEmail(input.email);
  const verdict = input.rating === "up" ? "Rated 👍 · looks right" : "Rated 👎 · looks off";
  return {
    source: "inline",
    feedbackId: input.feedbackId,
    rating: input.rating,
    sentiment: input.rating,
    // The route requires a message; the comment is the message when there is one.
    message: comment || verdict,
    comment: comment || null,
    email,
    capability: input.capability,
    flowId: input.flow.id,
    flowTitle: input.flow.metadata.title ?? null,
    flow: input.flow,
    lastPrompt: input.lastPrompt,
    sessionId: input.sessionId,
    detail: input.detail,
    path: input.path,
    stage: input.stage,
  };
}

/** feedback_submitted props: content-free by construction. */
export function feedbackSubmittedProps(input: { rating: Rating; stage: FeedbackStage; comment?: string; email?: string }) {
  return {
    rating: input.rating,
    has_comment: !!(input.comment ?? "").trim(),
    has_email: cleanFeedbackEmail(input.email) !== null,
    stage: input.stage,
    surface: "inline",
  };
}

// ---- "Answered" memory: once per diagram, per browser ------------------------

export const RATED_KEY = "fof-native-rated-flows-v1";
const RATED_MAX = 100;

export function readAnswered(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RATED_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string").slice(-RATED_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberAnswered(flowId: string): string[] {
  const next = [...readAnswered().filter((id) => id !== flowId), flowId].slice(-RATED_MAX);
  try {
    window.localStorage.setItem(RATED_KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: the in-memory copy in FlowRating still hides it for this visit.
  }
  return next;
}

// ---- /admin: one card per piece of feedback -----------------------------------

type FeedbackRowLike = { payload?: Record<string, unknown> | null };

/**
 * The prompt records the tap at once and sends any note afterwards under the
 * same feedbackId, so /admin merges those rows into one card: the newest row
 * leads, and the note, email, prompt and capability are kept from whichever
 * row has them. Rows without a feedbackId stand alone. Input newest first.
 */
export function mergeFeedbackRows<T extends FeedbackRowLike>(rows: readonly T[]): T[] {
  const out: T[] = [];
  const byId = new Map<string, T>();
  for (const r of rows) {
    const key = typeof r.payload?.feedbackId === "string" ? r.payload.feedbackId : "";
    if (!key) {
      out.push(r);
      continue;
    }
    const seen = byId.get(key);
    if (!seen) {
      const copy = { ...r, payload: { ...(r.payload ?? {}) } };
      byId.set(key, copy);
      out.push(copy);
      continue;
    }
    const p = seen.payload as Record<string, unknown>;
    for (const k of ["comment", "email", "lastPrompt", "capability", "rating"]) {
      if (p[k] == null || p[k] === "") p[k] = r.payload?.[k] ?? null;
    }
  }
  return out;
}
