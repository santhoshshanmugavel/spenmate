-- Regression + authorization assertions for reserve_commitment_occurrence.
-- Run AFTER migration 20261222000011_reserve_commitment_occurrence_authz.sql.
-- Synthetic fixtures with real users, accounts, commitments and occurrences;
-- the whole run is rolled back. Never run against production data.
--
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     -v ON_ERROR_STOP=1 < supabase/tests/reserve_commitment_occurrence_authz.sql
--
-- Identity is simulated with request.jwt.claim(s) under SET LOCAL ROLE, as in
-- cc_shared_limit_ownership.sql. Expected on the pre-fix schema: FAIL.

begin;

do $$
declare
  v_a uuid := '11111111-aaaa-aaaa-aaaa-111111111111';
  v_b uuid := '22222222-bbbb-bbbb-bbbb-222222222222';
begin
  delete from public.planned_commitment_occurrences where user_id in (v_a, v_b);
  delete from public.planned_commitments            where user_id in (v_a, v_b);
  delete from public.smart_save_pools               where user_id in (v_a, v_b);
  delete from public.accounts                       where user_id in (v_a, v_b);
  delete from public.security_settings              where user_id in (v_a, v_b);
  delete from public.profiles                       where user_id in (v_a, v_b);
  delete from auth.users                            where id in (v_a, v_b);

  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_a, 'reserve-a@spencare.test', '{"display_name":"Reserve A"}'::jsonb, now(), now(), now()),
         (v_b, 'reserve-b@spencare.test', '{"display_name":"Reserve B"}'::jsonb, now(), now(), now());

  insert into public.accounts (id, user_id, type, name, currency, balance_minor) values
    ('aaaa1111-0000-0000-0000-000000000001', v_a, 'bank', 'A Bank', 'INR', 1000000),
    ('bbbb2222-0000-0000-0000-000000000001', v_b, 'bank', 'B Bank', 'INR', 1000000);

  -- A pool row makes the balance guard live. Without one, the function's
  -- `select ... into v_smart_save_confirmed` yields NULL and the guard is skipped
  -- (pre-existing, unrelated to authorization; tracked separately in Notion).
  insert into public.smart_save_pools (user_id, currency) values (v_a, 'INR'), (v_b, 'INR');

  insert into public.planned_commitments (id, user_id, name, amount_minor, payment_frequency, next_payment_date, reserve_account_id) values
    ('aaaa1111-0000-0000-0000-0000000000c1', v_a, 'A Rent',      500000,  'monthly', current_date + 10, 'aaaa1111-0000-0000-0000-000000000001'),
    ('aaaa1111-0000-0000-0000-0000000000c2', v_a, 'A Big',       2000000, 'monthly', current_date + 10, 'aaaa1111-0000-0000-0000-000000000001'),
    ('aaaa1111-0000-0000-0000-0000000000c3', v_a, 'A Card bill', 300000,  'monthly', current_date + 10, null),
    ('bbbb2222-0000-0000-0000-0000000000c1', v_b, 'B Rent',      500000,  'monthly', current_date + 10, 'bbbb2222-0000-0000-0000-000000000001');

  insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status) values
    ('aaaa1111-0000-0000-0000-0000000000a1', 'aaaa1111-0000-0000-0000-0000000000c1', v_a, current_date + 10, 500000,  0,      'upcoming'),
    ('aaaa1111-0000-0000-0000-0000000000a2', 'aaaa1111-0000-0000-0000-0000000000c2', v_a, current_date + 10, 2000000, 0,      'upcoming'),
    ('aaaa1111-0000-0000-0000-0000000000a3', 'aaaa1111-0000-0000-0000-0000000000c3', v_a, current_date + 10, 300000,  0,      'upcoming'),
    ('aaaa1111-0000-0000-0000-0000000000a4', 'aaaa1111-0000-0000-0000-0000000000c1', v_a, current_date - 20, 500000,  500000, 'paid'),
    ('bbbb2222-0000-0000-0000-0000000000b1', 'bbbb2222-0000-0000-0000-0000000000c1', v_b, current_date + 10, 500000,  100000, 'upcoming');
