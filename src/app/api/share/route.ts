import { NextRequest } from "next/server";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { ipRateKey } from "@/lib/ipkey";
import { crossOriginRefusal } from "@/lib/sameOrigin";
import { dbEnabled, fofRpc } from "@/lib/db";
import { prepareFlowForSharing, storeSharedFlow } from "@/lib/sharedFlows";

export const runtime = "nodejs";

/** Refuse a body this large before parsing it (a stored flow is capped at 60 KB). */
const MAX_BODY_BYTES = 256 * 1024;

/**
 * Create a short share link. POST { flow } -> 200 { id, path: "/s/<id>" }.
 *
 * The flow is validated and trimmed (lib/sharedFlows.ts) and stored in
 * fof.shared_flows for 90 days. Nothing else about the request is stored: no
 * prompt, no session id, no IP (the rate-limit key is a one-way hash).
 *
 * 503 when the database is not configured or unavailable. The studio then falls
 * back to the long /share/<hash> link, so "Copy link" always produces something.
 * Browser-only and same-origin: a present Origin must match our host
 * (lib/sameOrigin, the CSRF guard shared with /api/agent), and an Origin-less
 * POST is refused outright. Every browser sends Origin on a fetch POST, so the
 * studio's own "Copy link" is unaffected; a request without one is a script
 * or server writing rows into fof.shared_flows. Rate-limited per network with
 * the same /64-collapsing ipRateKey as /api/agent, so rotating addresses inside
 * one IPv6 subscriber prefix cannot mint fresh buckets.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const refused = crossOriginRefusal(req);
  if (refused) return refused;
  if (req.headers.get("origin") === null) {
    return Response.json(
      { error: "Direct (non-browser) requests aren't allowed for this endpoint." },
      { status: 403 },
    );
  }

  const rl = await rateLimit("share", ipRateKey(clientIp(req)), 30, 3600); // 30 links an hour
  if (!rl.ok) {
    return Response.json(
      { error: "You've made a lot of links in a short time. Try again in a little while." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  if (!dbEnabled()) {
    return Response.json({ error: "Short links are unavailable right now." }, { status: 503 });
  }

  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BODY_BYTES) {
    return Response.json({ error: "This diagram is too large to share as a short link." }, { status: 413 });
  }
  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) {
      return Response.json({ error: "This diagram is too large to share as a short link." }, { status: 413 });
    }
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "We couldn't read this diagram." }, { status: 400 });
  }

  const prepared = prepareFlowForSharing((body as { flow?: unknown } | null)?.flow);
  if (!prepared.ok) {
    return prepared.reason === "too_large"
      ? Response.json({ error: "This diagram is too large to share as a short link." }, { status: 413 })
      : Response.json({ error: "We couldn't read this diagram." }, { status: 400 });
  }

  const id = await storeSharedFlow(fofRpc, prepared.flow);
  if (!id) {
    return Response.json({ error: "Short links are unavailable right now." }, { status: 503 });
  }
  return Response.json({ id, path: `/s/${id}` }, { headers: { "Cache-Control": "no-store" } });
}
