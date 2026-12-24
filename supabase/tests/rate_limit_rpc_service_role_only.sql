-- Regression assertions for the rate-limit RPC authorization fix.
--
-- Run AFTER migration 20261222000010_rate_limit_rpc_service_role_only.sql.
-- Synthetic bucket names only; the whole run is rolled back.
--
-- Expectations:
--   anon / authenticated / PUBLIC -> cannot EXECUTE, and a real call is denied
--   service_role                  -> can EXECUTE; buckets count and stay isolated
--   function                      -> search_path pinned
--   rate_limit_buckets            -> no direct table privileges for anon/authenticated

begin;

do $$
declare
  fn regprocedure := 'public.check_and_increment_rate_limit(text,integer,integer)'::regprocedure;
  v_ok boolean;
  v_denied boolean;
begin
  -- T0: exactly one overload, so the grants checked below cover every callable variant.
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'check_and_increment_rate_limit') <> 1 then
    raise exception 'T0 FAIL: unexpected overload of check_and_increment_rate_limit';
  end if;

  -- T1/T2: anon and authenticated have no EXECUTE.
  if has_function_privilege('anon', fn, 'EXECUTE') then raise exception 'T1 FAIL: anon can execute'; end if;
  if has_function_privilege('authenticated', fn, 'EXECUTE') then raise exception 'T2 FAIL: authenticated can execute'; end if;

  -- T3: no PUBLIC grant (NULL proacl would mean default = PUBLIC executes).
  if (select p.proacl is null or exists (select 1 from unnest(p.proacl) a where a::text like '=X%')
        from pg_proc p where p.oid = fn) then
    raise exception 'T3 FAIL: PUBLIC can execute';
  end if;

  -- T4: service_role keeps EXECUTE (all app callers use it).
  if not has_function_privilege('service_role', fn, 'EXECUTE') then raise exception 'T4 FAIL: service_role lost execute'; end if;

  -- T5: search_path is pinned.
  if not exists (select 1 from pg_proc p where p.oid = fn and p.proconfig @> array['search_path=public, pg_temp']) then
    raise exception 'T5 FAIL: search_path not pinned';
  end if;

  -- T6: a real cross-user attack is denied for anon and authenticated.
  foreach v_ok in array array[false, true] loop
    v_denied := false;
    begin
      if v_ok then set local role authenticated; else set local role anon; end if;
      perform public.check_and_increment_rate_limit('default_ai:victim-uuid', 1, 86400);
    exception when insufficient_privilege then
      v_denied := true;
    end;
    reset role;
    if not v_denied then raise exception 'T6 FAIL: % was able to call the RPC', case when v_ok then 'authenticated' else 'anon' end; end if;
  end loop;

  -- T7: service_role can call it; own bucket counts; buckets are isolated per user.
  set local role service_role;
  if not public.check_and_increment_rate_limit('default_ai:user-a', 2, 86400) then raise exception 'T7a FAIL: first call blocked'; end if;
  if not public.check_and_increment_rate_limit('default_ai:user-a', 2, 86400) then raise exception 'T7b FAIL: second call blocked'; end if;
  if public.check_and_increment_rate_limit('default_ai:user-a', 2, 86400) then raise exception 'T7c FAIL: limit not enforced'; end if;
  if not public.check_and_increment_rate_limit('default_ai:user-b', 2, 86400) then raise exception 'T7d FAIL: user-b affected by user-a'; end if;
  reset role;

  -- T8: no direct table privileges for client roles.
  if has_table_privilege('anon', 'public.rate_limit_buckets', 'SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('authenticated', 'public.rate_limit_buckets', 'SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'T8 FAIL: client role has direct table privilege';
  end if;

  raise notice 'rate_limit_rpc_service_role_only: ALL PASS';
end $$;

rollback;
