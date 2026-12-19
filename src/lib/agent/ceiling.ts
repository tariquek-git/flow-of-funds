/**
 * Global ceilings on HEAVY runs (generate/edit/critique) per minute, independent
 * of who is asking (security review H2). Per-IP limits don't bind against a
 * proxy pool or many browsers, so this caps the burn RATE for everyone:
 *  - per instance: an in-process fixed window (always on, no infra);
 *  - global: the shared rate-limit store via rateLimit() under one fixed key
 *    (per-instance too while no shared store is live; see review H1).
 * Tunable with FOF_INSTANCE_HEAVY_PER_MIN / FOF_GLOBAL_HEAVY_PER_MIN.
 *
 * Also home to the per-IP (per-key) daily heavy quota, FOF_HEAVY_PER_IP_PER_DAY
 * (default 25, lowered from a hard-coded 60 for the quiet launch).
 */
import { rateLimit, type RateResult } from "@/lib/ratelimit";

const DEFAULT_INSTANCE_PER_MIN = 20;
const DEFAULT_GLOBAL_PER_MIN = 40;
export const DEFAULT_HEAVY_PER_IP_PER_DAY = 25;

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;
}
export function instanceHeavyPerMin(): number {
  return envInt("FOF_INSTANCE_HEAVY_PER_MIN", DEFAULT_INSTANCE_PER_MIN);
}
export function globalHeavyPerMin(): number {
  return envInt("FOF_GLOBAL_HEAVY_PER_MIN", DEFAULT_GLOBAL_PER_MIN);
}
/** Heavy runs (generate/edit/critique) one rate key may start per day. */
export function heavyPerIpPerDay(): number {
  return envInt("FOF_HEAVY_PER_IP_PER_DAY", DEFAULT_HEAVY_PER_IP_PER_DAY);
}

let win = { resetAt: 0, count: 0 };

/** Consume one per-instance heavy slot for the current minute. */
export function hitInstanceCeiling(now = Date.now()): RateResult {
  if (win.resetAt <= now) win = { resetAt: now + 60_000, count: 0 };
  win.count += 1;
  const limit = instanceHeavyPerMin();
  const ok = win.count <= limit;
  return {
    ok,
    limit,
    remaining: Math.max(0, limit - win.count),
    retryAfterSec: ok ? 0 : Math.max(1, Math.ceil((win.resetAt - now) / 1000)),
  };
}

/** Consume one global heavy slot (shared store) for the current minute. */
export function hitGlobalCeiling(): Promise<RateResult> {
  return rateLimit("agent-heavy-global", "all", globalHeavyPerMin(), 60);
}

/** Test hook. */
export function resetInstanceCeiling(): void {
  win = { resetAt: 0, count: 0 };
}