end $$;

-- Snapshot of every financial row this function could touch (postgres only).
create or replace function pg_temp.snap() returns text language sql as $$
  select coalesce((select jsonb_agg(to_jsonb(o) - 'updated_at' order by o.id)::text
                     from public.planned_commitment_occurrences o
                    where o.user_id in ('11111111-aaaa-aaaa-aaaa-111111111111','22222222-bbbb-bbbb-bbbb-222222222222')), '')
      || '|' ||
         coalesce((select jsonb_agg(to_jsonb(a) - 'updated_at' order by a.id)::text
                     from public.accounts a
                    where a.user_id in ('11111111-aaaa-aaaa-aaaa-111111111111','22222222-bbbb-bbbb-bbbb-222222222222')), '')
      || '|' ||
         (select count(*)::text from public.transactions
           where user_id in ('11111111-aaaa-aaaa-aaaa-111111111111','22222222-bbbb-bbbb-bbbb-222222222222'));
$$;

create temp table t_snap (label text primary key, snap text);
insert into t_snap values ('initial', pg_temp.snap());

-- ── S1: function-level security properties ────────────────────────────────
do $$
declare
  fn regprocedure := 'public.reserve_commitment_occurrence(uuid,uuid,bigint)'::regprocedure;
begin
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'reserve_commitment_occurrence') <> 1 then
    raise exception 'S1 FAIL: unexpected overload';
  end if;
  if has_function_privilege('anon', fn, 'EXECUTE') then raise exception 'S1 FAIL: anon can execute'; end if;
  if has_function_privilege('service_role', fn, 'EXECUTE') then raise exception 'S1 FAIL: service_role can execute (no trusted caller exists)'; end if;
  if not has_function_privilege('authenticated', fn, 'EXECUTE') then raise exception 'S1 FAIL: authenticated lost execute'; end if;
  if (select p.proacl is null or exists (select 1 from unnest(p.proacl) a where a::text like '=X%')
        from pg_proc p where p.oid = fn) then raise exception 'S1 FAIL: PUBLIC can execute'; end if;
  if not (select p.prosecdef from pg_proc p where p.oid = fn) then raise exception 'S1 FAIL: not security definer'; end if;
  -- Exact ACL: only the owner and authenticated, EXECUTE only, no grant option.
  if (select coalesce(array_agg(g order by g), '{}')
        from (select distinct case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end as g
                from pg_proc p, aclexplode(p.proacl) x where p.oid = fn) q)
       is distinct from array['authenticated','postgres']
     or exists (select 1 from pg_proc p, aclexplode(p.proacl) x
                 where p.oid = fn and (x.privilege_type <> 'EXECUTE' or x.is_grantable)) then
    raise exception 'S1 FAIL: unexpected ACL %', (select p.proacl::text from pg_proc p where p.oid = fn);
  end if;
  if (select p.proconfig from pg_proc p where p.oid = fn) is distinct from array['search_path=public, pg_temp'] then
    raise exception 'S1 FAIL: search_path not pinned to public, pg_temp (%)', (select p.proconfig from pg_proc p where p.oid = fn);
  end if;
  if (select p.proowner::regrole::text from pg_proc p where p.oid = fn) <> 'postgres' then
    raise exception 'S1 FAIL: unexpected owner';
  end if;
end $$;

-- ── S2: anonymous cannot execute, and cannot touch B's real occurrence ────
do $$
declare
  v_state text := null;
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  begin
    perform public.reserve_commitment_occurrence(
      '22222222-bbbb-bbbb-bbbb-222222222222',
      'bbbb2222-0000-0000-0000-0000000000b1', 100000);
    v_state := 'ANON_CALL_SUCCEEDED';
  exception when insufficient_privilege then
    v_state := 'denied';
  end;
  reset role;
  if v_state is distinct from 'denied' then
    raise exception 'S2 FAIL: anonymous call not denied (%)', v_state;
  end if;
