import { NextRequest, NextResponse } from "next/server";
import { dbEnabled, fofRpc } from "@/lib/db";
import { constantTimeEqual } from "@/lib/gate";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Days of conversations / feedback / events / daily audits to keep. */
const RETENTION_DAYS = 90;

type PurgeCounts = Record<string, number>;

/**
 * Cron-triggered retention purge (owner decision: keep data 90 days). Vercel
 * Cron calls this once a day (see vercel.json) with
 * `Authorization: Bearer $CRON_SECRET`. Auth is identical to
 * /api/cron/daily-audit: without `CRON_SECRET` the route fails closed (503);
 * a wrong or missing bearer gets 401.
 *
 * The work is one call to `public.fof_purge_expired(90)` (db/migrations/0004,
 * extended in 0005), which deletes conversations, feedback, events, daily
 * audits and shared diagrams (short share links) older than 90
 * days, rate-limit counters whose window ended over an hour ago, and spend days
 * older than 400 days. The log line carries only the deleted row COUNTS, never
 * any row content.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 503 });
  }
  const auth = req.headers.get("authorization");
  if (!auth || !constantTimeEqual(auth, `Bearer ${secret}`)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!dbEnabled()) {
    console.log("[cron/retention] skipped: no database configured");
    return NextResponse.json({ ok: true, skipped: "no database configured" });
  }

  // Generous timeout: a first run over a large backlog can take a few seconds.
  const counts = await fofRpc<PurgeCounts>("fof_purge_expired", { p_days: RETENTION_DAYS }, 30_000);
  if (!counts || typeof counts !== "object") {
    console.error("[cron/retention] purge failed (database unavailable or function missing)");
    return NextResponse.json({ ok: false, error: "purge failed" }, { status: 500 });
  }
  const safe: Record<string, number> = {};
  for (const [k, v] of Object.entries(counts)) if (typeof v === "number") safe[k] = v;
  console.log(`[cron/retention] purged ${JSON.stringify(safe)}`);
  return NextResponse.json({ ok: true, deleted: safe });
}
