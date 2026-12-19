import { ANALYTICS_EVENTS } from "@/lib/analytics-events";
import { adminSecret } from "@/lib/admin";
import { dailyCapUsd } from "@/lib/budget";
import { getCreditBalance, type CreditBalance } from "@/lib/agent/credits";
import { alertWebhookUrl, postAlertWebhook } from "@/lib/capAlert";
import { dbEnabled, fofRpc } from "@/lib/db";
import { KNOWN_RAILS } from "@/lib/kb/rails";
import { rateLimit, refundRateLimit } from "@/lib/ratelimit";
import { SITE_URL } from "@/lib/site";

/**
 * The owner's daily digest: what real visitors did on the previous UTC day,
 * sent by /api/cron/daily-digest.
 *
 * Aggregates only. The figures come from fof_admin_digest (db/migrations/0008),
 * which leaves internal traffic out with the same predicates as the /admin
 * stats (0007). The email is then built ONLY from known enums and catalogue
 * values: capabilities, outcomes, ISO country codes, analytics event names,
 * KNOWN_RAILS, fallback reasons and timeout phases. Anything else (a rail the
 * model wrote in its own words, a malformed country) is counted as "other", so
 * typed text, comments, emails, titles, labels and IP addresses cannot reach
 * the message, as /privacy promises.
 *
 * Delivery, first match wins: Resend (RESEND_API_KEY + FOF_DIGEST_TO), else the
 * FOF_ALERT_WEBHOOK_URL webhook in capAlert's payload shape, else one
 * structured log line. Never throws.
 */

const DIGEST_EVT = "fof.daily_digest";
const DEFAULT_FROM = "Flow of Funds <onboarding@resend.dev>";
const RESEND_URL = "https://api.resend.com/emails";

// ── The window ──────────────────────────────────────────────────────────────

export type DigestWindow = { day: string; from: string; to: string };

/** The previous UTC day, [00:00, 24:00). */
export function digestWindow(now: Date = new Date()): DigestWindow {
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const from = new Date(to.getTime() - 86_400_000);
  return { day: from.toISOString().slice(0, 10), from: from.toISOString(), to: to.toISOString() };
}

// ── What gets written to the conversation log for the digest ────────────────

export type ConversationDiag = {
  fallbackReason?: string;
  timedOut?: string;
  webSearchCalls?: number;
  webSearchUsd?: number;
};

const FALLBACK_REASONS = ["stall", "runaway", "dropped"] as const;
const TIMEOUT_PHASES = ["first_token", "round", "turn", "runaway", "dropped"] as const;

/** The content-free run diagnostics the digest counts, from the agent route's
    `done` diagnostics and run accounting. Null when there is nothing to add. */
export function conversationDiag(
  diagnostics: { fallbackReason?: string; webSearch?: { calls?: number } } | null | undefined,
  acct: { timedOut?: string; searchUsd: number },
): ConversationDiag | null {
  const out: ConversationDiag = {};
  const reason = diagnostics?.fallbackReason;
  if (reason && (FALLBACK_REASONS as readonly string[]).includes(reason)) out.fallbackReason = reason;
  if (acct.timedOut && (TIMEOUT_PHASES as readonly string[]).includes(acct.timedOut)) out.timedOut = acct.timedOut;
  const calls = diagnostics?.webSearch?.calls;
  if (typeof calls === "number" && calls > 0) out.webSearchCalls = calls;
  if (acct.searchUsd > 0) out.webSearchUsd = Math.round(acct.searchUsd * 10_000) / 10_000;
  return Object.keys(out).length ? out : null;
}

// ── Composing ───────────────────────────────────────────────────────────────

/** What fof_admin_digest returns (see db/migrations/0008). Every field is read defensively. */
export type DigestRaw = {
  conversations?: {
    total?: unknown;
    by_outcome?: unknown;
    by_capability?: unknown;
    success_by_capability?: unknown;
    sessions?: unknown;
    countries?: unknown;
    rails?: unknown;
    latency_ms?: unknown;
    fallbacks?: unknown;
    timeouts?: unknown;
    web_search_calls?: unknown;
    web_search_usd?: unknown;
    internal_excluded?: unknown;
  };
  events?: { total?: unknown; sessions?: unknown; by_event?: unknown; internal_excluded?: unknown };
  feedback?: { total?: unknown; up?: unknown; down?: unknown; with_note?: unknown; internal_excluded?: unknown };
  sessions?: unknown;
};

