"use client";

import { useEffect, useRef, useState } from "react";
import { LONG_WAIT_LINE, TOPIC_LINES, WAIT_LINE, WAIT_STAGES, WAIT_TITLE, type ThinkingTopic } from "@/content/thinking-lines";
import { QUIP_ROTATE_MS, WAITING_QUIPS, WIRE_ONLY_QUIPS } from "@/content/waiting-quips";
import { useStudio } from "@/lib/state/store";
import {
  ANNOUNCE_EVERY_MS,
  LONG_WAIT_MS,
  elapsedLabel,
  narrate,
  narrateCounts,
  waitStage,
  type ThinkingRun,
} from "@/lib/thinking/narration";
import { usePrefersReducedMotion } from "./usePrefersReducedMotion";
import { NorthMark } from "./FintechNorthMark";

/**
 * The waiting experience while the studio draws (owner, 2026-10-01; calmer
 * on 2026-11-09).
 *
 *  - One steady line (WAIT_LINE in thinking-lines.ts). The old asides
 *    (src/content/thinking-lines.ts) are no longer shown; the canvas panel
 *    shows one payments quip at a time instead (src/content/waiting-quips.ts),
 *    never announced.
 *  - Stages: on a new diagram, three stages read off the real stream
 *    (waitStage: finding the parties, drawing the money legs, writing the
 *    answer), never advanced on a timer. Other turns (an edit, a question)
 *    keep the stream narration (lib/thinking/narration.ts).
 *  - Counts: "5 parties · 4 legs", straight from the stream.
 *  - Elapsed: a quiet "0:23" after 15s; at 40s a plain reassurance line.
 *
 * On the canvas, a new diagram gets a large centred panel that fades out as
 * the first boxes land (FlowCanvas). The cue is the product's motif, the
 * NorthMark with the cobalt coin breathing on it.
 *
 * Reduced motion: the coin sits still and nothing fades. Screen readers hear
 * the stages through ThinkingAnnouncer (one polite, throttled live region),
 * never through these visual surfaces.
 */

/** Wall clock, ticking once a second while `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [active]);
  return now;
}

/** Hold each value on screen for at least `ms` so a burst of ops (dozens a
 *  second in a fast stream) reads as steady progress, not flicker. Always
 *  settles on the latest value. */
function useHeld(value: string, ms: number): string {
  const [shown, setShown] = useState(value);
  const lastAt = useRef(0);
  useEffect(() => {
    if (value === shown) return;
    const wait = Math.max(0, lastAt.current + ms - Date.now());
    const t = setTimeout(() => {
      lastAt.current = Date.now();
      setShown(value);
    }, wait);
    return () => clearTimeout(t);
  }, [value, shown, ms]);
  return shown;
}

export type ThinkingView = {
  headline: string;
  /** The current draw stage (0, 1, 2), or null when this turn draws nothing new. */
  stage: 0 | 1 | 2 | null;
  /** On a new diagram, the latest real stream event under the current stage
   *  ("Finding the parties… Interac"), so the reasoning reads as live. */
  detail: string;
  /** Rails this run is about, for matching the quips. */
  topics: readonly ThinkingTopic[];
  counts: string;
  elapsed: string | null;
  longWait: boolean;
  reduce: boolean;
};

/** The words for a run right now: the stage on a new diagram, otherwise the
 *  stream narration. Shared by the surfaces and the announcer. */
function headlineFor(run: ThinkingRun | null, status: string | null): { stage: 0 | 1 | 2 | null; text: string } {
  if (run?.drawing) {
    const stage = waitStage(run);
    return { stage, text: WAIT_STAGES[stage] };
  }
  return { stage: null, text: narrate(run, status) };
}

/** Everything a waiting surface shows, derived from the store and the clock. */
export function useThinkingView(): ThinkingView {
  const busy = useStudio((s) => s.busy);
  const run = useStudio((s) => s.thinking);
  const status = useStudio((s) => s.statusMessage);
  const reduce = usePrefersReducedMotion();
  const now = useNow(busy);
  const { stage, text } = headlineFor(run, status);
  const headline = useHeld(text, reduce ? 0 : 900);
  const detailText = stage !== null ? narrate(run, status) : "";
  const detail = useHeld(detailText, reduce ? 0 : 900);
  const elapsedMs = run ? Math.max(0, now - run.startedAt) : 0;
  return {
    headline,
    stage,
    detail,
    topics: run?.topics ?? [],
    counts: narrateCounts(run),
    elapsed: elapsedLabel(elapsedMs),
    longWait: elapsedMs >= LONG_WAIT_MS,
    reduce,
  };
}

