import { dbEnabled, fofRpc } from "@/lib/db";
import { rateLimit } from "@/lib/ratelimit";

/**
 * Owner alerts: the daily AI spend cap pausing new diagrams (notifyCapHit),
 * low OpenRouter credit (notifyLowCredit), and each rating or note left on a
 * diagram (notifyFeedback, below).
 *
 * ONE alert per UTC day, across all serverless instances:
 *  - a per-instance flag skips repeat work on a warm lambda;
 *  - the shared rate-limit store (Postgres, else Upstash/KV, else memory) is
 *    used as a one-token-per-day latch, so only the first instance to see the
 *    cap that day fires. No new table, no new service.
 *
 * Channels (no paid service):
 *  1. Always: one structured `console.error` line with evt "fof.cap_hit", which
 *     shows up in Vercel runtime logs (filter on "fof.cap_hit" or level error).
 *  2. Optional: a JSON POST to FOF_ALERT_WEBHOOK_URL (https only), e.g. a Slack
 *     or Discord incoming webhook. The payload carries no secrets and no user
 *     content: just the event name, day, reason and dollar figures. The URL
 *     itself is never logged, since webhook URLs often embed a token.
 *
 * Never throws: an alert failure must not change the response the user gets.
 */

export type CapHitReason = "cap_reached" | "run_would_exceed_cap";

export type CapHitInfo = {
  reason: CapHitReason;
  capUsd: number;
  spentUsd: number;
};

export type CapAlertResult = { fired: boolean; posted: boolean };

let alertedDay = "";

