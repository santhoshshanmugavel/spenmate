-- Phase 4 lockdown suite -- assertions after the migration.
-- Everything runs inside one transaction that is rolled back by the runner.

-- ── Policy and RLS state ───────────────────────────────────────────────────

do $$
declare v_count int;
begin
  if exists (select 1 from pg_policies where schemaname='public' and tablename='loans' and cmd='ALL') then
    raise exception 'FAILED: the broad FOR ALL policy still exists';
  end if;
  select count(*) into v_count from pg_policies where schemaname='public' and tablename='loans' and cmd='SELECT';
  if v_count <> 1 then raise exception 'FAILED: expected exactly one SELECT policy, found %', v_count; end if;
  if not exists (
    select 1 from pg_policies
     where schemaname='public' and tablename='loans' and cmd='SELECT'
       and qual like '%user_id%auth.uid()%'
  ) then
    raise exception 'FAILED: the SELECT policy does not enforce ownership';
  end if;
  if (select relrowsecurity from pg_class where oid='public.loans'::regclass) is not true then
    raise exception 'FAILED: RLS is not enabled';
  end if;
  if (select relforcerowsecurity from pg_class where oid='public.loans'::regclass) is not true then
    raise exception 'FAILED: FORCE RLS is not enabled';
  end if;
  raise notice 'NOTE: the owner postgres has BYPASSRLS (%), so FORCE RLS is catalog-verified but intentionally bypassed for definer-owned functions; it constrains a future non-bypass owner',
    (select rolbypassrls from pg_roles where rolname='postgres');
  raise notice 'PASS: broad policy removed, ownership SELECT policy present, RLS forced';
end $$;

-- ── Effective privilege matrix ────────────────────────────────────────────

do $$
declare
  v_role text;
  v_priv text;
begin
  foreach v_role in array array['anon','authenticated','service_role'] loop
    foreach v_priv in array array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] loop
      if has_table_privilege(v_role, 'public.loans', v_priv) then
        raise exception 'FAILED: % still holds % on loans', v_role, v_priv;
      end if;
    end loop;
    if has_any_column_privilege(v_role, 'public.loans', 'INSERT')
       or has_any_column_privilege(v_role, 'public.loans', 'UPDATE')
       or has_any_column_privilege(v_role, 'public.loans', 'REFERENCES') then
      raise exception 'FAILED: % still holds column-level write/reference privileges', v_role;
    end if;
  end loop;

  if not has_table_privilege('authenticated', 'public.loans', 'SELECT')
     or not has_any_column_privilege('authenticated', 'public.loans', 'SELECT') then
    raise exception 'FAILED: authenticated lost the required SELECT';
  end if;
  if has_any_column_privilege('anon', 'public.loans', 'SELECT')
     or has_any_column_privilege('service_role', 'public.loans', 'SELECT') then
    raise exception 'FAILED: anon/service_role still have SELECT';
  end if;
  raise notice 'PASS: only authenticated SELECT remains (no writes, TRUNCATE or reference/trigger privileges)';
end $$;

-- ── Live RLS and privilege behavior ───────────────────────────────────────

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990008-0000-0000-0000-00000000000a","role":"authenticated"}';

do $$
declare
  v_count int;
  v_msg text;
  v_state text;
begin
  select count(*) into v_count from public.loans;
  if v_count <> 1 then raise exception 'FAILED: user A sees % rows, expected 1', v_count; end if;
  select count(*) into v_count from public.loans where id = '99990008-4000-0000-0000-0000000000b1';
  if v_count <> 0 then raise exception 'FAILED: user A can read user B''s loan'; end if;
  raise notice 'PASS: own-row SELECT works and cross-user SELECT is isolated';

  begin
    insert into public.loans (id, user_id, name, loan_type, principal_minor, currency, repayment_frequency, installment_amount_minor)
    values (gen_random_uuid(),'99990008-0000-0000-0000-00000000000a','Direct insert','personal',1,'INR','monthly',1);
    v_msg := 'ALLOWED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_state <> '42501' then raise exception 'FAILED: authenticated INSERT got %/%', v_msg, v_state; end if;

  begin
    update public.loans set outstanding_minor = 1 where id = '99990008-4000-0000-0000-0000000000a1';
    v_msg := 'ALLOWED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_state <> '42501' then raise exception 'FAILED: authenticated UPDATE got %/%', v_msg, v_state; end if;

  begin
    delete from public.loans where id = '99990008-4000-0000-0000-0000000000a1';
    v_msg := 'ALLOWED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_state <> '42501' then raise exception 'FAILED: authenticated DELETE got %/%', v_msg, v_state; end if;

  begin
    truncate public.loans;
    v_msg := 'ALLOWED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_state <> '42501' then raise exception 'FAILED: authenticated TRUNCATE got %/%', v_msg, v_state; end if;

  if (select outstanding_minor from public.loans where id = '99990008-4000-0000-0000-0000000000a1') <> 400000 then
    raise exception 'FAILED: a denied UPDATE changed the row';
  end if;
  raise notice 'PASS: direct INSERT/UPDATE/DELETE/TRUNCATE are denied (42501) and the row is unchanged';
