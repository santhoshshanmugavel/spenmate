-- H3 containment assertions for the legacy Loans command branches.
--
-- Run through supabase/tests/loans_legacy_containment.sh, which wraps this file
-- in BEGIN/ROLLBACK and applies the H3 guard migration first. Nothing persists.
--
-- Reserved fixture prefix: 99990007.

-- ── Fixtures ───────────────────────────────────────────────────────────────

do $$
begin
  if exists (select 1 from auth.users where id in ('99990007-0000-0000-0000-00000000000a','99990007-0000-0000-0000-00000000000b')) then
    raise exception 'reserved fixture ids already exist; clean them up before running';
  end if;
  if exists (select 1 from public.pending_confirmations where id::text like '99990007-3000-%') then
    raise exception 'reserved pending-confirmation ids already exist; clean them up before running';
  end if;
end $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values
  ('99990007-0000-0000-0000-00000000000a','00000000-0000-0000-0000-000000000000','authenticated','authenticated','h3-a@test.local','x', now(), now(), now(), '{}', '{}'),
  ('99990007-0000-0000-0000-00000000000b','00000000-0000-0000-0000-000000000000','authenticated','authenticated','h3-b@test.local','x', now(), now(), now(), '{}', '{}')
on conflict (id) do nothing;

insert into public.profiles (user_id, display_name) values
  ('99990007-0000-0000-0000-00000000000a','H3 A'),
  ('99990007-0000-0000-0000-00000000000b','H3 B')
on conflict (user_id) do nothing;

insert into public.accounts (id, user_id, type, name, currency, balance_minor) values
  ('99990007-1000-0000-0000-0000000000a1','99990007-0000-0000-0000-00000000000a','bank','H3 Bank','INR',1000000),
  ('99990007-1000-0000-0000-0000000000b1','99990007-0000-0000-0000-00000000000b','bank','H3 B Bank','INR',1000000)
on conflict (id) do nothing;

insert into public.categories (id, user_id, name) values
  ('99990007-1500-0000-0000-0000000000a1','99990007-0000-0000-0000-00000000000a','H3 Category')
on conflict (id) do nothing;

insert into public.loans (id, user_id, name, loan_type, principal_minor, interest_rate_pct, currency,
  repayment_frequency, installment_amount_minor, next_payment_date, payment_account_id, outstanding_minor, status)
values
  ('99990007-4000-0000-0000-0000000000a1','99990007-0000-0000-0000-00000000000a','Legacy Loan','personal',
   500000, 12.5, 'INR', 'monthly', 50000, '2026-01-10', '99990007-1000-0000-0000-0000000000a1', 400000, 'active')
on conflict (id) do nothing;

-- One pending legacy command per blocked type, plus edge-state rows.
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values
  ('99990007-3000-0000-0000-000000000001','99990007-0000-0000-0000-00000000000a','spensa','createLoan',
    jsonb_build_object('name','New legacy loan','principalMinor',100000,'installmentAmountMinor',10000,
      'interestRatePct',12.5,'currency','INR','repaymentFrequency','monthly','nextPaymentDate','2026-02-01',
      'paymentAccountId','99990007-1000-0000-0000-0000000000a1'), '{}', 'pending', now() + interval '1 hour'),
  ('99990007-3000-0000-0000-000000000002','99990007-0000-0000-0000-00000000000a','spensa','updateLoan',
    jsonb_build_object('loanId','99990007-4000-0000-0000-0000000000a1','name','Renamed'), '{}', 'pending', now() + interval '1 hour'),
  ('99990007-3000-0000-0000-000000000003','99990007-0000-0000-0000-00000000000a','spensa','deleteLoan',
    jsonb_build_object('loanId','99990007-4000-0000-0000-0000000000a1'), '{}', 'pending', now() + interval '1 hour'),
  ('99990007-3000-0000-0000-000000000004','99990007-0000-0000-0000-00000000000a','spensa','markLoanPaid',
    jsonb_build_object('loanId','99990007-4000-0000-0000-0000000000a1',
      'paymentAccountId','99990007-1000-0000-0000-0000000000a1','amountMinor',50000,
      'categoryId','99990007-1500-0000-0000-0000000000a1','paidDate','2026-01-10','outstandingMinor',350000),
    '{}', 'pending', now() + interval '1 hour'),
  ('99990007-3000-0000-0000-000000000005','99990007-0000-0000-0000-00000000000a','spensa','updateProfile',
    jsonb_build_object('displayName','Contained User'), '{}', 'pending', now() + interval '1 hour'),
  ('99990007-3000-0000-0000-000000000006','99990007-0000-0000-0000-00000000000a','spensa','createLoan',
    jsonb_build_object('name','Cancelled loan','principalMinor',1,'installmentAmountMinor',1),
    '{}', 'cancelled', now() + interval '1 hour'),
  ('99990007-3000-0000-0000-000000000007','99990007-0000-0000-0000-00000000000a','spensa','createLoan',
    jsonb_build_object('name','Expired loan','principalMinor',1,'installmentAmountMinor',1),
    '{}', 'pending', now() - interval '1 hour'),
  ('99990007-3000-0000-0000-000000000008','99990007-0000-0000-0000-00000000000a','spensa','createLoan',
    jsonb_build_object('name','Historical loan','principalMinor',1,'installmentAmountMinor',1),
    '{}', 'confirmed', now() + interval '1 hour')
