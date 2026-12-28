-- Regression assertions for C1: cc_relationship_limit_history is
-- owner-readable audit data. Clients cannot forge or modify history rows,
-- trusted SECURITY DEFINER writers still record history, and the FK cascades
-- (relationship_id ON DELETE SET NULL, user_id ON DELETE CASCADE) still work.
--
-- Run after migration 20261220000001_cc_limit_history_client_read_only.sql.
-- Synthetic fixtures only; the whole run is rolled back.
--
-- Authorization checks execute under SET LOCAL ROLE authenticated/anon with a
-- simulated Supabase JWT (request.jwt.claims), never as superuser.

begin;

do $$
declare
  v_a       uuid := '33333333-3333-3333-3333-333333333331';
  v_b       uuid := '33333333-3333-3333-3333-333333333332';
  v_acc_a   uuid := 'cccc0000-0000-4000-8000-000000000001';
  v_acc_b   uuid := 'cccc0000-0000-4000-8000-000000000002';
  v_rel     uuid := 'dddd0000-0000-4000-8000-000000000001';
  v_cnt     bigint;
begin
  -- ── Fixtures (synthetic; unique ids) ─────────────────────────────────────
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_a, 'hist-a@spencare.test', '{}'::jsonb, now(), now(), now()),
         (v_b, 'hist-b@spencare.test', '{}'::jsonb, now(), now(), now());

  -- institution/last4 required by enforce_account_identity_contract_on_account
  -- (20261226000001, applied after this file was written); placeholders only,
  -- this suite is about limit-history access control, not identity.
  insert into public.accounts (id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor, institution, last4)
  values (v_acc_a, v_a, 'credit_card', 'Hist A Card', 'INR', 0, 500000, 10000, 'HDFC Bank', '0001'),
         (v_acc_b, v_b, 'credit_card', 'Hist B Card', 'INR', 0, 500000, 10000, 'ICICI Bank', '0002');

  insert into public.cc_credit_relationships (id, user_id, name, credit_limit_minor, currency)
  values (v_rel, v_a, 'Hist Facility', 100000, 'INR');

  -- History rows written in the trusted owner context for A and for B.
  insert into public.cc_relationship_limit_history
    (relationship_id, relationship_name, account_id, user_id, prior_credit_limit_minor, currency, event_type, provenance)
  values (v_rel, 'Hist Facility', v_acc_a, v_a, 500000, 'INR', 'joined_shared_relationship', 'existing_account_configuration'),
         (null,  'Hist Facility B', v_acc_b, v_b, 500000, 'INR', 'joined_shared_relationship', 'existing_account_configuration');

  -- ── T1: A selects own rows only ──────────────────────────────────────────
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);

  select count(*) into v_cnt from public.cc_relationship_limit_history;
  if v_cnt <> 1 then raise exception 'T1 FAIL: A saw % rows, expected 1 (own only)', v_cnt; end if;
  raise notice 'T1 PASS: A sees exactly their own 1 row';

  -- ── T2: cross-user rows are invisible ────────────────────────────────────
  select count(*) into v_cnt from public.cc_relationship_limit_history where user_id = v_b;
  if v_cnt <> 0 then raise exception 'T2 FAIL: A saw % of B rows', v_cnt; end if;
  raise notice 'T2 PASS: A cannot see B rows';

  -- ── T3: client INSERT denied ─────────────────────────────────────────────
  begin
    insert into public.cc_relationship_limit_history
      (relationship_id, relationship_name, account_id, user_id, prior_credit_limit_minor, currency, event_type, provenance)
    values (null, 'forged', v_acc_a, v_a, 1, 'INR', 'joined_shared_relationship', 'user_issuer_confirmed');
    raise exception 'T3 FAIL: client INSERT was allowed';
  exception when insufficient_privilege then
    raise notice 'T3 PASS: client INSERT denied';
  end;

  -- ── T4: client UPDATE denied ─────────────────────────────────────────────
  begin
    update public.cc_relationship_limit_history set prior_credit_limit_minor = 1 where user_id = v_a;
    raise exception 'T4 FAIL: client UPDATE was allowed';
  exception when insufficient_privilege then
    raise notice 'T4 PASS: client UPDATE denied';
  end;

  -- ── T5: client DELETE denied ─────────────────────────────────────────────
  begin
    delete from public.cc_relationship_limit_history where user_id = v_a;
    raise exception 'T5 FAIL: client DELETE was allowed';
  exception when insufficient_privilege then
    raise notice 'T5 PASS: client DELETE denied';
  end;

  -- ── T3b: authenticated holds read-only table privileges ─────────────────
  if has_table_privilege('authenticated', 'public.cc_relationship_limit_history', 'INSERT')
     or has_table_privilege('authenticated', 'public.cc_relationship_limit_history', 'UPDATE')
     or has_table_privilege('authenticated', 'public.cc_relationship_limit_history', 'DELETE')
     or has_table_privilege('authenticated', 'public.cc_relationship_limit_history', 'TRUNCATE') then
    raise exception 'T3b FAIL: authenticated still holds write privileges';
  end if;
  if not has_table_privilege('authenticated', 'public.cc_relationship_limit_history', 'SELECT') then
    raise exception 'T3b FAIL: authenticated lost SELECT';
  end if;
  raise notice 'T3b PASS: authenticated is SELECT-only';

  -- ── T6: anon has no access ───────────────────────────────────────────────
  reset role;
  set local role anon;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  if has_table_privilege('anon', 'public.cc_relationship_limit_history', 'SELECT')
     or has_table_privilege('anon', 'public.cc_relationship_limit_history', 'INSERT')
     or has_table_privilege('anon', 'public.cc_relationship_limit_history', 'UPDATE')
     or has_table_privilege('anon', 'public.cc_relationship_limit_history', 'DELETE')
     or has_table_privilege('anon', 'public.cc_relationship_limit_history', 'TRUNCATE') then
    raise exception 'T6 FAIL: anon still holds table privileges';
  end if;
  begin
    perform count(*) from public.cc_relationship_limit_history;
    raise exception 'T6a FAIL: anon SELECT was allowed';
  exception when insufficient_privilege then
    raise notice 'T6a PASS: anon SELECT denied';
  end;
  begin
    insert into public.cc_relationship_limit_history
      (relationship_id, relationship_name, account_id, user_id, prior_credit_limit_minor, currency, event_type, provenance)
    values (null, 'anon forged', v_acc_a, v_a, 1, 'INR', 'joined_shared_relationship', 'user_issuer_confirmed');
    raise exception 'T6b FAIL: anon INSERT was allowed';
  exception when insufficient_privilege then
    raise notice 'T6b PASS: anon INSERT denied';
  end;
  begin
    update public.cc_relationship_limit_history set prior_credit_limit_minor = 1;
    raise exception 'T6c FAIL: anon UPDATE was allowed';
  exception when insufficient_privilege then
    raise notice 'T6c PASS: anon UPDATE denied';
  end;
  begin
    delete from public.cc_relationship_limit_history;
    raise exception 'T6d FAIL: anon DELETE was allowed';
  exception when insufficient_privilege then
    raise notice 'T6d PASS: anon DELETE denied';
  end;

  -- ── T7: trusted definer writer still records history for an authenticated caller ──
  -- add_cc_relationship_member is SECURITY DEFINER; the member insert it performs
  -- also fires the capture trigger. Both write history while the client role has
  -- no direct DML.
  reset role;
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  perform public.add_cc_relationship_member(v_rel, v_acc_a, v_a);
  reset role;
  select count(*) into v_cnt from public.cc_relationship_limit_history where user_id = v_a;
  if v_cnt < 2 then raise exception 'T7 FAIL: trusted writer recorded no history (% rows)', v_cnt; end if;
  raise notice 'T7 PASS: trusted definer writer recorded history for an authenticated caller';

  -- ── T8: relationship FK cascade (ON DELETE SET NULL) ────────────────────
  delete from public.cc_credit_relationship_members where relationship_id = v_rel;
  delete from public.cc_credit_relationships where id = v_rel;
  select count(*) into v_cnt
    from public.cc_relationship_limit_history where user_id = v_a and relationship_id is null;
  if v_cnt < 1 then raise exception 'T8 FAIL: relationship delete did not SET NULL on history'; end if;
  raise notice 'T8 PASS: relationship delete SET NULL on history';

  -- ── T9: user FK cascade (ON DELETE CASCADE) ─────────────────────────────
  -- Remove B's account-linked history and account first: accounts.user_id is
  -- RESTRICT (pre-existing), which would otherwise abort the user delete before
  -- the history cascade is exercised. The probe row references A's account so
  -- that deleting B exercises only the user_id cascade.
  delete from public.cc_relationship_limit_history where user_id = v_b and account_id = v_acc_b;
  delete from public.accounts where id = v_acc_b;
  insert into public.cc_relationship_limit_history
    (relationship_id, relationship_name, account_id, user_id, prior_credit_limit_minor, currency, event_type, provenance)
  values (null, 'B cascade probe', v_acc_a, v_b, 1, 'INR', 'joined_shared_relationship', 'existing_account_configuration');
  -- Mirror the real account-deletion path: other user-owned tables reference
  -- auth.users without cascade, so they are cleared before the user row.
  delete from public.security_settings where user_id = v_b;
  delete from public.profiles where user_id = v_b;
  delete from auth.users where id = v_b;
  select count(*) into v_cnt from public.cc_relationship_limit_history where user_id = v_b;
  if v_cnt <> 0 then raise exception 'T9 FAIL: user delete did not cascade history (% rows left)', v_cnt; end if;
  raise notice 'T9 PASS: user delete cascaded history';

  -- ── T10: service-role DML is preserved ──────────────────────────────────
  reset role;
  if not (has_table_privilege('service_role', 'public.cc_relationship_limit_history', 'SELECT')
      and has_table_privilege('service_role', 'public.cc_relationship_limit_history', 'INSERT')
      and has_table_privilege('service_role', 'public.cc_relationship_limit_history', 'UPDATE')
      and has_table_privilege('service_role', 'public.cc_relationship_limit_history', 'DELETE')) then
    raise exception 'T10 FAIL: service_role privileges changed';
  end if;
  raise notice 'T10 PASS: service_role SELECT/INSERT/UPDATE/DELETE preserved';
end $$;

rollback;
