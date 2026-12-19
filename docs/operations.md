# Operations

How Flow of Funds runs in production: limits, environment, database and a
from-scratch setup. How to release a change is in
[`release-runbook.md`](release-runbook.md).

## Production at a glance

- **Host:** Vercel, region `iad1`, `flows.fintechnorth.ca` (`flow.fintechnorth.ca`
  and `fof-native.vercel.app` redirect there).
- **Releases:** a merge to `main` builds a production-target deployment that
  does not take the domain on its own; it goes live when promoted (see the
  release runbook).
- **Access:** public. `FOF_PUBLIC=1` opens the studio with no passphrase.
  `FOF_GATE_SECRET` must **still be set**: on a Vercel deploy,
  `activeProvider()` (`src/lib/agent/run.ts`) refuses to spend any AI key when
  it is missing and quietly serves the offline composer instead.
- **AI:** OpenRouter only (`OPENAI_API_KEY` is the OpenRouter key), primary
  `OPENAI_MODEL`, fallback `OPENAI_FALLBACK_MODEL`, `data_collection: "deny"`.
  Gated official-sources web search runs through the same key (see PRODUCT.md).
- **Analytics:** GA4 (measurement cookies on, ads off), Vercel Web Analytics (no cookies), plus first-party events in `fof.events`. Localhost, preview hosts and `?notrack=1` send nothing.
- **Database:** Neon Postgres via the Vercel Marketplace (`DATABASE_URL`), for
  the spend cap, rate limits, conversation log, `/admin`, retention and short
  share links.
- **Crons** (`vercel.json`, authenticated with `CRON_SECRET`):
  `/api/cron/retention` daily (90-day purge), `/api/cron/daily-audit`, which
  also records the OpenRouter balance and alerts under $5, and
  `/api/cron/daily-digest` (13:07 UTC), the owner's email of the previous UTC
  day's real-visitor activity (see `docs/analytics.md`, Daily digest).

## Limits and the spend cap

| Guard | Default | Env |
|---|---|---|
| Requests per IP | 20 a minute | fixed |
| Heavy runs (generate, edit, critique) per IP | 12 per 5 minutes | fixed |
| Heavy runs per IP per day | **25** | `FOF_HEAVY_PER_IP_PER_DAY` |
| Explain turns per IP per day | 40 | fixed |
| Critique runs per IP per day | 6 | fixed |
| Heavy runs, all clients, per minute | 20 per instance, 40 global | `FOF_INSTANCE_HEAVY_PER_MIN`, `FOF_GLOBAL_HEAVY_PER_MIN` |
| Daily AI spend, all clients | $20 | `FOF_DAILY_USD_CAP` |
| Daily web-search spend (inside the AI cap) | $5 | `FOF_WEB_SEARCH_DAILY_USD` |

When the daily cap pauses new diagrams, the first hit of each UTC day logs one
structured line, `{"evt":"fof.cap_hit",...}`, at error level (search Vercel
runtime logs for `fof.cap_hit`). Set `FOF_ALERT_WEBHOOK_URL` (https, for example
a Slack or Discord incoming webhook) to also get a POST. The payload holds only
the day, reason and dollar figures: no prompts, no secrets. Emergency stop for
all live AI: `FOF_AI_GENERATION_ENABLED=0`, then ship a new deployment (env
changes apply to new deployments only; build and promote it per [`release-runbook.md`](release-runbook.md)).

Keep a **credit limit on the OpenRouter key** in the OpenRouter dashboard: it
is the provider-side backstop behind the app cap.

## Production environment variables

Set in Vercel for **Production** (and Preview if you use previews). Values are
never committed; `.env.example` documents every variable.

| Var | Production | Notes |
|---|---|---|
| `FOF_PUBLIC` | `1` | open studio; unset to restore the passphrase gate |
| `FOF_GATE_SECRET` | set | required for live AI on Vercel even while public (see above) |
| `OPENAI_API_KEY` | OpenRouter key | server only |
| `OPENAI_BASE_URL` | `https://openrouter.ai/api/v1` | also the default |
| `OPENAI_MODEL` | `openai/gpt-6-luna` | primary model |
| `OPENAI_FALLBACK_MODEL` | `anthropic/claude-haiku-4.5` | OpenRouter model fallback; `none` turns it off |
| `FOF_AI_GENERATION_ENABLED` | `1` | kill switch |
| `FOF_DAILY_USD_CAP` | `20` | |
| `FOF_WEB_SEARCH` | unset (on) | `0` turns off the official-sources search |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | injected by the Neon integration | |
| `FOF_ADMIN_SECRET` | set | must match the database hash (footgun below) |
| `CRON_SECRET` | set | cron bearer; also keys the one-way IP hash in rate-limit records |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | `G-WBF92QHYK3` | build-time inlined: set before the build |
| `IPINFO_TOKEN` | set if the organization lookup is wanted | the IP itself is discarded |
| `FOF_ALERT_WEBHOOK_URL` | set for launch | cap-hit webhook; also carries the daily digest when Resend is not set |
| `RESEND_API_KEY` | set for the digest | Resend API key for the daily digest email (server only) |
| `FOF_DIGEST_TO` | owner's address | digest recipient(s), comma-separated; the email needs both this and `RESEND_API_KEY` |
| `FOF_DIGEST_FROM` | unset | sender; default `Flow of Funds <onboarding@resend.dev>`, which Resend only delivers to the account's own address until a domain is verified |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | set for launch | bot check; the site key is build-time inlined, so set both before the build |

