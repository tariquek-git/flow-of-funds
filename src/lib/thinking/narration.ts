import {
  GENERAL_LINES,
  NARRATION,
  TOPIC_LINES,
  TOPIC_PATTERNS,
  type ThinkingTopic,
} from "@/content/thinking-lines";
import type { FlowOp } from "@/lib/schema/ops";
import { shortTiming } from "@/lib/diagram/timingTags";

/**
 * Live narration for a generation run (owner, 2026-10-01: "give people clues
 * that it's working and thinking it through").
 *
 * Pure and deterministic. The store folds every stream event of a run into a
 * ThinkingRun (reduceThinking) and the UI renders narrate(run). The rule that
 * matters: the narration only ever names something the stream actually did.
 * Every party name it shows came from an add_node in this run, every leg count
 * is the number of add_edge ops seen, and the repair line only appears after
 * the server's own repair status. Nothing advances on a timer. Time only
 * decides whether an ASIDE (a joke from src/content/thinking-lines.ts) may
 * show, and asides are styled and announced as asides, never as status.
 *
 * Wording lives in src/content/thinking-lines.ts.
 */

/** The latest concrete thing the stream did. */
export type ThinkingBeat =
  | { kind: "scoping"; title: string }
  | { kind: "parties" }
  | { kind: "leg"; text: string }
  | { kind: "timing"; timing: string }
  | { kind: "note"; text: string }
  | { kind: "updating"; text: string }
  | { kind: "removing" }
  | { kind: "repair" }
  | { kind: "followups" }
  | { kind: "finishing" }
  | { kind: "fresh" };

/** The latest real stage before the first op arrives: the request went out,
 *  the stream opened, the server loaded these notes, the first model round
 *  started, or the server sent a status (a web-search host). Each is set only
 *  by an event the client actually received; none advances on a timer. */
export type ThinkingPre =
  | { kind: "sent" }
  | { kind: "opened" }
  | { kind: "kb"; scoped: boolean; notes: string[] }
  | { kind: "round" }
  | { kind: "status" };

export type ThinkingRun = {
  startedAt: number;
  /** Last op / flow / reset event, or null before the first one. Asides key
   *  off the silence since this moment. */
  lastOpAt: number | null;
  /** Rails detected from the prompt and the ops so far. */
  topics: ThinkingTopic[];
  /** Party labels by node id, in arrival order (add_node in THIS run only). */
  parties: Array<{ id: string; label: string }>;
  /** Leg ids drawn in this run (add_edge only). */
  legIds: string[];
  beat: ThinkingBeat | null;
  /** The latest pre-op stage, or null before the request has gone out. Only
   *  read while `beat` is null. */
  pre: ThinkingPre | null;
  /** The latest server `status` message (a real phase signal). */
  status: string | null;
  /** This run draws a new diagram (a generate, or an edit that started a
   *  fresh one), so the waiting state shows the three draw stages. */
  drawing?: boolean;
  /** Asides shown so far in this run (for the agent_turn count). */
  linesShown: number;
  /** Aside texts already used in this run (no repeats within a run). */
  usedLines: string[];
  /** The aside currently on screen, and the silence slot it belongs to. */
  aside: string | null;
  asideKey: string | null;
};

export type ThinkingEvent =
  | { type: "request" }
  | { type: "opened" }
  | { type: "kb"; scoped: boolean; notes: string[] }
  | { type: "round" }
  | { type: "op"; op: FlowOp }
  | { type: "flow" }
  | { type: "reset" }
  | { type: "status"; message: string };

/** Server status that marks the one repair round (openai.ts). */
export const REPAIR_STATUS_RX = /^checking the details/i;
/** The live path's generic silence heartbeat (openai.ts) carries no news, so
 *  the narration keeps saying "Thinking it through…" instead. Other statuses
 *  (a critique's "Reviewing the flow against the rails…") are shown as sent. */
export const HEARTBEAT_STATUS_RX = /^working, composing the flow/i;

/** Detect topics in a piece of text. Order follows TOPIC_PATTERNS. */
export function detectTopics(text: string): ThinkingTopic[] {
  if (!text) return [];
  return (Object.keys(TOPIC_PATTERNS) as ThinkingTopic[]).filter((t) => TOPIC_PATTERNS[t].test(text));
}