end $$;

do $$
begin
  if (select snap from t_snap where label = 'initial') is distinct from pg_temp.snap() then
    raise exception 'S2 FAIL: anonymous attempt changed financial state';
  end if;
end $$;

-- ── S3: in-function guard with NULL identity (defense in depth) ───────────
-- Run as the table owner with no JWT: auth.uid() is NULL. Grants cannot help
-- here, so this proves the body itself rejects NULL identity.
do $$
declare
  v_state text := null;
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  begin
    perform public.reserve_commitment_occurrence(
      '22222222-bbbb-bbbb-bbbb-222222222222',
      'bbbb2222-0000-0000-0000-0000000000b1', 100000);
    v_state := 'NULL_UID_CALL_SUCCEEDED';
  exception when insufficient_privilege then
    v_state := 'not_authenticated';
  end;
  if v_state is distinct from 'not_authenticated' then
    raise exception 'S3 FAIL: NULL auth.uid() not rejected (%)', v_state;
  end if;

  -- Forged identity: even with NULL uid, supplying the owner id must not pass.
  begin
    perform public.reserve_commitment_occurrence(
      '11111111-aaaa-aaaa-aaaa-111111111111',
      'aaaa1111-0000-0000-0000-0000000000a1', 1000);
    v_state := 'NULL_UID_OWNER_CALL_SUCCEEDED';
  exception when insufficient_privilege then
    v_state := 'not_authenticated';
  end;
  if v_state is distinct from 'not_authenticated' then
    raise exception 'S3 FAIL: NULL auth.uid() with owner id not rejected (%)', v_state;
  end if;
end $$;

do $$
begin
  if (select snap from t_snap where label = 'initial') is distinct from pg_temp.snap() then
    raise exception 'S3 FAIL: NULL-identity attempt changed financial state';
  end if;
end $$;

-- ── S4: service_role cannot execute (no legitimate caller; no bypass) ─────
do $$
declare v_state text := null;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role service_role';
  begin
    perform public.reserve_commitment_occurrence(
      '22222222-bbbb-bbbb-bbbb-222222222222',
      'bbbb2222-0000-0000-0000-0000000000b1', 100000);
    v_state := 'SERVICE_ROLE_CALL_SUCCEEDED';
  exception when insufficient_privilege then
    v_state := 'denied';
  end;
  reset role;
  if v_state is distinct from 'denied' then
    raise exception 'S4 FAIL: service_role call not denied (%)', v_state;
  end if;
  if (select snap from t_snap where label = 'initial') is distinct from pg_temp.snap() then
    raise exception 'S4 FAIL: service_role attempt changed financial state';
  end if;
end $$;

-- ── S5: authenticated User A against User B's data (all must fail safely) ─
do $$
declare
  v_state text;
  v_msg_other text;
  v_msg_missing text;
