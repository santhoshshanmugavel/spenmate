-- Regression tests for reserve_commitment_occurrence financial integrity
-- (migration 20261222000012; authorization is covered by
-- reserve_commitment_occurrence_authz.sql, concurrency by
-- reserve_commitment_occurrence_concurrency.sh).
--
--   I1  no smart_save_pools row: over-balance reservation is rejected (P0007),
--       an affordable one still works, existing arithmetic is unchanged
--   I2  pool present: available = captured - released - reversed (unchanged)
--   I3  a pool in a different currency is not counted as available funds
--   I4  ineligible occurrences (paid, skipped, soft-deleted commitment) are
--       rejected with P0002 and nothing changes
--   I6  topping up an existing reservation counts it once (no double count)
--   I5  reserve account missing / deleted / owned by someone else is rejected
--       with P0008 (the guard can no longer be skipped), identically for small
--       and large requests (no balance oracle)
--
-- Runs in one transaction that is rolled back. Local database only:
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
--     < supabase/tests/reserve_commitment_occurrence_integrity.sql
begin;

do $$
declare
  v_a uuid := '33333333-aaaa-aaaa-aaaa-333333333333';
  v_b uuid := '44444444-bbbb-bbbb-bbbb-444444444444';
begin
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_a, 'integrity-a@spencare.test', '{"display_name":"Integrity A"}'::jsonb, now(), now(), now()),
         (v_b, 'integrity-b@spencare.test', '{"display_name":"Integrity B"}'::jsonb, now(), now(), now());

  insert into public.accounts (id, user_id, type, name, currency, balance_minor) values
    ('aaaa3333-0000-0000-0000-000000000001', v_a, 'bank', 'A Bank',     'INR', 1000000),
    ('aaaa3333-0000-0000-0000-000000000002', v_a, 'bank', 'A Deleted',  'INR', 1000000),
    ('bbbb4444-0000-0000-0000-000000000001', v_b, 'bank', 'B Bank',     'INR', 9000000);
  update public.accounts set deleted_at = now() where id = 'aaaa3333-0000-0000-0000-000000000002';

  -- NOTE: no smart_save_pools row for A on purpose (I1).
  insert into public.planned_commitments (id, user_id, name, amount_minor, currency, payment_frequency, next_payment_date, reserve_account_id) values
    ('aaaa3333-0000-0000-0000-0000000000c1', v_a, 'A Rent',    2000000, 'INR', 'monthly', current_date + 10, 'aaaa3333-0000-0000-0000-000000000001'),
    ('aaaa3333-0000-0000-0000-0000000000c2', v_a, 'A Gym',      500000, 'INR', 'monthly', current_date + 10, 'aaaa3333-0000-0000-0000-000000000001'),
    ('aaaa3333-0000-0000-0000-0000000000c3', v_a, 'A Deleted',  500000, 'INR', 'monthly', current_date + 10, 'aaaa3333-0000-0000-0000-000000000001'),
    ('aaaa3333-0000-0000-0000-0000000000c4', v_a, 'A DeadAcct', 500000, 'INR', 'monthly', current_date + 10, 'aaaa3333-0000-0000-0000-000000000002');
  update public.planned_commitments set deleted_at = now() where id = 'aaaa3333-0000-0000-0000-0000000000c3';

  insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status) values
    ('aaaa3333-0000-0000-0000-0000000000a1', 'aaaa3333-0000-0000-0000-0000000000c1', v_a, current_date + 10, 2000000, 0, 'upcoming'),
    ('aaaa3333-0000-0000-0000-0000000000a2', 'aaaa3333-0000-0000-0000-0000000000c2', v_a, current_date + 10,  500000, 0, 'upcoming'),
    ('aaaa3333-0000-0000-0000-0000000000a3', 'aaaa3333-0000-0000-0000-0000000000c2', v_a, current_date + 20,  500000, 0, 'paid'),
    ('aaaa3333-0000-0000-0000-0000000000a4', 'aaaa3333-0000-0000-0000-0000000000c2', v_a, current_date + 30,  500000, 0, 'skipped'),
    ('aaaa3333-0000-0000-0000-0000000000a5', 'aaaa3333-0000-0000-0000-0000000000c3', v_a, current_date + 10,  500000, 0, 'upcoming'),
    ('aaaa3333-0000-0000-0000-0000000000a6', 'aaaa3333-0000-0000-0000-0000000000c4', v_a, current_date + 10,  500000, 0, 'upcoming');
