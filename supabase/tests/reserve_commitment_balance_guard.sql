-- Smart Save balance-guard regression assertions.
--
-- Run through supabase/tests/reserve_commitment_balance_guard.sh, which wraps
-- this file in BEGIN/ROLLBACK and applies the authorization migration
-- (20261217000003) plus, in fixed mode, the balance-guard correction
-- (20261217000004). The runner also executes this file WITHOUT 0004 to prove
-- the assertions fail against the vulnerable revision.
--
-- Reserved fixture prefix: 99990012.

do $$
begin
  if exists (select 1 from auth.users where id = '99990012-0000-0000-0000-00000000000a') then
    raise exception 'reserved fixture ids already exist; clean them up before running';
  end if;
end $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values ('99990012-0000-0000-0000-00000000000a','00000000-0000-0000-0000-000000000000','authenticated','authenticated','balance@test.local','x', now(), now(), now(), '{}', '{}')
on conflict (id) do nothing;
insert into public.profiles (user_id, display_name) values ('99990012-0000-0000-0000-00000000000a','Balance Smoke')
on conflict (user_id) do nothing;
insert into public.accounts (id, user_id, type, name, currency, balance_minor) values
  ('99990012-1000-0000-0000-0000000000a1','99990012-0000-0000-0000-00000000000a','bank','Balance Bank','INR',0)
on conflict (id) do nothing;
insert into public.planned_commitments (id, user_id, name, amount_minor, currency, payment_frequency, next_payment_date, reserve_account_id) values
  ('99990012-2000-0000-0000-0000000000a1','99990012-0000-0000-0000-00000000000a','Balance Commitment',100000,'INR','monthly','2026-12-20','99990012-1000-0000-0000-0000000000a1')
on conflict (id) do nothing;
insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status) values
  ('99990012-3000-0000-0000-0000000000a1','99990012-2000-0000-0000-0000000000a1','99990012-0000-0000-0000-00000000000a','2026-12-20',100000,50000,'upcoming')
on conflict (id) do nothing;

create temp table balance_cases (
  label text primary key,
  balance_minor bigint not null,
  pool_confirmed_minor bigint,          -- NULL = no smart_save_pools row
  additional_minor bigint not null,
  expected text not null,              -- P0007 | P0001 | OK
  expected_reserved_minor bigint not null,
  pool_released_minor bigint not null default 0,
  pool_reversed_minor bigint not null default 0,
  foreign_pool boolean not null default false
);

insert into balance_cases (label, balance_minor, pool_confirmed_minor, additional_minor, expected, expected_reserved_minor)
values
  ('missing pool, zero balance, +1',            0,      null, 1,     'P0007', 50000),
  ('missing pool, balance 49999, +0',           49999,  null, 0,     'P0007', 50000),
  ('missing pool, exact boundary 50000, +0',    50000,  null, 0,     'OK',    50000),
  ('missing pool, balance 49999, +1',           49999,  null, 1,     'P0007', 50000),
  ('pool row zero, zero balance, +1',           0,      0,    1,     'P0007', 50000),
  ('pool 10000, insufficient 55000, +0',        55000,  10000,0,     'P0007', 50000),
  ('pool 10000, sufficient boundary 60000, +0', 60000,  10000,0,     'OK',    50000),
  ('negative amount',                          100000, null, -1,    'P0001', 50000),
  ('valid reservation',                        100000, null, 50000, 'OK',    100000);

insert into balance_cases (label, balance_minor, pool_confirmed_minor, additional_minor, expected, expected_reserved_minor, pool_released_minor, pool_reversed_minor)
values
  ('pool captured 10000 released 4000 reversed 1000 -> confirmed 5000, balance 54999, +0', 54999, 10000, 0, 'P0007', 50000, 4000, 1000),
  ('pool captured 10000 released 4000 reversed 1000 -> confirmed 5000, boundary 55000, +0', 55000, 10000, 0, 'OK', 50000, 4000, 1000);

insert into balance_cases (label, balance_minor, pool_confirmed_minor, additional_minor, expected, expected_reserved_minor, foreign_pool)
values
  ('foreign-currency pool ignored, boundary 50000, +0', 50000, null, 0, 'OK', 50000, true);

do $$
declare
  v_case balance_cases;
  v_msg text;
  v_reserved bigint;
begin
  for v_case in select * from balance_cases order by label loop
    perform set_config('role','postgres', true);
    update public.accounts set balance_minor = v_case.balance_minor
     where id = '99990012-1000-0000-0000-0000000000a1';
    delete from public.smart_save_pools
     where user_id = '99990012-0000-0000-0000-00000000000a' and currency in ('INR','USD');
    if v_case.pool_confirmed_minor is not null then
      insert into public.smart_save_pools (user_id, currency, total_captured_minor, total_released_minor, total_reversed_minor)
      values ('99990012-0000-0000-0000-00000000000a','INR', v_case.pool_confirmed_minor,
              v_case.pool_released_minor, v_case.pool_reversed_minor);
    end if;
    if v_case.foreign_pool then
      insert into public.smart_save_pools (user_id, currency, total_captured_minor)
      values ('99990012-0000-0000-0000-00000000000a','USD', 999999);
    end if;
    update public.planned_commitment_occurrences set reserved_minor = 50000, status = 'upcoming'
     where id = '99990012-3000-0000-0000-0000000000a1';

    perform set_config('role','authenticated', true);
    perform set_config('request.jwt.claims', '{"sub":"99990012-0000-0000-0000-00000000000a","role":"authenticated"}', true);
    begin
      perform public.reserve_commitment_occurrence(
        '99990012-0000-0000-0000-00000000000a','99990012-3000-0000-0000-0000000000a1', v_case.additional_minor);
      v_msg := 'OK';
    exception when others then
      v_msg := sqlerrm;
    end;
    perform set_config('role','postgres', true);

    select reserved_minor into v_reserved from public.planned_commitment_occurrences
     where id = '99990012-3000-0000-0000-0000000000a1';

    if v_case.expected = 'OK' and v_msg <> 'OK' then
      raise exception 'FAILED [%]: expected OK, got %', v_case.label, v_msg;
    end if;
    if v_case.expected = 'P0007' and v_msg not like '%exceed available balance%' then
      raise exception 'FAILED [%]: expected the balance guard, got %', v_case.label, v_msg;
    end if;
    if v_case.expected = 'P0001' and v_msg not like '%non-negative%' then
      raise exception 'FAILED [%]: expected the negative-amount guard, got %', v_case.label, v_msg;
    end if;
    if v_reserved <> v_case.expected_reserved_minor then
      raise exception 'FAILED [%]: reserved is %, expected %', v_case.label, v_reserved, v_case.expected_reserved_minor;
    end if;
    raise notice 'PASS [%]: % (reserved %)', v_case.label, v_case.expected, v_reserved;
  end loop;
end $$;
