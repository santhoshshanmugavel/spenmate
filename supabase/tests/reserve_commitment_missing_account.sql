-- Fail-closed missing-reserve-account regression assertions.
--
-- Run through supabase/tests/reserve_commitment_missing_account.sh, which
-- wraps this file in BEGIN/ROLLBACK and applies 20261217000005 (and runs the
-- same assertions WITHOUT it as a counterfactual).
--
-- Reserved fixture prefix: 99990016.

do $$
begin
  if exists (select 1 from auth.users where id in ('99990016-0000-0000-0000-00000000000a','99990016-0000-0000-0000-00000000000b')) then
    raise exception 'reserved fixture ids already exist; clean them up before running';
  end if;
  if exists (select 1 from public.planned_commitments where id::text like '99990016-2000-%')
     or exists (select 1 from public.planned_commitment_occurrences where id::text like '99990016-3000-%')
     or exists (select 1 from public.accounts where id::text like '99990016-1000-%') then
    raise exception 'reserved child fixture ids already exist; clean them up before running';
  end if;
end $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values
  ('99990016-0000-0000-0000-00000000000a','00000000-0000-0000-0000-000000000000','authenticated','authenticated','miss3-a@test.local','x', now(), now(), now(), '{}', '{}'),
  ('99990016-0000-0000-0000-00000000000b','00000000-0000-0000-0000-000000000000','authenticated','authenticated','miss3-b@test.local','x', now(), now(), now(), '{}', '{}')
on conflict (id) do nothing;

insert into public.profiles (user_id, display_name) values
  ('99990016-0000-0000-0000-00000000000a','Miss3 A'),
  ('99990016-0000-0000-0000-00000000000b','Miss3 B')
on conflict (user_id) do nothing;

insert into public.accounts (id, user_id, type, name, currency, balance_minor, deleted_at, is_archived) values
  ('99990016-1000-0000-0000-0000000000a1','99990016-0000-0000-0000-00000000000a','bank','Active Zero','INR',0,null,false),
  ('99990016-1000-0000-0000-0000000000a2','99990016-0000-0000-0000-00000000000a','bank','Funded','INR',100000,null,false),
  ('99990016-1000-0000-0000-0000000000a3','99990016-0000-0000-0000-00000000000a','bank','Soft-Deleted','INR',0, now(), false),
  ('99990016-1000-0000-0000-0000000000a4','99990016-0000-0000-0000-00000000000a','bank','Archived','INR',100000,null,true),
  ('99990016-1000-0000-0000-0000000000a5','99990016-0000-0000-0000-00000000000a','bank','USD','USD',0,null,false),
  ('99990016-1000-0000-0000-0000000000b1','99990016-0000-0000-0000-00000000000b','bank','B Zero','INR',0,null,false)
on conflict (id) do nothing;

insert into public.planned_commitments (id, user_id, name, amount_minor, currency, payment_frequency, next_payment_date, reserve_account_id) values
  ('99990016-2000-0000-0000-000000000001','99990016-0000-0000-0000-00000000000a','Cross-user',100000,'INR','monthly','2026-12-20','99990016-1000-0000-0000-0000000000b1'),
  ('99990016-2000-0000-0000-000000000002','99990016-0000-0000-0000-00000000000a','Soft-deleted',100000,'INR','monthly','2026-12-20','99990016-1000-0000-0000-0000000000a3'),
  ('99990016-2000-0000-0000-000000000003','99990016-0000-0000-0000-00000000000a','Null reserve',100000,'INR','monthly','2026-12-20',null),
  ('99990016-2000-0000-0000-000000000004','99990016-0000-0000-0000-00000000000a','Archived',100000,'INR','monthly','2026-12-20','99990016-1000-0000-0000-0000000000a4'),
  ('99990016-2000-0000-0000-000000000005','99990016-0000-0000-0000-00000000000a','USD reserve',100000,'INR','monthly','2026-12-20','99990016-1000-0000-0000-0000000000a5'),
  ('99990016-2000-0000-0000-000000000006','99990016-0000-0000-0000-00000000000a','Control',100000,'INR','monthly','2026-12-20','99990016-1000-0000-0000-0000000000a1'),
  ('99990016-2000-0000-0000-000000000007','99990016-0000-0000-0000-00000000000a','Funded',100000,'INR','monthly','2026-12-20','99990016-1000-0000-0000-0000000000a2')
on conflict (id) do nothing;

insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status) values
  ('99990016-3000-0000-0000-000000000001','99990016-2000-0000-0000-000000000001','99990016-0000-0000-0000-00000000000a','2026-12-20',100000,0,'upcoming'),
  ('99990016-3000-0000-0000-000000000002','99990016-2000-0000-0000-000000000002','99990016-0000-0000-0000-00000000000a','2026-12-20',100000,0,'upcoming'),
  ('99990016-3000-0000-0000-000000000003','99990016-2000-0000-0000-000000000003','99990016-0000-0000-0000-00000000000a','2026-12-20',100000,0,'upcoming'),
  ('99990016-3000-0000-0000-000000000004','99990016-2000-0000-0000-000000000004','99990016-0000-0000-0000-00000000000a','2026-12-20',100000,50000,'upcoming'),
  ('99990016-3000-0000-0000-000000000005','99990016-2000-0000-0000-000000000005','99990016-0000-0000-0000-00000000000a','2026-12-20',100000,50000,'upcoming'),
  ('99990016-3000-0000-0000-000000000006','99990016-2000-0000-0000-000000000006','99990016-0000-0000-0000-00000000000a','2026-12-20',100000,50000,'upcoming'),
  ('99990016-3000-0000-0000-000000000007','99990016-2000-0000-0000-000000000007','99990016-0000-0000-0000-00000000000a','2026-12-20',100000,0,'upcoming')
on conflict (id) do nothing;

create temp table missing_account_cases (
  ord int primary key,
  label text not null,
  confirmation_occ uuid not null,
  caller_user uuid not null,
  additional_minor bigint not null,
  expected_state text not null,
  expected_reserved bigint not null
);
insert into missing_account_cases values
  (1,'cross-user reserve account (B balance 0)','99990016-3000-0000-0000-000000000001','99990016-0000-0000-0000-00000000000a',50000,'P0007',0),
  (2,'soft-deleted reserve account','99990016-3000-0000-0000-000000000002','99990016-0000-0000-0000-00000000000a',50000,'P0007',0),
  (3,'null reserve (CC path)','99990016-3000-0000-0000-000000000003','99990016-0000-0000-0000-00000000000a',50000,'00000',50000),
  (4,'archived account (still found, funded)','99990016-3000-0000-0000-000000000004','99990016-0000-0000-0000-00000000000a',1,'00000',50001),
  (5,'currency mismatch','99990016-3000-0000-0000-000000000005','99990016-0000-0000-0000-00000000000a',1,'P0003',50000),
  (6,'insufficient balance','99990016-3000-0000-0000-000000000006','99990016-0000-0000-0000-00000000000a',1,'P0007',50000),
  (7,'eligible funded reservation','99990016-3000-0000-0000-000000000007','99990016-0000-0000-0000-00000000000a',50000,'00000',50000),
  (8,'repeated funded invocation (clamped)','99990016-3000-0000-0000-000000000007','99990016-0000-0000-0000-00000000000a',50000,'00000',100000),
  (9,'forged p_user_id (ownership boundary)','99990016-3000-0000-0000-000000000001','99990016-0000-0000-0000-00000000000b',1,'P0000',0),
  (10,'cross-user reserve, zero additional (fail closed on no-op)','99990016-3000-0000-0000-000000000001','99990016-0000-0000-0000-00000000000a',0,'P0007',0);

do $$
declare
  v_case record;
  v_msg text;
  v_state text;
  v_before jsonb;
  v_after jsonb;
  v_occ_count bigint;
  v_balance_sum bigint;
  v_pools bigint;
  v_txns bigint;
  v_after_reserved bigint;
  v_accounts_before jsonb;
  v_accounts_after jsonb;
  v_occs_before jsonb;
  v_occs_after jsonb;
  v_pools_before jsonb;
  v_pools_after jsonb;
