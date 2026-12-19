-- Flow of Funds: OPT-IN least-privilege app role (fof_app)
-- =====================================================================
-- Creates a login role that can do exactly one thing: EXECUTE the 18
-- public.fof_* functions. It gets NO privileges on the fof tables; the
-- functions are SECURITY DEFINER (owned by the database owner), so they still
-- read/write the tables on its behalf. This restores the posture the Supabase
-- anon key had, instead of the app connecting as the database owner.
--
-- Run AFTER db/setup.sql, as the database owner, with psql (never commit the
-- password; generate a long random one, e.g. `openssl rand -base64 32`):
--
--   read -rs FOF_APP_PASSWORD
--   psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 \
--     -v app_password="$FOF_APP_PASSWORD" -f db/least-privilege.sql
--
-- Neon console SQL editor: replace the psql variable reference below with a
-- quoted password literal before running.
--
-- Then set the app's DATABASE_URL (Vercel env) to the SAME host/database as the
-- integration's pooled URL but with this role's credentials:
--   postgresql://fof_app:<password>@<pooled-host>/<database>?sslmode=require
-- Keep the owner URL out of the Vercel runtime env (it is only needed to run
-- setup.sql / seed-admin.sql from your machine). See db/README.md.
--
-- Idempotent: re-running updates the password and re-applies the grants.
-- =====================================================================

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'fof_app') then
    create role fof_app login;
  end if;
end
$$;

alter role fof_app with login password :'app_password';

-- No table access, no schema-level CREATE, no DDL.
revoke all on all tables in schema fof from fof_app;
revoke all on all sequences in schema fof from fof_app;
revoke all on schema fof from fof_app;

-- Only EXECUTE on the 18 functions (incl. fof_purge_expired, which refuses
-- p_days < 30, so this role cannot wipe recent data) (resolving them needs schema USAGE).
grant usage on schema public to fof_app;
grant execute on function
  public.fof_rate_hit(text, integer, integer),
  public.fof_rate_refund(text),
  public.fof_spend_add(date, numeric),
  public.fof_spend_peek(date),
  public.fof_log_query(jsonb),
  public.fof_log_event(jsonb),
  public.fof_feedback_add(jsonb),
  public.fof_log_daily_audit(jsonb),
  public.fof_admin_list(text, integer, integer, text),
  public.fof_admin_session_list(text, text, integer),
  public.fof_admin_stats(text, text),
  public.fof_admin_feedback(text, integer, integer),
  public.fof_admin_events(text, text, text),
  public.fof_admin_daily_audits(text, integer),
  public.fof_admin_digest(text, text, text),
  public.fof_purge_expired(integer),
  public.fof_share_put(text, jsonb),
  public.fof_share_get(text)
to fof_app;