begin
  perform set_config('request.jwt.claim.sub', '11111111-aaaa-aaaa-aaaa-111111111111', true);
  perform set_config('request.jwt.claims', '{"sub":"11111111-aaaa-aaaa-aaaa-111111111111","role":"authenticated"}', true);
  execute 'set local role authenticated';

  -- 5a: A supplies B's user id (spoof) with B's occurrence.
  begin
    perform public.reserve_commitment_occurrence('22222222-bbbb-bbbb-bbbb-222222222222', 'bbbb2222-0000-0000-0000-0000000000b1', 100000);
    v_state := 'SPOOF_SUCCEEDED';
  exception when sqlstate 'P0000' then v_state := 'not_authorized';
  end;
  if v_state is distinct from 'not_authorized' then reset role; raise exception 'S5a FAIL: spoofed user id not rejected (%)', v_state; end if;

  -- 5b: A uses own id against B's occurrence: must read exactly like a missing id.
  begin
    perform public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'bbbb2222-0000-0000-0000-0000000000b1', 100000);
    v_state := 'CROSS_USER_SUCCEEDED';
  exception when sqlstate 'P0002' then v_state := 'not_found'; v_msg_other := sqlerrm;
  end;
  if v_state is distinct from 'not_found' then reset role; raise exception 'S5b FAIL: cross-user occurrence not "not found" (%)', v_state; end if;

  begin
    perform public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', '99999999-9999-9999-9999-999999999999', 100000);
    v_state := 'MISSING_SUCCEEDED';
  exception when sqlstate 'P0002' then v_state := 'not_found'; v_msg_missing := sqlerrm;
  end;
  if v_state is distinct from 'not_found' then reset role; raise exception 'S5b FAIL: missing id not "not found" (%)', v_state; end if;
  if v_msg_other is distinct from v_msg_missing then reset role; raise exception 'S5b FAIL: existence oracle (% vs %)', v_msg_other, v_msg_missing; end if;

  -- 5c: NULL user id.
  begin
    perform public.reserve_commitment_occurrence(null, 'aaaa1111-0000-0000-0000-0000000000a1', 1000);
    v_state := 'NULL_USER_SUCCEEDED';
  exception when sqlstate 'P0000' then v_state := 'not_authorized';
  end;
  if v_state is distinct from 'not_authorized' then reset role; raise exception 'S5c FAIL: NULL p_user_id not rejected (%)', v_state; end if;

  -- 5d: NULL / negative amount, paid occurrence (not upcoming), invalid ids.
  begin
    perform public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000a1', -1);
    v_state := 'NEGATIVE_SUCCEEDED';
  exception when sqlstate 'P0001' then v_state := 'rejected';
  end;
  if v_state is distinct from 'rejected' then reset role; raise exception 'S5d FAIL: negative amount not rejected (%)', v_state; end if;

  begin
    perform public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000a1', null);
    v_state := 'NULL_AMOUNT_SUCCEEDED';
  exception when sqlstate 'P0001' then v_state := 'rejected';
  end;
  if v_state is distinct from 'rejected' then reset role; raise exception 'S5d FAIL: NULL amount not rejected (%)', v_state; end if;

  begin
    perform public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000a4', 1000);
    v_state := 'PAID_SUCCEEDED';
  exception when sqlstate 'P0002' then v_state := 'not_found';
  end;
  if v_state is distinct from 'not_found' then reset role; raise exception 'S5d FAIL: paid occurrence modified (%)', v_state; end if;

  begin
    perform public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', null, 1000);
    v_state := 'NULL_OCC_SUCCEEDED';
  exception when sqlstate 'P0002' then v_state := 'not_found';
  end;
  if v_state is distinct from 'not_found' then reset role; raise exception 'S5d FAIL: NULL occurrence id not handled (%)', v_state; end if;

  -- 5e: over-balance reservation on A's own occurrence is still refused.
  begin
    perform public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000a2', 1500000);
    v_state := 'OVER_BALANCE_SUCCEEDED';
  exception when sqlstate 'P0007' then v_state := 'rejected';
  end;
  if v_state is distinct from 'rejected' then reset role; raise exception 'S5e FAIL: over-balance reservation allowed (%)', v_state; end if;

  reset role;
  if (select snap from t_snap where label = 'initial') is distinct from pg_temp.snap() then
    raise exception 'S5 FAIL: a rejected authenticated call changed financial state';
  end if;
end $$;

-- ── S6: authenticated User A on their own occurrence works, arithmetic kept ─
do $$
declare
  r jsonb;
  v_reserved bigint;
  v_b_before text;
