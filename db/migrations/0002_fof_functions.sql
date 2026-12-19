-- Flow of Funds: functions (plain Postgres / Neon)
-- =====================================================================
-- The 13 public.fof_* functions the app calls, at their FINAL definitions from
-- the Supabase chain (0001 base, 0002 session list, 0003 Section A $2 spend
-- clamp, 0005 date-range admin stats/events, 0006 daily audit). Bodies are
-- byte-for-byte the Supabase ones; only the grants are gone.
--
-- Names and schema are unchanged (public.fof_*), so the same function surface
-- serves both the Neon SQL path (src/lib/db.ts) and the legacy Supabase REST
-- fallback (src/lib/supabase.ts).
--
-- SECURITY DEFINER + a pinned search_path are kept. On Neon the app connects as
-- the owner, so they change nothing today; they let a future least-privilege
-- role (0003, optional) call these functions without any table privileges.
--
-- Hashing uses the built-in sha256() (Postgres 11+), NOT pgcrypto, so no
-- extension is required and there is no `extensions.` schema qualifier.
--
-- Only ONE signature per function exists here. The Supabase project also
-- carries legacy overloads (fof_admin_stats(text), fof_admin_events(text),
-- fof_admin_list(text,int,int)); they are dropped below in case a Supabase
-- schema dump was restored into this database, so calls are never ambiguous.
--
-- Idempotent: CREATE OR REPLACE FUNCTION + DROP ... IF EXISTS. Safe to re-run.
-- =====================================================================

-- ── Converge on one signature per function ─────────────────────────────────────

drop function if exists public.fof_admin_list(text, integer, integer);
drop function if exists public.fof_admin_stats(text);
drop function if exists public.fof_admin_events(text);

-- ── Rate limiting (distributed fixed-window counter) ───────────────────────────

create or replace function public.fof_rate_hit(p_key text, p_limit integer, p_window_seconds integer)
returns table(allowed boolean, remaining integer, reset_at bigint)
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare
  v_now   timestamptz := now();
  v_count integer;
  v_reset timestamptz;
begin
  insert into fof.rate_counters as c (key, count, reset_at)
    values (p_key, 1, v_now + make_interval(secs => p_window_seconds))
  on conflict (key) do update
    set count    = case when c.reset_at <= v_now then 1 else c.count + 1 end,
        reset_at = case when c.reset_at <= v_now
                          then v_now + make_interval(secs => p_window_seconds)
                          else c.reset_at end
  returning c.count, c.reset_at into v_count, v_reset;

  allowed   := v_count <= p_limit;
  remaining := greatest(0, p_limit - v_count);
  reset_at  := floor(extract(epoch from v_reset))::bigint;
  return next;
end;
$function$;

-- ── Daily spend cap (distributed tally, UTC day) ───────────────────────────────
-- fof_spend_add carries the supabase 0003 Section A $2 per-call ceiling.

create or replace function public.fof_spend_add(p_day date, p_usd numeric)
returns numeric
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_total numeric;
begin
  insert into fof.daily_spend as s (day, usd)
    values (p_day, least(2.0, greatest(0, coalesce(p_usd, 0))))
  on conflict (day) do update
    set usd = s.usd + least(2.0, greatest(0, coalesce(excluded.usd, 0)))
  returning s.usd into v_total;
  return v_total;
end;
$function$;

comment on function public.fof_spend_add(date, numeric) is
  'Distributed daily spend tally (UTC day). p_usd is clamped to [0, 2] per call: lower bound rejects negatives, $2 upper bound blocks a single call from tripping the daily cap. Normal app calls add cents.';

create or replace function public.fof_spend_peek(p_day date)
returns numeric
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_total numeric;
begin
  select s.usd into v_total from fof.daily_spend s where s.day = p_day;
  return coalesce(v_total, 0);
end;
$function$;

-- ── Logging: conversations, events, feedback, daily audits ─────────────────────

create or replace function public.fof_log_query(p_payload jsonb)
returns bigint
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_id bigint;
begin
  insert into fof.conversations (payload) values (p_payload) returning id into v_id;
  return v_id;
end;
$function$;

create or replace function public.fof_log_event(p_payload jsonb)
returns bigint
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_id bigint;
begin
  insert into fof.events (payload) values (p_payload) returning id into v_id;
  return v_id;
end;
$function$;

create or replace function public.fof_feedback_add(p_payload jsonb)
returns bigint
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_id bigint;
begin
  insert into fof.feedback (payload) values (coalesce(p_payload, '{}'::jsonb))
  returning id into v_id;
  return v_id;
end;
$function$;

create or replace function public.fof_log_daily_audit(p_payload jsonb)
returns bigint
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_id bigint;
begin
  insert into fof.daily_audits (payload) values (p_payload) returning id into v_id;
  return v_id;
end;
$function$;

-- ── Admin reads (gated on sha256(FOF_ADMIN_SECRET) = admin_config.secret_sha256)

