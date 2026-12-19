import { NextResponse } from "next/server";
import { adminApiGuard, adminConfigured, adminSecret } from "@/lib/admin";
import { activeProvider } from "@/lib/agent/run";
import {
  hasLiveAiKey,
  isOpenRouterBaseUrl,
  openaiBaseUrl,
  openaiFallbackModel,
  openaiHeavyModel,
  openaiLightModel,
} from "@/lib/agent/models";
import { openRouterFields } from "@/lib/agent/openrouter";
import { openaiDirectKey } from "@/lib/agent/openaiDirect";
import { getCreditBalance, LOW_CREDIT_USD } from "@/lib/agent/credits";
import { dailyAuditEnabled } from "@/lib/agent/dailyAudit";
import {
  CAP_HEADROOM_USD,
  dailyCapUsd,
  getDailySpend,
  requireSharedStore,
  sharedStoreConfigured,
  sharedStoreLive,
} from "@/lib/budget";
import { dbBackend, dbEnabled, fofRpc } from "@/lib/db";

export const runtime = "nodejs";

/**
 * Owner-only system + cost status for the /admin portal. Admin-cookie gated; 401
 * otherwise. Surfaces the operational picture the owner cares about: which
 * provider/models are live, which distributed stores + the access gate are wired,
 * today's AI spend against the daily kill-switch cap, whether that cap is globally
 * enforced (a shared store is wired, not a per-instance tally), and whether live
 * generation is being refused right now (headroom exhausted or shared-store missing).
 *
 * Read-only and side-effect-free. getDailySpend() reads the same distributed
 * tally the spend cap enforces, so the number here is the real one.
 */
export async function GET(req: Request): Promise<NextResponse> {
  const denied = await adminApiGuard(req);
  if (denied) return denied;

  // Single-source the store check through budget.sharedStoreConfigured() — the
  // SAME predicate the agent route gates on — so this dashboard can't disagree
  // with the gate (raw env presence would report a store as wired even if the
  // Upstash client failed to construct, masking a per-instance cap).
  const hasSharedStore = sharedStoreConfigured();
  // The Postgres backend (Neon) wins when set, matching the tier order in
  // ratelimit.ts / budget.ts.
  const store = dbBackend() ?? (hasSharedStore ? "upstash" : "in-memory");

  const cap = dailyCapUsd();
  let spendToday = 0;
  try {
    spendToday = await getDailySpend();
  } catch {
    // tally unavailable — report 0 rather than failing the status read
  }
  const pctOfCap = cap > 0 ? Math.min(100, Math.round((spendToday / cap) * 100)) : 0;
  const headroomUsd = Math.max(0, cap - spendToday);
  // Whether the cap + per-IP limits are enforced ACROSS instances. Without a shared
  // store they degrade to a per-lambda tally, so the "global" cap is soft — this is
  // the single most important thing to verify for the public deploy.
  // Liveness, not env presence: a configured store that doesn't answer leaves
  // the cap per-instance (and the agent route refuses when it is required).
  const storeLive = await sharedStoreLive();
  const capGloballyEnforced = storeLive;
  const mustHaveSharedStore = requireSharedStore();
  // The real gate the agent route applies: refuse once headroom hits the reserve,
  // or (opt-in) when a shared store is required but missing.
  const refusing = headroomUsd <= CAP_HEADROOM_USD || (mustHaveSharedStore && !capGloballyEnforced);

  // Report the live AI configuration (names only, never keys). One provider:
  // the OpenAI-compatible endpoint at OPENAI_BASE_URL (default OpenRouter).
  const provider = activeProvider();
  const live = provider === "openai";
  const onOpenRouter = live && isOpenRouterBaseUrl();
  let aiHost: string | null = null;
  try {
    aiHost = live ? new URL(openaiBaseUrl()).hostname : null;
  } catch {
    aiHost = "invalid OPENAI_BASE_URL";
  }
  const modelHeavy = live ? openaiHeavyModel() : null;
  const modelLight = live ? openaiLightModel() : null;
  const fallbackModel = onOpenRouter ? openaiFallbackModel() : null;
  const openRouterPolicy = onOpenRouter ? openRouterFields(modelHeavy ?? "")?.provider ?? null : null;
  // OpenRouter credit left (total_credits - total_usage), cached ~10 min
  // server-side. Only the dollar figure is returned; null = unavailable.
  const credit = onOpenRouter ? await getCreditBalance() : null;

  // Loud guard for the silent failure that blanked this panel before: the admin
  // DATA routes gate on sha256(FOF_ADMIN_SECRET) matching fof.admin_config.
  // secret_sha256. If those diverge, every panel returns empty with NO signal.
  // fof_admin_stats returns {} ONLY on a secret mismatch (a correct secret returns
  // a populated object even with zero rows), so we can distinguish "out of sync"
  // from "no data". null = can't tell (no database, or a transient error) -
  // we never raise a false alarm.
  //
  // fofRpc (src/lib/db.ts) always emits every parameter in named notation with
  // explicit casts, so it calls the 2-arg fof_admin_stats(text, text)
  // unambiguously. `p_since: null` is passed explicitly, same as the
  // /admin/stats route.
  let dataSecretInSync: boolean | null = null;
  if (dbEnabled() && adminSecret()) {
    const probe = await fofRpc<Record<string, unknown>>("fof_admin_stats", {
      p_secret: adminSecret(),
      p_since: null,
    });
    if (probe && typeof probe === "object") dataSecretInSync = Object.keys(probe).length > 0;
  }

  return NextResponse.json({
    provider, // "openai" (OpenAI-compatible endpoint) | "fixture"
    aiHost, // e.g. "openrouter.ai"
    modelHeavy,
    modelLight,
    fallbackModel, // OpenRouter model fallback, or null
    openRouterPolicy, // { only, allow_fallbacks, require_parameters, data_collection } | null
    creditRemainingUsd: credit?.remainingUsd ?? null, // OpenRouter balance, or null when unavailable
    creditLow: credit?.low ?? false, // true => under creditLowUsd; top up before the site pauses
    creditLowUsd: LOW_CREDIT_USD,
    moderationEnabled: !!openaiDirectKey(),
    dailyAuditEnabled: dailyAuditEnabled(),
    hasAiKey: hasLiveAiKey(),
    hasGate: !!process.env.FOF_GATE_SECRET,
    // Trim via adminConfigured()/adminSecret() so this matches the gate exactly:
    // a pasted env value that is only whitespace would make the raw env check
    // report admin as configured while isAdmin() (trimmed) keeps it disabled.
    hasAdmin: adminConfigured(),
    store, // "neon" | "upstash" | "in-memory" (configured backend)
    storeLive, // false => configured store is not answering; cap is per-instance
    capGloballyEnforced, // false => cap is per-instance only; set a shared store
    requireSharedStore: mustHaveSharedStore, // opt-in hard refuse when no shared store
    dailyCapUsd: cap,
    spendTodayUsd: spendToday,
    headroomUsd, // dollars left under the cap before the route refuses
    pctOfCap,
    overCap: spendToday >= cap, // literally at/over the cap
    refusing, // the route's actual decision: is live generation blocked right now?
    dataSecretInSync, // false => the panels will read empty; re-seed the stored hash
  });
}