end $$;

-- Run a reservation as user A; returns 'ok:<reserved>' or 'err:<sqlstate>'.
create or replace function pg_temp.try_reserve(p_occ uuid, p_amt bigint) returns text
language plpgsql as $$
declare r jsonb;
begin
  perform set_config('request.jwt.claim.sub', '33333333-aaaa-aaaa-aaaa-333333333333', true);
  perform set_config('request.jwt.claims', '{"sub":"33333333-aaaa-aaaa-aaaa-333333333333","role":"authenticated"}', true);
  execute 'set local role authenticated';
  begin
    r := public.reserve_commitment_occurrence('33333333-aaaa-aaaa-aaaa-333333333333', p_occ, p_amt);
    execute 'reset role';
    return 'ok:' || (r->>'reserved_minor');
  exception when others then
    execute 'reset role';
    return 'err:' || sqlstate;
  end;
end $$;

create or replace function pg_temp.reserved(p_occ uuid) returns bigint language sql as
$$ select reserved_minor from public.planned_commitment_occurrences where id = p_occ $$;

-- ── I1: no pool row ─────────────────────────────────────────────────────────
do $$
declare r text;
begin
  if exists (select 1 from public.smart_save_pools where user_id = '33333333-aaaa-aaaa-aaaa-333333333333') then
    raise exception 'I1 FAIL: fixture error, pool exists';
  end if;

  -- 1,500,000 > 1,000,000 balance: cannot be proven affordable.
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a1', 1500000);
  if r is distinct from 'err:P0007' then raise exception 'I1 FAIL: over-balance with no pool not rejected (%)', r; end if;
  if pg_temp.reserved('aaaa3333-0000-0000-0000-0000000000a1') <> 0 then raise exception 'I1 FAIL: rejected call changed state'; end if;

  -- exactly the balance is affordable; arithmetic unchanged.
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a1', 900000);
  if r is distinct from 'ok:900000' then raise exception 'I1 FAIL: affordable reservation rejected (%)', r; end if;

  -- 900000 held on the account; 200000 more on another occurrence breaks the total.
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a2', 200000);
  if r is distinct from 'err:P0007' then raise exception 'I1 FAIL: total over balance not rejected (%)', r; end if;
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a2', 100000);
  if r is distinct from 'ok:100000' then raise exception 'I1 FAIL: exact-fit reservation rejected (%)', r; end if;
  if pg_temp.reserved('aaaa3333-0000-0000-0000-0000000000a2') <> 100000 then raise exception 'I1 FAIL: state'; end if;
end $$;

-- ── I2: pool present — available funds = captured - released - reversed ─────
do $$
declare r text;
begin
  update public.planned_commitment_occurrences set reserved_minor = 0
   where user_id = '33333333-aaaa-aaaa-aaaa-333333333333';
  insert into public.smart_save_pools (user_id, currency, total_captured_minor, total_released_minor, total_reversed_minor)
  values ('33333333-aaaa-aaaa-aaaa-333333333333', 'INR', 400000, 50000, 50000);   -- 300000 confirmed

  -- 1,000,000 - 300000 = 700000 available for reservations.
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a1', 700001);
  if r is distinct from 'err:P0007' then raise exception 'I2 FAIL: over-available not rejected (%)', r; end if;
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a1', 700000);
  if r is distinct from 'ok:700000' then raise exception 'I2 FAIL: exact-available rejected (%)', r; end if;
end $$;

-- ── I3: a pool in another currency is not available INR funds ───────────────
do $$
declare r text;
begin
  update public.planned_commitment_occurrences set reserved_minor = 0
   where user_id = '33333333-aaaa-aaaa-aaaa-333333333333';
  delete from public.smart_save_pools where user_id = '33333333-aaaa-aaaa-aaaa-333333333333';
  insert into public.smart_save_pools (user_id, currency, total_captured_minor)
  values ('33333333-aaaa-aaaa-aaaa-333333333333', 'USD', 9999999);
  -- An INR reservation neither benefits from nor is blocked by the USD pool.
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a1', 1000001);
  if r is distinct from 'err:P0007' then raise exception 'I3 FAIL: USD pool distorted the INR guard (%)', r; end if;
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a1', 1000000);
  if r is distinct from 'ok:1000000' then raise exception 'I3 FAIL: INR reservation blocked by USD pool (%)', r; end if;
  delete from public.smart_save_pools where user_id = '33333333-aaaa-aaaa-aaaa-333333333333';
  update public.planned_commitment_occurrences set reserved_minor = 0
   where user_id = '33333333-aaaa-aaaa-aaaa-333333333333';