function mergeTopics(a: ThinkingTopic[], text: string): ThinkingTopic[] {
  const add = detectTopics(text).filter((t) => !a.includes(t));
  return add.length ? [...a, ...add] : a;
}

export function startThinking(prompt: string, now: number): ThinkingRun {
  return {
    startedAt: now,
    lastOpAt: null,
    topics: detectTopics(prompt),
    parties: [],
    legIds: [],
    beat: null,
    pre: null,
    status: null,
    linesShown: 0,
    usedLines: [],
    aside: null,
    asideKey: null,
  };
}

/** A party's display name: its label from this run, else its id. */
function nameOf(run: ThinkingRun, id: string): string {
  return run.parties.find((p) => p.id === id)?.label ?? id;
}

/** A real message standard named in a leg's messageStandard ("ISO 20022
 *  pacs.008" gives "pacs.008"). Free text a model put there ("Interac
 *  e-Transfer messaging") is not one, and is never narrated as one. */
const STANDARD_RXS = [
  // A specific message type first: "ISO 20022 pacs.008" says "pacs.008".
  /\b(?:pacs|pain|camt|admi|acmt|remt)\.\d{3}(?:\.\d{3})?\b/i,
  /\bMT ?\d{3}(?: COV)?\b/i,
  /\bISO ?(?:20022|8583)\b/i,
  /\b(?:CPA |Payments Canada )?Standard 0?05\b/i,
  /\bNACHA\b/i,
];
export function messageStandardName(raw: string | undefined): string | null {
  if (!raw) return null;
  for (const rx of STANDARD_RXS) {
    const m = raw.match(rx);
    if (m) return m[0].replace(/\s+/g, " ");
  }
  return null;
}

function legBeat(run: ThinkingRun, op: Extract<FlowOp, { op: "add_edge" }>, legs: number): string {
  const from = nameOf(run, op.source);
  const to = nameOf(run, op.target);
  const exception =
    op.type === "refund" || op.type === "chargeback" || (op.layers ?? []).includes("exception");
  if (exception) return NARRATION.exception(op.label || op.type);
  if (op.type === "interchange") return NARRATION.interchange(from, to);
  const standard = messageStandardName(op.messageStandard);
  if (standard) return NARRATION.message(standard, from, to);
  if (op.type === "settlement") return NARRATION.settlement(from, to);
  if (op.type === "authorization") return NARRATION.authorization(from, to);
  if (op.type === "clearing") return NARRATION.clearing(from, to);
  if (op.type === "notification") return NARRATION.notification(from, to);
  if (op.type === "fee") return NARRATION.fee(from, to);
  return NARRATION.legs(legs);
}

/** Fold one stream event into the run. Returns the same object when nothing
 *  changed, so a store `set` can skip a re-render. */
