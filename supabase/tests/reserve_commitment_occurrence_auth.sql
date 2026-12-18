-- reserve_commitment_occurrence authorization assertions.
-- Runs inside the transaction started by reserve_commitment_occurrence_auth.sh,
-- after the hardening migration. Nothing persists.

-- ── Fixtures ───────────────────────────────────────────────────────────────

do $$
begin
  if exists (select 1 from auth.users where id in ('99990010-0000-0000-0000-00000000000a','99990010-0000-0000-0000-00000000000b')) then
    raise exception 'reserved fixture ids already exist; clean them up before running';
  end if;
  if exists (select 1 from public.planned_commitments where id in ('99990010-2000-0000-0000-0000000000a1','99990010-2000-0000-0000-0000000000b1'))
     or exists (select 1 from public.planned_commitment_occurrences where id in ('99990010-3000-0000-0000-0000000000a1','99990010-3000-0000-0000-0000000000b1'))
     or exists (select 1 from public.accounts where id in ('99990010-1000-0000-0000-0000000000a1','99990010-1000-0000-0000-0000000000b1')) then
    raise exception 'reserved child fixture ids already exist; clean them up before running';
  end if;
end $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values
  ('99990010-0000-0000-0000-00000000000a','00000000-0000-0000-0000-000000000000','authenticated','authenticated','reserve-a@test.local','x', now(), now(), now(), '{}', '{}'),
  ('99990010-0000-0000-0000-00000000000b','00000000-0000-0000-0000-000000000000','authenticated','authenticated','reserve-b@test.local','x', now(), now(), now(), '{}', '{}')
on conflict (id) do nothing;

insert into public.profiles (user_id, display_name) values
  ('99990010-0000-0000-0000-00000000000a','Reserve A'),
  ('99990010-0000-0000-0000-00000000000b','Reserve B')
on conflict (user_id) do nothing;

insert into public.accounts (id, user_id, type, name, currency, balance_minor) values
  ('99990010-1000-0000-0000-0000000000a1','99990010-0000-0000-0000-00000000000a','bank','Reserve A Bank','INR',1000000),
  ('99990010-1000-0000-0000-0000000000b1','99990010-0000-0000-0000-00000000000b','bank','Reserve B Bank','INR',1000000)
on conflict (id) do nothing;

insert into public.planned_commitments (id, user_id, name, amount_minor, currency, payment_frequency, next_payment_date, payment_account_id, reserve_account_id)
values
  ('99990010-2000-0000-0000-0000000000a1','99990010-0000-0000-0000-00000000000a','Reserve A Commitment',50000,'INR','monthly','2026-12-20','99990010-1000-0000-0000-0000000000a1','99990010-1000-0000-0000-0000000000a1'),
  ('99990010-2000-0000-0000-0000000000b1','99990010-0000-0000-0000-00000000000b','Reserve B Commitment',50000,'INR','monthly','2026-12-20','99990010-1000-0000-0000-0000000000b1','99990010-1000-0000-0000-0000000000b1')
on conflict (id) do nothing;

insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status)
values
  ('99990010-3000-0000-0000-0000000000a1','99990010-2000-0000-0000-0000000000a1','99990010-0000-0000-0000-00000000000a','2026-12-20',50000,0,'upcoming'),
  ('99990010-3000-0000-0000-0000000000b1','99990010-2000-0000-0000-0000000000b1','99990010-0000-0000-0000-00000000000b','2026-12-20',50000,0,'upcoming')
on conflict (id) do nothing;

-- ── Metadata and ACL ──────────────────────────────────────────────────────

do $$
begin
  if has_function_privilege('anon','public.reserve_commitment_occurrence(uuid,uuid,bigint)','EXECUTE')
     or has_function_privilege('service_role','public.reserve_commitment_occurrence(uuid,uuid,bigint)','EXECUTE') then
    raise exception 'FAILED: anon or service_role can execute the function';
  end if;
  if not has_function_privilege('authenticated','public.reserve_commitment_occurrence(uuid,uuid,bigint)','EXECUTE') then
    raise exception 'FAILED: authenticated lost the legitimate EXECUTE';
  end if;
  if not (select prosecdef from pg_proc where oid='public.reserve_commitment_occurrence(uuid,uuid,bigint)'::regprocedure) then
    raise exception 'FAILED: function is no longer SECURITY DEFINER';
  end if;
  if (select proowner::regrole::text from pg_proc where oid='public.reserve_commitment_occurrence(uuid,uuid,bigint)'::regprocedure) <> 'postgres' then
    raise exception 'FAILED: function owner changed';
  end if;
  if not exists (
    select 1 from pg_proc
     where oid='public.reserve_commitment_occurrence(uuid,uuid,bigint)'::regprocedure
       and proconfig @> array['search_path=public, pg_temp']
  ) then
    raise exception 'FAILED: search_path is not pinned to public, pg_temp';
  end if;
  raise notice 'PASS: ACL is authenticated-only; SECURITY DEFINER, owner and search_path preserved';
end $$;

-- ── anon: grant-level denial ─────────────────────────────────────────────

set local role anon;
do $$
declare v_msg text; v_state text;
begin
  begin
    perform public.reserve_commitment_occurrence('99990010-0000-0000-0000-00000000000a','99990010-3000-0000-0000-0000000000a1',100);
    v_msg := 'ALLOWED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_state <> '42501' then raise exception 'FAILED: anon call got %/%', v_msg, v_state; end if;
  raise notice 'PASS: anon cannot execute the function (42501)';