begin
  select reserved_minor::text into v_b_before from public.planned_commitment_occurrences where id = 'bbbb2222-0000-0000-0000-0000000000b1';

  perform set_config('request.jwt.claim.sub', '11111111-aaaa-aaaa-aaaa-111111111111', true);
  perform set_config('request.jwt.claims', '{"sub":"11111111-aaaa-aaaa-aaaa-111111111111","role":"authenticated"}', true);
  execute 'set local role authenticated';

  r := public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000a1', 200000);
  if (r->>'reserved_minor')::bigint <> 200000 or (r->>'prev_minor')::bigint <> 0 or (r->>'clamped')::boolean then
    reset role; raise exception 'S6 FAIL: own reserve arithmetic wrong: %', r;
  end if;

  -- Clamp to amount_minor (500000): 200000 + 400000 -> 500000, clamped.
  r := public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000a1', 400000);
  if (r->>'reserved_minor')::bigint <> 500000 or (r->>'prev_minor')::bigint <> 200000 or not (r->>'clamped')::boolean then
    reset role; raise exception 'S6 FAIL: clamp arithmetic wrong: %', r;
  end if;

  -- Card-bill commitment with no reserve account: no balance check, still own-only.
  r := public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000a3', 300000);
  if (r->>'reserved_minor')::bigint <> 300000 then reset role; raise exception 'S6 FAIL: card-bill reserve wrong: %', r; end if;
  reset role;

  select reserved_minor into v_reserved from public.planned_commitment_occurrences where id = 'aaaa1111-0000-0000-0000-0000000000a1';
  if v_reserved <> 500000 then raise exception 'S6 FAIL: persisted reserved_minor % <> 500000', v_reserved; end if;

  -- B's data and every account balance are untouched by A's legitimate calls.
  if (select reserved_minor::text from public.planned_commitment_occurrences where id = 'bbbb2222-0000-0000-0000-0000000000b1') is distinct from v_b_before then
    raise exception 'S6 FAIL: A''s legitimate call changed B''s occurrence';
  end if;
  if (select balance_minor from public.accounts where id = 'aaaa1111-0000-0000-0000-000000000001') <> 1000000
     or (select balance_minor from public.accounts where id = 'bbbb2222-0000-0000-0000-000000000001') <> 1000000 then
    raise exception 'S6 FAIL: account balance changed by a reservation';
  end if;
end $$;

-- ── S8: forged / cross-linked rows must not leak or move another user's state ─
-- RLS only checks user_id = auth.uid(), so a user can INSERT rows that point at
-- another user's account or commitment. The function must neither leak the other
-- user's balance nor count/modify the other user's reservations.
-- Forged rows are inserted with FK triggers disabled: since migration 20261222000013
-- the database rejects them, but legacy rows of this shape may still exist in
-- production and the function must stay safe against them.
do $$
begin
  set local session_replication_role = replica;
  insert into public.planned_commitments (id, user_id, name, amount_minor, payment_frequency, next_payment_date, reserve_account_id) values
    ('aaaa1111-0000-0000-0000-0000000000c5', '11111111-aaaa-aaaa-aaaa-111111111111', 'A Sum',     100000,  'monthly', current_date + 10, 'aaaa1111-0000-0000-0000-000000000001'),
    -- B's commitment reserving against A's account (B forged): must not count in A's totals.
    ('bbbb2222-0000-0000-0000-0000000000c2', '22222222-bbbb-bbbb-bbbb-222222222222', 'B Forge',   1000000, 'monthly', current_date + 10, 'aaaa1111-0000-0000-0000-000000000001'),
    -- A's commitment pointing at B's account (A forged): must not reveal B's balance.
    ('aaaa1111-0000-0000-0000-0000000000cf', '11111111-aaaa-aaaa-aaaa-111111111111', 'A Forged',  4000000, 'monthly', current_date + 10, 'bbbb2222-0000-0000-0000-000000000001'),
    ('aaaa1111-0000-0000-0000-0000000000cd', '11111111-aaaa-aaaa-aaaa-111111111111', 'A USD',     10000,   'monthly', current_date + 10, 'aaaa1111-0000-0000-0000-000000000001');
  update public.planned_commitments set currency = 'USD' where id = 'aaaa1111-0000-0000-0000-0000000000cd';

  insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status) values
    ('aaaa1111-0000-0000-0000-0000000000a5', 'aaaa1111-0000-0000-0000-0000000000c5', '11111111-aaaa-aaaa-aaaa-111111111111', current_date + 10, 100000,  0,      'upcoming'),
    ('bbbb2222-0000-0000-0000-0000000000b2', 'bbbb2222-0000-0000-0000-0000000000c2', '22222222-bbbb-bbbb-bbbb-222222222222', current_date + 10, 1000000, 900000, 'upcoming'),
    ('aaaa1111-0000-0000-0000-0000000000f1', 'aaaa1111-0000-0000-0000-0000000000cf', '11111111-aaaa-aaaa-aaaa-111111111111', current_date + 10, 4000000, 0,      'upcoming'),
    ('aaaa1111-0000-0000-0000-0000000000f2', 'aaaa1111-0000-0000-0000-0000000000cf', '11111111-aaaa-aaaa-aaaa-111111111111', current_date + 10, 4000000, 0,      'upcoming'),
    -- A's occurrence row pointing at B's commitment (forged parent).
    ('aaaa1111-0000-0000-0000-0000000000fc', 'bbbb2222-0000-0000-0000-0000000000c1', '11111111-aaaa-aaaa-aaaa-111111111111', current_date + 10, 500000,  0,      'upcoming'),
    ('aaaa1111-0000-0000-0000-0000000000d1', 'aaaa1111-0000-0000-0000-0000000000cd', '11111111-aaaa-aaaa-aaaa-111111111111', current_date + 10, 10000,   0,      'upcoming');
  set local session_replication_role = origin;
