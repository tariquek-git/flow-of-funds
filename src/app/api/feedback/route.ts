import { after, NextRequest } from "next/server";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { crossOriginRefusal, missingOriginRefusal, readJsonCapped } from "@/lib/sameOrigin";
import { dbEnabled, fofRpc } from "@/lib/db";
import { notifyFeedback } from "@/lib/capAlert";
import { INTERNAL_HEADER, internalVerdict } from "@/lib/internalTraffic";
import { FEEDBACK_COMMENT_MAX, cleanFeedbackEmail } from "@/lib/feedbackPrompt";

export const runtime = "nodejs";

/**
 * Feedback sink. Behind the gate (middleware covers /api/* except unlock),
 * rate-limited, and logged as one structured line per submission so it's
 * greppable in the Vercel runtime logs (`evt":"feedback"`). For owner review we
 * capture the FULL context: the note, sentiment, the flow snapshot, the session
 * id, AND the generation prompt that produced the flow — so each item is
 * reviewable on its own ("what they asked → what they got → what they said").
 * No name or account is requested; everything is length-capped. The in-app copy
 * already tells users their last prompt is sent as context.
 *
 * The "Is this right?" prompt beside the diagram (FlowRating) adds a rating
 * (up/down), an optional short comment, the capability that drew the diagram,
 * a feedbackId that ties the one-tap rating to a note sent after it, and an
 * OPTIONAL email so we can reply. The email is stored in the feedback row only
 * (shown in /admin, for replying), never in the runtime log line or the owner
 * webhook below, and never in analytics. See /privacy.
 *
 * Owner alert: each accepted entry is also posted to FOF_ALERT_WEBHOOK_URL when
 * set (lib/capAlert notifyFeedback): rating, comment, capability and flow id,
 * never the email or the prompt. Internal traffic (?internal=1, release checks)
 * is stored but not alerted.
 *
 * Durable storage: when the database (Neon) is configured we also persist each
 * entry via the `fof_feedback_add` function (the same length-capped payload).
 * The console.log line is kept as a backup sink so feedback is never lost if
 * the DB write fails or no database is set.
 */
export async function POST(req: NextRequest): Promise<Response> {
  // Same-origin only (CSRF guard, lib/sameOrigin), before any rate-limit or DB work.
  const refused = crossOriginRefusal(req) ?? missingOriginRefusal(req);
  if (refused) return refused;

  const rl = await rateLimit("feedback", clientIp(req), 5, 300); // 5 / 5 min
  if (!rl.ok) {
    return Response.json(
      { error: "Thanks. You've sent a few already. Try again in a little while." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  // 64 KB: a 2,000-char message plus a flow snapshot capped at 40,000 chars.
  const parsed = await readJsonCapped(req, 64 * 1024);
  if (!parsed.ok) return parsed.res;
  if (!parsed.body || typeof parsed.body !== "object") {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const body = parsed.body as Record<string, unknown>;

  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max).trim() : "");
  const message = str(body.message, 2000);
  if (!message) return Response.json({ error: "Feedback can't be empty" }, { status: 400 });

  // The diagram the feedback is about, stored so /admin can show exactly what the
  // visitor was looking at — even when no conversation row exists for it. Derived,
  // illustrative data (no PII); size-guarded so a payload can't be abused to bloat
  // the store. Anything malformed or oversized degrades to null, never throws.
  const flowSnapshot = (v: unknown): unknown => {
    if (!v || typeof v !== "object") return null;
    try {
      return JSON.stringify(v).length <= 40000 ? v : null;
    } catch {
      return null;
    }
  };

  const rating = body.rating === "up" || body.rating === "down" ? body.rating : null;
  const internal = internalVerdict({ header: req.headers.get(INTERNAL_HEADER), prompt: body.lastPrompt });
  const entry = {
    evt: "feedback",
    at: new Date().toISOString(),
    sentiment: str(body.sentiment, 20) || null, // "wrong" | "confusing" | "love" | "up" | "down"
    message,
    // One-tap prompt fields (null for the general feedback form).
    rating,
    comment: str(body.comment, FEEDBACK_COMMENT_MAX) || null,
    // Optional, only so we can reply. Malformed input is dropped, not stored.
    email: cleanFeedbackEmail(body.email),
    capability: str(body.capability, 20) || null,
    feedbackId: /^[A-Za-z0-9_-]{6,40}$/.test(String(body.feedbackId ?? "")) ? String(body.feedbackId) : null,
    source: str(body.source, 20) || null,
    isInternal: internal.isInternal,
    internalReason: internal.internalReason,
    flowTitle: str(body.flowTitle, 200) || null,
    flowId: str(body.flowId, 100) || null,
    // Join key to the conversation log so feedback ↔ a session's runs can be
    // cross-linked in /admin (see fof.conversations.payload.sessionId).
    sessionId: str(body.sessionId, 100) || null,
    // The exact diagram snapshot (the "what is happening where" link).
    flow: flowSnapshot(body.flow),
    // The generation prompt that produced this flow — stored so the owner has
    // the full "what they asked" context when reviewing the feedback.
    lastPrompt: str(body.lastPrompt, 2000) || null,
    detail: str(body.detail, 20) || null,
    path: str(body.path, 300) || null,
  };
  // Backup sink, always written. The email stays out of runtime logs: it is
  // kept only in the feedback row, for replying (see /privacy).
  const { email: _email, ...loggable } = entry;
  console.log(JSON.stringify({ ...loggable, hasEmail: entry.email !== null }));

  // Durable storage (best-effort): persist the same length-capped entry. Awaited
  // so the write is durable before we return — serverless can freeze right after
  // the response, so fire-and-forget would risk dropping it. fofRpc never throws
  // and is timeout-capped (~2.5s); the console.log above is the backstop.
  if (dbEnabled()) {
    const id = await fofRpc("fof_feedback_add", { p_payload: entry });
    if (id === null) {
      // A runtime log is a backup, not confirmation of owner-visible storage.
      return Response.json(
        { error: "We couldn't save your feedback. Please try again in a moment." },
        { status: 503 },
      );
    }
  }

  // Tell the owner, after the response (never delays or fails the request).
  if (!internal.isInternal) {
    const alert = () =>
      notifyFeedback({
        rating,
        comment: entry.comment ?? (rating ? null : entry.message),
        capability: entry.capability,
        flowId: entry.flowId,
        feedbackId: entry.feedbackId,
        source: entry.source,
        hasEmail: entry.email !== null,
      });
    try {
      after(alert);
    } catch {
      // Outside a request scope (scripts): fire and forget.
      void alert();
    }
  }

  return Response.json({ ok: true });
}
