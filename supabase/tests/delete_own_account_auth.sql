-- delete_own_account authorization assertions.
-- Runs inside the transaction started by delete_own_account_auth.sh, after the
-- hardening migration is applied. Nothing persists.

-- ── Fixtures ───────────────────────────────────────────────────────────────

do $$
begin
  if exists (select 1 from auth.users where id in ('99990009-0000-0000-0000-00000000000a','99990009-0000-0000-0000-00000000000b')) then
    raise exception 'reserved fixture ids already exist; clean them up before running';
  end if;
end $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values
  ('99990009-0000-0000-0000-00000000000a','00000000-0000-0000-0000-000000000000','authenticated','authenticated','del-a@test.local','x', now(), now(), now(), '{}', '{}'),
  ('99990009-0000-0000-0000-00000000000b','00000000-0000-0000-0000-000000000000','authenticated','authenticated','del-b@test.local','x', now(), now(), now(), '{}', '{}')
on conflict (id) do nothing;

insert into public.profiles (user_id, display_name) values
  ('99990009-0000-0000-0000-00000000000a','Delete A'),
  ('99990009-0000-0000-0000-00000000000b','Delete B')
on conflict (user_id) do nothing;

insert into public.accounts (id, user_id, type, name, currency, balance_minor) values
  ('99990009-1000-0000-0000-0000000000a1','99990009-0000-0000-0000-00000000000a','bank','Delete A Bank','INR',1000),
  ('99990009-1000-0000-0000-0000000000b1','99990009-0000-0000-0000-00000000000b','bank','Delete B Bank','INR',1000)
on conflict (id) do nothing;

insert into public.loans (id, user_id, name, loan_type, principal_minor, currency, repayment_frequency, installment_amount_minor, payment_account_id, outstanding_minor, status)
values
  ('99990009-4000-0000-0000-0000000000a1','99990009-0000-0000-0000-00000000000a','Delete A Loan','personal',1000,'INR','monthly',100,'99990009-1000-0000-0000-0000000000a1',1000,'active'),
  ('99990009-4000-0000-0000-0000000000b1','99990009-0000-0000-0000-00000000000b','Delete B Loan','personal',1000,'INR','monthly',100,'99990009-1000-0000-0000-0000000000b1',1000,'active')
on conflict (id) do nothing;

-- ── Function metadata and ACL ─────────────────────────────────────────────

do $$
begin
  if has_function_privilege('anon','public.delete_own_account(uuid)','EXECUTE') then
    raise exception 'FAILED: anon can execute delete_own_account';
  end if;
  if has_function_privilege('service_role','public.delete_own_account(uuid)','EXECUTE') then
    raise exception 'FAILED: service_role can execute delete_own_account';
  end if;
  if not has_function_privilege('authenticated','public.delete_own_account(uuid)','EXECUTE') then
    raise exception 'FAILED: authenticated lost the legitimate EXECUTE';
  end if;
  if not (select prosecdef from pg_proc where oid='public.delete_own_account(uuid)'::regprocedure) then
    raise exception 'FAILED: function is no longer SECURITY DEFINER';
  end if;
  if (select proowner::regrole::text from pg_proc where oid='public.delete_own_account(uuid)'::regprocedure) <> 'postgres' then
    raise exception 'FAILED: function owner changed';
  end if;
  if not exists (
    select 1 from pg_proc
     where oid='public.delete_own_account(uuid)'::regprocedure
       and proconfig @> array['search_path=public, pg_temp']
  ) then
    raise exception 'FAILED: search_path is not pinned';
  end if;
  raise notice 'PASS: ACL is authenticated-only; SECURITY DEFINER, owner and search_path preserved';
end $$;

-- ── service_role: grant-level denial ──────────────────────────────────────

do $$
declare v_msg text; v_state text;
begin
  perform set_config('role','service_role', true);
  begin
    perform public.delete_own_account('99990009-0000-0000-0000-00000000000a');
    v_msg := 'ALLOWED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  perform set_config('role','postgres', true);
  if v_state <> '42501' then
    raise exception 'FAILED: service_role call got %/% (expected 42501)', v_msg, v_state;
  end if;
  if not exists (select 1 from public.loans where id='99990009-4000-0000-0000-0000000000a1') then
    raise exception 'FAILED: service_role deleted data';
  end if;
  raise notice 'PASS: service_role cannot execute the function (42501) and no data was deleted';