end $$;

insert into t_snap values ('before_s8', pg_temp.snap());

do $$
declare
  r jsonb;
  v_state text;
begin
  perform set_config('request.jwt.claim.sub', '11111111-aaaa-aaaa-aaaa-111111111111', true);
  perform set_config('request.jwt.claims', '{"sub":"11111111-aaaa-aaaa-aaaa-111111111111","role":"authenticated"}', true);
  execute 'set local role authenticated';

  -- 8a: another user's reservations must not be counted in A's account total.
  --     A: a1 already holds 500000 on A's 1,000,000 bank; B's forged 900000 would
  --     push 500000 + 900000 + 100000 over the balance if (wrongly) counted.
  begin
    r := public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000a5', 100000);
    if (r->>'reserved_minor')::bigint <> 100000 then reset role; raise exception 'S8a FAIL: unexpected result %', r; end if;
  exception when sqlstate 'P0007' then
    reset role; raise exception 'S8a FAIL: another user''s reservation counted against A (cross-user interference)';
  end;

  -- 8b: pointing a commitment at another user's account must neither leak that
  --     account's balance nor allow a reservation. A small and a huge request
  --     must behave identically (P0008 'reserve account unavailable', never a
  --     balance-dependent P0007), because B's account is invisible to A.
  declare v_small text; v_big text;
  begin
    begin
      perform public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000f1', 100000);
      v_small := 'ok';
    exception when others then v_small := sqlstate; end;
    begin
      perform public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000f2', 4000000);
      v_big := 'ok';
    exception when others then v_big := sqlstate; end;
    if v_small is distinct from 'P0008' or v_big is distinct from 'P0008' then
      reset role;
      raise exception 'S8b FAIL: foreign reserve account not uniformly rejected (small=%, big=%)', v_small, v_big;
    end if;
  end;

  -- 8c: occurrence whose parent commitment belongs to another user is not found.
  begin
    perform public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000fc', 1000);
    v_state := 'FORGED_PARENT_SUCCEEDED';
  exception when sqlstate 'P0002' then v_state := 'not_found';
  end;
  if v_state is distinct from 'not_found' then reset role; raise exception 'S8c FAIL: foreign-parent occurrence not rejected (%)', v_state; end if;

  -- 8d: currency mismatch (USD commitment vs INR account) is still rejected.
  begin
    perform public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000d1', 1000);
    v_state := 'CURRENCY_MISMATCH_SUCCEEDED';
  exception when sqlstate 'P0003' then v_state := 'rejected';
  end;
  if v_state is distinct from 'rejected' then reset role; raise exception 'S8d FAIL: currency mismatch not rejected (%)', v_state; end if;

  reset role;
