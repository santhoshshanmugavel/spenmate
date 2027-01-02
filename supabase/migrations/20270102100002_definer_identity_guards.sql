-- Identity guards on SECURITY DEFINER functions callable through the API.
-- Independent of the MCP work and safe to ship on its own.
--
-- 1. Six EPFO functions skipped the ownership check when the caller passed
--    p_actor = 'system' | 'mcp' | 'spensa'. p_actor is caller supplied, so any
--    signed-in user could write another user's EPFO data.
-- 2. reserve_commitment_occurrence / pay_commitment_occurrence_atomic compared
--    with `<>`, which passes when auth.uid() is null (anon), and
--    reserve_commitment_occurrence was executable through PUBLIC.
-- 3. pay_commitment_occurrence_atomic checked "upcoming" without a row lock, so
--    two concurrent payments could each create an expense.
--
-- The new guard rejects API callers (anon, authenticated) that aren't signed in
-- as the named user. service_role and direct database jobs are unaffected.
--
-- ROLLBACK: re-create the previous function bodies from 20261220000003 and
-- earlier migrations (not recommended: it reopens the holes above).

do $migration$
declare
  guard  constant text := $g$current_setting('role', true) in ('authenticated', 'anon') and (auth.uid() is null or p_user_id is distinct from auth.uid())$g$;
  target record;
  def    text;
  patched text[] := '{}';
begin
  for target in
    select p.oid, p.proname,
           case when p.proname like '%epfo%'
                then $o$p_user_id is distinct from auth.uid() and p_actor not in ('system', 'mcp', 'spensa')$o$
                else 'p_user_id <> auth.uid()'
           end as old_condition
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in (
         'create_epfo_account', 'add_epfo_employment', 'end_epfo_employment',
         'upsert_epfo_contribution_profile', 'record_epfo_contribution', 'correct_epfo_balance',
         'reserve_commitment_occurrence', 'pay_commitment_occurrence_atomic'
       )
  loop
    def := pg_get_functiondef(target.oid);
    if strpos(def, target.old_condition) = 0 then
      raise exception 'identity guard not found in % -- not applying', target.proname;
    end if;
    def := replace(def, target.old_condition, guard);

    if target.proname = 'pay_commitment_occurrence_atomic' then
      if def !~ $r$status\s*=\s*'upcoming';\s*if not found then\s*raise exception 'occurrence_not_found_or_already_paid'$r$ then
        raise exception 'occurrence check not found in pay_commitment_occurrence_atomic -- not applying';
      end if;
      def := regexp_replace(
        def,
        $r$status\s*=\s*'upcoming';(\s*if not found then\s*raise exception 'occurrence_not_found_or_already_paid')$r$,
        $s$status = 'upcoming'
      and commitment_id = p_commitment_id
    for update;\1$s$
      );
    end if;

    execute def;
    patched := patched || target.proname::text;
  end loop;

  if (select count(distinct name) from unnest(patched) as name) <> 8 then
    raise exception 'expected 8 functions to guard, patched % -- not applying', patched;
  end if;
end
$migration$;

-- PUBLIC holds EXECUTE by default, which includes anon.
revoke execute on function public.reserve_commitment_occurrence(uuid, uuid, bigint) from public, anon;
grant execute on function public.reserve_commitment_occurrence(uuid, uuid, bigint) to authenticated, service_role;