on conflict (id) do nothing;

-- ── Guard behavior for the four legacy commands ───────────────────────────

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990007-0000-0000-0000-00000000000a","role":"authenticated"}';

do $$
declare
  v_before_loan public.loans;
  v_after_loan public.loans;
  v_txns_before bigint;
  v_txns_after bigint;
  v_balance_before bigint;
  v_balance_after bigint;
  v_audit_before bigint;
  v_audit_after bigint;
  v_case record;
  v_msg text;
  v_state text;
  v_status text;
  v_confirmed timestamptz;
begin
  for v_case in
    select * from (values
      ('createLoan', '99990007-3000-0000-0000-000000000001'::uuid),
      ('updateLoan', '99990007-3000-0000-0000-000000000002'::uuid),
      ('deleteLoan', '99990007-3000-0000-0000-000000000003'::uuid),
      ('markLoanPaid', '99990007-3000-0000-0000-000000000004'::uuid)
    ) as t(command_type, confirmation_id)
  loop
    -- Per-branch snapshot: a compensating mutation (add then delete) would
    -- still be caught here.
    select * into v_before_loan from public.loans where id = '99990007-4000-0000-0000-0000000000a1';
    select count(*) into v_txns_before from public.transactions where user_id = '99990007-0000-0000-0000-00000000000a';
    select balance_minor into v_balance_before from public.accounts where id = '99990007-1000-0000-0000-0000000000a1';
    select count(*) into v_audit_before from public.audit_log where user_id = '99990007-0000-0000-0000-00000000000a';

    begin
      perform public.confirm_command('99990007-0000-0000-0000-00000000000a', v_case.confirmation_id, 'spensa');
      v_msg := 'ACCEPTED';
      v_state := '00000';
    exception when others then
      v_msg := sqlerrm;
      v_state := sqlstate;
    end;
    if v_msg <> 'unsupported_command_type' or v_state <> 'P0001' then
      raise exception 'FAILED: % expected unsupported_command_type/P0001, got %/%', v_case.command_type, v_msg, v_state;
    end if;

    select * into v_after_loan from public.loans where id = '99990007-4000-0000-0000-0000000000a1';
    select count(*) into v_txns_after from public.transactions where user_id = '99990007-0000-0000-0000-00000000000a';
    select balance_minor into v_balance_after from public.accounts where id = '99990007-1000-0000-0000-0000000000a1';
    select count(*) into v_audit_after from public.audit_log where user_id = '99990007-0000-0000-0000-00000000000a';
    select status::text, confirmed_at into v_status, v_confirmed
      from public.pending_confirmations where id = v_case.confirmation_id;

    if v_after_loan.name is distinct from v_before_loan.name
       or v_after_loan.outstanding_minor is distinct from v_before_loan.outstanding_minor
       or v_after_loan.next_payment_date is distinct from v_before_loan.next_payment_date
       or v_after_loan.status is distinct from v_before_loan.status
       or v_after_loan.deleted_at is distinct from v_before_loan.deleted_at
       or v_after_loan.updated_at is distinct from v_before_loan.updated_at then
      raise exception 'FAILED: % mutated the loan row', v_case.command_type;
    end if;
    if v_txns_after <> v_txns_before then raise exception 'FAILED: % created transactions', v_case.command_type; end if;
    if v_balance_after <> v_balance_before then raise exception 'FAILED: % changed the balance', v_case.command_type; end if;
    if v_audit_after <> v_audit_before then raise exception 'FAILED: % wrote audit rows', v_case.command_type; end if;
    if v_status <> 'pending' or v_confirmed is not null then
      raise exception 'FAILED: % mutated the pending row (% / %)', v_case.command_type, v_status, v_confirmed;
    end if;
    raise notice 'PASS: % rejected with no financial or pending-row mutation', v_case.command_type;
  end loop;

  -- Second attempt (retry/replay) must behave identically.
  begin
    perform public.confirm_command('99990007-0000-0000-0000-00000000000a', '99990007-3000-0000-0000-000000000004', 'spensa');
    v_msg := 'ACCEPTED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'unsupported_command_type' then raise exception 'FAILED: replay got %', v_msg; end if;
  raise notice 'PASS: replay rejected identically';

  -- Edge states: cancelled / expired / already confirmed are all rejected by
  -- the unconditional guard and keep their stored status.
  for v_case in
    select * from (values
      ('cancelled', '99990007-3000-0000-0000-000000000006'::uuid, 'cancelled'),
      ('expired',   '99990007-3000-0000-0000-000000000007'::uuid, 'pending'),
      ('confirmed', '99990007-3000-0000-0000-000000000008'::uuid, 'confirmed')
    ) as t(label, confirmation_id, expected_status)
  loop
    begin
      perform public.confirm_command('99990007-0000-0000-0000-00000000000a', v_case.confirmation_id, 'spensa');
      v_msg := 'ACCEPTED';
    exception when others then v_msg := sqlerrm;
    end;
    if v_msg <> 'unsupported_command_type' then raise exception 'FAILED: % got %', v_case.label, v_msg; end if;
    select status::text into v_status from public.pending_confirmations where id = v_case.confirmation_id;
    if v_status <> v_case.expected_status then
      raise exception 'FAILED: % row status changed to %', v_case.label, v_status;
    end if;
    raise notice 'PASS: % legacy command rejected with no row mutation', v_case.label;
  end loop;
