import { Redis } from "@upstash/redis";
import { createLivenessProbe, dbEnabled, dbLive, fofRpc } from "@/lib/db";
import { hasLiveAiKey } from "@/lib/agent/models";

/**
 * App-level daily spend ceiling — a hard kill-switch independent of per-IP rate
 * limits and of how widely the link spreads. Spend is estimated per run (see
 * cost.ts) and accumulated per UTC day; once the day's total crosses the cap,
 * the paid (heavy) capabilities refuse until the next day, while templates and
 * cheap explain turns keep working.
 *
 * Distributed store so the tally is accurate ACROSS serverless instances (the
 * whole point of a global cap), in priority order:
 *   1. Postgres functions (fof_spend_add / fof_spend_peek) via src/lib/db.ts:
 *      Neon when DATABASE_URL is set. The preferred global tally, atomic in
 *      Postgres.
 *   2. Upstash/Vercel-KV REST when those vars are set.
 *   3. Otherwise a per-instance in-memory tally (a real backstop for a
 *      low-traffic beta).
 * The Anthropic console workspace limit is still the true ceiling — this just
 * stops a runaway early and loudly. A failing distributed call degrades to the
 * next tier rather than dropping the cap.
 */

// Owner decision 2026-10-02: up to $20/day of AI spend is acceptable, so a runaway link is throttled to $20/day
// of AI spend before the heavy capabilities pause. Override with FOF_DAILY_USD_CAP
// (prod may set it); the OpenRouter key limit is the true ceiling.
// Kept in sync with .env.example so an unset env can't silently drop the cap.
const DEFAULT_CAP_USD = 20;

export function dailyCapUsd(): number {
  const v = Number(process.env.FOF_DAILY_USD_CAP);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_CAP_USD;
}

// The route refuses a new run once the day's remaining budget drops below this —
// reserving a small slice so near-simultaneous pre-run checks can't collectively
// overshoot the cap. A negligible fraction of a $20/day cap. Single source of
// truth, shared by the agent route (the gate) and /admin/status (observability).
export const CAP_HEADROOM_USD = 0.1;

function redisFromEnv(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  try {
    return new Redis({ url, token });
  } catch {
    return null;
  }
}

const redis = redisFromEnv();

function dayStamp(): string {
  // UTC day — a simple, predictable reset boundary for a soft daily cap.
  return new Date().toISOString().slice(0, 10);
}
function dayKey(): string {
  return `fofbudget:${dayStamp()}`;
}

let mem = { day: "", usd: 0 };
function memToday() {
  const day = dayStamp();
  if (mem.day !== day) mem = { day, usd: 0 };
  return mem;
}

export async function getDailySpend(): Promise<number> {
  // Tier 1: Postgres distributed tally (Neon).
  if (dbEnabled()) {
    const v = await fofRpc<number | string>("fof_spend_peek", { p_day: dayStamp() });
    if (v !== null) {
      const n = typeof v === "number" ? v : Number(v);
      return Number.isFinite(n) ? n : 0;
    }
    // null => database unavailable; fall through to the next tier.
  }
  // Tier 2: Upstash/Vercel-KV.
  if (redis) {
    try {
      const v = await redis.get<number | string>(dayKey());
      const n = typeof v === "number" ? v : Number(v);
      return Number.isFinite(n) ? n : 0;
    } catch {
      // fall through to in-memory
    }
  }
  // Tier 3: per-instance in-memory.
  return memToday().usd;
}

export async function addSpend(usd: number): Promise<void> {
  if (!usd || usd <= 0) return;
  // Tier 1: Postgres distributed tally (atomic upsert).
  if (dbEnabled()) {
    const total = await fofRpc<number | string>("fof_spend_add", {
      p_day: dayStamp(),
      p_usd: usd,
    });
    if (total !== null) return;
    // null => database unavailable; fall through to the next tier. The charge
    // lands in a tier that getDailySpend() (database-first) will NOT see, so the
    // authoritative daily tally silently under-counts — log loudly so the drift
    // is at least observable in the function logs.
    console.error(
      `[budget] SPEND DRIFT: database spend write failed; $${usd.toFixed(4)} falls back to ${redis ? "Upstash/KV" : "per-instance memory"} and is invisible to the database-first daily tally.`,
    );
  }
  // Tier 2: Upstash/Vercel-KV.
  if (redis) {
    try {
      const key = dayKey();
      await redis.incrbyfloat(key, usd);
      await redis.expire(key, 60 * 60 * 48); // auto-clear after 2 days
      return;
    } catch {
      // fall through to in-memory
    }
  }
  // Tier 3: per-instance in-memory.
  memToday().usd += usd;
}

/**
 * Dollars left under today's cap (never negative). The route refuses a run when
 * there isn't at least a small slice of budget left, rather than only at the
 * exact cap — narrowing the window where near-simultaneous runs each pass the
 * pre-run check and collectively overshoot. Costs the same single tally read as
 * the old exact-cap check.
 */
export async function capHeadroomUsd(): Promise<number> {
  return Math.max(0, dailyCapUsd() - (await getDailySpend()));
}

/** True when a cross-instance tally backs the cap (Postgres or Upstash/KV). When
 *  false, the cap + per-IP limits are per-lambda only and NOT globally enforced. */
export function sharedStoreConfigured(): boolean {
  return dbEnabled() || redis !== null;
}

const redisProbe = createLivenessProbe(
  async (timeoutMs) => {
    if (!redis) return false;
    const ping = redis.ping().then((r) => r === "PONG");
    ping.catch(() => {});
    return Promise.race([ping, new Promise<boolean>((res) => setTimeout(() => res(false), timeoutMs))]);
  },
  { ttlMs: 45_000, timeoutMs: 2_500, coldTimeoutMs: 5_000 },
);

/**
 * True only when a shared store ANSWERED recently (cached ~45s per instance):
 * Postgres (Neon) first, then Upstash/KV. Unlike
 * sharedStoreConfigured() (env presence), this catches a configured-but-down
 * store, which would otherwise silently degrade the cap and limits to
 * per-instance memory. Used by the agent gate, /api/health and /admin status.
 */
export async function sharedStoreLive(): Promise<boolean> {
  if (dbEnabled() && (await dbLive())) return true;
  if (redis && (await redisProbe.check())) return true;
  return false;
}

/** Refuse paid runs when no shared store is configured, so a prod deploy can't
 *  silently fall back to a per-instance (ineffective) cap. Explicit
 *  FOF_REQUIRE_SHARED_CAP wins; otherwise Vercel live-key deploys require the
 *  shared cap by default. Fixture mode and local dev still work without a store. */
export function requireSharedStore(): boolean {
  if (process.env.FOF_REQUIRE_SHARED_CAP === "1") return true;
  if (process.env.FOF_REQUIRE_SHARED_CAP === "0") return false;
  return !!process.env.VERCEL && hasLiveAiKey() && process.env.AI_PROVIDER !== "fixture";
}

let warnedNoStore = false;
/** One-time loud warning when the cap has no cross-instance backing — the single
 *  most likely prod misconfiguration that quietly defeats the global cap. */
export function warnIfNoSharedStore(): void {
  if (warnedNoStore || sharedStoreConfigured()) return;
  warnedNoStore = true;
  console.warn(
    "[budget] No shared store (Postgres or Upstash/KV) configured: the daily $ cap and per-IP rate limits are PER-INSTANCE only and are NOT globally enforced on serverless. Set DATABASE_URL (Neon via the Vercel Marketplace), or UPSTASH_REDIS_REST_URL + token, in production.",
  );
}
