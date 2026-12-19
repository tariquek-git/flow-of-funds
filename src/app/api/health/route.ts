import { sharedStoreLive } from "@/lib/budget";
import { hasLiveAiKey } from "@/lib/agent/models";
import packageInfo from "../../../../package.json";

export const runtime = "nodejs";
// Always evaluate fresh — a health probe must reflect the live env, not a build
// snapshot. Env presence checks plus ONE cached store-liveness probe (at most
// one `select 1` / PING per ~45s per instance), so it stays cheap.
export const dynamic = "force-dynamic";

/**
 * Minimal health/liveness endpoint for an uptime monitor.
 *
 * Returns 200 (503 with ok:false when production has lost its shared store
 * or AI key) with a small, allow-listed JSON response — never a key, token,
 * URL, provider name, or other secret value. Secret-bearing configuration is
 * represented by presence booleans only:
 *   - hasAiKey            the AI provider credential is configured
 *                         (OPENAI_API_KEY, the OpenRouter key)
 *   - hasGate             the shared-secret access gate is set (FOF_GATE_SECRET)
 *   - hasDistributedStore a cross-instance store backs the rate limit + spend cap
 *                         AND answered a real probe recently (Neon Postgres
 *                         or Upstash/Vercel-KV REST). A configured-but-down
 *                         store reports false.
 *   - hasCronSecret       Vercel Cron authentication is configured (CRON_SECRET)
 *   - accessPosture       the declared public/gated posture (never a secret)
 *   - buildSha/version    immutable release identity for promotion/rollback proof
 *   - aiGenerationEnabled the owner kill switch is not pulled (unset/1 = live;
 *                         FOF_AI_GENERATION_ENABLED=0 = /api/agent refuses 503)
 *
 * Public by design: middleware allow-lists /api/health so a monitor can hit it
 * WITHOUT the gate cookie. Because it leaks no values, exposing it costs nothing.
 */
export async function GET(): Promise<Response> {
  const hasAiKey = hasLiveAiKey();
  const hasGate = !!process.env.FOF_GATE_SECRET;
  const hasCronSecret = !!process.env.CRON_SECRET;
  // A distributed (cross-instance) tally backs the limiter + daily cap only if
  // the store is actually reachable: same cached liveness probe the agent gate
  // uses (budget.sharedStoreLive), so health can never claim a shared store the
  // gate would refuse. Presence/liveness only, never the URLs or tokens.
  const hasDistributedStore = await sharedStoreLive();

  const aiGenerationEnabled = process.env.FOF_AI_GENERATION_ENABLED !== "0";

  // Git deployments receive VERCEL_GIT_COMMIT_SHA from Vercel. A release made
  // from a clean local checkout can pass the same non-secret identity as
  // FOF_BUILD_SHA at build + runtime. Accept only a Git-shaped hexadecimal SHA
  // so a misconfigured env value can never be reflected by this public route.
  const rawBuildSha =
    process.env.FOF_BUILD_SHA?.trim() ||
    process.env.VERCEL_GIT_COMMIT_SHA?.trim() ||
    "";
  const buildSha = /^[0-9a-f]{7,64}$/i.test(rawBuildSha) ? rawBuildSha : null;
  const buildVersion = packageInfo.version;
  const accessPosture = process.env.FOF_PUBLIC === "1" ? "public" : "gated";

  // In production a missing shared store or AI key means visitors are being
  // refused or quietly served the offline demo, which an uptime monitor must
  // see. Elsewhere (CI smokes, previews, local) those are normal, so it stays
  // 200. A pulled kill switch is deliberate, not an outage, and stays 200.
  const degraded = process.env.VERCEL_ENV === "production" && (!hasDistributedStore || !hasAiKey);

  // Provider names and all secret VALUES live behind the admin boundary. Keep
  // this public response flat and explicit so accidental object/env spreading
  // can never turn it into a configuration dump.
  return Response.json(
    {
      ok: !degraded,
      hasAiKey,
      hasGate,
      hasDistributedStore,
      hasCronSecret,
      aiGenerationEnabled,
      accessPosture,
      buildSha,
      buildVersion,
    },
    { status: degraded ? 503 : 200, headers: { "Cache-Control": "no-store" } },
  );
}
