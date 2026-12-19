import { neon } from "@neondatabase/serverless";

/**
 * Server-only data access for the distributed store (rate limit, daily spend
 * cap, conversation/event/feedback/daily-audit logging, /admin reads).
 *
 * Why this exists: the rate limit and daily spend cap MUST be shared across all
 * serverless instances, otherwise the real ceiling on Vercel is N x the intended
 * value (one counter per warm lambda). All of it lives behind 18 `public.fof_*`
 * Postgres functions over the `fof` schema (db/migrations).
 *
 * Backend, chosen purely by env vars (read per call, no rebuild needed):
 *   - Neon Postgres when DATABASE_URL is set. That is the variable the Vercel
 *     Marketplace Neon integration injects. We use the @neondatabase/serverless
 *     HTTP driver: one stateless HTTPS request per query, no pool/socket to
 *     leak, fine on serverless and edge.
 *   - Otherwise dbEnabled() is false and callers fall through to Upstash/KV or
 *     the per-instance in-memory tier.
 *
 * Contract every call site relies on: the result is the function's JSON value
 * (scalar functions -> bare JSON value with numbers as numbers; table
 * functions -> array of row objects; jsonb functions -> the jsonb value), and
 * `null` means "backend unavailable". It NEVER throws and is timeout-guarded, so
 * a database blip degrades gracefully instead of failing the request.
 */

type PgType = "text" | "integer" | "date" | "numeric" | "jsonb";
type Param = { type: PgType; required?: true; default?: string | number | null };
type FnSpec = { returns: "scalar" | "table"; params: Record<string, Param> };

const req = (type: PgType): Param => ({ type, required: true });
const opt = (type: PgType, def: string | number | null): Param => ({ type, default: def });

/**
 * The exact function surface (mirrors db/migrations/0002_fof_functions.sql,
 * 0004_fof_retention.sql, 0005_shared_flows.sql, 0006_rate_refund.sql and
 * 0008_daily_digest.sql).
 * Defaults mirror the SQL defaults. Every call emits EVERY parameter in named
 * notation with an explicit cast, so Postgres always resolves the one full
 * signature. That removes any fof_admin_stats(text) vs (text, text) overload
 * ambiguity, even against a database that still carries legacy overloads.
 */
export const FOF_FUNCTIONS = {
  fof_rate_hit: {
    returns: "table",
    params: { p_key: req("text"), p_limit: req("integer"), p_window_seconds: req("integer") },
  },
  // Give one token back (db/migrations/0006): a paused run must not use quota.
  fof_rate_refund: { returns: "scalar", params: { p_key: req("text") } },
  fof_spend_add: { returns: "scalar", params: { p_day: req("date"), p_usd: req("numeric") } },
  fof_spend_peek: { returns: "scalar", params: { p_day: req("date") } },
  fof_log_query: { returns: "scalar", params: { p_payload: req("jsonb") } },
  fof_log_event: { returns: "scalar", params: { p_payload: req("jsonb") } },
  fof_feedback_add: { returns: "scalar", params: { p_payload: req("jsonb") } },
  fof_log_daily_audit: { returns: "scalar", params: { p_payload: req("jsonb") } },
  fof_admin_list: {
    returns: "scalar",
    params: {
      p_secret: req("text"),
      p_limit: opt("integer", 50),
      p_offset: opt("integer", 0),
      p_outcome: opt("text", null),
    },
  },
  fof_admin_session_list: {
    returns: "scalar",
    params: { p_secret: req("text"), p_session: req("text"), p_limit: opt("integer", 200) },
  },
  fof_admin_stats: { returns: "scalar", params: { p_secret: req("text"), p_since: opt("text", null) } },
  fof_admin_feedback: {
    returns: "scalar",
    params: { p_secret: req("text"), p_limit: opt("integer", 50), p_offset: opt("integer", 0) },
  },
  fof_admin_events: {
    returns: "scalar",
    params: { p_secret: req("text"), p_since: opt("text", null), p_event: opt("text", null) },
  },
  fof_admin_daily_audits: {
    returns: "scalar",
    params: { p_secret: req("text"), p_limit: opt("integer", 200) },
  },
  // Daily digest aggregates for a bounded window (db/migrations/0008).
  fof_admin_digest: {
    returns: "scalar",
    params: { p_secret: req("text"), p_from: req("text"), p_to: req("text") },
  },
  // Retention (db/migrations/0004): called only by /api/cron/retention.
  fof_purge_expired: { returns: "scalar", params: { p_days: opt("integer", 90) } },
  // Short share links (db/migrations/0005): /api/share writes, /s/<id> reads.
  fof_share_put: { returns: "scalar", params: { p_id: req("text"), p_flow: req("jsonb") } },
  fof_share_get: { returns: "scalar", params: { p_id: req("text") } },
} satisfies Record<string, FnSpec>;