end $$;
reset role;

-- anon is denied at the grant level.
set local role anon;
do $$
declare v_msg text; v_state text;
begin
  begin
    perform count(*) from public.loans;
    v_msg := 'ALLOWED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_state <> '42501' then raise exception 'FAILED: anon SELECT got %/%', v_msg, v_state; end if;
  raise notice 'PASS: anon SELECT is denied';
end $$;
reset role;

-- MERGE, LOCK and role inheritance are also denied.
set local role authenticated;
set local request.jwt.claims = '{"sub":"99990008-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v_msg text; v_state text;
begin
  begin
    merge into public.loans t
      using (select '99990008-4000-0000-0000-0000000000a1'::uuid as id) s
      on t.id = s.id
      when matched then update set notes = 'merge';
    v_msg := 'ALLOWED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_state <> '42501' then raise exception 'FAILED: authenticated MERGE got %/%', v_msg, v_state; end if;

  begin
    lock table public.loans in access exclusive mode;
    v_msg := 'ALLOWED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_state <> '42501' then raise exception 'FAILED: authenticated LOCK got %/%', v_msg, v_state; end if;
  raise notice 'PASS: MERGE and LOCK are denied';
end $$;
reset role;

do $$
begin
  if pg_has_role('authenticated','service_role','MEMBER')
     or pg_has_role('authenticated','postgres','MEMBER')
     or pg_has_role('anon','authenticated','MEMBER')
     or pg_has_role('service_role','authenticated','MEMBER') then
    raise exception 'FAILED: a client role inherits another role';
  end if;
  raise notice 'PASS: no role-inheritance path between client roles';
end $$;

-- ── Historical data preservation ──────────────────────────────────────────

do $$
declare v_forward int; v_backward int;
begin
  select count(*) into v_forward from (
    select * from loans_snapshot
    except
    select * from public.loans where id in ('99990008-4000-0000-0000-0000000000a1','99990008-4000-0000-0000-0000000000b1')
  ) diff;
  select count(*) into v_backward from (
    select * from public.loans where id in ('99990008-4000-0000-0000-0000000000a1','99990008-4000-0000-0000-0000000000b1')
    except
    select * from loans_snapshot
  ) diff;
  if v_forward <> 0 or v_backward <> 0 then
    raise exception 'FAILED: the migration changed historical loan rows (% forward, % backward)', v_forward, v_backward;
  end if;
  raise notice 'PASS: fixture loan rows are byte-for-byte unchanged';
end $$;

-- ── H3 guard and authenticated SELECT still work together ─────────────────

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990008-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v_msg text; v_count int;
begin
  begin
    perform public.confirm_command('99990008-0000-0000-0000-00000000000a','99990008-3000-0000-0000-0000000000a1','spensa');
    v_msg := 'ACCEPTED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'unsupported_command_type' then raise exception 'FAILED: H3 guard no longer blocks createLoan (%)', v_msg; end if;
  select count(*) into v_count from public.loans where id = '99990008-4000-0000-0000-0000000000a1';
  if v_count <> 1 then raise exception 'FAILED: authenticated SELECT broken under lockdown'; end if;
  raise notice 'PASS: H3 guard blocks the legacy command and authenticated SELECT still works';
end $$;
reset role;