end $$;

-- Unrelated command still works.
do $$
declare v_name text;
begin
  perform public.confirm_command('99990007-0000-0000-0000-00000000000a', '99990007-3000-0000-0000-000000000005', 'spensa');
  select display_name into v_name from public.profiles where user_id = '99990007-0000-0000-0000-00000000000a';
  if v_name <> 'Contained User' then raise exception 'FAILED: unrelated updateProfile did not execute (%)', v_name; end if;
  raise notice 'PASS: unrelated updateProfile still executes';
end $$;
reset role;

-- Cross-user attempt.
-- Reverse direction first: user A supplies user B's id for A's own proposal.
set local role authenticated;
set local request.jwt.claims = '{"sub":"99990007-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v_msg text; v_state text;
begin
  begin
    perform public.confirm_command('99990007-0000-0000-0000-00000000000b', '99990007-3000-0000-0000-000000000001', 'spensa');
    v_msg := 'ACCEPTED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_msg <> 'not_authorized' or v_state <> 'P0001' then
    raise exception 'FAILED: mismatched p_user_id got %/%', v_msg, v_state;
  end if;
  raise notice 'PASS: a user cannot supply another user id for their own proposal';
end $$;

set local request.jwt.claims = '{"sub":"99990007-0000-0000-0000-00000000000b","role":"authenticated"}';
do $$
declare v_msg text; v_state text;
begin
  begin
    perform public.confirm_command('99990007-0000-0000-0000-00000000000b', '99990007-3000-0000-0000-000000000001', 'spensa');
    v_msg := 'ACCEPTED'; v_state := '00000';
  exception when others then v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_msg <> 'confirmation_not_found' or v_state <> 'P0001' then
    raise exception 'FAILED: cross-user got %/%', v_msg, v_state;
  end if;
  raise notice 'PASS: cross-user confirmation is denied';