export function reduceThinking(run: ThinkingRun, event: ThinkingEvent, now: number): ThinkingRun {
  switch (event.type) {
    // Pre-op stages. They change the headline only (never lastOpAt, so the
    // aside clock keeps measuring real silence), and only while nothing has
    // been drawn: once a beat exists, the beat wins.
    case "request":
      return { ...run, pre: { kind: "sent" } };
    case "opened":
      return { ...run, pre: { kind: "opened" } };
    case "kb": {
      const notes = event.notes.filter((n) => n.trim()).slice(0, 12);
      // A scoped pick of only the always-loaded core notes names nothing
      // worth saying; keep whatever the line said before.
      if (event.scoped && !notes.length) return run;
      return { ...run, pre: { kind: "kb", scoped: event.scoped, notes } };
    }
    case "round":
      return { ...run, pre: { kind: "round" } };
    case "status": {
      const repair = REPAIR_STATUS_RX.test(event.message);
      if (HEARTBEAT_STATUS_RX.test(event.message)) return run;
      return { ...run, pre: { kind: "status" }, status: event.message, ...(repair ? { beat: { kind: "repair" } as const } : {}) };
    }
    case "reset":
      return { ...run, lastOpAt: now, parties: [], legIds: [], beat: { kind: "fresh" }, drawing: true };
    case "flow":
      return { ...run, lastOpAt: now, beat: { kind: "finishing" } };
    case "op":
      break;
  }
  const op = event.op;
  const base = { ...run, lastOpAt: now };
  switch (op.op) {
    case "set_metadata":
      return {
        ...base,
        topics: mergeTopics(run.topics, `${op.title} ${op.primaryRails.join(" ")}`),
        beat: { kind: "scoping", title: op.title },
      };
    case "add_swimlane":
      // Lanes are scaffolding; nothing new worth saying. Keep the last beat.
      return base;
    case "add_node": {
      const known = run.parties.some((p) => p.id === op.id);
      const parties = known
        ? run.parties.map((p) => (p.id === op.id ? { id: op.id, label: op.label } : p))
        : [...run.parties, { id: op.id, label: op.label }];
      return { ...base, parties, topics: mergeTopics(run.topics, `${op.label} ${op.subtype ?? ""}`), beat: { kind: "parties" } };
    }
    case "add_edge": {
      const legIds = run.legIds.includes(op.id) ? run.legIds : [...run.legIds, op.id];
      return {
        ...base,
        legIds,
        topics: mergeTopics(run.topics, `${op.rail} ${op.messageStandard ?? ""} ${op.label ?? ""}`),
        beat: { kind: "leg", text: legBeat(run, op, legIds.length) },
      };
    }
    case "update_edge": {
      const t = op.set.timing ? shortTiming(op.set.timing) ?? op.set.timing : null;
      if (t) return { ...base, beat: { kind: "timing", timing: t } };
      return { ...base, beat: { kind: "updating", text: NARRATION.updating(op.set.label || "a leg") } };
    }
    case "update_node":
      return { ...base, beat: { kind: "updating", text: NARRATION.updating(op.set.label || nameOf(run, op.id)) } };
    case "remove_node":
    case "remove_edge":
    case "remove_annotation":
      return { ...base, beat: { kind: "removing" } };
    case "add_annotation": {
      const text =
        op.type === "assumption"
          ? NARRATION.assumption
          : op.type === "warning"
            ? NARRATION.caveat
            : op.type === "regulatory_footnote"
              ? NARRATION.footnote
              : NARRATION.note;
      return { ...base, beat: { kind: "note", text } };
    }
    case "suggest_followups":
      return { ...base, beat: { kind: "followups" } };
    case "set_view":
    case "start_new_diagram":
      return base;
  }
}

/** The narration headline for a run. `fallback` is the server status when the
 *  run has no beat yet (an explain or critique turn never emits ops). */
export function narrate(run: ThinkingRun | null, fallback?: string | null): string {
  const beat = run?.beat;
  if (!run || !beat) {
    if (run?.pre) {
      switch (run.pre.kind) {
        case "sent":
          return NARRATION.sent;
        case "opened":
          return NARRATION.reading;
        case "kb":
          return run.pre.scoped ? NARRATION.notes(run.pre.notes) : NARRATION.notesAll;
        case "round":
          return NARRATION.round;
        case "status":
          break; // the server's own status, below
      }
    }
    const status = run ? run.status : fallback && !HEARTBEAT_STATUS_RX.test(fallback) ? fallback : null;
    return status ?? NARRATION.thinking;
  }
  switch (beat.kind) {
    case "scoping":
      return NARRATION.scoping(beat.title);
    case "parties":
      return NARRATION.parties(run.parties.slice(-3).map((p) => p.label));
    case "leg":
      return beat.text;
    case "timing":
      return NARRATION.timing(beat.timing);
    case "note":
    case "updating":
      return beat.text;
    case "removing":
      return NARRATION.removing;
    case "repair":
      return NARRATION.repair;
    case "followups":
      return NARRATION.followups;
    case "finishing":
      return NARRATION.finishing;
    case "fresh":
      return NARRATION.fresh;
  }
}

/** Which of the three WAIT_STAGES the run is in (0, 1 or 2), read only off
 *  what the stream did: parties until the first leg lands, then the legs,
 *  then the answer once follow-ups, the repair pass or the final flow
 *  arrive. Never advanced on a timer. */