end $$;

-- ── I4: ineligible occurrences ──────────────────────────────────────────────
do $$
declare r text; a3 text; a4 text; a5 text;
begin
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a3', 1000);   -- paid
  if r is distinct from 'err:P0002' then raise exception 'I4 FAIL: paid occurrence accepted (%)', r; end if;
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a4', 1000);   -- skipped
  if r is distinct from 'err:P0002' then raise exception 'I4 FAIL: skipped occurrence accepted (%)', r; end if;
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a5', 1000);   -- commitment soft-deleted
  if r is distinct from 'err:P0002' then raise exception 'I4 FAIL: deleted commitment accepted (%)', r; end if;
  if (select sum(reserved_minor) from public.planned_commitment_occurrences
       where id in ('aaaa3333-0000-0000-0000-0000000000a3','aaaa3333-0000-0000-0000-0000000000a4','aaaa3333-0000-0000-0000-0000000000a5')) <> 0 then
    raise exception 'I4 FAIL: rejected call changed state';
  end if;
end $$;

-- ── I5: reserve account unavailable → guard cannot be skipped ───────────────
-- Legacy/forged data: bypass FK/ownership triggers the way a pre-fix row would exist.
do $$
declare r_small text; r_big text;
begin
  -- (a) account soft-deleted
  r_small := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a6', 100);
  r_big   := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a6', 500000);
  if r_small is distinct from 'err:P0008' or r_big is distinct from 'err:P0008' then
    raise exception 'I5 FAIL: deleted reserve account did not reject (% / %)', r_small, r_big;
  end if;

  -- (b) commitment pointing at ANOTHER user's account (legacy row)
  set local session_replication_role = replica;
  update public.planned_commitments set reserve_account_id = 'bbbb4444-0000-0000-0000-000000000001'
   where id = 'aaaa3333-0000-0000-0000-0000000000c2';
  set local session_replication_role = origin;
  update public.planned_commitment_occurrences set reserved_minor = 0 where id = 'aaaa3333-0000-0000-0000-0000000000a2';

  r_small := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a2', 100);
  r_big   := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a2', 400000);
  if r_small is distinct from 'err:P0008' or r_big is distinct from 'err:P0008' then
    raise exception 'I5 FAIL: foreign reserve account did not reject identically (% / %)', r_small, r_big;
  end if;
  if pg_temp.reserved('aaaa3333-0000-0000-0000-0000000000a2') <> 0 then raise exception 'I5 FAIL: state changed'; end if;
  if (select balance_minor from public.accounts where id = 'bbbb4444-0000-0000-0000-000000000001') <> 9000000 then
    raise exception 'I5 FAIL: another user''s account changed';
  end if;
end $$;

-- ── I6: topping up an existing reservation counts it once ──────────────────
do $$
declare r text;
begin
  update public.planned_commitment_occurrences set reserved_minor = 0
   where user_id = '33333333-aaaa-aaaa-aaaa-333333333333';
  delete from public.smart_save_pools where user_id = '33333333-aaaa-aaaa-aaaa-333333333333';
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a1', 500000);
  if r is distinct from 'ok:500000' then raise exception 'I6 FAIL: first reserve (%)', r; end if;
  -- 500000 already held; +400000 -> 900000 total on a 1,000,000 account. The existing
  -- amount must not be counted twice (total - current + new).
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a1', 400000);
  if r is distinct from 'ok:900000' then raise exception 'I6 FAIL: top-up double counted the existing reservation (%)', r; end if;
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a1', 100001);
  if r is distinct from 'err:P0007' then raise exception 'I6 FAIL: top-up past the balance accepted (%)', r; end if;
  r := pg_temp.try_reserve('aaaa3333-0000-0000-0000-0000000000a1', 100000);
  if r is distinct from 'ok:1000000' then raise exception 'I6 FAIL: exact-fit top-up rejected (%)', r; end if;
end $$;

do $$ begin raise notice 'reserve_commitment_occurrence_integrity: ALL PASS'; end $$;
rollback;
