# Database (Flow of Funds): Neon Postgres

The distributed store (per-IP rate limit, daily spend cap, conversation / event /
feedback / daily-audit logging) and the `/admin` data panels are plain Postgres:
tables in the `fof` schema, reached only through 18 `public.fof_*` functions.

The app talks to it from `src/lib/db.ts`:

| Env present | Backend used | Transport |
| --- | --- | --- |
| `DATABASE_URL` | **Neon** | `@neondatabase/serverless` HTTP driver, `select public.fof_x(p_a => $1::type, ...)` |
| not set | none | callers fall through to Upstash/Vercel-KV, then per-instance memory |

Neon is the only database backend. The Supabase fallback (PostgREST, `src/lib/supabase.ts`)
has been removed, and the app no longer reads any `SUPABASE_*` variable. Every call
returns the function's JSON value, or `null` on any error/timeout, never a throw.

## Files

- [`migrations/`](migrations/) is the source of truth, applied in numeric order:
  - `0001_fof_schema.sql`: schema, tables (RLS on, no policies), admin_config row, indexes.
  - `0002_fof_functions.sql`: the 13 functions at their final Supabase definitions
    (incl. the $2 per-call spend clamp and the date-range admin stats/events).
  - `0003_fof_optional_retention_and_roles.sql`: **entirely commented**, history
    only. Superseded for retention by 0004.
  - `0004_fof_retention.sql`: `fof_purge_expired(p_days default 90)`, the only
    function that deletes data. Creating it deletes nothing; the daily cron calls
    it. See [Retention](#retention).
  - `0005_shared_flows.sql`: short share links. `fof.shared_flows` (id, flow,
    created_at), `fof_share_put(p_id, p_flow)` / `fof_share_get(p_id)`, and
    `fof_purge_expired` re-created to also delete shared diagrams older than
    `p_days`. Apply it, then re-run `least-privilege.sql` if `fof_app` is in use.
  - `0006_rate_refund.sql`: `fof_rate_refund(p_key)` gives one rate-limit token
    back (a paused generation must not use the visitor's daily quota). Apply it,
    then re-run `least-privilege.sql` if `fof_app` is in use.
  - `0007_exclude_internal_from_admin_stats.sql`: the `/admin` stats and events
    leave internal traffic out.
  - `0008_daily_digest.sql`: `fof_admin_digest(p_secret, p_from, p_to)`, the
    aggregates the daily digest email reads (counts only, internal traffic left
    out with the 0007 predicates). Read-only. Apply it, then re-run
    `least-privilege.sql` if `fof_app` is in use.
- [`setup.sql`](setup.sql): all migrations concatenated into one idempotent script.
  **Generated**: edit the migrations, then `pnpm db:build-setup`. `pnpm test`
  fails if it drifts.
- [`seed-admin.sql`](seed-admin.sql): sets / rotates the admin hash.
- [`least-privilege.sql`](least-privilege.sql): **opt-in**, ready to run. Creates
  `fof_app`, a login role that can only EXECUTE the 18 functions (no table access).

What changed vs the old Supabase migrations (no longer in the repo): no grants to `anon` / `authenticated` /
`service_role` (they do not exist on Neon; the app connects as the owner), no
PostgREST specifics, legacy overloads (`fof_admin_stats(text)`,
`fof_admin_events(text)`, `fof_admin_list(text,int,int)`) are dropped, EXECUTE is
revoked from `PUBLIC`, and `admin_config.secret_sha256` gains a CHECK that only
accepts a 64-char lowercase hex hash. `sha256()` is core Postgres, so no pgcrypto
or `extensions.` schema. Retention: 90 days, purged daily (see [Retention](#retention)).

## Owner setup (one time)

**a. Add Neon to the Vercel project.** Vercel dashboard > project `fof-native` >
Storage (or Integrations > Marketplace) > **Neon** > create a database and connect it
to the project for Production (and Preview if wanted). The integration injects
`DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct), plus some `PG*` /
`POSTGRES_*` aliases the app ignores. Nothing else needs to be set.

**b. Create the schema + functions.** Either paste `db/setup.sql` into the Neon
console SQL editor and run it, or from a machine with `psql`:

```sh
vercel env pull .env.neon --environment=production   # or copy the URL from the Neon console
set -a; . ./.env.neon; set +a
psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 -f db/setup.sql
rm .env.neon
```

It is idempotent; re-running it is safe. Use the **unpooled** URL for DDL.

**c. Seed the admin hash.** The functions compare `sha256(FOF_ADMIN_SECRET)` with
`fof.admin_config.secret_sha256`. The app **trims** the secret first, so hash the
trimmed value. Preferred (hash computed locally, password never sent to the DB):

```sh
read -rs FOF_ADMIN_SECRET   # type the password, no echo
psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 \
  -v admin_hash="$(printf %s "$FOF_ADMIN_SECRET" | shasum -a 256 | cut -d' ' -f1)" \
  -f db/seed-admin.sql
unset FOF_ADMIN_SECRET
```

Or in the Neon console SQL editor (the password passes through the editor once):

```sql
insert into fof.admin_config (id, secret_sha256)
values (1, encode(sha256(convert_to('<password>','UTF8')),'hex'))
on conflict (id) do update set secret_sha256 = excluded.secret_sha256;
```

**d. Set `FOF_ADMIN_SECRET` in Vercel** (Production, and Preview if used) to the
same password whose hash you seeded in step c.

**e. Redeploy and verify.** Redeploy Production (env changes need a new deploy). Then:

- `GET /api/health` shows `"hasDistributedStore": true`.
- `/admin` > System status: *Distributed store* = `neon`, *First-party event store*
  = "Neon Postgres (events + conversations)", and **no** red "admin data secret out
  of sync" banner (`dataSecretInSync` is `true`).
- Generate one flow and send one feedback; they appear in the `/admin` panels.

Any `SUPABASE_URL` / `SUPABASE_*_KEY` left in Vercel from before the move to Neon
is ignored by the app and can be removed.

## Recommended: run the app as `fof_app`, not the owner

By default the integration's `DATABASE_URL` is the database **owner** (full DDL/DML
over every logged conversation if it leaks). To match the old Supabase anon-key
posture (a role that can only call the functions):

1. Generate a password (`openssl rand -base64 32`) and run, as the owner:
   ```sh
   read -rs FOF_APP_PASSWORD
   psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 -v app_password="$FOF_APP_PASSWORD" -f db/least-privilege.sql
   ```
2. Build the app URL from the integration's **pooled** `DATABASE_URL`, swapping in
   the role: `postgresql://fof_app:<password>@<same-pooled-host>/<same-db>?sslmode=require`
   (URL-encode the password if it has `/`, `+` or `=`).
3. In Vercel, set `DATABASE_URL` to that value (Production, then redeploy).
   Note: a Marketplace-managed variable may be locked or re-synced by the
   integration; if so, add it as a project env var that overrides it, or ask Neon
   support. Keep `DATABASE_URL_UNPOOLED` (owner) only for running SQL from your
   machine; ideally remove it from the Vercel runtime env.
4. Verify `/admin` loads data and `/api/health` shows `hasDistributedStore: true`.

`fof_app` still reaches the admin functions (the /admin panel needs them); those
stay gated in-database on the admin hash.

## Admin password strength

The admin functions compare an **unsalted** `sha256(FOF_ADMIN_SECRET)`. Anyone who
holds the DB credential could brute-force it directly against the functions with no rate limit,
so `FOF_ADMIN_SECRET` must be long and random: at least 128 bits, e.g.
`openssl rand -base64 24`. Never reuse a human password. Over HTTP, guesses are
throttled: `/api/admin-unlock` allows 8 per 5 min and the `/api/admin/*` data
routes 20 unauthenticated hits per 5 min, both keyed on a hash of the IPv4 address / IPv6 /64.

Possible later hardening (not done; changes the seeding recipe): have the app send
`HMAC(FOF_ADMIN_PEPPER, secret)` instead of the secret, so the stored hash is
useless without a server-side pepper. That needs no schema change, but
`seed-admin.sql` would then take the hash of the HMAC, not of the password.

## Retention

Owner decision (2026-09-24): keep data 90 days, delete it automatically, store
no raw IPs. What makes that true:

| Data | Kept | Mechanism |
| --- | --- | --- |
| `fof.conversations`, `fof.feedback`, `fof.events`, `fof.daily_audits`, `fof.shared_flows` | 90 days (`created_at`) | `fof_purge_expired(90)`, daily (`fof_share_get` also stops returning a shared diagram after 90 days) |
| `fof.rate_counters` | until 1 hour after the window ends (windows are at most 1 day) | same call |
| `fof.daily_spend` | 400 days (one number per day, no personal data; a year of spend history) | same call |
| `fof.admin_config` | not purged | |

- **Function:** `public.fof_purge_expired(p_days integer default 90) returns jsonb`
  (`migrations/0004_fof_retention.sql`). SECURITY DEFINER, EXECUTE revoked from
  `PUBLIC`, granted to `fof_app` by `least-privilege.sql`. Refuses `p_days < 30`
  (raises), so a leaked app credential cannot wipe recent data. Returns deleted
  counts: `{"days":90,"conversations":n,"feedback":n,"events":n,"daily_audits":n,"shared_flows":n,"rate_counters":n,"daily_spend":n}`.
- **Schedule:** Vercel Cron `GET /api/cron/retention` at `0 8 * * *` (08:00 UTC,
  `vercel.json`), authenticated with `Authorization: Bearer $CRON_SECRET` exactly
  like `/api/cron/daily-audit` (503 if `CRON_SECRET` is unset, 401 on mismatch).
  It logs one content-free line, `[cron/retention] purged {...counts}`.
- **Rate-limit keys hold no IP:** `ipRateKey` (`src/lib/ipkey.ts`) stores
  `ip_` + 24 hex chars of HMAC-SHA256 over the IPv4 /32 or IPv6 /64, keyed with
  `CRON_SECRET` (else `FOF_ADMIN_SECRET`, else a fixed app salt with a warning).
  `rateLimit()` hashes any raw IP a caller passes, so Postgres, Upstash and the
  in-memory tier never see an address. Rotating `CRON_SECRET` resets all buckets.
- **Apply once:** run `migrations/0004_fof_retention.sql` (or the regenerated
  `setup.sql`) on Neon, and re-run `least-privilege.sql` if `fof_app` is in use
  so it gets EXECUTE on the new function. Manual run / dry check:
  `select public.fof_purge_expired(90);`
- **Old raw-IP rows:** existing `fof.rate_counters` keys from before this change
  contain raw IPs; they age out on the first purge after their window (at most
  a day plus an hour), or delete them now with
  `delete from fof.rate_counters where reset_at < now();`.

## Store liveness

"Shared store" is decided by a real round trip, not env presence:
`sharedStoreLive()` (`src/lib/budget.ts`) runs `select 1` against Neon (a PING on
Upstash), cached ~45s per instance. The first
probe (and the first after a failure) gets 5s to allow for a Neon cold start;
later probes 2.5s. A failed DB call invalidates the cache. When a shared store is
required (Vercel live-key deploys by default) and none is live, `/api/agent`
refuses paid runs with the existing "temporarily unavailable" 503 instead of
falling back to per-instance memory. `/api/health` `hasDistributedStore` and
`/admin` status (`storeLive`, `capGloballyEnforced`) report the probe result.

## Rotating the admin secret

Change `FOF_ADMIN_SECRET` in Vercel, re-run step c with the new value, redeploy.
If they diverge, `/admin` still logs in but every data panel reads empty; the
status banner (`dataSecretInSync === false`) flags it.

## Tests

`pnpm check:db` (part of `pnpm test`) loads `setup.sql` into PGlite (in-process
WASM Postgres; no docker, no network) and runs every function through the same
query builder the app uses (`buildFofQuery` / `runFofQuery` in `src/lib/db.ts`):
rate hit, spend add/peek and the $2 clamp, all log writers, the retention purge
(old rows deleted, recent rows kept, `p_days < 30` refused, `fof_app` EXECUTE), every admin read with
the right, wrong, empty and null secret, the legacy overload case, seed-admin.sql,
setup.sql drift, and the null-on-error / timeout semantics. No shims were needed:
the SQL is core Postgres only. The Neon HTTP transport itself (one `sql.query` call)
is not exercised against a live Neon endpoint.