export function waitStage(run: ThinkingRun | null): 0 | 1 | 2 {
  const kind = run?.beat?.kind;
  if (kind === "followups" || kind === "finishing" || kind === "repair") return 2;
  if (run && run.legIds.length > 0) return 1;
  return 0;
}

/** The quiet counts line ("5 parties · 4 legs"), empty before anything lands. */
export function narrateCounts(run: ThinkingRun | null): string {
  if (!run) return "";
  return NARRATION.counts(run.parties.length, run.legIds.length);
}

// ─── asides ────────────────────────────────────────────────────────────────

/** First aside after this much silence (no new op). */
export const ASIDE_AFTER_MS = 8_000;
/** Then a new one every this often while the silence lasts. */
export const ASIDE_ROTATE_MS = 7_000;
/** The elapsed counter appears after this long. */
export const ELAPSED_AFTER_MS = 15_000;
/** The long-wait reassurance appears after this long. */
export const LONG_WAIT_MS = 40_000;
/** Screen-reader announcements of the narration, at most this often. */
export const ANNOUNCE_EVERY_MS = 6_000;

/** Share of picks that come from the run's topic lines when it has any. */
const TOPIC_SHARE = 0.6;

/**
 * Pick the next aside for a run. Never returns a line in `used`; prefers the
 * run's topic lines (about 60% of picks) and falls back to the general pool.
 * Returns null only when every eligible line has been used, so a very long
 * run goes quiet rather than repeating itself.
 */
export function pickThinkingLine(
  topics: readonly ThinkingTopic[],
  used: readonly string[],
  rng: () => number = Math.random,
): string | null {
  const seen = new Set(used);
  const topical = [...new Set(topics.flatMap((t) => TOPIC_LINES[t] ?? []))].filter((l) => !seen.has(l));
  const general = GENERAL_LINES.filter((l) => !seen.has(l) && !topical.includes(l));
  const fromTopic = topical.length > 0 && (general.length === 0 || rng() < TOPIC_SHARE);
  const pool = fromTopic ? topical : general;
  if (!pool.length) return null;
  return pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
}

/**
 * Which aside slot the clock is in: -1 = no aside (not silent long enough),
 * 0 = the first aside, 1 = the second, ... Under reduced motion the slot never
 * advances past 0 (one static line, no rotation).
 */
export function asideSlot(silentMs: number, reducedMotion: boolean): number {
  if (silentMs < ASIDE_AFTER_MS) return -1;
  if (reducedMotion) return 0;
  return Math.floor((silentMs - ASIDE_AFTER_MS) / ASIDE_ROTATE_MS);
}

/** Silence since the last op (or since the run started, before the first). */
export function silentMs(run: ThinkingRun, now: number): number {
  return Math.max(0, now - (run.lastOpAt ?? run.startedAt));
}

/** Identifies one aside slot within one stretch of silence. A new op starts a
 *  new stretch, so the next silence gets a fresh line. */
export function asideKey(run: ThinkingRun, slot: number): string {
  return `${run.lastOpAt ?? run.startedAt}:${slot}`;
}

/**
 * Move the run to the aside for slot `key`. Idempotent per key, so several
 * surfaces may call it for the same tick and only one line is drawn and
 * counted. Under reduced motion the first aside of the run is kept for the
 * whole run (one static line, never swapped).
 */
export function advanceAside(
  run: ThinkingRun,
  key: string,
  reducedMotion: boolean,
  rng: () => number = Math.random,
): ThinkingRun {
  if (run.asideKey === key) return run;
  if (reducedMotion && run.aside) return { ...run, asideKey: key };
  const line = pickThinkingLine(run.topics, run.usedLines, rng);
  // Every eligible line used: keep the last one up rather than repeat.
  if (!line) return { ...run, asideKey: key };
  return { ...run, aside: line, asideKey: key, usedLines: [...run.usedLines, line], linesShown: run.linesShown + 1 };
}

/** "0:23" style elapsed label, or null before ELAPSED_AFTER_MS. */
export function elapsedLabel(elapsedMs: number): string | null {
  if (elapsedMs < ELAPSED_AFTER_MS) return null;
  const s = Math.floor(elapsedMs / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