end $$;
reset role;

-- ── NULL identity: guard-level denial even with EXECUTE ──────────────────

grant execute on function public.reserve_commitment_occurrence(uuid, uuid, bigint) to service_role;
do $$
declare v_msg text; v_reserved bigint;
begin
  perform set_config('role','service_role', true);
  begin
    perform public.reserve_commitment_occurrence('99990010-0000-0000-0000-00000000000a','99990010-3000-0000-0000-0000000000a1',100);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  perform set_config('role','postgres', true);
  if v_msg <> 'not_authorized' then raise exception 'FAILED: NULL identity got %', v_msg; end if;
  select reserved_minor into v_reserved from public.planned_commitment_occurrences where id='99990010-3000-0000-0000-0000000000a1';
  if v_reserved <> 0 then raise exception 'FAILED: NULL identity mutated data'; end if;
  raise notice 'PASS: NULL auth.uid() is rejected by the guard even with EXECUTE';
end $$;
revoke execute on function public.reserve_commitment_occurrence(uuid, uuid, bigint) from service_role;

-- ── Forged / cross-user / NULL user id ───────────────────────────────────

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990010-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v_msg text; v_reserved_a bigint; v_reserved_b bigint;
begin
  begin
    perform public.reserve_commitment_occurrence('99990010-0000-0000-0000-00000000000a','99990010-3000-0000-0000-0000000000a1',-1);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'p_additional_minor must be non-negative' then raise exception 'FAILED: negative amount got %', v_msg; end if;
  raise notice 'PASS: a negative additional amount is rejected (P0001)';

  begin
    perform public.reserve_commitment_occurrence('99990010-0000-0000-0000-00000000000b','99990010-3000-0000-0000-0000000000b1',100);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'not_authorized' then raise exception 'FAILED: forged user id got %', v_msg; end if;
  raise notice 'PASS: a user cannot act for another user id';
  select reserved_minor into v_reserved_a from public.planned_commitment_occurrences where id='99990010-3000-0000-0000-0000000000a1';
  select reserved_minor into v_reserved_b from public.planned_commitment_occurrences where id='99990010-3000-0000-0000-0000000000b1';
  if v_reserved_a <> 0 or v_reserved_b <> 0 then raise exception 'FAILED: a denied call mutated reservations (%/%)', v_reserved_a, v_reserved_b; end if;

  begin
    perform public.reserve_commitment_occurrence('99990010-0000-0000-0000-00000000000a','99990010-3000-0000-0000-0000000000b1',100);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'not_authorized' then raise exception 'FAILED: cross-user occurrence got %', v_msg; end if;
  raise notice 'PASS: a user cannot reserve another user''s occurrence';
  select reserved_minor into v_reserved_b from public.planned_commitment_occurrences where id='99990010-3000-0000-0000-0000000000b1';
  if v_reserved_b <> 0 then raise exception 'FAILED: cross-user denial mutated B (%)', v_reserved_b; end if;

  begin
    perform public.reserve_commitment_occurrence(null,'99990010-3000-0000-0000-0000000000a1',100);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'not_authorized' then raise exception 'FAILED: NULL p_user_id got %', v_msg; end if;
  raise notice 'PASS: NULL p_user_id is rejected';
  select reserved_minor into v_reserved_a from public.planned_commitment_occurrences where id='99990010-3000-0000-0000-0000000000a1';
  if v_reserved_a <> 0 then raise exception 'FAILED: NULL-id denial mutated A (%)', v_reserved_a; end if;
end $$;
reset role;

-- ── Legitimate authenticated reservation ─────────────────────────────────

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990010-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v jsonb;
begin
  v := public.reserve_commitment_occurrence('99990010-0000-0000-0000-00000000000a','99990010-3000-0000-0000-0000000000a1',50000);
  if (v->>'reserved_minor')::bigint <> 50000 then raise exception 'FAILED: reservation result %', v; end if;
  raise notice 'PASS: legitimate authenticated reservation succeeds';
end $$;

-- NOTE: an over-balance case was attempted here but exposed a separate defect:
-- when no smart_save_pools row exists, `select ... into v_smart_save_confirmed`
-- yields NULL and the balance guard is skipped. That is a financial-integrity
-- bug in the same function, documented for separate authorization -- this suite
-- does not encode it as expected behavior.
update public.planned_commitment_occurrences set status = 'paid' where id = '99990010-3000-0000-0000-0000000000a1';
set local role authenticated;
set local request.jwt.claims = '{"sub":"99990010-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v_msg text;
begin
  begin
    perform public.reserve_commitment_occurrence('99990010-0000-0000-0000-00000000000a','99990010-3000-0000-0000-0000000000a1',1);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg not like '%occurrence not found or not in upcoming state%' then raise exception 'FAILED: non-upcoming got %', v_msg; end if;
  raise notice 'PASS: a non-upcoming occurrence cannot be reserved (P0002)';
end $$;
reset role;

do $$
declare v_a bigint; v_b bigint;
begin
  select reserved_minor into v_a from public.planned_commitment_occurrences where id='99990010-3000-0000-0000-0000000000a1';
  select reserved_minor into v_b from public.planned_commitment_occurrences where id='99990010-3000-0000-0000-0000000000b1';
  if v_a <> 50000 then raise exception 'FAILED: owner reservation not persisted (%)', v_a; end if;
  if v_b <> 0 then raise exception 'FAILED: another user''s occurrence was modified (%)', v_b; end if;
  raise notice 'PASS: reservation mutated only the owner''s occurrence';
end $$;