export type FofFunction = keyof typeof FOF_FUNCTIONS;

/**
 * Build the parameterized SQL for one function call. Pure (no I/O) so the test
 * harness (scripts/check-db.ts) runs the SAME text against PGlite.
 *
 * The call is wrapped so the single result column `v` is jsonb, which both the
 * Neon driver and PGlite parse with JSON.parse (bigint/numeric -> JSON numbers,
 * TABLE -> array of rows).
 *
 * Returns null for an unknown function, an unknown argument name, or a missing
 * required argument.
 */
export function buildFofQuery(
  fn: string,
  args: Record<string, unknown>,
): { text: string; params: unknown[] } | null {
  const spec = (FOF_FUNCTIONS as Record<string, FnSpec>)[fn];
  if (!spec) return null;
  for (const k of Object.keys(args)) if (!(k in spec.params)) return null;

  const params: unknown[] = [];
  const named: string[] = [];
  for (const [name, p] of Object.entries(spec.params)) {
    let v = args[name];
    if (v === undefined) {
      if (p.required) return null;
      v = p.default ?? null;
    }
    if (p.type === "jsonb" && v !== null) v = JSON.stringify(v);
    params.push(v);
    named.push(`${name} => $${params.length}::${p.type}`);
  }
  const call = `public.${fn}(${named.join(", ")})`;
  const text =
    spec.returns === "table"
      ? `select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) as v from ${call} r`
      : `select to_jsonb(${call}) as v`;
  return { text, params };
}

/** Runs one parameterized statement and returns its rows. */
export type SqlExecutor = (
  text: string,
  params: unknown[],
  signal: AbortSignal,
) => Promise<Array<Record<string, unknown>>>;

/**
 * Execute a `public.fof_*` call through any executor with the fofRpc contract:
 * JSON value or null, never throws, bounded by `timeoutMs` (the race also covers
 * an executor that ignores the abort signal). Exported for scripts/check-db.ts.
 */