function dayStamp(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** The webhook URL when set and https; "" otherwise. */
export function alertWebhookUrl(): string {
  const raw = process.env.FOF_ALERT_WEBHOOK_URL?.trim() ?? "";
  if (!raw) return "";
  try {
    return new URL(raw).protocol === "https:" ? raw : "";
  } catch {
    return "";
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function capHitPayload(info: CapHitInfo, day: string) {
  return {
    evt: "fof.cap_hit",
    v: 1,
    day,
    reason: info.reason,
    capUsd: round2(info.capUsd),
    spentUsd: round2(Math.max(0, info.spentUsd)),
    message: `Flow of Funds paused new diagrams for ${day} (UTC): daily AI budget ~$${round2(info.capUsd)} reached.`,
  };
}

export async function notifyCapHit(
  info: CapHitInfo,
  deps: { fetch?: typeof fetch; now?: Date } = {},
): Promise<CapAlertResult> {
  try {
    const day = dayStamp(deps.now);
    if (alertedDay === day) return { fired: false, posted: false };
    alertedDay = day;
    // Shared latch: one token per UTC day for the whole deployment.
    const latch = await rateLimit("fof-cap-alert", `day-${day}`, 1, 86_400);
    if (!latch.ok) return { fired: false, posted: false };

    const payload = capHitPayload(info, day);
    console.error(JSON.stringify(payload));

    const posted = await postAlertWebhook(payload, { fetch: deps.fetch, failEvt: "fof.cap_alert_failed", failContext: { day } });
    return { fired: true, posted };
  } catch {
    return { fired: false, posted: false };
  }
}

/**
 * POST one alert to FOF_ALERT_WEBHOOK_URL (https only). Returns true when the
 * webhook accepted it, false when no URL is set or the POST failed. Never
 * throws and never logs the URL. `payload.message` is mirrored into `text`
 * and `content` so Slack and Discord webhooks render a readable line.
 */
export async function postAlertWebhook(
  payload: { message: string } & Record<string, unknown>,
  opts: { fetch?: typeof fetch; failEvt?: string; failContext?: Record<string, unknown> } = {},
): Promise<boolean> {
  const url = alertWebhookUrl();
  if (!url) return false;
  const doFetch = opts.fetch ?? fetch;
  const failEvt = opts.failEvt ?? "fof.alert_failed";
  try {
    const res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, text: payload.message, content: payload.message }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      console.error(JSON.stringify({ evt: failEvt, v: 1, ...opts.failContext, status: res.status }));
      return false;
    }
    return true;
  } catch (e) {
    console.error(JSON.stringify({ evt: failEvt, v: 1, ...opts.failContext, error: (e as Error).name }));
    return false;
  }
}

/** What the owner is told about one rating or note. */
export type FeedbackAlertInfo = {
  rating: "up" | "down" | null;
  comment: string | null;
  capability: string | null;
  flowId: string | null;
  feedbackId: string | null;
  source: string | null;
  hasEmail: boolean;
};

const FEEDBACK_ALERT_COMMENT_MAX = 500;

/**
 * The webhook payload for one rating or note. By contract it carries the
 * rating, the comment, the capability and the flow id, and NEVER the email
 * address or the prompt text (only whether an email was left, so the owner
 * knows to reply from /admin).
 */
export function feedbackAlertPayload(info: FeedbackAlertInfo) {
  const comment = info.comment ? info.comment.slice(0, FEEDBACK_ALERT_COMMENT_MAX) : null;
  const verdict = info.rating === "up" ? "Looks right (thumbs up)" : info.rating === "down" ? "Something's off (thumbs down)" : "Feedback";
  const parts = [
    `Flow of Funds feedback: ${verdict}.`,
    comment ? `"${comment}"` : null,
    info.capability ? `Capability: ${info.capability}.` : null,
    info.flowId ? `Flow: ${info.flowId}.` : null,
    info.hasEmail ? "They left an email for a reply; see /admin." : null,
  ].filter(Boolean);
  return {
    evt: "fof.feedback",
    v: 1,
    rating: info.rating,
    comment,
    capability: info.capability,
    flowId: info.flowId,
    feedbackId: info.feedbackId,
    source: info.source,
    hasEmail: info.hasEmail,
    message: parts.join(" "),
  };
}

/** Tell the owner about a rating or note. Never throws; false when not posted. */
export async function notifyFeedback(info: FeedbackAlertInfo, deps: { fetch?: typeof fetch } = {}): Promise<boolean> {
  try {
    return await postAlertWebhook(feedbackAlertPayload(info), { fetch: deps.fetch, failEvt: "fof.feedback_alert_failed" });
  } catch {
    return false;
  }
}

let creditAlertedDay = "";

/**
 * Low OpenRouter credit (under LOW_CREDIT_USD). Same once-per-UTC-day latch and
 * channels as notifyCapHit: one `console.error` line with evt "fof.credit_low",
 * plus the optional FOF_ALERT_WEBHOOK_URL POST. Carries only the dollar figure.
 * Never throws.
 */
export async function notifyLowCredit(
  info: { remainingUsd: number; thresholdUsd: number },
  deps: { fetch?: typeof fetch; now?: Date } = {},
): Promise<CapAlertResult> {
  try {
    const day = dayStamp(deps.now);
    if (creditAlertedDay === day) return { fired: false, posted: false };
    creditAlertedDay = day;
    const latch = await rateLimit("fof-credit-alert", `day-${day}`, 1, 86_400);
    if (!latch.ok) return { fired: false, posted: false };

    const payload = {
      evt: "fof.credit_low",
      v: 1,
      day,
      remainingUsd: round2(info.remainingUsd),
      thresholdUsd: info.thresholdUsd,
      message: `Flow of Funds: OpenRouter credit is $${round2(info.remainingUsd)} (under $${info.thresholdUsd}). Top up or the site pauses when it runs out.`,
    };
    console.error(JSON.stringify(payload));
    const posted = await postAlertWebhook(payload, { fetch: deps.fetch, failEvt: "fof.credit_alert_failed", failContext: { day } });
    return { fired: true, posted };
  } catch {
    return { fired: false, posted: false };
  }
}

export const CAP_HIT_EVENT = "cap_hit";

/**
 * The fof.events row for ONE refused request at the cap. The alert above fires
 * once a day; this counts every hit, for the daily digest. Reason and the
 * internal flag only: no session id, no prompt, no IP.
 */
export function capHitEventPayload(
  reason: CapHitReason,
  internal: { isInternal: boolean; internalReason?: string | null },
  now: Date = new Date(),
) {
  return {
    event: CAP_HIT_EVENT,
    props: {
      reason,
      is_internal: internal.isInternal,
      ...(internal.isInternal && internal.internalReason ? { internal_reason: internal.internalReason } : {}),
    },
    sessionId: null,
    ts: now.toISOString(),
  };
}

/** Store one cap hit. Never throws; false when there is no database or the write failed. */
export async function recordCapHit(
  reason: CapHitReason,
  internal: { isInternal: boolean; internalReason?: string | null },
  deps: { rpc?: typeof fofRpc } = {},
): Promise<boolean> {
  try {
    if (!deps.rpc && !dbEnabled()) return false;
    const id = await (deps.rpc ?? fofRpc)("fof_log_event", { p_payload: capHitEventPayload(reason, internal) });
    return id !== null;
  } catch {
    return false;
  }
}

/** Test hook. */
export function resetCapAlert(): void {
  alertedDay = "";
  creditAlertedDay = "";
}