create or replace function public.fof_admin_list(p_secret text, p_limit integer default 50, p_offset integer default 0, p_outcome text default null)
returns jsonb
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_hash text; v_rows jsonb;
begin
  select secret_sha256 into v_hash from fof.admin_config where id = 1;
  if v_hash is null or p_secret is null or encode(sha256(convert_to(p_secret,'UTF8')),'hex') <> v_hash then
    return '[]'::jsonb;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'created_at',created_at,'payload',payload) order by created_at desc),'[]'::jsonb)
    into v_rows
  from (select id, created_at, payload from fof.conversations
        where (p_outcome is null or payload->>'outcome' = any(string_to_array(p_outcome, ',')))
        order by created_at desc
        limit greatest(1, least(coalesce(p_limit,50),200)) offset greatest(0, coalesce(p_offset,0))) t;
  return v_rows;
end;
$function$;

create or replace function public.fof_admin_session_list(p_secret text, p_session text, p_limit integer default 200)
returns jsonb
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_hash text; v_rows jsonb;
begin
  select secret_sha256 into v_hash from fof.admin_config where id = 1;
  if v_hash is null or p_secret is null
     or encode(sha256(convert_to(p_secret, 'UTF8')), 'hex') <> v_hash then
    return '[]'::jsonb;
  end if;
  if p_session is null or length(p_session) = 0 then
    return '[]'::jsonb;
  end if;
  select coalesce(
           jsonb_agg(jsonb_build_object('id', id, 'created_at', created_at, 'payload', payload)
                     order by created_at desc),
           '[]'::jsonb)
    into v_rows
  from (select id, created_at, payload
        from fof.conversations
        where payload->>'sessionId' = p_session
        order by created_at desc
        limit greatest(1, least(coalesce(p_limit, 200), 500))) t;
  return v_rows;
end;
$function$;

create or replace function public.fof_admin_stats(p_secret text, p_since text default null)
returns jsonb
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_hash text; v_since timestamp; v_out jsonb;
begin
  select secret_sha256 into v_hash from fof.admin_config where id = 1;
  if v_hash is null or p_secret is null or encode(sha256(convert_to(p_secret,'UTF8')),'hex') <> v_hash then
    return '{}'::jsonb;
  end if;
  -- Parse optional ISO timestamp; null = no window (all time).
  if p_since is not null and length(p_since) >= 10 then
    v_since := p_since::timestamp;
  end if;
  select jsonb_build_object(
    'total', (select count(*) from fof.conversations where v_since is null or created_at >= v_since),
    'last24h', (select count(*) from fof.conversations where created_at >= now() - interval '24 hours'),
    'by_outcome', (select coalesce(jsonb_object_agg(k,c),'{}'::jsonb)
       from (select coalesce(payload->>'outcome','unknown') k, count(*) c
             from fof.conversations where v_since is null or created_at >= v_since group by 1) o),
    'by_capability', (select coalesce(jsonb_object_agg(k,c),'{}'::jsonb)
       from (select coalesce(payload->>'capability','unknown') k, count(*) c
             from fof.conversations where v_since is null or created_at >= v_since group by 1) cc),
    'distinct_sessions', (select count(distinct payload->>'sessionId')
       from fof.conversations
       where (v_since is null or created_at >= v_since) and payload->>'sessionId' is not null),
    'top_countries', (select coalesce(jsonb_agg(jsonb_build_object('country',country,'count',c) order by c desc),'[]'::jsonb)
       from (select coalesce(nullif(payload->'geo'->>'country',''),'—') country, count(*) c
             from fof.conversations where v_since is null or created_at >= v_since group by 1 order by c desc limit 10) r),
    'spend_total', (select coalesce(sum(usd),0) from fof.daily_spend),
    'spend_by_day', (select coalesce(jsonb_agg(jsonb_build_object('day',day,'usd',usd) order by day desc),'[]'::jsonb)
       from (select day,usd from fof.daily_spend order by day desc limit 28) d),
    'feedback_total', (select count(*) from fof.feedback),
    'first_run', (select min(created_at) from fof.conversations),
    'last_run', (select max(created_at) from fof.conversations),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_object('day',day,'runs',runs,'success',success,'error',error,'refused',refused) order by day),'[]'::jsonb)
       from (select (created_at at time zone 'America/Toronto')::date as day, count(*) runs,
                    count(*) filter (where payload->>'outcome'='success') success,
                    count(*) filter (where payload->>'outcome'='error') error,
                    count(*) filter (where payload->>'outcome'='refused') refused
             from fof.conversations
             where v_since is null or created_at >= v_since
             group by 1) d),
    'by_hour', (select coalesce(jsonb_agg(jsonb_build_object('hour',hour,'runs',runs) order by hour),'[]'::jsonb)
       from (select extract(hour from (created_at at time zone 'America/Toronto'))::int as hour, count(*) runs
             from fof.conversations where v_since is null or created_at >= v_since group by 1) h),
    'failure_reasons', (select coalesce(jsonb_agg(jsonb_build_object('reason',reason,'outcome',outcome,'count',c) order by c desc),'[]'::jsonb)
       from (select left(coalesce(payload->>'error', payload->>'outcome'),140) reason, payload->>'outcome' outcome, count(*) c
             from fof.conversations
             where (v_since is null or created_at >= v_since)
               and payload->>'outcome' in ('error','refused')
             group by 1,2 order by c desc limit 12) f)
  ) into v_out;
  return v_out;