end $$;
reset role;

-- ── Delegate ACL (compensating control for the wrapper-only guard) ────────

do $$
declare
  v_role text;
  v_fn text;
  v_fn_name text;
  v_msg text;
  v_state text;
  v_catalog record;
begin
  foreach v_role in array array['anon','authenticated','service_role'] loop
    foreach v_fn in array array[
      'public.confirm_command_pre_settlement(uuid,uuid,audit_actor)',
      'public.confirm_command_pre_refund(uuid,uuid,audit_actor)'
    ] loop
      if has_function_privilege(v_role, v_fn, 'EXECUTE') then
        raise exception 'FAILED: % can execute %', v_role, v_fn;
      end if;
    end loop;
  end loop;
  raise notice 'PASS: delegates are not executable by anon, authenticated or service_role';

  -- Catalog-wide: no function containing a legacy loan command name may be
  -- executable by a client role. Covers future forwarding functions and
  -- grant formatting the static grep in the runner could miss.
  for v_catalog in
    select p.oid, p.oid::regprocedure::text as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and (p.prosrc like '%when ''createLoan''%' or p.prosrc like '%when ''updateLoan''%'
            or p.prosrc like '%when ''deleteLoan''%' or p.prosrc like '%when ''markLoanPaid''%')
  loop
    foreach v_role in array array['anon','authenticated','service_role'] loop
      if has_function_privilege(v_role, v_catalog.oid, 'EXECUTE') then
        raise exception 'FAILED: % can execute % which contains legacy loan commands', v_role, v_catalog.sig;
      end if;
    end loop;
  end loop;
  raise notice 'PASS: no legacy-loan-command function is executable by a client role';

  -- Documented residual: the trusted owner can still reach the body.
  if not has_function_privilege('postgres','public.confirm_command_pre_refund(uuid,uuid,audit_actor)','EXECUTE') then
    raise exception 'FAILED: expected the trusted postgres owner to retain EXECUTE';
  end if;
  raise notice 'DOCUMENTED RESIDUAL: postgres owner can execute the delegate';

  -- A direct client call must fail with a privilege error, not a data error.
  -- Both delegates are checked, not only the refund wrapper.
  foreach v_fn in array array[
    'public.confirm_command_pre_settlement(uuid,uuid,audit_actor)',
    'public.confirm_command_pre_refund(uuid,uuid,audit_actor)'
  ] loop
    v_fn_name := split_part(v_fn, '(', 1);
    perform set_config('role','authenticated', true);
    begin
      execute format('select %s(%L, %L, %L)', v_fn_name, gen_random_uuid(), gen_random_uuid(), 'spensa');
      v_msg := 'EXECUTED'; v_state := '00000';
    exception when insufficient_privilege then
      v_msg := 'denied'; v_state := sqlstate;
    when others then
      v_msg := sqlerrm; v_state := sqlstate;
    end;
    if v_msg <> 'denied' or v_state <> '42501' then
      raise exception 'FAILED: direct call to % got %/%', v_fn, v_msg, v_state;
    end if;
    raise notice 'PASS: direct call to % is denied (42501)', v_fn;
    perform set_config('role','postgres', true);
  end loop;
end $$;

-- ── MCP compatibility: service_role still has no EXECUTE ──────────────────

do $$
declare v_msg text; v_state text;
begin
  perform set_config('role','service_role', true);
  begin
    perform public.confirm_command('99990007-0000-0000-0000-00000000000a', '99990007-3000-0000-0000-000000000001', 'mcp');
    v_msg := 'EXECUTED'; v_state := '00000';
  exception when insufficient_privilege then
    v_msg := 'denied'; v_state := sqlstate;
  when others then
    v_msg := sqlerrm; v_state := sqlstate;
  end;
  if v_msg <> 'denied' or v_state <> '42501' then
    raise exception 'FAILED: service_role got %/%', v_msg, v_state;
  end if;
  raise notice 'PASS: service_role still cannot execute confirm_command (H2 intact)';
  perform set_config('role','postgres', true);
end $$;
