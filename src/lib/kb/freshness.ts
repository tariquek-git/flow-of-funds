import type { KbDoc } from "./knowledge";

/**
 * KB freshness (2026-09-25 expert review, step 3). Dated facts (a launch, an
 * effective date, a cap change) are not invariants: once a doc's watch date
 * has passed, the doc must be re-verified before it keeps grounding the model.
 * A watch is stale when today is on or after its date and the doc's
 * `verifiedOn` is still before it. Pure; exercised by
 * scripts/check-kb-freshness.ts, which runs in `pnpm test`.
 */
export type StaleWatch = { docId: string; date: string; what: string; verifiedOn: string | undefined };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function staleWatches(docs: readonly KbDoc[], today: string): StaleWatch[] {
  const out: StaleWatch[] = [];
  for (const d of docs) {
    for (const w of d.watch ?? []) {
      if (today >= w.date && (!d.verifiedOn || d.verifiedOn < w.date)) {
        out.push({ docId: d.id, date: w.date, what: w.what, verifiedOn: d.verifiedOn });
      }
    }
  }
  return out;
}

/** Shape problems: every rail doc carries its drawing guidance and dates. */
export function freshnessShapeProblems(docs: readonly KbDoc[]): string[] {
  const out: string[] = [];
  for (const d of docs) {
    if (d.id === "glossary") continue;
    if (!d.verifiedOn || !ISO.test(d.verifiedOn)) out.push(`${d.id}: missing or malformed verifiedOn`);
    if (!d.draw || !d.dontDraw) out.push(`${d.id}: missing Draw / Don't draw guidance`);
    if (!d.verifiedSources?.length) out.push(`${d.id}: no verifiedSources`);
    for (const u of d.verifiedSources ?? []) if (!/^https:\/\//.test(u)) out.push(`${d.id}: source is not an https URL: ${u}`);
    for (const w of d.watch ?? []) if (!ISO.test(w.date)) out.push(`${d.id}: malformed watch date ${w.date}`);
  }
  return out;
}

// ── Warnings and summary (never fail the build) ─────────────────────────────

/** A doc not re-verified for this many days gets a warning (not a failure). */
export const UNVERIFIED_WARN_DAYS = 90;

function daysBetween(from: string, to: string): number {
  return Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export type UnverifiedDoc = { docId: string; verifiedOn: string; ageDays: number };

/** Docs whose verifiedOn is more than `days` old (default 90), oldest first. Glossary and undated docs are skipped (the shape check reports those). */
export function unverifiedDocs(docs: readonly KbDoc[], today: string, days: number = UNVERIFIED_WARN_DAYS): UnverifiedDoc[] {
  const out: UnverifiedDoc[] = [];
  for (const d of docs) {
    if (d.id === "glossary" || !d.verifiedOn || !ISO.test(d.verifiedOn)) continue;
    const ageDays = daysBetween(d.verifiedOn, today);
    if (ageDays > days) out.push({ docId: d.id, verifiedOn: d.verifiedOn, ageDays });
  }
  return out.sort((a, b) => b.ageDays - a.ageDays);
}

export type NextWatch = { docId: string; date: string; what: string; inDays: number };

/** The soonest watch date that has not passed yet (today counts as passed, matching staleWatches). */
export function nextWatch(docs: readonly KbDoc[], today: string): NextWatch | null {
  let best: NextWatch | null = null;
  for (const d of docs) {
    for (const w of d.watch ?? []) {
      if (!ISO.test(w.date) || w.date <= today) continue;
      if (!best || w.date < best.date) best = { docId: d.id, date: w.date, what: w.what, inDays: daysBetween(today, w.date) };
    }
  }
  return best;
}

export type KbHealth = {
  today: string;
  docs: number;
  watchDates: number;
  /** Watch dates that have passed with the doc not re-verified (what the gate fails on). */
  overdueWatches: StaleWatch[];
  /** verifiedOn more than UNVERIFIED_WARN_DAYS old. Warn only. */
  unverified: UnverifiedDoc[];
  nextWatch: NextWatch | null;
};

/** One-call KB health summary, for the freshness gate and the QA crew. Pure; pass `today` (YYYY-MM-DD) in tests. */
export function kbHealth(docs: readonly KbDoc[], today: string = new Date().toISOString().slice(0, 10)): KbHealth {
  return {
    today,
    docs: docs.length,
    watchDates: docs.reduce((n, d) => n + (d.watch?.length ?? 0), 0),
    overdueWatches: staleWatches(docs, today),
    unverified: unverifiedDocs(docs, today),
    nextWatch: nextWatch(docs, today),
  };
}