end;
$function$;

comment on function public.fof_admin_stats(text, text) is
  'Usage stats for /admin. p_since = optional ISO timestamp (e.g. 2026-06-01T00:00:00); null = all time.';

create or replace function public.fof_admin_feedback(p_secret text, p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_hash text; v_rows jsonb;
begin
  select secret_sha256 into v_hash from fof.admin_config where id = 1;
  if v_hash is null or p_secret is null or encode(sha256(convert_to(p_secret,'UTF8')),'hex') <> v_hash then
    return '[]'::jsonb;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'created_at',created_at,'payload',payload) order by created_at desc),'[]'::jsonb)
    into v_rows
  from (select id, created_at, payload from fof.feedback order by created_at desc
        limit greatest(1, least(coalesce(p_limit,50),200)) offset greatest(0, coalesce(p_offset,0))) t;
  return v_rows;
end;
$function$;

create or replace function public.fof_admin_events(p_secret text, p_since text default null, p_event text default null)
returns jsonb
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_hash text; v_since timestamp; v_out jsonb;
begin
  select secret_sha256 into v_hash from fof.admin_config where id = 1;
  if v_hash is null or p_secret is null or encode(sha256(convert_to(p_secret,'UTF8')),'hex') <> v_hash then
    return '{}'::jsonb;
  end if;
  if p_since is not null and length(p_since) >= 10 then
    v_since := p_since::timestamp;
  end if;
  select jsonb_build_object(
    'total', (select count(*) from fof.events where (v_since is null or created_at >= v_since)),
    'last24h', (select count(*) from fof.events where created_at >= now() - interval '24 hours'),
    'by_event', (select coalesce(jsonb_object_agg(k,c),'{}'::jsonb)
       from (select coalesce(payload->>'event','(unknown)') k, count(*) c
             from fof.events where v_since is null or created_at >= v_since group by 1 order by 2 desc) e),
    'recent', (select coalesce(jsonb_agg(jsonb_build_object('created_at',created_at,'event',payload->>'event','sessionId',payload->>'sessionId','props',payload->'props') order by created_at desc),'[]'::jsonb)
       from (select created_at, payload from fof.events
             where (v_since is null or created_at >= v_since)
               and (p_event is null or coalesce(payload->>'event','') = p_event)
             order by created_at desc limit 50) r)
  ) into v_out;
  return v_out;
end;
$function$;

comment on function public.fof_admin_events(text, text, text) is
  'Interaction-event stats for /admin. p_since = optional ISO timestamp; p_event = optional event-name filter.';

create or replace function public.fof_admin_daily_audits(p_secret text, p_limit integer default 200)
returns jsonb
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_hash text; v_rows jsonb;
begin
  select secret_sha256 into v_hash from fof.admin_config where id = 1;
  if v_hash is null or p_secret is null
     or encode(sha256(convert_to(p_secret, 'UTF8')), 'hex') <> v_hash then
    return '[]'::jsonb;
  end if;
  select coalesce(
           jsonb_agg(jsonb_build_object('id', id, 'created_at', created_at, 'payload', payload)
                     order by created_at desc),
           '[]'::jsonb)
    into v_rows
  from (select id, created_at, payload
        from fof.daily_audits
        order by created_at desc
        limit greatest(1, least(coalesce(p_limit, 200), 500))) t;
  return v_rows;
end;
$function$;

-- ── Privileges ─────────────────────────────────────────────────────────────────
-- Postgres grants EXECUTE on new functions to PUBLIC by default. Nothing but the
-- owner (the DATABASE_URL role) needs them, so remove the PUBLIC grant. The
-- owner keeps full rights implicitly. See 0003 for an optional app role.

revoke all on function public.fof_rate_hit(text, integer, integer)                 from public;
revoke all on function public.fof_spend_add(date, numeric)                          from public;
revoke all on function public.fof_spend_peek(date)                                  from public;
revoke all on function public.fof_log_query(jsonb)                                  from public;
revoke all on function public.fof_log_event(jsonb)                                  from public;
revoke all on function public.fof_feedback_add(jsonb)                               from public;
revoke all on function public.fof_log_daily_audit(jsonb)                            from public;
revoke all on function public.fof_admin_list(text, integer, integer, text)          from public;
revoke all on function public.fof_admin_session_list(text, text, integer)           from public;
revoke all on function public.fof_admin_stats(text, text)                           from public;
revoke all on function public.fof_admin_feedback(text, integer, integer)            from public;
revoke all on function public.fof_admin_events(text, text, text)                    from public;
revoke all on function public.fof_admin_daily_audits(text, integer)                 from public;
