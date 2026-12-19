-- Flow of Funds: give back one rate-limit token (fof_rate_refund)
-- =====================================================================
-- A generation that fails because live generation is paused (the daily AI
-- budget, or the AI provider refusing on credits/key) must not use up the
-- visitor's daily quota. The route already charged fof_rate_hit before the
-- run, so it hands the token back through this function.
--
-- Adds:
--   - public.fof_rate_refund(p_key) -> boolean
--       Decrements the live window's counter for p_key by one, never below
--       zero, and never touches an expired window. Returns true when a token
--       was given back, false otherwise (unknown key, expired window, zero).
--
-- Optional at deploy time: until it is applied the app's refund call fails
-- quietly and the charge simply stands (the pre-0006 behaviour).
-- Creating this deletes nothing. Idempotent: CREATE OR REPLACE.
-- =====================================================================

create or replace function public.fof_rate_refund(p_key text)
returns boolean
language plpgsql security definer set search_path to 'fof', 'public'
as $function$
declare
  v_rows bigint;
begin
  update fof.rate_counters c
     set count = c.count - 1
   where c.key = p_key
     and c.reset_at > now()
     and c.count > 0;
  get diagnostics v_rows = row_count;
  return v_rows = 1;
end;
$function$;

revoke all on function public.fof_rate_refund(text) from public;
