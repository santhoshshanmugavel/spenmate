-- Regression assertions for the managed AI daily quota RPCs introduced by
-- migration 20261224000001_managed_ai_daily_quota.sql.
--
-- Run after that migration has been applied to a local Supabase instance.
-- Synthetic fixtures only; the whole run is rolled back.
--
-- Execution:
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/managed_ai_quota_rpc_privilege.sql
--
-- Expected: all NOTICE lines contain PASS, no EXCEPTION is raised.
--
-- Coverage:
--   T1  anon has no EXECUTE on reserve_managed_ai_quota.
--   T2  authenticated has no EXECUTE on reserve_managed_ai_quota.
--   T3  service_role retains EXECUTE on reserve_managed_ai_quota.
--   T4  no PUBLIC grant remains on reserve_managed_ai_quota.
--   T5  anon has no EXECUTE on get_managed_ai_quota_status.
--   T6  authenticated retains EXECUTE on get_managed_ai_quota_status.
--   T7  service_role retains EXECUTE on get_managed_ai_quota_status.
--   T8  no PUBLIC grant remains on get_managed_ai_quota_status.
--   T9  live role-switch: anon denied reserve with insufficient_privilege.
--   T10 live role-switch: authenticated denied reserve with insufficient_privilege.
--   T11 live role-switch: anon denied status with insufficient_privilege.
--   T12 quota reservation lifecycle: limit enforced, used_count atomic.
--   T13 authenticated status: identity guard blocks cross-user read.
--   T14 Supabase default-privileges pattern: explicit REVOKE removes individual
--       role grants created by ALTER DEFAULT PRIVILEGES.

begin;

-- ── Catalog privilege assertions (T1-T8) ─────────────────────────────────────
do $$
declare
  v_reserve  regprocedure := 'reserve_managed_ai_quota(uuid,date,integer)';
  v_status   regprocedure := 'get_managed_ai_quota_status(uuid,date)';
  v_public   boolean;
begin
  -- T1: anon cannot execute reserve_managed_ai_quota.
  if has_function_privilege('anon', v_reserve, 'EXECUTE') then
    raise exception 'T1 FAIL: anon can execute reserve_managed_ai_quota';
  end if;
  raise notice 'T1 PASS: anon blocked from reserve_managed_ai_quota';

  -- T2: authenticated cannot execute reserve_managed_ai_quota.
  if has_function_privilege('authenticated', v_reserve, 'EXECUTE') then
    raise exception 'T2 FAIL: authenticated can execute reserve_managed_ai_quota';
  end if;
  raise notice 'T2 PASS: authenticated blocked from reserve_managed_ai_quota';

  -- T3: service_role retains EXECUTE on reserve_managed_ai_quota.
  if not has_function_privilege('service_role', v_reserve, 'EXECUTE') then
    raise exception 'T3 FAIL: service_role lost execute on reserve_managed_ai_quota';
  end if;
  raise notice 'T3 PASS: service_role can execute reserve_managed_ai_quota';

  -- T4: no PUBLIC grant on reserve_managed_ai_quota (proacl not null, no =X% entry).
  select p.proacl is null or exists (
    select 1 from unnest(coalesce(p.proacl, '{}'::aclitem[])) a
     where a::text like '=X%'
  ) into v_public
    from pg_proc p where p.oid = v_reserve;
  if v_public then
    raise exception 'T4 FAIL: PUBLIC still has EXECUTE on reserve_managed_ai_quota';
  end if;
  raise notice 'T4 PASS: no PUBLIC grant on reserve_managed_ai_quota';

  -- T5: anon cannot execute get_managed_ai_quota_status.
  if has_function_privilege('anon', v_status, 'EXECUTE') then
    raise exception 'T5 FAIL: anon can execute get_managed_ai_quota_status';
  end if;
  raise notice 'T5 PASS: anon blocked from get_managed_ai_quota_status';

  -- T6: authenticated retains EXECUTE on get_managed_ai_quota_status.
  if not has_function_privilege('authenticated', v_status, 'EXECUTE') then
    raise exception 'T6 FAIL: authenticated lost execute on get_managed_ai_quota_status';
  end if;
  raise notice 'T6 PASS: authenticated can execute get_managed_ai_quota_status';

  -- T7: service_role retains EXECUTE on get_managed_ai_quota_status.
  if not has_function_privilege('service_role', v_status, 'EXECUTE') then
    raise exception 'T7 FAIL: service_role lost execute on get_managed_ai_quota_status';
  end if;
  raise notice 'T7 PASS: service_role can execute get_managed_ai_quota_status';

  -- T8: no PUBLIC grant on get_managed_ai_quota_status.
  select p.proacl is null or exists (
    select 1 from unnest(coalesce(p.proacl, '{}'::aclitem[])) a
     where a::text like '=X%'
  ) into v_public
    from pg_proc p where p.oid = v_status;
  if v_public then
    raise exception 'T8 FAIL: PUBLIC still has EXECUTE on get_managed_ai_quota_status';
  end if;
  raise notice 'T8 PASS: no PUBLIC grant on get_managed_ai_quota_status';
