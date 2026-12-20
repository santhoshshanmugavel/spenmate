-- Regression assertions for C3: confirmation RPCs and their mutation helpers
-- require a verified authenticated user; a service-role credential alone, a
-- caller-supplied actor label or a JWT-subject setting cannot establish user
-- confirmation.
--
-- Run after migration 20261220000003_confirm_rpc_authenticated_attribution.sql.
-- Synthetic fixtures only; the whole run is rolled back.
--
-- Fake resource ids are used on purpose: the identity guard runs before any
-- lookup, so a denial is the guard and an owner call surfacing a data error
-- proves the guard was passed.
--
-- Known residual (documented, not asserted): auth.uid() reads
-- request.jwt.claim.sub, so a SQL-capable service_role session that sets that
-- GUC could still pass the guard. No PostgREST/MCP client can set GUCs.

begin;

do $$
declare
  v_a    uuid := '55555555-5555-4555-8555-555555555551';
  v_b    uuid := '55555555-5555-4555-8555-555555555552';
  v_fake uuid := '00000000-0000-4000-8000-0000000000ff';
  v_sql  text;
  v_cases text[];
  v_owner_cases text[];
  v_helper_cases text[];
  v_ok boolean;
  v_n int;
  v_guard text := 'auth.uid() is null or p_user_id is distinct from auth.uid()';
