-- Regression assertions for C2: explicit least-privilege EXECUTE on the RPCs
-- introduced or modified by the reviewed migration set.
--
-- Run after migration 20261220000002_cc_reviewed_rpc_execute_least_privilege.sql.
-- Synthetic fixtures only; the whole run is rolled back.
--
-- Expectations:
--   anon          -> no EXECUTE on any of the 13 RPCs (and no PUBLIC grant)
--   authenticated -> EXECUTE retained (web/mobile user-scoped callers)
--   service_role  -> EXECUTE retained (MCP read tools run on service role)

begin;

do $$
declare
  v_sigs text[] := array[
    'remove_cc_relationship_member(uuid,uuid,uuid,bigint)',
    'create_cc_relationship_with_cards(uuid,text,bigint,text,uuid[])',
    'add_cc_relationship_member(uuid,uuid,uuid)',
    'get_credit_card_accounting(uuid,uuid)',
    'get_cc_relationship_accounting(uuid,uuid)',
    'correct_account_balance(uuid,uuid,bigint,audit_actor)',
    'update_credit_used(uuid,uuid,bigint,audit_actor)',
    'update_standalone_credit_limit(uuid,uuid,bigint,audit_actor)',
    'update_investment_market_value(uuid,uuid,bigint,audit_actor)',
    'update_cc_relationship_limit(uuid,uuid,bigint,audit_actor)',
    'set_cc_relationship_payment_source(uuid,uuid,uuid,audit_actor)',
    'close_cc_relationship(uuid,uuid,audit_actor)',
    'create_cc_relationship_with_new_cards(uuid,text,bigint,text,jsonb,uuid)'
  ];
  v_sig  text;
  v_proc regprocedure;
  v_public boolean;
begin
  foreach v_sig in array v_sigs loop
    v_proc := v_sig::regprocedure;

    -- T1: anon has no EXECUTE.
    if has_function_privilege('anon', v_proc, 'EXECUTE') then
      raise exception 'T1 FAIL: anon can execute %', v_sig;
    end if;

    -- T2: authenticated retains EXECUTE.
    if not has_function_privilege('authenticated', v_proc, 'EXECUTE') then
      raise exception 'T2 FAIL: authenticated lost %', v_sig;
    end if;

    -- T3: service_role retains EXECUTE (documented decision).
    if not has_function_privilege('service_role', v_proc, 'EXECUTE') then
      raise exception 'T3 FAIL: service_role lost %', v_sig;
    end if;

    -- T4: no PUBLIC grant in the ACL. A NULL proacl means default privileges,
    -- i.e. PUBLIC still holds EXECUTE, so it must fail too.
    select p.proacl is null or exists (
      select 1 from unnest(coalesce(p.proacl, '{}'::aclitem[])) a
       where a::text like '=X%'
    ) into v_public
      from pg_proc p where p.oid = v_proc;
    if v_public then
      raise exception 'T4 FAIL: PUBLIC still has EXECUTE on %', v_sig;
    end if;
  end loop;
  raise notice 'T1-T4 PASS: 13/13 RPCs - anon denied, no PUBLIC, authenticated and service_role kept';
end $$;

-- T5: live anon invocation of the previously leaking Phase H RPC fails with
-- insufficient_privilege (42501), before the function body runs.
set local role anon;
do $$
begin
  begin
    perform public.correct_account_balance('00000000-0000-4000-8000-000000000001'::uuid,
                                            '00000000-0000-4000-8000-000000000002'::uuid,
                                            1, 'web');
    raise exception 'T5 FAIL: anon executed correct_account_balance';
  exception when insufficient_privilege then
    raise notice 'T5 PASS: anon correct_account_balance denied (%)', sqlerrm;
  end;
  begin
    perform public.get_credit_card_accounting('00000000-0000-4000-8000-000000000001'::uuid,
                                               '00000000-0000-4000-8000-000000000002'::uuid);
    raise exception 'T5 FAIL: anon executed get_credit_card_accounting';
  exception when insufficient_privilege then
    raise notice 'T5 PASS: anon get_credit_card_accounting denied (%)', sqlerrm;
  end;
end $$;
reset role;

-- T6: the authenticated path still works end to end (definer RPC + ownership
-- check + audit), and the service_role path still resolves the accounting RPC.
do $$
declare
  v_a   uuid := '44444444-4444-4444-4444-444444444441';
  v_acc uuid := 'eeee0000-0000-4000-8000-000000000001';
  v_cnt bigint;
  r     record;
begin
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_a, 'c2-a@spencare.test', '{}'::jsonb, now(), now(), now());
  insert into public.accounts (id, user_id, type, name, currency, balance_minor)
  values (v_acc, v_a, 'bank', 'C2 Bank', 'INR', 100000);

  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  perform public.correct_account_balance(v_a, v_acc, 250000, 'web');
  reset role;

  select balance_minor into v_cnt from public.accounts where id = v_acc;
  if v_cnt <> 250000 then raise exception 'T6 FAIL: authenticated correction not applied (%)', v_cnt; end if;
  raise notice 'T6 PASS: authenticated correct_account_balance works';

  set local role service_role;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  select count(*) into v_cnt from public.get_credit_card_accounting(v_a, v_acc);
  reset role;
  raise notice 'T6b PASS: service_role get_credit_card_accounting callable';
end $$;

-- T7: the approved MCP transfer grant posture is unchanged (catalog-level only;
-- the financial path itself is not executed here).
do $$
begin
  if to_regprocedure('public.confirm_approved_mcp_transfer(uuid,uuid)') is null
     or to_regprocedure('public.approve_mcp_transfer(uuid,uuid,jsonb)') is null then
    raise exception 'T7 FAIL: MCP approval functions missing';
  end if;
  if not has_function_privilege('service_role', 'public.confirm_approved_mcp_transfer(uuid,uuid)', 'EXECUTE') then
    raise exception 'T7 FAIL: service_role lost confirm_approved_mcp_transfer';
  end if;
  if not has_function_privilege('authenticated', 'public.approve_mcp_transfer(uuid,uuid,jsonb)', 'EXECUTE') then
    raise exception 'T7 FAIL: authenticated lost approve_mcp_transfer';
  end if;
  raise notice 'T7 PASS: approved MCP transfer grant posture unchanged';
end $$;

-- T8: a different authenticated user cannot use the RPC against another user's
-- account - the function-body ownership check, not just the grants.
do $$
declare
  v_a   uuid := '44444444-4444-4444-4444-444444444441';
  v_b   uuid := '44444444-4444-4444-4444-444444444442';
  v_acc uuid := 'eeee0000-0000-4000-8000-000000000001';
begin
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_b, 'c2-b@spencare.test', '{}'::jsonb, now(), now(), now());
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  begin
    perform public.correct_account_balance(v_a, v_acc, 999, 'web');
    raise exception 'T8 FAIL: B corrected A''s account';
  exception when others then
    if sqlerrm <> 'not_authorized' then raise; end if;
    raise notice 'T8 PASS: wrong-owner call rejected (%)', sqlerrm;
  end;
  reset role;
end $$;

rollback;
