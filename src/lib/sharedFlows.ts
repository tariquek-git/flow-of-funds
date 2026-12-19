/**
 * Short share links: /s/<id>, where <id> is 10 random base62 characters and the
 * diagram itself lives in fof.shared_flows (db/migrations/0005_shared_flows.sql).
 *
 * Why: the old link packed the whole diagram into the URL (/share/<hash>,
 * ~4,400 chars for a typical flow), which LinkedIn and most chat apps mangle.
 * Old /share/<hash> and /studio#f=<hash> links keep working (lib/share.ts).
 *
 * What is stored: the validated flow only. Follow-up suggestions (they are
 * prompts) are dropped, curated/verified signals the payload cannot back up are
 * downgraded (sanitizeSharedProvenance), and anything over MAX_SHARED_FLOW_BYTES
 * is refused. No prompt, session id, IP or visitor id is ever written. Rows
 * expire after 90 days (fof_share_get stops returning them; fof_purge_expired
 * deletes them).
 *
 * Pure helpers are exported for scripts/test.ts; the storage calls take the rpc
 * as a parameter so the same code runs against PGlite in scripts/check-db.ts.
 */
import { validateRequestFlow } from "./schema/validate";
import type { FlowOfFunds } from "./schema/flow";
import { sanitizeSharedProvenance } from "./trust/sharedProvenance";

export const SHARE_ID_LENGTH = 10;
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SHARE_ID_RE = /^[A-Za-z0-9]{10}$/;

/** App-side ceiling on the stored JSON (the database refuses > 64 KB too). */
export const MAX_SHARED_FLOW_BYTES = 60 * 1024;

/** 10 chars of base62 from a CSPRNG, unbiased (rejection sampling). ~59.5 bits. */
export function generateShareId(random: (n: number) => Uint8Array = cryptoBytes): string {
  let out = "";
  while (out.length < SHARE_ID_LENGTH) {
    for (const b of random(16)) {
      // 248 = 62 * 4: bytes >= 248 would bias the low characters, so skip them.
      if (b < 248) out += BASE62[b % 62];
      if (out.length === SHARE_ID_LENGTH) break;
    }
  }
  return out;
}

function cryptoBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

export function isShareId(id: unknown): id is string {
  return typeof id === "string" && SHARE_ID_RE.test(id);
}

export type PreparedShare = { ok: true; flow: FlowOfFunds; bytes: number } | { ok: false; reason: "invalid" | "too_large" };

/**
 * Validate and trim an UNTRUSTED client flow into exactly what we store:
 * request-boundary schema + bounds, provenance downgrade, no follow-up prompts,
 * size-capped. Pure.
 */
export function prepareFlowForSharing(candidate: unknown): PreparedShare {
  const result = validateRequestFlow(candidate);
  if (!result.ok) return { ok: false, reason: "invalid" };
  const { suggestedFollowups: _prompts, ...rest } = sanitizeSharedProvenance(result.flow);
  const flow = rest as FlowOfFunds;
  const bytes = new TextEncoder().encode(JSON.stringify(flow)).length;
  if (bytes > MAX_SHARED_FLOW_BYTES) return { ok: false, reason: "too_large" };
  return { ok: true, flow, bytes };
}

type Rpc = <T>(fn: "fof_share_put" | "fof_share_get", args: Record<string, unknown>) => Promise<T | null>;

/**
 * Store a prepared flow under a fresh id. Retries on the (astronomically rare)
 * id collision. Returns the id, or null when the database is unavailable.
 */
export async function storeSharedFlow(rpc: Rpc, flow: FlowOfFunds, newId: () => string = generateShareId): Promise<string | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = newId();
    const stored = await rpc<boolean>("fof_share_put", { p_id: id, p_flow: flow });
    if (stored === true) return id;
    if (stored === null) return null; // backend down: the caller falls back to a hash link
  }
  return null;
}

/**
 * Load a shared flow by id. Returns null for a malformed id, an unknown or
 * expired id, or a stored row that no longer validates (schema drift). Never throws.
 */
export async function loadSharedFlow(rpc: Rpc, id: string): Promise<FlowOfFunds | null> {
  if (!isShareId(id)) return null;
  try {
    const raw = await rpc<unknown>("fof_share_get", { p_id: id });
    if (!raw || typeof raw !== "object") return null;
    const result = validateRequestFlow(raw);
    return result.ok ? sanitizeSharedProvenance(result.flow) : null;
  } catch {
    return null;
  }
}