/** The chat's in-flight indicator: the coin, the stage or narration,
 *  elapsed, the steady wait line, counts, and the long-wait line. Not a live
 *  region (ThinkingAnnouncer is). */
export function ThinkingStatus() {
  const v = useThinkingView();
  return (
    <>
      <div className="fof-status flex items-center gap-2 text-[var(--mute)]" data-thinking-status="">
        <span className={`fof-coin-dot mx-1 shrink-0 ${v.reduce ? "" : "fof-coin-pulse"}`} aria-hidden />
        <span className="min-w-0 text-[12px] font-normal text-[var(--ink-2)]" data-thinking-headline="">
          {v.headline}
        </span>
        {v.elapsed && (
          <span className="ml-auto shrink-0 font-[family-name:var(--num)] tabular-nums text-[11px] tabular-nums text-[var(--chrome-text)]" aria-hidden>
            {v.elapsed}
          </span>
        )}
      </div>
      {v.stage !== null && <span className="mt-0.5 block text-[11px] text-[var(--mute)]">{WAIT_LINE}</span>}
      {v.counts && <span className="mt-0.5 block text-[11px] tabular-nums text-[var(--mute)]">{v.counts}</span>}
      {v.longWait && <span className="mt-1 block text-[11.5px] text-[var(--ink-2)]">{LONG_WAIT_LINE}</span>}
    </>
  );
}

/** Faint role-grid bands behind the generating card, so a long silent stretch
 *  before the first party still reads as "a diagram is coming" rather than a
 *  blank page. Mirrors layout v2's tiers (people, banks, network, settlement). */
export function RoleGridSkeleton() {
  const bands = ["People", "Banks", "Network", "Settlement"];
  return (
    <div
      className="pointer-events-none absolute inset-0 flex flex-col gap-3 px-[6%] pb-[7%] pt-24 max-md:px-4 max-md:pb-40"
      aria-hidden
      data-role-skeleton=""
    >
      {bands.map((b) => (
        <div key={b} className="relative flex-1 rounded-xl border border-dashed border-[var(--line)] bg-[var(--surface-2)]/40">
          <span className="absolute left-3 top-2 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--mute)]">
            {b}
          </span>
        </div>
      ))}
    </div>
  );
}

/** One quip at a time, from a random start, moving on every QUIP_ROTATE_MS.
 *  Still under reduced motion (no rotation, no fade). Decorative: never in
 *  the live region. */
export function quipPool(topics: readonly ThinkingTopic[]): readonly string[] {
  if (topics.length === 0 || topics.includes("wires")) return WAITING_QUIPS;
  const general = WAITING_QUIPS.filter((q) => !WIRE_ONLY_QUIPS.has(q));
  return [...new Set([...topics.flatMap((t) => TOPIC_LINES[t] ?? []), ...general])];
}

function Quip({ reduce, topics }: { reduce: boolean; topics: readonly ThinkingTopic[] }) {
  const pool = quipPool(topics);
  const [index, setIndex] = useState(() => Math.floor(Math.random() * 1000));
  useEffect(() => {
    if (reduce) return;
    const id = setInterval(() => setIndex((i) => i + 1), QUIP_ROTATE_MS);
    return () => clearInterval(id);
  }, [reduce]);
  const text = pool[index % pool.length];
  return (
    <p
      key={text}
      aria-hidden
      data-waiting-quip=""
      className={`${reduce ? "" : "fof-aside-in"} max-w-[22rem] text-[12px] italic leading-snug text-[var(--mute)]`}
    >
      {text}
    </p>
  );
}

/** The on-canvas working panel for a new diagram: large, centred and calm.
 *  The title, the steady wait line, the three stages (done, current, next),
 *  the counts and the elapsed time. FlowCanvas fades it out as boxes land. */