end $$;

-- ── Role-switch attack simulation (T9-T11) ───────────────────────────────────
-- PostgREST switches the session role before executing RPCs, so an EXECUTE
-- grant to anon or authenticated is directly exploitable.

set local role anon;
do $$
declare
  v_dummy record;
begin
  -- T9: anon role cannot call reserve_managed_ai_quota.
  begin
    select * into v_dummy
      from public.reserve_managed_ai_quota(
        '00000000-0000-4000-8000-000000000001'::uuid,
        '1900-01-01'::date,
        9999
      );
    raise exception 'T9 FAIL: anon executed reserve_managed_ai_quota';
  exception
    when insufficient_privilege then
      raise notice 'T9 PASS: anon reserve denied (insufficient_privilege)';
  end;

  -- T11: anon role cannot call get_managed_ai_quota_status.
  begin
    select * into v_dummy
      from public.get_managed_ai_quota_status(
        '00000000-0000-4000-8000-000000000001'::uuid,
        '1900-01-01'::date
      );
    raise exception 'T11 FAIL: anon executed get_managed_ai_quota_status';
  exception
    when insufficient_privilege then
      raise notice 'T11 PASS: anon status denied (insufficient_privilege)';
  end;
end $$;
reset role;

set local role authenticated;
do $$
declare
  v_dummy record;
begin
  -- T10: authenticated role cannot call reserve_managed_ai_quota.
  begin
    select * into v_dummy
      from public.reserve_managed_ai_quota(
        '00000000-0000-4000-8000-000000000001'::uuid,
        '1900-01-01'::date,
        9999
      );
    raise exception 'T10 FAIL: authenticated executed reserve_managed_ai_quota';
  exception
    when insufficient_privilege then
      raise notice 'T10 PASS: authenticated reserve denied (insufficient_privilege)';
  end;
end $$;
reset role;

-- ── Quota reservation lifecycle (T12) ────────────────────────────────────────
-- Verifies atomic conditional increment, limit enforcement and no double-count.
-- Uses a synthetic auth.users entry and an isolated test date to avoid
-- touching any real user data.
do $$
declare
  v_user    uuid := '19260001-0000-4000-8000-000000000001';
  v_date    date := '1926-01-01';
  v_allowed boolean;
  v_used    integer;
begin
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_user, 'quota-test@spenmate.test', '{}'::jsonb, now(), now(), now())
  on conflict (id) do nothing;

  -- First three reservations must succeed under limit=3.
  select allowed, new_used into v_allowed, v_used
    from public.reserve_managed_ai_quota(v_user, v_date, 3);
  if not v_allowed or v_used <> 1 then
    raise exception 'T12 FAIL: slot 1 expected (true,1) got (%,%)', v_allowed, v_used;
  end if;

  select allowed, new_used into v_allowed, v_used
    from public.reserve_managed_ai_quota(v_user, v_date, 3);
  if not v_allowed or v_used <> 2 then
    raise exception 'T12 FAIL: slot 2 expected (true,2) got (%,%)', v_allowed, v_used;
  end if;

  select allowed, new_used into v_allowed, v_used
    from public.reserve_managed_ai_quota(v_user, v_date, 3);
  if not v_allowed or v_used <> 3 then
    raise exception 'T12 FAIL: slot 3 expected (true,3) got (%,%)', v_allowed, v_used;
  end if;

  -- Fourth attempt must fail; used_count must not exceed the limit.
  select allowed, new_used into v_allowed, v_used
    from public.reserve_managed_ai_quota(v_user, v_date, 3);
  if v_allowed or v_used <> 3 then
    raise exception 'T12 FAIL: exhausted slot expected (false,3) got (%,%)', v_allowed, v_used;
  end if;

  raise notice 'T12 PASS: reservation lifecycle correct (1→2→3→exhausted)';
