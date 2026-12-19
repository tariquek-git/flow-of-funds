-- Flow of Funds: retention (owner decision 2026-09-24: keep 90 days)
-- =====================================================================
-- Adds public.fof_purge_expired(p_days), the ONE function that deletes data.
-- It is called once a day by the Vercel Cron route /api/cron/retention
-- (src/app/api/cron/retention/route.ts) as fof_purge_expired(90).
--
-- What it deletes (and nothing else):
--   - fof.conversations, fof.feedback, fof.events, fof.daily_audits:
--       rows with created_at older than p_days days
--   - fof.rate_counters: rows whose window ended (reset_at) more than 1 hour ago
--   - fof.daily_spend: only days older than 400 days (a year of spend history
--       is kept; the current day's cap counter is never touched)
-- fof.admin_config is never touched.
--
-- Guard: p_days must be >= 30. The least-privilege app role (fof_app) can
-- EXECUTE this function, so a leaked app credential must not be able to wipe
-- recent data with fof_purge_expired(0). A smaller value raises an error.
--
-- Returns a jsonb of deleted row counts, e.g.
--   {"days":90,"conversations":12,"feedback":0,"events":340,"daily_audits":3,
--    "rate_counters":57,"daily_spend":0}
--
-- Creating the function deletes nothing; only calling it does.
-- Idempotent: CREATE OR REPLACE FUNCTION. Safe to re-run.
-- =====================================================================

create or replace function public.fof_purge_expired(p_days integer default 90)
returns jsonb
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare
  v_cutoff        timestamptz;
  v_conversations bigint;
  v_feedback      bigint;
  v_events        bigint;
  v_daily_audits  bigint;
  v_rate_counters bigint;
  v_daily_spend   bigint;
begin
  if p_days is null or p_days < 30 then
    raise exception 'fof_purge_expired: p_days must be >= 30 (got %)', p_days;
  end if;
  v_cutoff := now() - make_interval(days => p_days);

  delete from fof.conversations where created_at < v_cutoff;
  get diagnostics v_conversations = row_count;

  delete from fof.feedback where created_at < v_cutoff;
  get diagnostics v_feedback = row_count;

  delete from fof.events where created_at < v_cutoff;
  get diagnostics v_events = row_count;

  delete from fof.daily_audits where created_at < v_cutoff;
  get diagnostics v_daily_audits = row_count;

  delete from fof.rate_counters where reset_at < now() - interval '1 hour';
  get diagnostics v_rate_counters = row_count;

  delete from fof.daily_spend where day < current_date - 400;
  get diagnostics v_daily_spend = row_count;

  return jsonb_build_object(
    'days',          p_days,
    'conversations', v_conversations,
    'feedback',      v_feedback,
    'events',        v_events,
    'daily_audits',  v_daily_audits,
    'rate_counters', v_rate_counters,
    'daily_spend',   v_daily_spend
  );
end;
$function$;

revoke all on function public.fof_purge_expired(integer) from public;

-- created_at indexes for the two purged tables that lacked one (conversations
-- and events already have theirs from 0001; rate_counters stays small).
create index if not exists feedback_created_at_idx on fof.feedback (created_at);
create index if not exists daily_audits_created_at_idx on fof.daily_audits (created_at);