export function GenerationProgress() {
  const v = useThinkingView();
  const stage = v.stage ?? 0;
  return (
    <div
      className="flex w-[min(26rem,88vw)] flex-col items-center gap-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)]/95 px-6 py-6 text-center shadow-[var(--shadow-md)]"
      data-generation-card=""
    >
      <NorthMark size={40} coin={v.reduce ? true : "pulse"} className="shrink-0" />
      <div>
        <p className="text-[17px] font-semibold tracking-tight text-[var(--ink)]">{WAIT_TITLE}</p>
        <p className="mt-0.5 text-[13px] text-[var(--mute)]">{WAIT_LINE}</p>
      </div>
      {v.stage !== null ? (
        <ol className="flex w-full flex-col gap-1.5 text-left text-[13px]" data-wait-stages="">
          {WAIT_STAGES.map((label, i) => (
            <li
              key={label}
              aria-current={i === stage ? "step" : undefined}
              className={`flex items-start gap-2.5 ${i === stage ? "font-semibold text-[var(--ink)]" : i < stage ? "text-[var(--ink-2)]" : "text-[var(--mute)]"}`}
            >
              <span
                aria-hidden
                className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border text-[11px] ${
                  i < stage ? "border-[var(--ink-2)] bg-[var(--ink-2)] text-[var(--surface)]" : i === stage ? "border-[var(--ink)]" : "border-[var(--line-2)]"
                }`}
              >
                {i < stage ? "✓" : i + 1}
              </span>
              <span className="min-w-0">
                {label}
                {i === stage && v.detail && v.detail !== label && (
                  <span className="mt-0.5 block truncate text-[11.5px] font-normal text-[var(--mute)]" data-thinking-detail="">
                    {v.detail}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-[13px] font-medium text-[var(--ink)]" data-thinking-headline="">
          {v.headline}
        </p>
      )}
      <p className="flex gap-3 text-[11.5px] tabular-nums text-[var(--mute)]">
        {v.counts && <span>{v.counts}</span>}
        {v.elapsed && <span aria-hidden className="font-[family-name:var(--num)] tabular-nums">{v.elapsed}</span>}
      </p>
      {v.longWait && <p className="text-[12px] text-[var(--ink-2)]">{LONG_WAIT_LINE}</p>}
      <Quip reduce={v.reduce} topics={v.topics} />
    </div>
  );
}

/** A compact pill over the canvas once parties are drawing, for when the
 *  chat panel (which carries the full status) is collapsed. */
export function ThinkingPill() {
  const v = useThinkingView();
  return (
    <div
      className="pointer-events-none flex max-w-[min(34rem,90vw)] items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--surface)]/95 px-3.5 py-1.5 text-[11.5px] shadow-sm"
      data-thinking-pill=""
    >
      <NorthMark size={16} coin={v.reduce ? true : "pulse"} className="shrink-0" />
      <span className="min-w-0 truncate font-medium text-[var(--ink)]">{v.headline}</span>
      {v.counts && <span className="shrink-0 tabular-nums text-[var(--mute)]">{v.counts}</span>}
      {v.elapsed && (
        <span className="shrink-0 tabular-nums text-[var(--mute)]" aria-hidden>
          {v.elapsed}
        </span>
      )}
    </div>
  );
}

/**
 * The one live region for the narration: polite, atomic, and throttled to one
 * announcement every ANNOUNCE_EVERY_MS, always catching up to the latest line,
 * so a fast stream never floods a screen reader. Asides are never announced.
 * The long-wait reassurance is announced once per run.
 */
export function ThinkingAnnouncer() {
  const busy = useStudio((s) => s.busy);
  const run = useStudio((s) => s.thinking);
  const status = useStudio((s) => s.statusMessage);
  const now = useNow(busy);
  const longWait = busy && !!run && now - run.startedAt >= LONG_WAIT_MS;
  // A new diagram announces its stage (with the wait line on the first);
  // other turns announce the stream narration, throttled as before.
  const head = busy ? headlineFor(run, status) : null;
  const narration = !head ? "" : head.stage === 0 ? `${WAIT_TITLE} ${WAIT_LINE}. ${head.text}.` : head.stage !== null ? `${head.text}.` : head.text;
  const [message, setMessage] = useState("");
  const lastAt = useRef(0);
  const said = useRef({ narration: "", long: false });
  useEffect(() => {
    let next: string | null = null;
    if (!busy) {
      said.current = { narration: "", long: false };
      lastAt.current = 0;
      if (message) next = "";
    } else if (longWait && !said.current.long) next = LONG_WAIT_LINE;
    else if (narration !== said.current.narration) next = narration;
    if (next === null) return;
    const line = next;
    const wait = line ? Math.max(0, lastAt.current + ANNOUNCE_EVERY_MS - Date.now()) : 0;
    const t = setTimeout(() => {
      if (line === LONG_WAIT_LINE) said.current.long = true;
      else if (line) said.current.narration = line;
      lastAt.current = line ? Date.now() : 0;
      setMessage(line);
    }, wait);
    return () => clearTimeout(t);
  }, [busy, narration, longWait, message]);
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-thinking-announcer="">
      {message}
    </div>
  );
}