-- ── delete_own_account still works for the authenticated owner ────────────

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990008-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
begin
  begin
    perform public.delete_own_account('99990008-0000-0000-0000-00000000000a');
  exception when others then
    raise exception 'FAILED: delete_own_account raised % -- account deletion is blocked by the lockdown', sqlerrm;
  end;
end $$;
reset role;

-- Ownership checks must run outside the user's RLS view.
do $$
begin
  if exists (select 1 from public.loans where id = '99990008-4000-0000-0000-0000000000a1') then
    raise exception 'FAILED: owner deletion did not remove the loan';
  end if;
  if not exists (select 1 from public.loans where id = '99990008-4000-0000-0000-0000000000b1') then
    raise exception 'FAILED: owner deletion removed another user''s loan';
  end if;
  raise notice 'PASS: owner account deletion removed only the owner''s loan';
end $$;

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990008-0000-0000-0000-00000000000b","role":"authenticated"}';
do $$
declare v_msg text;
begin
  begin
    perform public.delete_own_account('99990008-0000-0000-0000-00000000000a');
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'not_authorized' then raise exception 'FAILED: cross-user deletion got %', v_msg; end if;
  raise notice 'PASS: cross-user account deletion is denied';
end $$;
reset role;

-- ── Rollback restoration (still inside the transaction, then rolled back) ─

drop policy "Users can read their own loans" on public.loans;
create policy "Users own their loans" on public.loans
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete, truncate, references, trigger, maintain on public.loans
  to anon, authenticated, service_role;
alter table public.loans no force row level security;

do $$
declare v_count int;
begin
  -- The rollback proof only makes sense when the run started from the
  -- vulnerable pre-state. On an already-locked database it is skipped
  -- explicitly rather than failing or passing for the wrong reason.
  if not ((select had_broad_policy from loans_prestate) and (select had_client_writes from loans_prestate)) then
    raise notice 'SKIP: rollback restoration comparison (the database was not in the vulnerable pre-state before this run)';
    return;
  end if;

  select count(*) into v_count from (
    select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as grantee, a.privilege_type
      from pg_class c, aclexplode(c.relacl) a where c.oid = 'public.loans'::regclass
    except
    select grantee, privilege_type from loans_privs_snapshot
  ) extra;
  if v_count <> 0 then raise exception 'FAILED: rollback left % extra privilege entries', v_count; end if;

  select count(*) into v_count from (
    select grantee, privilege_type from loans_privs_snapshot
    except
    select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end, a.privilege_type
      from pg_class c, aclexplode(c.relacl) a where c.oid = 'public.loans'::regclass
  ) missing;
  if v_count <> 0 then raise exception 'FAILED: rollback did not restore % privilege entries', v_count; end if;

  if exists (select 1 from pg_policies where schemaname='public' and tablename='loans' and policyname='Users can read their own loans') then
    raise exception 'FAILED: rollback left the lockdown SELECT policy in place';
  end if;

  select count(*) into v_count from (
    select policyname, cmd, permissive, roles::text as roles, qual, with_check
      from pg_policies where schemaname='public' and tablename='loans'
    except
    select policyname, cmd, permissive, roles, qual, with_check from loans_policy_snapshot
  ) extra_policy;
  if v_count <> 0 then raise exception 'FAILED: rollback left % differing policy rows', v_count; end if;

  select count(*) into v_count from (
    select policyname, cmd, permissive, roles, qual, with_check from loans_policy_snapshot
    except
    select policyname, cmd, permissive, roles::text as roles, qual, with_check
      from pg_policies where schemaname='public' and tablename='loans'
  ) missing_policy;
  if v_count <> 0 then raise exception 'FAILED: rollback did not restore % policy rows', v_count; end if;

  if (select relrowsecurity from pg_class where oid='public.loans'::regclass)
       is distinct from (select relrowsecurity from loans_rls_snapshot)
     or (select relforcerowsecurity from pg_class where oid='public.loans'::regclass)
       is distinct from (select relforcerowsecurity from loans_rls_snapshot) then
    raise exception 'FAILED: rollback did not restore the RLS state';
  end if;
  raise notice 'PASS: documented rollback restores the prior policy, grants and RLS state (and reopens the vulnerability)';
end $$;