Leave unset in production: `AI_PROVIDER`, `OPENAI_MODEL_LIGHT`,
`FOF_OPENAI_MODERATION`, `OPENAI_MODERATION_API_KEY`, `FOF_DAILY_AUDIT`,
`FOF_ALLOW_SERVER_AGENT`, `FOF_REQUIRE_SHARED_CAP`. Optional tuning
(`OPENROUTER_PROVIDERS`, `OPENAI_REASONING_EFFORT`, `FOF_MODEL_PRICE_IN`/`OUT`,
`FOF_KB_SCOPE`, `FOF_HEAVY_PER_IP_PER_DAY`, the per-minute ceilings) keeps its
defaults unless there is a reason. `FOF_BRIDGE_SECRET` only when a chat-bot
bridge is in use.

On OpenRouter every request pins routing (`src/lib/agent/openrouter.ts`):
`models: [OPENAI_MODEL, OPENAI_FALLBACK_MODEL]` and
`provider: { only: ["openai", "anthropic"], allow_fallbacks: false,
require_parameters: true, data_collection: "deny" }`. `OPENROUTER_PROVIDERS`
overrides `only`. Spend is priced at the model OpenRouter reports as used.

> **Admin data secret (footgun):** `FOF_ADMIN_SECRET` is hashed and compared to
> `fof.admin_config.secret_sha256` in the database (see `db/seed-admin.sql`). If
> you rotate it in Vercel you must re-seed that row to the new `sha256(secret)`,
> or `/admin` logs in but every data panel reads empty. The `/admin` status
> banner (`dataSecretInSync`) warns when the two diverge.

## Database migrations

`db/migrations/` is the source of truth, applied in order with `psql` against
`DATABASE_URL_UNPOOLED` (or run the generated `db/setup.sql`, which is all of
them, idempotent). See [`db/README.md`](db/README.md).

- `0001` schema, `0002` functions, `0003` optional roles.
- `0004_fof_retention.sql`: `fof_purge_expired(90)`, called by the retention cron.
- `0005_shared_flows.sql`: short share links (`/s/<id>`, 90-day expiry). Without
  it, "Copy link" falls back to the long self-contained `/share/<hash>` link.
- `0006_rate_refund.sql`: `fof_rate_refund(key)`, so a generation that fails
  because generation is paused (provider credits/key) hands back the visitor's
  daily-quota token. Optional: without it the refund is a no-op and the charge
  stands (the pre-0006 behaviour). Re-run `db/least-privilege.sql` if the app
  connects as `fof_app`, so that role can EXECUTE it.
- `0008_daily_digest.sql`: `fof_admin_digest(secret, from, to)`, the aggregates
  the daily digest reads. Optional: without it the digest says the figures are
  unavailable. Re-run `db/least-privilege.sql` if the app connects as `fof_app`.

Verify `0004`, `0005` and `0006` against production before a release (read-only; run
with `psql "$DATABASE_URL_UNPOOLED"` or in the Neon SQL editor). Every column
must be `t`:

```sql
select
  to_regprocedure('public.fof_purge_expired(integer)') is not null as has_0004_purge,
  to_regclass('fof.shared_flows') is not null                      as has_0005_table,
  to_regprocedure('public.fof_share_put(text, jsonb)') is not null  as has_0005_put,
  to_regprocedure('public.fof_share_get(text)') is not null         as has_0005_get,
  to_regprocedure('public.fof_rate_refund(text)') is not null      as has_0006_refund,
  pg_get_functiondef('public.fof_purge_expired(integer)'::regprocedure) like '%shared_flows%'
                                                                    as purge_covers_shares;
```

The last column is `t` only once `0005` has re-created the purge to include
shared diagrams. If any column is `f`, apply the missing migration (or re-run
`db/setup.sql`, which is idempotent) before promoting.

## Standing it up from scratch

1. Vercel: **Add New, Project**, import `tariquek-git/fof-native` (Next.js
   preset, defaults). Add the Neon integration so `DATABASE_URL` is injected.
2. Apply the migrations, then `db/seed-admin.sql` with the admin hash.
3. Set the environment variables above. For a zero-spend first deploy, add
   `AI_PROVIDER=fixture` (offline composer, no key used).
4. Deploy from the Git connection with Auto-assign Custom Production Domains
   OFF (see [`release-runbook.md`](release-runbook.md)) and smoke-test: send a
   prompt (the offline composer in fixture mode), check `POST /api/agent` streams `text/event-stream`, and that
   `/api/admin/status` shows `capGloballyEnforced: true`. Confirm `/api/agent`
   has `maxDuration` 300s under Settings, Functions.
5. Go live: set a credit limit on the OpenRouter key, set `OPENAI_API_KEY`,
   remove `AI_PROVIDER=fixture`, merge or redeploy so a new production build
   picks up the env, promote it, and run the smoke test from the release
   runbook.
