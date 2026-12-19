import { NextRequest, NextResponse } from "next/server";
import { constantTimeEqual } from "@/lib/gate";
import {
  claimDigestDay,
  composeDigest,
  digestWindow,
  gatherDigestInput,
  releaseDigestDay,
  sendDigest,
} from "@/lib/digestMail";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * The owner's daily digest email (src/lib/digestMail.ts): aggregates of what
 * real visitors did on the previous UTC day. Vercel Cron calls it once a day
 * (vercel.json).
 *
 * Auth is the daily-audit cron's: `Authorization: Bearer $CRON_SECRET`, compared
 * in constant time, and 503 when CRON_SECRET is unset (fails closed).
 *
 * Sends at most once per report day (claimDigestDay). A failed send hands the
 * day back and still answers 200: a delivery problem must not fail the cron.
 * A quiet day still sends one line, so no email means something is broken.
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

  const window = digestWindow();
  if (!(await claimDigestDay(window.day))) {
    return NextResponse.json({ sent: false, day: window.day, reason: "already_sent" });
  }
  const mail = composeDigest(await gatherDigestInput(window));
  const result = await sendDigest(mail);
  if (!result.ok) await releaseDigestDay(window.day);
  return NextResponse.json({ sent: result.ok, day: window.day, channel: result.channel, quiet: mail.quiet });
}