end $$;

-- ── Authenticated status identity guard (T13) ─────────────────────────────────
-- get_managed_ai_quota_status includes an auth.uid() check that prevents
-- an authenticated user from reading another user's quota.
do $$
declare
  v_a    uuid := '19260001-0000-4000-8000-000000000001';
  v_b    uuid := '19260002-0000-4000-8000-000000000002';
  v_date date := '1926-01-02';
  v_cnt  integer;
begin
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values
    (v_a, 'status-a@spenmate.test', '{}'::jsonb, now(), now(), now()),
    (v_b, 'status-b@spenmate.test', '{}'::jsonb, now(), now(), now())
  on conflict (id) do nothing;

  -- Authenticate as user A.
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_a, 'role', 'authenticated')::text, true);

  -- A reading their own status must succeed.
  begin
    select used_count into v_cnt
      from public.get_managed_ai_quota_status(v_a, v_date);
    raise notice 'T13a PASS: authenticated can read own quota status (used=%)', v_cnt;
  exception when others then
    raise exception 'T13a FAIL: authenticated could not read own status: %', sqlerrm;
  end;

  -- A reading B's status must be rejected by the auth.uid() guard.
  begin
    select used_count into v_cnt
      from public.get_managed_ai_quota_status(v_b, v_date);
    raise exception 'T13b FAIL: user A read user B status (got %)', v_cnt;
  exception
    when raise_exception then
      if sqlerrm = 'unauthorized' then
        raise notice 'T13b PASS: cross-user status read rejected (unauthorized)';
      else
        raise exception 'T13b FAIL: unexpected error: %', sqlerrm;
      end if;
  end;

  reset role;
end $$;

-- ── Default-privilege REVOKE behaviour proof (T14) ────────────────────────────
-- Creates a disposable SECURITY DEFINER function to verify that
-- REVOKE FROM public, anon, authenticated removes the individual role grants
-- issued by Supabase's ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public.
-- Rolled back with the rest of the transaction.
create function _managed_ai_revoke_proof()
returns void language plpgsql security definer set search_path = public, pg_temp
as $body$ begin end $body$;

do $t14$
declare
  v_fn  regprocedure := '_managed_ai_revoke_proof()'::regprocedure;
begin
  -- Confirm default grants are present before the REVOKE.
  if not has_function_privilege('anon', v_fn, 'EXECUTE') then
    raise exception 'T14 setup: anon grant not present before REVOKE (unexpected)';
  end if;
  if not has_function_privilege('authenticated', v_fn, 'EXECUTE') then
    raise exception 'T14 setup: authenticated grant not present before REVOKE (unexpected)';
  end if;
  raise notice 'T14 setup: default grants confirmed (anon=t, authenticated=t) before REVOKE';
end $t14$;

revoke execute on function _managed_ai_revoke_proof() from public, anon, authenticated;

do $t14b$
declare
  v_fn  regprocedure := '_managed_ai_revoke_proof()'::regprocedure;
begin
  -- After REVOKE: anon and authenticated must be blocked.
  if has_function_privilege('anon', v_fn, 'EXECUTE') then
    raise exception 'T14 FAIL: anon still has EXECUTE after REVOKE from anon';
  end if;
  if has_function_privilege('authenticated', v_fn, 'EXECUTE') then
    raise exception 'T14 FAIL: authenticated still has EXECUTE after REVOKE from authenticated';
  end if;
  -- service_role must still work (not revoked).
  if not has_function_privilege('service_role', v_fn, 'EXECUTE') then
    raise exception 'T14 FAIL: service_role lost EXECUTE (should be untouched)';
  end if;
  raise notice 'T14 PASS: explicit REVOKE FROM public,anon,authenticated removes individual Supabase default-privilege grants; service_role intact';
end $t14b$;

rollback;
