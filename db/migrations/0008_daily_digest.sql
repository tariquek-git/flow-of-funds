-- Flow of Funds: aggregates for the daily digest email
-- =====================================================================
-- public.fof_admin_digest(p_secret, p_from, p_to): counts for one bounded
-- window (the digest asks for the previous UTC day). The /admin stats
-- functions only take a lower bound, so a cron running at 13:00 UTC could not
-- ask them for "yesterday" alone.
--
-- Internal traffic is left out with the SAME predicates as 0007:
--   conversations / feedback: coalesce(payload->>'isInternal','false') <> 'true'
--   events:                   coalesce(payload->'props'->>'is_internal','false') <> 'true'
--
-- Returns aggregates only: counts, sums and percentiles keyed by enum-like
-- fields (outcome, capability, country code, event name, rail string, fallback
-- reason). It never returns a prompt, response, comment, email, title or IP.
-- The app then drops any key that is not a known enum or catalog value before
-- it reaches an email (src/lib/digestMail.ts), so a free-text rail never leaves.
--
-- Same admin-secret gate as the other fof_admin_* functions: '{}' on a bad
-- secret, a missing bound, or a window longer than 7 days.
--
-- Optional at deploy time: without it the digest still sends, saying the
-- activity figures are unavailable. Read-only. Idempotent.
-- =====================================================================

create or replace function public.fof_admin_digest(p_secret text, p_from text, p_to text)
returns jsonb
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare v_hash text; v_from timestamptz; v_to timestamptz; v_out jsonb;
begin
  select secret_sha256 into v_hash from fof.admin_config where id = 1;
  if v_hash is null or p_secret is null or encode(sha256(convert_to(p_secret,'UTF8')),'hex') <> v_hash then
    return '{}'::jsonb;
  end if;
  if p_from is null or p_to is null or length(p_from) < 10 or length(p_to) < 10 then
    return '{}'::jsonb;
  end if;
  v_from := p_from::timestamptz;
  v_to := p_to::timestamptz;
  if v_to <= v_from or v_to - v_from > interval '7 days' then
    return '{}'::jsonb;
  end if;

  with c as (
    select id, payload from fof.conversations
    where created_at >= v_from and created_at < v_to and coalesce(payload->>'isInternal','false') <> 'true'
  ), e as (
    select payload from fof.events
    where created_at >= v_from and created_at < v_to and coalesce(payload->'props'->>'is_internal','false') <> 'true'
  ), f as (
    select payload from fof.feedback
    where created_at >= v_from and created_at < v_to and coalesce(payload->>'isInternal','false') <> 'true'
  ), ms as (
    select (payload->>'ms')::numeric as v from c
    where payload->>'outcome' = 'success' and jsonb_typeof(payload->'ms') = 'number'
  ), rails as (
    -- One count per conversation per rail, from the flow it drew.
    select distinct c.id, edge->>'rail' as rail
    from c, jsonb_array_elements(case when jsonb_typeof(c.payload->'flow'->'edges') = 'array' then c.payload->'flow'->'edges' else '[]'::jsonb end) edge
    where c.payload->>'outcome' = 'success' and jsonb_typeof(edge->'rail') = 'string'
  )
  select jsonb_build_object(
    'from', v_from,
    'to', v_to,
    'conversations', jsonb_build_object(
      'total', (select count(*) from c),
      'by_outcome', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
         from (select coalesce(payload->>'outcome','unknown') k, count(*) n from c group by 1) x),
      'by_capability', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
         from (select coalesce(payload->>'capability','unknown') k, count(*) n from c group by 1) x),
      'success_by_capability', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
         from (select coalesce(payload->>'capability','unknown') k, count(*) n from c where payload->>'outcome' = 'success' group by 1) x),
      'sessions', (select count(distinct payload->>'sessionId') from c where payload->>'sessionId' is not null),
      'countries', (select coalesce(jsonb_agg(jsonb_build_object('country', k, 'count', n) order by n desc, k), '[]'::jsonb)
         from (select payload->'geo'->>'country' k, count(*) n from c where coalesce(payload->'geo'->>'country','') <> '' group by 1 order by 2 desc, 1 limit 10) x),
      'rails', (select coalesce(jsonb_agg(jsonb_build_object('rail', rail, 'count', n) order by n desc, rail), '[]'::jsonb)
         from (select rail, count(*) n from rails group by 1 order by 2 desc, 1 limit 40) x),
      'latency_ms', (select jsonb_build_object(
           'n', count(*),
           'p50', round(percentile_cont(0.5) within group (order by v)),
           'p90', round(percentile_cont(0.9) within group (order by v))) from ms),
      'fallbacks', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
         from (select payload->'diag'->>'fallbackReason' k, count(*) n from c where payload->'diag'->>'fallbackReason' is not null group by 1) x),
      'timeouts', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
         from (select payload->'diag'->>'timedOut' k, count(*) n from c where payload->'diag'->>'timedOut' is not null group by 1) x),
      'web_search_calls', (select coalesce(sum((payload->'diag'->>'webSearchCalls')::numeric), 0) from c where jsonb_typeof(payload->'diag'->'webSearchCalls') = 'number'),
      'web_search_usd', (select coalesce(sum((payload->'diag'->>'webSearchUsd')::numeric), 0) from c where jsonb_typeof(payload->'diag'->'webSearchUsd') = 'number'),
      'internal_excluded', (select count(*) from fof.conversations
         where created_at >= v_from and created_at < v_to and not (coalesce(payload->>'isInternal','false') <> 'true'))
    ),
    'events', jsonb_build_object(
      'total', (select count(*) from e),
      'sessions', (select count(distinct payload->>'sessionId') from e where payload->>'sessionId' is not null),
      'by_event', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
         from (select coalesce(payload->>'event','(unknown)') k, count(*) n from e group by 1) x),
      'internal_excluded', (select count(*) from fof.events
         where created_at >= v_from and created_at < v_to and not (coalesce(payload->'props'->>'is_internal','false') <> 'true'))
    ),
    'feedback', jsonb_build_object(
      'total', (select count(*) from f),
      'up', (select count(*) from f where payload->>'rating' = 'up'),
      'down', (select count(*) from f where payload->>'rating' = 'down'),
      'with_note', (select count(*) from f where coalesce(payload->>'comment','') <> ''),
      'internal_excluded', (select count(*) from fof.feedback
         where created_at >= v_from and created_at < v_to and not (coalesce(payload->>'isInternal','false') <> 'true'))
    ),
    'sessions', (select count(distinct sid) from (
       select payload->>'sessionId' sid from c union select payload->>'sessionId' from e) s where sid is not null)
  ) into v_out;
  return v_out;
end;
$function$;

comment on function public.fof_admin_digest(text, text, text) is
  'Daily digest aggregates for [p_from, p_to), internal traffic excluded with the 0007 predicates. Counts only, no text. See src/lib/digestMail.ts.';

revoke all on function public.fof_admin_digest(text, text, text) from public;