begin
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_a, 'c3-a@spencare.test', '{}'::jsonb, now(), now(), now()),
         (v_b, 'c3-b@spencare.test', '{}'::jsonb, now(), now(), now());

  -- ── T0: the strict guard is present in all 10 patched functions ─────────
  -- A denial below therefore cannot come from a missing grant alone.
  select count(*) into v_n
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.prosrc like '%' || v_guard || '%'
     and p.oid::regprocedure::text in (
       'confirm_import_batch(uuid,uuid,audit_actor)',
       'confirm_itemized_transaction(uuid,uuid,audit_actor)',
       'confirm_epfo_passbook_batch(uuid,uuid,uuid,audit_actor)',
       'confirm_refund_transaction_delete(uuid,uuid,audit_actor)',
       'confirm_cc_smart_save(uuid,uuid,uuid,text)',
       'create_itemized_transaction(uuid,uuid,bigint,text,text,text,timestamp with time zone,jsonb,audit_actor)',
       'update_itemized_transaction(uuid,uuid,uuid,bigint,text,text,text,timestamp with time zone,jsonb,audit_actor)',
       'delete_itemized_transaction(uuid,uuid,audit_actor)',
       'delete_item_refund(uuid,uuid,audit_actor)',
       'record_item_refund(uuid,uuid,uuid,uuid,bigint,timestamp with time zone,text,audit_actor)'
     );
  if v_n <> 10 then
    raise exception 'T0 FAIL: strict guard present in % of 10 functions', v_n;
  end if;
  raise notice 'T0 PASS: strict guard present in all 10 patched functions';

  -- ── Calls carrying every old bypass input ───────────────────────────────
  v_cases := array[
    format('select public.confirm_import_batch(%L, %L, ''web'')', v_a, v_fake),
    format('select public.confirm_itemized_transaction(%L, %L, ''spensa'')', v_a, v_fake),
    format('select public.confirm_epfo_passbook_batch(%L, %L, null, ''mcp'')', v_a, v_fake),
    format('select public.confirm_refund_transaction_delete(%L, %L, ''web'')', v_a, v_fake),
    format('select public.confirm_cc_smart_save(%L, %L, null, %L)', v_a, v_fake, 'c3-idem')
  ];
  v_owner_cases := array[
    format('select public.confirm_import_batch(%L, %L, ''web'')', v_a, v_fake),
    format('select public.confirm_itemized_transaction(%L, %L, ''spensa'')', v_a, v_fake),
    format('select public.confirm_epfo_passbook_batch(%L, %L, null, ''web'')', v_a, v_fake),
    format('select public.confirm_refund_transaction_delete(%L, %L, ''web'')', v_a, v_fake),
    format('select public.confirm_cc_smart_save(%L, %L, null, %L)', v_a, v_fake, 'c3-idem')
  ];
  v_helper_cases := array[
    format('select public.delete_itemized_transaction(%L, %L, ''web'')', v_a, v_fake),
    format('select public.delete_item_refund(%L, %L, ''web'')', v_a, v_fake),
    format('select public.record_item_refund(%L, %L, %L, %L, 1, now(), ''x'', ''web'')', v_a, v_fake, v_fake, v_fake)
  ];

  -- ── T1: a different authenticated user cannot confirm for A ─────────────
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  foreach v_sql in array v_cases loop
    begin
      execute v_sql;
      raise exception 'T1 FAIL: call succeeded: %', v_sql;
    exception when others then
      if sqlerrm not in ('not_authorized', 'auth_mismatch') then
        raise exception 'T1 FAIL: unexpected error % for %', sqlerrm, v_sql;
      end if;
    end;
  end loop;
  raise notice 'T1 PASS: authenticated non-owner denied on all 5 RPCs';

  -- ── T2: a service-role credential alone cannot confirm for A ────────────
  reset role;
  set local role service_role;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  foreach v_sql in array v_cases loop
    v_ok := false;
    begin
      execute v_sql;
    exception
      when insufficient_privilege then v_ok := true;
      when others then
        if sqlerrm in ('not_authorized', 'auth_mismatch') then
          v_ok := true;
        else
          raise exception 'T2 FAIL: unexpected error % for %', sqlerrm, v_sql;
        end if;
    end;
    if not v_ok then raise exception 'T2 FAIL: service-role call succeeded: %', v_sql; end if;
  end loop;
  raise notice 'T2 PASS: service_role alone denied on all 5 RPCs';

  -- ── T3: the legitimate owner still passes the identity gate ─────────────
  reset role;
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  foreach v_sql in array v_owner_cases loop
    v_ok := false;
    begin
      execute v_sql;
    exception
      when insufficient_privilege then
        raise exception 'T3 FAIL: owner call denied by permissions: %', v_sql;
      when others then
        if sqlerrm in ('not_authorized', 'auth_mismatch') then
          raise exception 'T3 FAIL: owner call blocked by guard: % (%)', v_sql, sqlerrm;
        end if;
        v_ok := true;  -- reached data lookup: the identity gate passed
    end;
    if not v_ok then
      raise exception 'T3 FAIL: owner call unexpectedly succeeded on fake ids: %', v_sql;
    end if;
  end loop;
  raise notice 'T3 PASS: owner calls pass the identity gate on all 5 RPCs';

  -- ── T4: the approved MCP transfer path remains callable by service_role ─
  -- Reachability only: the body is unmodified, so the full approval contract
  -- is covered by its own tests.
  reset role;
  set local role service_role;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  begin
    perform public.confirm_approved_mcp_transfer(v_fake, v_fake);
    raise exception 'T4 FAIL: approved transfer succeeded on fake ids';
  exception when others then
    if sqlerrm <> 'mcp_session_not_authorized' then
      raise exception 'T4 FAIL: unexpected error % (approved path not reached)', sqlerrm;
    end if;
  end;
  reset role;
  raise notice 'T4 PASS: confirm_approved_mcp_transfer still reaches its session check';

  -- ── T5: approved-path grants intact ─────────────────────────────────────
  if not has_function_privilege('service_role', 'public.confirm_approved_mcp_transfer(uuid,uuid)', 'EXECUTE') then
    raise exception 'T5 FAIL: service_role lost the approved MCP transfer path';
  end if;
  if not has_function_privilege('authenticated', 'public.approve_mcp_transfer(uuid,uuid,jsonb)', 'EXECUTE') then
    raise exception 'T5 FAIL: authenticated lost approve_mcp_transfer';
  end if;
  raise notice 'T5 PASS: approved MCP transfer grant posture unchanged';

  -- ── T6: service_role cannot drive the itemized/refund helpers either ────
  set local role service_role;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  foreach v_sql in array v_helper_cases loop
    v_ok := false;
    begin
      execute v_sql;
    exception
      when insufficient_privilege then v_ok := true;
      when others then
        if sqlerrm = 'not_authorized' then
          v_ok := true;
        else
          raise exception 'T6 FAIL: unexpected error % for %', sqlerrm, v_sql;
        end if;
    end;
    if not v_ok then raise exception 'T6 FAIL: service-role helper call succeeded: %', v_sql; end if;
  end loop;
  reset role;
  raise notice 'T6 PASS: service_role denied on itemized/refund helpers';
end $$;

rollback;
