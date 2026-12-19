/**
 * Per-run stage timings for the generation pipeline.
 *
 * WHY: the owner accepts that a generation takes a while ("people can wait"),
 * but not that we waste the wait. Before this existed the only latency signal
 * was a total wall-clock + round count, so nobody could say whether a slow run
 * was spent in the preflight guards, in the first model round's time-to-first-
 * token, or in a repair pass. This records each stage so the time can be
 * attributed (and the parallel-preflight / scoped-KB changes measured).
 *
 * CONTENT-FREE BY CONSTRUCTION. `snapshot()` emits ONLY finite numbers (and
 * arrays/objects of them). No prompt, prose, flow, model name, error text, or
 * any other string ever enters a timing payload, so it is safe to write to
 * stdout, to stream to the client as an SSE `timing` event, and to persist via
 * the conversation-log hook. `isContentFreeTiming()` is the invariant the tests
 * check (scripts/check-latency.ts).
 */

/** Preflight stages, in the order the route/run evaluates them. */
export type PreflightStage =
  | "turnstile"
  | "rate"
  | "spend"
  | "rateDay"
  | "scope"
  | "moderation"
  | "preflight";

export type RoundTiming = {
  /** 0-based index of this model round within the run. */
  i: number;
  /** ms from request-sent to the first streamed model delta (text, tool args, or
   *  thinking). -1 when the round produced no delta at all. */
  ttftMs: number;
  /** Round duration, request-sent → stream end. */
  ms: number;
  /** Tokens this round consumed (delta of the run's usage accounting). */
  inTok: number;
  outTok: number;
  cachedTok: number;
  /** 1 when this round was the schema-repair pass. */
  repair: 0 | 1;
};

export type KbTiming = {
  /** Time spent selecting + composing the KB block. */
  ms: number;
  /** Docs included in the prompt / docs in the corpus. */
  docs: number;
  totalDocs: number;
  /** 1 = scenario-scoped subset, 0 = full KB (ambiguous or scoping disabled). */
  scoped: 0 | 1;
  /** Size of the composed system prompt, in characters. */
  systemChars: number;
};

export type RunTimings = {
  v: 1;
  /** Whole run: route entry → timing snapshot (just before `done`). */
  totalMs: number;
  /** Route entry → first user-visible streamed text / first canvas op. -1 = none. */
  firstTextMs: number;
  firstOpMs: number;
  preflight: Partial<Record<PreflightStage, number>>;
  kb?: KbTiming;
  rounds: RoundTiming[];
  /** Model loop end → `done` (validation, normalization, final flow emit). */
  finalizeMs?: number;
  /** Turns where the model wrote tool-call markup as text instead of structured
   *  tool_calls (see toolMarkup.ts). Present only when > 0. */
  protocolFailures?: number;
};

const now = (): number => performance.now();
const ms = (n: number): number => Math.max(0, Math.round(n));

export class RunTimer {
  readonly t0: number;
  private preflight: Partial<Record<PreflightStage, number>> = {};
  private kb: KbTiming | undefined;
  private rounds: RoundTiming[] = [];
  private firstText = -1;
  private firstOp = -1;
  private loopEndAt: number | null = null;
  private finalize: number | undefined;
  private protocolFailures = 0;

  constructor(t0: number = now()) {
    this.t0 = t0;
  }

  /** ms elapsed since the run started. */
  elapsed(): number {
    return ms(now() - this.t0);
  }

  /** Record a preflight stage duration directly. */
  mark(stage: PreflightStage, durationMs: number): void {
    this.preflight[stage] = ms(durationMs);
  }

  /** Time an async stage and record it. The stage's own result/throw passes through. */
  async time<T>(stage: PreflightStage, fn: () => Promise<T>): Promise<T> {
    const start = now();
    try {
      return await fn();
    } finally {
      this.mark(stage, now() - start);
    }
  }

  setKb(k: KbTiming): void {
    this.kb = {
      ms: ms(k.ms),
      docs: k.docs | 0,
      totalDocs: k.totalDocs | 0,
      scoped: k.scoped ? 1 : 0,
      systemChars: k.systemChars | 0,
    };
  }

  /**
   * Start timing one model round. `usage` is the run's live usage accounting;
   * the round's token counts are the delta between start and `end()`.
   */
  startRound(
    usage: { input: number; output: number; cacheRead: number },
    opts: { repair?: boolean } = {},
  ): { firstDelta(): void; end(): void } {
    const start = now();
    const before = { input: usage.input, output: usage.output, cacheRead: usage.cacheRead };
    let ttft = -1;
    let ended = false;
    const i = this.rounds.length;
    return {
      firstDelta: () => {
        if (ttft < 0) ttft = ms(now() - start);
      },
      end: () => {
        if (ended) return;
        ended = true;
        this.rounds.push({
          i,
          ttftMs: ttft,
          ms: ms(now() - start),
          inTok: Math.max(0, usage.input - before.input),
          outTok: Math.max(0, usage.output - before.output),
          cachedTok: Math.max(0, usage.cacheRead - before.cacheRead),
          repair: opts.repair ? 1 : 0,
        });
      },
    };
  }

  /** One model turn was a tool-call protocol failure (markup as text). */
  protocolFailure(): void {
    this.protocolFailures += 1;
  }

  /** The model loop is over; finalize (validate/normalize/emit flow) starts now. */
  loopEnd(): void {
    this.loopEndAt = now();
  }

  /** Called on every event the route streams to the client. */
  observe(eventType: string): void {
    if (eventType === "text" && this.firstText < 0) this.firstText = this.elapsed();
    if ((eventType === "op" || eventType === "flow") && this.firstOp < 0) this.firstOp = this.elapsed();
    if (eventType === "done" && this.loopEndAt !== null && this.finalize === undefined) {
      this.finalize = ms(now() - this.loopEndAt);
    }
  }

  /** Numbers-only snapshot. Safe for logs, SSE, and the conversation-log hook. */
  snapshot(): RunTimings {
    const out: RunTimings = {
      v: 1,
      totalMs: this.elapsed(),
      firstTextMs: this.firstText,
      firstOpMs: this.firstOp,
      preflight: { ...this.preflight },
      rounds: this.rounds.map((r) => ({ ...r })),
    };
    if (this.kb) out.kb = { ...this.kb };
    if (this.finalize !== undefined) out.finalizeMs = this.finalize;
    if (this.protocolFailures > 0) out.protocolFailures = this.protocolFailures;
    return out;
  }
}

/**
 * True when every leaf of `v` is a finite number (objects/arrays allowed as
 * containers). This is the content-free contract for anything that leaves the
 * process as "timing": no strings, no booleans, no nulls smuggling structure.
 */
export function isContentFreeTiming(v: unknown): boolean {
  if (typeof v === "number") return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(isContentFreeTiming);
  if (v && typeof v === "object") return Object.values(v).every(isContentFreeTiming);
  return false;
}

/** One-line stdout record for Vercel logs. `evt` is the only string, a constant. */
export function timingLogLine(t: RunTimings): string {
  return JSON.stringify({ evt: "agent_timing", ...t });
}
