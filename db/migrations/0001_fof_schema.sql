-- Flow of Funds: schema (plain Postgres / Neon)
-- =====================================================================
-- Neon-compatible port of supabase/migrations/0001-0006. This file holds the
-- TABLES + INDEXES; 0002 holds the functions. Together they reproduce the
-- final state of the Supabase migration chain with the Supabase-only bits
-- removed:
--   - no GRANTs to the anon / authenticated / service_role roles (those roles
--     do not exist on Neon; the app connects as the database owner via
--     DATABASE_URL, and the owner can always execute its own functions)
--   - no PostgREST specifics (the app calls the functions with plain SQL)
--   - no pg_cron scheduling (retention stays commented, see 0003)
--
-- Tables stay in the `fof` schema with row level security enabled and no
-- policies, exactly as on Supabase. On Neon the owner role bypasses RLS, so this
-- is inert for the app today; it keeps the tables unreachable for any
-- least-privilege role added later (see the optional section in 0003).
--
-- Indexes: the four btree indexes from supabase 0004 Section A are included
-- here. They are additive and non-destructive (no data change); they match the
-- admin RPC access patterns.
--
-- Idempotent: CREATE ... IF NOT EXISTS throughout. Safe to re-run.
-- =====================================================================

create schema if not exists fof;

-- ── Tables ─────────────────────────────────────────────────────────────────────

create table if not exists fof.rate_counters (
  key      text primary key,
  count    integer not null default 0,
  reset_at timestamptz not null
);

create table if not exists fof.daily_spend (
  day date primary key,
  usd numeric not null default 0
);

create table if not exists fof.conversations (
  id         bigserial primary key,
  created_at timestamptz not null default now(),
  payload    jsonb not null
);

create table if not exists fof.feedback (
  id         bigserial primary key,
  created_at timestamptz not null default now(),
  payload    jsonb
);

create table if not exists fof.events (
  id         bigserial primary key,
  created_at timestamptz not null default now(),
  payload    jsonb not null
);

create table if not exists fof.daily_audits (
  id         bigserial primary key,
  created_at timestamptz not null default now(),
  payload    jsonb not null
);

-- secret_sha256 CHECK is Neon-port hardening (not on Supabase): only a
-- lowercase hex SHA-256 can be stored, so a plaintext password pasted by
-- mistake is rejected instead of silently locking /admin.
create table if not exists fof.admin_config (
  id            integer primary key default 1 check (id = 1),
  secret_sha256 text check (secret_sha256 is null or secret_sha256 ~ '^[0-9a-f]{64}$')
);

alter table fof.rate_counters enable row level security;
alter table fof.daily_spend   enable row level security;
alter table fof.conversations enable row level security;
alter table fof.feedback      enable row level security;
alter table fof.events        enable row level security;
alter table fof.daily_audits  enable row level security;
alter table fof.admin_config  enable row level security;

comment on table fof.daily_audits is
  'Daily pressure-test results (schema + AI critique) over real fof.conversations rows. See src/lib/agent/dailyAudit.ts. Suggested retention: 90 days.';

-- The single admin_config row. The hash stays NULL until the owner seeds it
-- (db/seed-admin.sql); a NULL hash makes every fof_admin_* function return an
-- empty result, so an unseeded database fails closed.
insert into fof.admin_config (id) values (1) on conflict (id) do nothing;

-- ── Indexes for the admin function access patterns (from supabase 0004 A) ──────

create index if not exists conversations_created_at_desc_idx
  on fof.conversations (created_at desc);

create index if not exists events_created_at_desc_idx
  on fof.events (created_at desc);

create index if not exists conversations_session_id_idx
  on fof.conversations ((payload->>'sessionId'));

create index if not exists conversations_outcome_idx
  on fof.conversations ((payload->>'outcome'));