export async function runFofQuery<T>(
  exec: SqlExecutor,
  fn: string,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<T | null> {
  const q = buildFofQuery(fn, args);
  if (!q) {
    console.error(`[db] rejected call to ${fn}: unknown function/argument or missing required argument`);
    return null;
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  try {
    const run = exec(q.text, q.params, controller.signal).then((rows) => {
      const row = rows[0];
      return (row && "v" in row ? (row.v as T) : null) ?? null;
    });
    // If the timeout wins, a later rejection of `run` must not surface as an
    // unhandled rejection (that can crash a Node process).
    run.catch(() => {});
    return await Promise.race([run, timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ── Neon transport ──────────────────────────────────────────────────────────────

function databaseUrl(): string | null {
  return process.env.DATABASE_URL?.trim() || null;
}

let neonCache: { url: string; exec: SqlExecutor } | null = null;

function neonExecutor(url: string): SqlExecutor {
  if (neonCache?.url === url) return neonCache.exec;
  const sql = neon(url);
  const exec: SqlExecutor = async (text, params, signal) =>
    (await sql.query(text, params, { fetchOptions: { signal } })) as Array<Record<string, unknown>>;
  neonCache = { url, exec };
  return exec;
}

// ── Public API ──────────────────────────────────────────────────────────────────

export type DbBackend = "neon";

/** Which database backend is configured, or null for none. */
export function dbBackend(): DbBackend | null {
  return databaseUrl() ? "neon" : null;
}

/** True when the Neon Postgres backend (DATABASE_URL) is configured. */
export function dbEnabled(): boolean {
  return dbBackend() !== null;
}

/**
 * Call a `public.fof_*` function and return its JSON result, or `null` if no
 * database is configured or the call fails. Callers MUST treat `null` as
 * "backend unavailable" and fall through to the next tier. Never throws.
 */
export async function fofRpc<T>(
  fn: FofFunction,
  args: Record<string, unknown>,
  timeoutMs = 2500,
): Promise<T | null> {
  const url = databaseUrl();
  if (url) {
    let exec: SqlExecutor;
    try {
      exec = neonExecutor(url);
    } catch {
      return null; // malformed DATABASE_URL: behave like any other backend failure
    }
    const out = await runFofQuery<T>(exec, fn, args, timeoutMs);
    if (out === null) invalidateDbLiveness();
    return out;
  }
  return null;
}

// ── Liveness probe ──────────────────────────────────────────────────────────────
//
// Env presence is NOT proof of a shared store: a paused/deleted database makes
// every fofRpc return null, and the cap/limits would silently drop to
// per-instance memory. dbLive() runs a real round trip and caches the answer so
// the hot path pays at most one probe per TTL per instance.

export type LivenessProbe = {
  /** Cached liveness; probes when the cache is stale or was invalidated. */
  check(): Promise<boolean>;
  /** Drop the cached answer so the next check() re-probes (call on a failed op). */
  invalidate(): void;
};

/**
 * Pure, clock-injectable probe cache (exported for scripts/check-db.ts).
 * The FIRST probe in an instance, and any probe after a failure, gets the
 * longer `coldTimeoutMs`, so a Neon compute waking from scale-to-zero is not
 * declared down on the first visitor. Later probes of a known-live store use
 * the short `timeoutMs`. Concurrent callers share one in-flight probe.
 */
export function createLivenessProbe(
  probe: (timeoutMs: number) => Promise<boolean>,
  opts: { ttlMs: number; timeoutMs: number; coldTimeoutMs: number; now?: () => number },
): LivenessProbe {
  const now = opts.now ?? Date.now;
  let cached: { ok: boolean; at: number } | null = null;
  let everUp = false;
  let inflight: Promise<boolean> | null = null;
  return {
    async check() {
      if (cached && now() - cached.at < opts.ttlMs) return cached.ok;
      if (inflight) return inflight;
      const timeout = everUp && cached?.ok !== false ? opts.timeoutMs : opts.coldTimeoutMs;
      inflight = probe(timeout)
        .catch(() => false)
        .then((ok) => {
          cached = { ok, at: now() };
          if (ok) everUp = true;
          inflight = null;
          return ok;
        });
      return inflight;
    },
    invalidate() {
      cached = null;
    },
  };
}

async function probeOnce(timeoutMs: number): Promise<boolean> {
  const url = databaseUrl();
  if (url) {
    let exec: SqlExecutor;
    try {
      exec = neonExecutor(url);
    } catch {
      return false;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(false);
      }, timeoutMs);
    });
    const run = exec("select 1 as v", [], controller.signal).then((rows) => rows[0]?.v === 1);
    run.catch(() => {});
    try {
      return await Promise.race([run, timeout]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
  return false;
}

const dbProbe = createLivenessProbe(probeOnce, { ttlMs: 45_000, timeoutMs: 2_500, coldTimeoutMs: 5_000 });

/**
 * True only when a database backend is configured AND answered a real query
 * recently (cached ~45s). This, not dbEnabled(), is what "shared store" means
 * for the spend-cap gate, /api/health and /admin status.
 */
export async function dbLive(): Promise<boolean> {
  if (!dbEnabled()) return false;
  return dbProbe.check();
}

/** Mark the cached liveness stale after a failed operation (next check re-probes). */
export function invalidateDbLiveness(): void {
  dbProbe.invalidate();
}