end $$;

do $$
begin
  -- B's rows and B's account are untouched by anything A did in S8.
  if (select reserved_minor from public.planned_commitment_occurrences where id = 'bbbb2222-0000-0000-0000-0000000000b1') <> 100000
     or (select reserved_minor from public.planned_commitment_occurrences where id = 'bbbb2222-0000-0000-0000-0000000000b2') <> 900000
     or (select balance_minor from public.accounts where id = 'bbbb2222-0000-0000-0000-000000000001') <> 1000000 then
    raise exception 'S8 FAIL: another user''s financial state changed';
  end if;
  -- The forged-parent and currency-mismatch rows stayed at 0.
  if (select sum(reserved_minor) from public.planned_commitment_occurrences
       where id in ('aaaa1111-0000-0000-0000-0000000000fc','aaaa1111-0000-0000-0000-0000000000d1')) <> 0 then
    raise exception 'S8 FAIL: rejected call changed state';
  end if;
end $$;

-- ── S8f: another user's Smart Save pool must not feed A's balance guard ─────
-- A has no pool row; B has a huge INR pool. An unscoped pool lookup would pick
-- up B's pool and wrongly reject (or alter) A's reservation.
do $$
declare r jsonb;
begin
  delete from public.smart_save_pools where user_id = '11111111-aaaa-aaaa-aaaa-111111111111';
  update public.smart_save_pools set total_captured_minor = 5000000 where user_id = '22222222-bbbb-bbbb-bbbb-222222222222';

  perform set_config('request.jwt.claim.sub', '11111111-aaaa-aaaa-aaaa-111111111111', true);
  perform set_config('request.jwt.claims', '{"sub":"11111111-aaaa-aaaa-aaaa-111111111111","role":"authenticated"}', true);
  execute 'set local role authenticated';
  begin
    r := public.reserve_commitment_occurrence('11111111-aaaa-aaaa-aaaa-111111111111', 'aaaa1111-0000-0000-0000-0000000000a2', 1000);
  exception when sqlstate 'P0007' then
    reset role; raise exception 'S8f FAIL: another user''s Smart Save pool influenced A''s reservation';
  end;
  reset role;
  if (r->>'reserved_minor')::bigint <> 1000 then raise exception 'S8f FAIL: unexpected result %', r; end if;
  -- Restore B's pool so later scenarios (S7) see the original fixture.
  update public.smart_save_pools set total_captured_minor = 0 where user_id = '22222222-bbbb-bbbb-bbbb-222222222222';
end $$;

-- ── S7: temp-object shadowing cannot redirect the SECURITY DEFINER body ───
do $$
declare
  v_state text := 'skipped';
  r jsonb;
begin
  perform set_config('request.jwt.claim.sub', '22222222-bbbb-bbbb-bbbb-222222222222', true);
  perform set_config('request.jwt.claims', '{"sub":"22222222-bbbb-bbbb-bbbb-222222222222","role":"authenticated"}', true);
  execute 'set local role authenticated';
  begin
    create temp table planned_commitment_occurrences (id uuid, user_id uuid, reserved_minor bigint);
    create temp table accounts (id uuid, user_id uuid, balance_minor bigint);
    v_state := 'shadowed';
  exception when insufficient_privilege then v_state := 'skipped';
  end;
  if v_state = 'shadowed' then
    r := public.reserve_commitment_occurrence('22222222-bbbb-bbbb-bbbb-222222222222', 'bbbb2222-0000-0000-0000-0000000000b1', 50000);
    if (r->>'reserved_minor')::bigint <> 150000 then reset role; raise exception 'S7 FAIL: shadowing changed behaviour: %', r; end if;
  end if;
  reset role;
end $$;

do $$ begin
  raise notice 'reserve_commitment_occurrence_authz: ALL PASS';
end $$;

rollback;