export type DigestInput = {
  window: DigestWindow;
  /** null: the database, the admin secret or migration 0008 is missing. */
  raw: DigestRaw | null;
  spendUsd: number | null;
  capUsd: number;
  credit: CreditBalance | null;
  adminUrl: string;
};

export type DigestMail = { day: string; subject: string; text: string; html: string; quiet: boolean };

const CAPABILITIES = ["generate", "edit", "explain", "critique"] as const;
const OUTCOMES = ["success", "error", "refused", "aborted"] as const;
const EVENT_NAMES = new Set<string>(ANALYTICS_EVENTS);
const RAIL_NAMES = new Set<string>(KNOWN_RAILS);
const SHARE_EVENTS = [
  ["flow_link_copied", "links copied"],
  ["flow_email_started", "email drafts"],
  ["shared_flow_viewed", "shared-flow views"],
] as const;
const EXPORT_EVENTS = [
  ["export_png", "PNG"],
  ["export_exhibit", "PNG (older)"],
  ["export_pdf", "PDF"],
  ["export_mermaid", "Mermaid"],
  ["export_json", "JSON"],
  ["print", "print"],
] as const;

function num(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Counts for the allowed keys only, in the given order. */
function allowedCounts(v: unknown, allowed: readonly string[]): Array<[string, number]> {
  const r = record(v);
  return allowed.map((k) => [k, num(r[k])] as [string, number]);
}

function event(raw: DigestRaw, name: string): number {
  if (!EVENT_NAMES.has(name)) return 0;
  return num(record(raw.events?.by_event)[name]);
}

/** Top entries of a [{key, count}] list whose key passes `ok`; the rest summed as "other". */
function topList(v: unknown, key: string, ok: (k: string) => boolean, limit: number): { top: Array<[string, number]>; other: number } {
  const top: Array<[string, number]> = [];
  let other = 0;
  for (const row of Array.isArray(v) ? v : []) {
    const r = record(row);
    const k = typeof r[key] === "string" ? (r[key] as string) : "";
    const n = num(r.count);
    if (ok(k) && top.length < limit) top.push([k, n]);
    else other += n;
  }
  return { top, other };
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const list = (pairs: Array<[string, number]>) => pairs.map(([k, n]) => `${k} ${n}`).join(", ");
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

type Section = { title: string; lines: string[] };

function moneyLines(input: DigestInput): string[] {
  const spent = input.spendUsd;
  const pct = spent === null || input.capUsd <= 0 ? "" : ` (${Math.round((spent / input.capUsd) * 100)}%)`;
  return [
    spent === null
      ? `AI spend: unavailable (daily cap ${usd(input.capUsd)})`
      : `AI spend: ${usd(spent)} of the ${usd(input.capUsd)} daily cap${pct}, all traffic (it is real money)`,
    input.credit ? `OpenRouter credit left: ${usd(input.credit.remainingUsd)}${input.credit.low ? " (LOW, top up)" : ""}` : "OpenRouter credit left: unavailable",
  ];
}

export function composeDigest(input: DigestInput): DigestMail {
  const { day } = input.window;
  const head = `Flow of Funds daily digest for ${day} (UTC day, 00:00 to 24:00)`;
  const raw = input.raw;

  if (!raw) {
    const sections: Section[] = [
      {
        title: head,
        lines: [
          "Activity figures unavailable: the database is not configured, FOF_ADMIN_SECRET is unset or out of sync, or db/migrations/0008_daily_digest.sql is not applied.",
        ],
      },
      { title: "Money", lines: moneyLines(input) },
      { title: "Review", lines: [`Conversations: ${input.adminUrl}`] },
    ];
    return render(day, `Flow of Funds digest ${day}: figures unavailable`, sections, false, input.adminUrl);
  }

  const c = raw.conversations ?? {};
  const e = raw.events ?? {};
  const f = raw.feedback ?? {};
  const convTotal = num(c.total);
  const eventTotal = num(e.total);
  const feedbackTotal = num(f.total);

  if (convTotal === 0 && eventTotal === 0 && feedbackTotal === 0) {
    const [spend, credit] = moneyLines(input);
    const line = `Quiet day on ${day} (UTC): no real-visitor activity. ${spend}. ${credit}.`;
    return {
      day,
      subject: `Flow of Funds digest ${day}: quiet day`,
      text: line,
      html: `<p>${escapeHtml(line)}</p>`,
      quiet: true,
    };
  }

  const outcomes = allowedCounts(c.by_outcome, OUTCOMES);
  const caps = allowedCounts(c.by_capability, CAPABILITIES).filter(([, n]) => n > 0);
  const succ = record(c.success_by_capability);
  const countries = topList(c.countries, "country", (k) => /^[A-Z]{2}$/.test(k), 5);
  const rails = topList(c.rails, "rail", (k) => RAIL_NAMES.has(k), 5);
  const lat = record(c.latency_ms);
  const fallbacks = allowedCounts(c.fallbacks, FALLBACK_REASONS);
  const timeouts = allowedCounts(c.timeouts, TIMEOUT_PHASES).filter(([k, n]) => n > 0 || k === "dropped");
  const failed = num(record(c.by_outcome).error) + num(record(c.by_outcome).refused);
  const internalConv = num(c.internal_excluded);
  const internalEvents = num(e.internal_excluded);
  const internalFeedback = num(f.internal_excluded);

  const sections: Section[] = [
    {
      title: head,
      lines: [
        `Real visitors only: the owner's flagged browsers, release checks and automated tests are left out (${internalConv} conversations, ${internalEvents} events and ${internalFeedback} ratings not counted). Counts only, no typed text.`,
      ],
    },
    {
      title: "Visitors",
      lines: [
        `Sessions (browser tabs): ${num(raw.sessions)}`,
        `Landing views ${event(raw, "landing_view")}, studio opened ${event(raw, "studio_entered")}, prompts sent ${event(raw, "prompt_submitted")}`,
      ],
    },
    {
      title: "Diagrams",
      lines: [
        `AI conversations: ${convTotal} (${list(outcomes)})`,
        `By capability: ${caps.length ? list(caps) : "none"}`,
        `Diagrams generated: ${num(succ.generate)} (diagrams drawn on screen, incl. examples: ${event(raw, "diagram_rendered")})`,
        `Edits: ${num(succ.edit)} by AI, ${event(raw, "first_edit")} sessions edited by hand`,
        `Shares: ${SHARE_EVENTS.map(([k, label]) => `${event(raw, k)} ${label}`).join(", ")}`,
        `Exports: ${EXPORT_EVENTS.map(([k, label]) => `${label} ${event(raw, k)}`).join(", ")}`,
      ],
    },
    {
      title: "Feedback",
      lines: [`Thumbs up ${num(f.up)}, thumbs down ${num(f.down)}, with a note ${num(f.with_note)} (read notes in /admin)`],
    },
    {
      title: "Top",
      lines: [
        `Countries: ${countries.top.length ? list(countries.top) : "none"}${countries.other ? `, other ${countries.other}` : ""}`,
        `Rails drawn: ${rails.top.length ? list(rails.top) : "none from the catalogue"}${rails.other ? `, other ${rails.other}` : ""}`,
      ],
    },
    {
      title: "Reliability",
      lines: [
        `Errors ${num(record(c.by_outcome).error)}, refused ${num(record(c.by_outcome).refused)}, aborted ${num(record(c.by_outcome).aborted)}`,
        `Timeouts: ${list(timeouts)}`,
        `Fallback model used: ${list(fallbacks)}`,
        num(lat.n) > 0
          ? `Latency, successful runs (n ${num(lat.n)}): p50 ${secs(num(lat.p50))}, p90 ${secs(num(lat.p90))}`
          : "Latency: no successful runs",
      ],
    },
    {
      title: "Money",
      lines: [
        ...moneyLines(input),
        `Daily cap hits: ${event(raw, "cap_hit")}`,
        `Web searches: ${num(c.web_search_calls)} (${usd(num(c.web_search_usd))})`,
      ],
    },
    {
      title: "Review",
      lines: [`Conversations waiting for review: ${convTotal} new (${failed} failed or refused). Read them at ${input.adminUrl}`],
    },
  ];
  return render(day, `Flow of Funds digest ${day}: ${num(succ.generate)} diagrams, ${num(raw.sessions)} sessions`, sections, false, input.adminUrl);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function render(day: string, subject: string, sections: Section[], quiet: boolean, adminUrl: string): DigestMail {
  const text = sections.map((s, i) => (i === 0 ? [s.title, ...s.lines] : [s.title, ...s.lines.map((l) => `  ${l}`)]).join("\n")).join("\n\n");
  const link = `<a href="${escapeHtml(adminUrl)}">${escapeHtml(adminUrl)}</a>`;
  const html = sections
    .map((s, i) => {
      const lines = s.lines.map((l) => escapeHtml(l).replace(escapeHtml(adminUrl), link)).join("<br>");
      return `${i === 0 ? `<h2>${escapeHtml(s.title)}</h2>` : `<h3>${escapeHtml(s.title)}</h3>`}<p>${lines}</p>`;
    })
    .join("\n");
  return { day, subject, text, html: `<div style="font-family:sans-serif">${html}</div>`, quiet };
}

// ── Gathering ───────────────────────────────────────────────────────────────

type Rpc = <T>(fn: "fof_admin_digest" | "fof_spend_peek", args: Record<string, unknown>) => Promise<T | null>;

/** Reads everything the digest needs. Never throws; missing parts read as null. */
export async function gatherDigestInput(
  window: DigestWindow,
  deps: { rpc?: Rpc; credit?: () => Promise<CreditBalance | null>; db?: boolean } = {},
): Promise<DigestInput> {
  const rpc: Rpc = deps.rpc ?? ((fn, args) => fofRpc(fn, args, 8_000));
  const db = deps.db ?? dbEnabled();
  const secret = adminSecret();
  const safe = async <T>(p: () => Promise<T | null>): Promise<T | null> => {
    try {
      return await p();
    } catch {
      return null;
    }
  };
  const [raw, spend, credit] = await Promise.all([
    db && secret ? safe(() => rpc<DigestRaw>("fof_admin_digest", { p_secret: secret, p_from: window.from, p_to: window.to })) : null,
    db ? safe(() => rpc<number | string>("fof_spend_peek", { p_day: window.day })) : null,
    safe(deps.credit ?? (() => getCreditBalance())),
  ]);
  const spendNum = spend === null ? null : Number(spend);
  return {
    window,
    raw: raw && typeof raw === "object" && Object.keys(raw).length > 0 ? raw : null,
    spendUsd: spendNum !== null && Number.isFinite(spendNum) ? spendNum : null,
    capUsd: dailyCapUsd(),
    credit,
    adminUrl: `${SITE_URL}/admin`,
  };
}

// ── Once per day ────────────────────────────────────────────────────────────

const LATCH_BUCKET = "fof-digest";

/**
 * Claim the one send for a report day. Same latch as capAlert: a one-token
 * window in the shared rate-limit store (Postgres, else Upstash/KV, else this
 * instance's memory), so a second cron call or a second instance sends nothing.
 */
export async function claimDigestDay(day: string): Promise<boolean> {
  try {
    return (await rateLimit(LATCH_BUCKET, `day-${day}`, 1, 2 * 86_400)).ok;
  } catch {
    return false;
  }
}

/** Hand the day back after a failed send, so a manual re-run can try again. */
export async function releaseDigestDay(day: string): Promise<void> {
  try {
    await refundRateLimit(LATCH_BUCKET, `day-${day}`);
  } catch {
    // best effort
  }
}

// ── Sending ─────────────────────────────────────────────────────────────────

export type DigestChannel = "resend" | "webhook" | "log";
export type DigestSendResult = { channel: DigestChannel; ok: boolean; status?: number };

function recipients(): string[] {
  return (process.env.FOF_DIGEST_TO ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 3 && s.includes("@"));
}

/** Deliver one digest. Never throws, never logs the API key, the recipients or the webhook URL. */
export async function sendDigest(mail: DigestMail, deps: { fetch?: typeof fetch } = {}): Promise<DigestSendResult> {
  try {
    const key = process.env.RESEND_API_KEY?.trim() ?? "";
    const to = recipients();
    if (key && to.length) {
      const doFetch = deps.fetch ?? fetch;
      try {
        const res = await doFetch(RESEND_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: process.env.FOF_DIGEST_FROM?.trim() || DEFAULT_FROM,
            to,
            subject: mail.subject,
            text: mail.text,
            html: mail.html,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          console.error(JSON.stringify({ evt: `${DIGEST_EVT}_failed`, v: 1, day: mail.day, channel: "resend", status: res.status }));
          return { channel: "resend", ok: false, status: res.status };
        }
        return { channel: "resend", ok: true, status: res.status };
      } catch (e) {
        console.error(JSON.stringify({ evt: `${DIGEST_EVT}_failed`, v: 1, day: mail.day, channel: "resend", error: (e as Error).name }));
        return { channel: "resend", ok: false };
      }
    }
    const payload = { evt: DIGEST_EVT, v: 1, day: mail.day, quiet: mail.quiet, subject: mail.subject, message: mail.text };
    if (alertWebhookUrl()) {
      const ok = await postAlertWebhook(payload, { fetch: deps.fetch, failEvt: `${DIGEST_EVT}_failed`, failContext: { day: mail.day } });
      return { channel: "webhook", ok };
    }
    console.log(JSON.stringify({ ...payload, channel: "log" }));
    return { channel: "log", ok: true };
  } catch {
    return { channel: "log", ok: false };
  }
}
