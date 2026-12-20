-- Regression assertions for C5: correct_account_balance must reject EPFO
-- accounts. EPFO balance corrections must go through correct_epfo_balance
-- which writes to the epfo_ledger_entries table (the Net Worth source).
--
-- Run after migration 20261220000005_correct_balance_restrict_to_bank_cash.sql.
-- Synthetic fixtures only; the whole run is rolled back.
--
-- T1: EPFO account rejected by correct_account_balance.
-- T2: Bank account accepted by correct_account_balance.
-- T3: Cash account accepted by correct_account_balance.
-- T4: EPFO correction via correct_epfo_balance creates a ledger entry.
-- T5: Net Worth for EPFO is ledger-derived (not from balance_minor).
-- T6: Generic correction does not reach EPFO even after T1 rejects it
--     (balance_minor unchanged, Net Worth unchanged).

begin;

do $$
declare
  v_a         uuid := '77777777-7777-4777-8777-777777777771';
  v_bank_id   uuid;
  v_cash_id   uuid;
  v_epfo_id   uuid;
  v_before    bigint;
  v_after     bigint;
  v_ledger    bigint;
  r           record;
begin
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_a, 'c5-a@spencare.test', '{}'::jsonb, now(), now(), now());

  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);

  -- Create test accounts directly (bypass RPC to keep test self-contained).
  insert into public.accounts (user_id, name, type, currency, balance_minor)
  values (v_a, 'Test Bank', 'bank', 'INR', 500000)
  returning id into v_bank_id;

  insert into public.accounts (user_id, name, type, currency, balance_minor)
  values (v_a, 'Test Cash', 'cash', 'INR', 200000)
  returning id into v_cash_id;

  insert into public.accounts (user_id, name, type, currency, balance_minor)
  values (v_a, 'Test EPFO', 'epfo', 'INR', 0)
  returning id into v_epfo_id;

  -- ── T1: EPFO rejected by correct_account_balance ────────────────────
  v_before := (select balance_minor from public.accounts where id = v_epfo_id);
  begin
    perform public.correct_account_balance(v_a, v_epfo_id, 999999, 'web');
    raise exception 'T1 FAIL: EPFO accepted by generic correction';
  exception when others then
    if sqlerrm not like '%account_type_not_eligible%' then raise; end if;
    raise notice 'T1 PASS: EPFO rejected by correct_account_balance';
  end;

  -- Verify balance_minor was not changed.
  v_after := (select balance_minor from public.accounts where id = v_epfo_id);
  if v_after <> v_before then
    raise exception 'T1 FAIL: EPFO balance_minor changed despite rejection (% -> %)', v_before, v_after;
  end if;
  raise notice 'T1b PASS: EPFO balance_minor unchanged after rejection';

  -- ── T2: Bank accepted by correct_account_balance ────────────────────
  perform public.correct_account_balance(v_a, v_bank_id, 600000, 'web');
  v_after := (select balance_minor from public.accounts where id = v_bank_id);
  if v_after <> 600000 then raise exception 'T2 FAIL: bank balance not updated (%)', v_after; end if;
  raise notice 'T2 PASS: bank account accepted by correct_account_balance';

  -- ── T3: Cash accepted by correct_account_balance ────────────────────
  perform public.correct_account_balance(v_a, v_cash_id, 300000, 'web');
  v_after := (select balance_minor from public.accounts where id = v_cash_id);
  if v_after <> 300000 then raise exception 'T3 FAIL: cash balance not updated (%)', v_after; end if;
  raise notice 'T3 PASS: cash account accepted by correct_account_balance';

  -- ── T4: EPFO correction via correct_epfo_balance creates ledger entry ─
  perform public.correct_epfo_balance(
    v_a, v_epfo_id, 150000, 'Opening balance adjustment',
    now(), 'web'
  );
  v_ledger := (
    select coalesce(sum(amount_minor), 0)
    from public.epfo_ledger_entries
    where account_id = v_epfo_id and user_id = v_a
  );
  if v_ledger <> 150000 then raise exception 'T4 FAIL: ledger total % (expected 150000)', v_ledger; end if;
  raise notice 'T4 PASS: correct_epfo_balance created ledger entry; total = 150000';

  -- ── T5: Net Worth for EPFO uses ledger, not balance_minor ─────────────
  -- Net Worth is derived by getEpfoBalance(listEpfoLedgerEntries(…)).totalMinor.
  -- The DB-level equivalent: SUM(epfo_ledger_entries.amount_minor) for the account.
  -- We assert:
  --   (a) the ledger sum equals 150000 (what Net Worth will return)
  --   (b) balance_minor is still 0 (what a broken generic correction would have set)
  --   (c) the two values diverge — proving correct_account_balance can NOT substitute
  --       for correct_epfo_balance in the Net Worth path.
  declare
    v_nw_equivalent bigint;
  begin
    select coalesce(sum(amount_minor), 0)
      into v_nw_equivalent
    from public.epfo_ledger_entries
    where account_id = v_epfo_id
      and user_id = v_a;

    v_before := (select balance_minor from public.accounts where id = v_epfo_id);

    if v_nw_equivalent <> 150000 then
      raise exception 'T5 FAIL: ledger-derived Net Worth equivalent = % (expected 150000)', v_nw_equivalent;
    end if;
    if v_before <> 0 then
      raise exception 'T5 FAIL: balance_minor = % (expected 0 — generic correction should not reach EPFO)', v_before;
    end if;
    if v_nw_equivalent = v_before then
      raise exception 'T5 FAIL: balance_minor and ledger total are equal (%) — divergence not demonstrated', v_nw_equivalent;
    end if;

    raise notice 'T5 PASS: Net Worth-equivalent (ledger sum) = %, balance_minor = % — divergence confirmed; correct_account_balance cannot silently corrupt EPFO Net Worth',
      v_nw_equivalent, v_before;
  end;

  -- ── T6: Confirm T1 did not leave any audit entry for the EPFO rejection ─
  perform 1 from public.audit_log
  where entity_id = v_epfo_id and action = 'correct_account_balance';
  if found then
    raise exception 'T6 FAIL: audit_log has an entry for a rejected EPFO correction';
  end if;
  raise notice 'T6 PASS: no audit_log entry written for the rejected EPFO correction';

  reset role;
end $$;

rollback;
