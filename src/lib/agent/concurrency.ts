/**
 * In-process concurrency gate: prevents too many simultaneous agent runs from
 * overwhelming the AI provider's rate limits, and stops one visitor from
 * stacking parallel runs.
 *
 * Every successful acquire returns a LEASE. Releasing a lease is idempotent, so
 * the route can release on every exit path (stream finally, client abort,
 * stream cancel) without double-freeing someone else's slot. Each lease also
 * carries a timestamp, and any lease older than the TTL is pruned on the next
 * acquire: a run that hangs or a release that never runs can no longer lock a
 * visitor out for minutes (beta 2026-09-24: "You already have a request
 * running" outlived the request by ~4 minutes).
 *
 * Three limits, checked in order:
 *  - session: one run per browser session (FOF_AGENT_CONCURRENCY_PER_SESSION,
 *    default 1). This is the "still working on your last request" lock. It is
 *    keyed on the anonymous client session id, so two people behind one office
 *    IP (or two tabs with separate sessions) don't block each other.
 *  - client: a looser cap per IP key (/64 or /32) across all its sessions
 *    (FOF_AGENT_CONCURRENCY_PER_CLIENT, default 3). Minting fresh session ids
 *    cannot bypass this, and the per-IP rate limits in the route still apply.
 *  - global: slots per instance (FOF_AGENT_CONCURRENCY, default 2).
 *
 * Never blocks: a refused acquire returns immediately and the caller answers
 * with a calm 429.
 */

const DEFAULT_CONCURRENCY = 2;
const DEFAULT_PER_CLIENT = 3;
const DEFAULT_PER_SESSION = 1;
/** Safety-net TTL. Longer than a slow healthy run, well short of "stuck". */
const DEFAULT_TTL_SEC = 180;

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  if (!Number.isFinite(v) || v < 1) return fallback;
  return Math.floor(v);
}

const capacity = () => envInt("FOF_AGENT_CONCURRENCY", DEFAULT_CONCURRENCY);
const perClientCapacity = () => envInt("FOF_AGENT_CONCURRENCY_PER_CLIENT", DEFAULT_PER_CLIENT);
const perSessionCapacity = () => envInt("FOF_AGENT_CONCURRENCY_PER_SESSION", DEFAULT_PER_SESSION);
export const leaseTtlMs = () => envInt("FOF_AGENT_LOCK_TTL_SEC", DEFAULT_TTL_SEC) * 1000;

type Held = { clientKey: string; sessionKey: string; at: number };
const leases = new Map<number, Held>();
let nextId = 1;

export type Lease = {
  /** Idempotent: the first call frees the slot, later calls are no-ops. */
  release: () => void;
  readonly released: boolean;
};

export type RefuseReason = "session" | "client" | "global";
export type AcquireResult = { ok: true; lease: Lease } | { ok: false; reason: RefuseReason };

function prune(now: number): void {
  const ttl = leaseTtlMs();
  for (const [id, h] of leases) if (now - h.at > ttl) leases.delete(id);
}

function count(pred: (h: Held) => boolean): number {
  let n = 0;
  for (const h of leases.values()) if (pred(h)) n++;
  return n;
}

/**
 * Try to take a run slot. `sessionKey` is the anonymous browser session id;
 * when missing, the run is scoped to an "anon" session under the client key
 * (so session-less callers keep the old one-run-per-IP behaviour).
 */
export function acquireRun(opts: {
  clientKey: string;
  sessionKey?: string | null;
  now?: number;
}): AcquireResult {
  const now = opts.now ?? Date.now();
  prune(now);
  const clientKey = opts.clientKey;
  const sessionKey = `${clientKey}|${opts.sessionKey || "anon"}`;
  if (count((h) => h.sessionKey === sessionKey) >= perSessionCapacity()) return { ok: false, reason: "session" };
  if (count((h) => h.clientKey === clientKey) >= perClientCapacity()) return { ok: false, reason: "client" };
  if (leases.size >= capacity()) return { ok: false, reason: "global" };
  const id = nextId++;
  leases.set(id, { clientKey, sessionKey, at: now });
  let released = false;
  return {
    ok: true,
    lease: {
      release: () => {
        if (released) return;
        released = true;
        leases.delete(id);
      },
      get released() {
        return released;
      },
    },
  };
}

/** How many slots are currently in use (after pruning stale leases). */
export function activeCount(now = Date.now()): number {
  prune(now);
  return leases.size;
}

/** Calm, "we"-voiced copy for each refusal (docs/voice.md). */
export function refusalMessage(reason: RefuseReason): string {
  switch (reason) {
    case "session":
      return "We're still working on your last request. Give it a moment, then try again.";
    case "client":
      return "A few requests are already running from your network. Give it a moment, then try again.";
    default:
      return "The studio is busy handling other requests right now. Give it a moment and try again.";
  }
}

/** Machine-readable code on the 429 body so the client can show a calm note
    (not an error) and never retry it. */
export const RUN_IN_PROGRESS_CODE = "run_in_progress";