begin
  for v_case in select * from missing_account_cases order by ord loop
    select to_jsonb(o) into v_before from public.planned_commitment_occurrences o where o.id = v_case.confirmation_occ;
    select count(*) into v_occ_count from public.planned_commitment_occurrences where user_id = '99990016-0000-0000-0000-00000000000a';
    select coalesce(sum(balance_minor),0) into v_balance_sum from public.accounts where user_id in ('99990016-0000-0000-0000-00000000000a','99990016-0000-0000-0000-00000000000b');
    select count(*) into v_pools from public.smart_save_pools where user_id = '99990016-0000-0000-0000-00000000000a';
    select count(*) into v_txns from public.transactions where user_id in ('99990016-0000-0000-0000-00000000000a','99990016-0000-0000-0000-00000000000b');
    select jsonb_agg(to_jsonb(a) order by a.id) into v_accounts_before from public.accounts a where a.user_id in ('99990016-0000-0000-0000-00000000000a','99990016-0000-0000-0000-00000000000b');
    select jsonb_agg(to_jsonb(o) order by o.id) into v_occs_before from public.planned_commitment_occurrences o where o.user_id = '99990016-0000-0000-0000-00000000000a';
    select jsonb_agg(to_jsonb(p) order by p.id) into v_pools_before from public.smart_save_pools p where p.user_id = '99990016-0000-0000-0000-00000000000a';

    perform set_config('role','authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub','99990016-0000-0000-0000-00000000000a','role','authenticated')::text, true);
    begin
      perform public.reserve_commitment_occurrence(v_case.caller_user, v_case.confirmation_occ, v_case.additional_minor);
      v_msg := 'OK'; v_state := '00000';
    exception when others then
      v_msg := sqlerrm; v_state := sqlstate;
    end;
    perform set_config('role','postgres', true);

    select to_jsonb(o) into v_after from public.planned_commitment_occurrences o where o.id = v_case.confirmation_occ;
    select reserved_minor into v_after_reserved from public.planned_commitment_occurrences where id = v_case.confirmation_occ;

    if v_state <> v_case.expected_state then
      raise exception 'FAILED [%]: expected state %, got %/%', v_case.label, v_case.expected_state, v_state, v_msg;
    end if;
    -- Cases 1-2 must be rejected by the missing-account branch, not by the
    -- generic over-balance guard (both use P0007).
    if v_case.ord in (1,2) and v_msg not like '%reserve account unavailable%' then
      raise exception 'FAILED [%]: expected the missing-account message, got %', v_case.label, v_msg;
    end if;
    if v_after_reserved <> v_case.expected_reserved then
      raise exception 'FAILED [%]: reserved is %, expected %', v_case.label, v_after_reserved, v_case.expected_reserved;
    end if;
    if v_case.expected_state <> '00000' then
      if v_before is distinct from v_after then
        raise exception 'FAILED [%]: rejected call mutated the occurrence row', v_case.label;
      end if;
      if (select count(*) from public.planned_commitment_occurrences where user_id = '99990016-0000-0000-0000-00000000000a') <> v_occ_count then
        raise exception 'FAILED [%]: occurrence count changed', v_case.label;
      end if;
      if (select coalesce(sum(balance_minor),0) from public.accounts where user_id in ('99990016-0000-0000-0000-00000000000a','99990016-0000-0000-0000-00000000000b')) <> v_balance_sum then
        raise exception 'FAILED [%]: account balances changed', v_case.label;
      end if;
      if (select count(*) from public.smart_save_pools where user_id = '99990016-0000-0000-0000-00000000000a') <> v_pools then
        raise exception 'FAILED [%]: smart save pools changed', v_case.label;
      end if;
      if (select count(*) from public.transactions where user_id in ('99990016-0000-0000-0000-00000000000a','99990016-0000-0000-0000-00000000000b')) <> v_txns then
        raise exception 'FAILED [%]: transactions were created', v_case.label;
      end if;
      select jsonb_agg(to_jsonb(a) order by a.id) into v_accounts_after from public.accounts a where a.user_id in ('99990016-0000-0000-0000-00000000000a','99990016-0000-0000-0000-00000000000b');
      select jsonb_agg(to_jsonb(o) order by o.id) into v_occs_after from public.planned_commitment_occurrences o where o.user_id = '99990016-0000-0000-0000-00000000000a';
      select jsonb_agg(to_jsonb(p) order by p.id) into v_pools_after from public.smart_save_pools p where p.user_id = '99990016-0000-0000-0000-00000000000a';
      if v_accounts_before is distinct from v_accounts_after then
        raise exception 'FAILED [%]: an account row changed', v_case.label;
      end if;
      if v_occs_before is distinct from v_occs_after then
        raise exception 'FAILED [%]: an occurrence row changed', v_case.label;
      end if;
      if v_pools_before is distinct from v_pools_after then
        raise exception 'FAILED [%]: a smart save pool row changed', v_case.label;
      end if;
    else
      if (select count(*) from public.planned_commitment_occurrences where id = v_case.confirmation_occ) <> 1 then
        raise exception 'FAILED [%]: duplicate occurrence rows', v_case.label;
      end if;
    end if;
    raise notice 'PASS [%]: state %, reserved %', v_case.label, v_state, v_after_reserved;
  end loop;
end $$;
