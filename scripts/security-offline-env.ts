/** Side-effect module for check-security.ts: scrub provider keys and shared-
 *  store env so the agent route runs the zero-spend fixture provider and the
 *  in-memory limiter. Imported first so it runs before any app module. */
// Offline guarantee: no provider keys, no shared store, so the route runs the
// zero-spend fixture provider and the in-memory limiter. 
for (const k of [
  "OPENAI_API_KEY",
  "OPENAI_MODERATION_API_KEY",
  "FOF_OPENAI_MODERATION",
  "FOF_ALERT_WEBHOOK_URL",
  "DATABASE_URL",
  "UPSTASH_REDIS_REST_URL",
  "KV_REST_API_URL",
  "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
  "TURNSTILE_SECRET_KEY",
  "VERCEL",
]) delete process.env[k];
process.env.AI_PROVIDER = "fixture";
export {};