end $$;

-- ── NULL identity: guard-level denial even if EXECUTE is granted ──────────

grant execute on function public.delete_own_account(uuid) to service_role;
do $$
declare v_msg text;
begin
  perform set_config('role','service_role', true);
  begin
    perform public.delete_own_account('99990009-0000-0000-0000-00000000000a');
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  perform set_config('role','postgres', true);
  if v_msg <> 'not_authorized' then
    raise exception 'FAILED: NULL identity got % (expected not_authorized)', v_msg;
  end if;
  if not exists (select 1 from public.loans where id='99990009-4000-0000-0000-0000000000a1') then
    raise exception 'FAILED: NULL identity deleted data';
  end if;
  raise notice 'PASS: NULL auth.uid() is rejected by the guard even with EXECUTE';
end $$;
revoke execute on function public.delete_own_account(uuid) from service_role;

-- ── Forged user id and cross-user attempts ────────────────────────────────

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990009-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v_msg text;
begin
  begin
    perform public.delete_own_account('99990009-0000-0000-0000-00000000000b');
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'not_authorized' then raise exception 'FAILED: forged user id got %', v_msg; end if;
  raise notice 'PASS: a user cannot delete another user''s account by supplying their id';
end $$;
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990009-0000-0000-0000-00000000000b","role":"authenticated"}';
do $$
declare v_msg text;
begin
  begin
    perform public.delete_own_account('99990009-0000-0000-0000-00000000000a');
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'not_authorized' then raise exception 'FAILED: cross-user got %', v_msg; end if;
  raise notice 'PASS: cross-user deletion is denied';
end $$;
reset role;

-- ── NULL p_user_id and NULL-sub authenticated identity ────────────────────

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990009-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v_msg text; v_state text;
begin
  begin
    perform public.delete_own_account(null);
    v_msg := 'ALLOWED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_msg <> 'not_authorized' or v_state <> 'P0001' then raise exception 'FAILED: NULL p_user_id got %/%', v_msg, v_state; end if;
  raise notice 'PASS: NULL p_user_id is rejected';
end $$;
reset role;

set local role authenticated;
set local request.jwt.claims = '{"role":"authenticated"}';
do $$
declare v_msg text; v_state text;
begin
  begin
    perform public.delete_own_account('99990009-0000-0000-0000-00000000000a');
    v_msg := 'ALLOWED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_msg <> 'not_authorized' or v_state <> 'P0001' then raise exception 'FAILED: NULL-sub identity got %/%', v_msg, v_state; end if;
  raise notice 'PASS: authenticated claims without sub (NULL identity) are rejected';
end $$;
reset role;

-- ── Authenticated self-service deletion still works ───────────────────────

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990009-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
begin
  begin
    perform public.delete_own_account('99990009-0000-0000-0000-00000000000a');
  exception when others then
    raise exception 'FAILED: legitimate self-deletion raised %', sqlerrm;
  end;
end $$;
reset role;

do $$
begin
  if exists (select 1 from public.loans where id='99990009-4000-0000-0000-0000000000a1')
     or exists (select 1 from public.accounts where id='99990009-1000-0000-0000-0000000000a1') then
    raise exception 'FAILED: self-deletion did not clean up the owner''s data';
  end if;
  if not exists (select 1 from public.loans where id='99990009-4000-0000-0000-0000000000b1')
     or not exists (select 1 from public.accounts where id='99990009-1000-0000-0000-0000000000b1') then
    raise exception 'FAILED: self-deletion removed another user''s data';
  end if;
  if exists (select 1 from public.profiles where user_id='99990009-0000-0000-0000-00000000000a')
     or exists (select 1 from auth.users where id='99990009-0000-0000-0000-00000000000a') then
    raise exception 'FAILED: self-deletion did not remove the owner''s profile/auth row';
  end if;
  if not exists (select 1 from public.profiles where user_id='99990009-0000-0000-0000-00000000000b')
     or not exists (select 1 from auth.users where id='99990009-0000-0000-0000-00000000000b') then
    raise exception 'FAILED: self-deletion removed another user''s profile/auth row';
  end if;
  raise notice 'PASS: self-deletion preserved cleanup semantics and left other users intact';
end $$;
