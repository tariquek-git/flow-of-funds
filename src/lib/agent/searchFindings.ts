import type { SearchGateReason, SearchResult } from "./webSearch";

/**
 * Search-finding log. PRODUCT.md's loop ("promote search findings into the KB
 * after owner review") needs somewhere to read what the gated web search found.
 * Every search that returns official-source results becomes one first-party
 * event, `kb_search_finding`, written to fof.events through the existing
 * fof_log_event function (no migration). Pure here; the write is
 * searchFindingsLog.ts, the reader is scripts/search-findings.ts.
 *
 * NO USER TEXT, by construction. A finding is built only from:
 *   - rail    the model's `rail` field, run through the query sanitiser
 *   - query   the sanitised query the provider saw (the model's rail + question
 *             fields; emails, URLs, money, long numbers already removed)
 *   - results allowlisted host + title + snippet, already through scrubSnippet
 *   - cached, day
 *   - gate    why the tool was offered ("agentic" or a regex gate reason)
 * The visitor's prompt, history, session id, IP and geo never enter this file.
 * (The model authors rail and question, so a model that echoed a visitor's
 * words into them would carry those words, minus the patterns above. The
 * prompt tells it to name only the rail and a generic question.)
 */

export const SEARCH_FINDING_EVENT = "kb_search_finding";

/** One search's findings, as the session records them. */
export type SearchFinding = {
  rail: string;
  query: string;
  hosts: string[];
  results: { host: string; title: string; snippet: string }[];
  cached: boolean;
  /** UTC date, YYYY-MM-DD. */
  day: string;
  /** Why the tool was offered: "agentic" (the model chose) or a regex reason. */
  gate?: SearchGateReason;
};

export const FINDING_RAIL_CHARS = 60;

/** Build a finding from already-sanitised parts. Copies only the whitelisted fields. */
export function buildFinding(input: { rail: string; query: string; results: readonly SearchResult[]; cached: boolean; now?: Date; gate?: SearchGateReason }): SearchFinding {
  const results = input.results.map((r) => ({ host: r.host, title: r.title, snippet: r.snippet }));
  return {
    rail: input.rail,
    query: input.query,
    hosts: [...new Set(results.map((r) => r.host))],
    results,
    cached: input.cached,
    day: (input.now ?? new Date()).toISOString().slice(0, 10),
    ...(input.gate ? { gate: input.gate } : {}),
  };
}

export type FindingEventPayload = {
  event: typeof SEARCH_FINDING_EVENT;
  props: SearchFinding & { is_internal: boolean; internal_reason?: string };
  sessionId: null;
  ts: string;
  isInternal: boolean;
};

/** The fof.events payload. Internal traffic is stored, flagged, like conversations. */
export function findingEventPayload(f: SearchFinding, internal: { isInternal: boolean; internalReason?: string | null }, now: Date = new Date()): FindingEventPayload {
  return {
    event: SEARCH_FINDING_EVENT,
    props: {
      rail: f.rail,
      query: f.query,
      hosts: f.hosts,
      results: f.results.map((r) => ({ host: r.host, title: r.title, snippet: r.snippet })),
      cached: f.cached,
      day: f.day,
      ...(f.gate ? { gate: f.gate } : {}),
      is_internal: internal.isInternal,
      ...(internal.isInternal && internal.internalReason ? { internal_reason: internal.internalReason } : {}),
    },
    sessionId: null,
    ts: now.toISOString(),
    isInternal: internal.isInternal,
  };
}

// ── Reading ─────────────────────────────────────────────────────────────────

export type StoredFinding = SearchFinding & { at: string; internal: boolean };

/** Parse /api/admin/events `stats.recent` rows into findings; ignores anything else. */
export function parseFindings(recent: unknown): StoredFinding[] {
  if (!Array.isArray(recent)) return [];
  const out: StoredFinding[] = [];
  for (const row of recent) {
    if (!row || typeof row !== "object") continue;
    const r = row as { created_at?: unknown; event?: unknown; props?: unknown };
    if (r.event !== SEARCH_FINDING_EVENT || !r.props || typeof r.props !== "object") continue;
    const p = r.props as Record<string, unknown>;
    const results = Array.isArray(p.results)
      ? p.results.flatMap((x: unknown) => {
          const o = x as Record<string, unknown> | null;
          return o && typeof o.host === "string" ? [{ host: o.host, title: String(o.title ?? ""), snippet: String(o.snippet ?? "") }] : [];
        })
      : [];
    if (!results.length) continue;
    out.push({
      rail: typeof p.rail === "string" ? p.rail : "",
      query: typeof p.query === "string" ? p.query : "",
      hosts: [...new Set(results.map((x) => x.host))],
      results,
      cached: p.cached === true,
      day: typeof p.day === "string" ? p.day : typeof r.created_at === "string" ? r.created_at.slice(0, 10) : "",
      ...(typeof p.gate === "string" ? { gate: p.gate as SearchGateReason } : {}),
      at: typeof r.created_at === "string" ? r.created_at : "",
      internal: p.is_internal === true,
    });
  }
  return out;
}

/** `agentic`: how many of the searches the model chose (FOF_AGENTIC_SEARCH). */
export type FindingGroup = { rail: string; searches: number; agentic: number; hosts: Map<string, StoredFinding["results"]> };

/** Group by rail, then by host, newest first. Duplicate (host, title) pairs are shown once. */
export function groupFindings(findings: readonly StoredFinding[]): FindingGroup[] {
  const groups = new Map<string, FindingGroup>();
  const sorted = [...findings].sort((a, b) => b.at.localeCompare(a.at));
  for (const f of sorted) {
    const key = f.rail.toLowerCase() || "(no rail)";
    const g: FindingGroup = groups.get(key) ?? { rail: f.rail || "(no rail)", searches: 0, agentic: 0, hosts: new Map() };
    g.searches += 1;
    if (f.gate === "agentic") g.agentic += 1;
    for (const r of f.results) {
      const list = g.hosts.get(r.host) ?? [];
      if (!list.some((x) => x.title === r.title && x.snippet === r.snippet)) list.push(r);
      g.hosts.set(r.host, list);
    }
    groups.set(key, g);
  }
  return [...groups.values()];
}

export function formatFindings(findings: readonly StoredFinding[]): string {
  if (!findings.length) return "No search findings recorded.";
  const lines: string[] = [];
  for (const g of groupFindings(findings)) {
    lines.push(`## ${g.rail} (${g.searches} search${g.searches === 1 ? "" : "es"}${g.agentic ? `, ${g.agentic} model-chosen` : ""})`);
    for (const [host, results] of g.hosts) {
      lines.push(`  ${host}`);
      for (const r of results) lines.push(`    - ${r.title}`, `      ${r.snippet}`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}
