import { NextRequest, NextResponse } from "next/server";
import { dailyAuditEnabled, runDailyAudit } from "@/lib/agent/dailyAudit";
import { constantTimeEqual } from "@/lib/gate";
import { getCreditBalance, LOW_CREDIT_USD } from "@/lib/agent/credits";
import { notifyLowCredit } from "@/lib/capAlert";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Cron-triggered daily pressure test. Vercel Cron calls this once a day (see
 * vercel.json) and sends `Authorization: Bearer $CRON_SECRET` automatically
 * when a `CRON_SECRET` env var is set on the project — that's the ONLY auth
 * this route checks. Without `CRON_SECRET` set, the route stays locked (fails
 * closed, matching this app's other "unset secret → disabled" postures)
 * rather than running unauthenticated for anyone who finds the URL.
 *
 * OFF by default (owner decision 2026-09-24: conversations are reviewed in
 * /admin instead). Unless FOF_DAILY_AUDIT=1, an authenticated call returns
 * `{ ran: false, disabled: true }` and makes no AI call and no database write.
 * The Vercel Cron entry can stay; it just hits this no-op.
 *
 * Credit runway check (always, audit on or off): reads the OpenRouter balance
 * (no AI spend), logs one `fof.credit_balance` line, and
 * when it is under LOW_CREDIT_USD sends the once-per-day low-credit alert
 * (console + FOF_ALERT_WEBHOOK_URL when set). When the audit runs, the
 * balance is also recorded on its summary row in fof.daily_audits.
 *
 * When enabled, the work (runDailyAudit) no-ops cleanly if the database or the
 * admin secret isn't configured, and its AI calls go through the same
 * OpenAI-compatible endpoint as generation (OPENAI_BASE_URL, default
 * OpenRouter), never api.openai.com directly.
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

  const credit = await getCreditBalance();
  const creditRemainingUsd = credit?.remainingUsd ?? null;
  console.log(JSON.stringify({ evt: "fof.credit_balance", v: 1, remainingUsd: creditRemainingUsd }));
  if (credit?.low) await notifyLowCredit({ remainingUsd: credit.remainingUsd, thresholdUsd: LOW_CREDIT_USD });

  if (!dailyAuditEnabled()) {
    return NextResponse.json({ ran: false, disabled: true, reason: "FOF_DAILY_AUDIT is not 1", creditRemainingUsd });
  }

  const result = await runDailyAudit({ creditRemainingUsd });
  return NextResponse.json({ ...result, creditRemainingUsd });
}
