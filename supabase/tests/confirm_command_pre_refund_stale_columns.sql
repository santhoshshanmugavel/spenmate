-- pgTAP: confirm_command_pre_refund's five stale-column/stale-table branches
-- (createGoal, updateGoal, createBill, updateBill, revokeMcpSession).
--
-- Fix under test: supabase/migrations/20261227000003_fix_confirm_command_pre_refund_stale_columns.sql
--
-- Run (requires `npx supabase start` / the local Docker stack with migration
-- 20261227000003 applied):
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/confirm_command_pre_refund_stale_columns.sql
--
-- STATUS: RUN against the local Docker stack (supabase_db_spencare,
-- 127.0.0.1:54322) during this session. See the session report for the
-- actual pass/fail counts.
--
-- Conventions: synthetic fixtures only, fully rolled back (one outer
-- transaction, `rollback` at the end). Role switches use `set local role` +
-- `request.jwt.claims` via a pg_temp.as_user() helper, the same pattern as
-- supabase/tests/confirm_command_create_account_identity.sql and
-- supabase/tests/mcp_confirmation_source_authorization.sql. All calls go
-- through the public, user-facing confirm_command() RPC -- never
-- confirm_command_pre_refund or confirm_command_pre_settlement directly --
-- since both have NO EXECUTE grants to any role
-- (20261210130000_lockdown_refund_cc_definer_routines.sql) and are reachable
-- only through confirm_command's own internal delegation, which is also the
-- only real production path. Transfer and the other non-regression checks
-- use source = 'spensa' (not 'mcp') so they are not intercepted by the
-- unrelated MCP-source restriction added by 20261227000002.
--
-- Sentinel UUIDs use the fc prefix (f0-f9, fa, fb already used by other test
-- files; verified via
-- `grep -rhoE "'[0-9a-f]{2}[0-9a-f]{6}-0000-4000-8000" supabase/tests/*.sql`
-- before picking fc).
--
-- Coverage:
--   A  createGoal -- previously failed: column goals.target_minor does not
--      exist. Now inserts the real columns and lets status/term/
--      saved_amount_minor use their table defaults.
--   B  updateGoal -- same column fix, PLUS fundingAccountId as a newly
--      coalesce-updatable field (a second, separate bug beyond the column
--      names: the prior branch never referenced it at all).
--   C  revokeMcpSession -- previously failed: column mcp_sessions.updated_at
--      does not exist.
--   D  createBill -- previously inserted into the wrong table
--      (bill_predictions, which requires a not-null bill_definition_id and
--      has no merchant/currency/is_estimate/notes columns). Now calls the
--      existing create_bill(...) RPC against the real bill_definitions
--      table. D1 supplies initialExpectedDate (creates a bill_predictions
--      row too); D2 omits it (bill_definitions only -- degraded, not wrong).
--   E  updateBill -- previously updated bill_predictions (wrong table, wrong
--      columns). Now updates bill_definitions directly, matching
--      updateBillDefinition's column set.
--   F  Regression: the two confirmed-dead branches (acceptGmailCandidate,
--      rejectGmailCandidate) are byte-for-byte unchanged by this migration.
--   G  Non-regression: four neighboring, unaffected branches (transfer,
--      createAccount, createTransaction, createCategory) still work exactly
--      as before.
--   H  Cross-user funding_account_id ownership on createGoal/updateGoal --
--      AppSec-verified-live finding, fixed by
--      supabase/migrations/20261227000004_fix_confirm_command_goal_funding_account_ownership.sql.
--      Before that fix, a user could submit createGoal/updateGoal with
--      fundingAccountId set to another user's account id and have it
--      confirm successfully (goals.funding_account_id_fkey only checks the
--      account exists, not who owns it). H1-H3 and H6-H8 are the exact
--      adversarial cases verified live; H4-H5 and H9-H10 confirm the
--      legitimate same-user case still succeeds immediately after a
--      rejected cross-user attempt on the same command type (no lingering
--      corruption or stuck state from the rolled-back exception).

begin;
create extension if not exists pgtap with schema extensions;
select plan(59);

-- ── Fixtures ────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('fc000000-0000-4000-8000-000000000001', 'u1-confirm-pre-refund-stale-cols@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('fc000000-0000-4000-8000-000000000002', 'u2-confirm-pre-refund-stale-cols@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

insert into public.accounts (id, user_id, type, name, currency, balance_minor)
values
  ('fc100000-0000-4000-8000-000000000001', 'fc000000-0000-4000-8000-000000000001', 'cash', 'Funding Cash', 'INR', 500000),
  ('fc100000-0000-4000-8000-000000000002', 'fc000000-0000-4000-8000-000000000001', 'cash', 'Transfer To Cash', 'INR', 100000),
  ('fc100000-0000-4000-8000-000000000003', 'fc000000-0000-4000-8000-000000000001', 'cash', 'New Funding Account', 'INR', 200000),
  ('fc100000-0000-4000-8000-000000000004', 'fc000000-0000-4000-8000-000000000002', 'cash', 'U2 Cash', 'INR', 300000);

insert into public.categories (id, user_id, name)
values ('fc200000-0000-4000-8000-000000000001', 'fc000000-0000-4000-8000-000000000001', 'Confirm Fix Test Category');

-- ── A. createGoal -- real columns, defaults for the rest ─────────────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-000000000001', 'fc000000-0000-4000-8000-000000000001', 'spensa', 'createGoal',
  jsonb_build_object('name', 'A1 New Laptop', 'targetAmountMinor', 10000000, 'targetDate', '2027-06-01',
    'fundingAccountId', 'fc100000-0000-4000-8000-000000000001'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-000000000001'::uuid, 'spensa'::audit_actor);
$$, 'A1 createGoal confirms without error (previously failed: column goals.target_minor does not exist)');
reset role;
select is((select name from public.goals where user_id = 'fc000000-0000-4000-8000-000000000001' and name = 'A1 New Laptop'), 'A1 New Laptop', 'A2 goal created with the correct name');
select is((select target_amount_minor from public.goals where name = 'A1 New Laptop'), 10000000::bigint, 'A3 target_amount_minor stored correctly (not target_minor)');
select is((select funding_account_id from public.goals where name = 'A1 New Laptop'), 'fc100000-0000-4000-8000-000000000001'::uuid, 'A4 funding_account_id stored correctly');
select is((select status::text from public.goals where name = 'A1 New Laptop'), 'active', 'A5 status defaults to active (not set by the payload)');
select is((select term::text from public.goals where name = 'A1 New Laptop'), 'short', 'A6 term defaults to short');
select is((select saved_amount_minor from public.goals where name = 'A1 New Laptop'), 0::bigint, 'A7 saved_amount_minor defaults to 0');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-000000000001'), 'confirmed'::confirmation_status, 'A8 confirmation status is confirmed');

-- ── B. updateGoal -- real columns, PLUS fundingAccountId now updatable ───

insert into public.goals (id, user_id, name, target_amount_minor, target_date, funding_account_id)
values ('fc400000-0000-4000-8000-000000000001', 'fc000000-0000-4000-8000-000000000001', 'B0 Original Goal', 5000000, '2027-01-01', 'fc100000-0000-4000-8000-000000000001');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-000000000002', 'fc000000-0000-4000-8000-000000000001', 'spensa', 'updateGoal',
  jsonb_build_object('goalId', 'fc400000-0000-4000-8000-000000000001', 'name', 'B1 Renamed Goal',
    'targetAmountMinor', 7500000, 'fundingAccountId', 'fc100000-0000-4000-8000-000000000003'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-000000000002'::uuid, 'spensa'::audit_actor);
$$, 'B1 updateGoal confirms without error (previously failed: column goals.target_minor does not exist)');
reset role;
select is((select name from public.goals where id = 'fc400000-0000-4000-8000-000000000001'), 'B1 Renamed Goal', 'B2 name updated');
select is((select target_amount_minor from public.goals where id = 'fc400000-0000-4000-8000-000000000001'), 7500000::bigint, 'B3 target_amount_minor updated');
select is((select funding_account_id from public.goals where id = 'fc400000-0000-4000-8000-000000000001'), 'fc100000-0000-4000-8000-000000000003'::uuid, 'B4 funding_account_id updated -- the second, separate bug this fix also addresses');
select is((select target_date from public.goals where id = 'fc400000-0000-4000-8000-000000000001'), '2027-01-01'::date, 'B5 target_date left unchanged (coalesce -- not supplied in this payload)');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-000000000002'), 'confirmed'::confirmation_status, 'B6 confirmation status is confirmed');

-- ── C. revokeMcpSession -- mcp_sessions has no updated_at column ─────────

insert into public.mcp_sessions (id, user_id, client_name, token_hash, scopes)
values ('fc500000-0000-4000-8000-000000000001', 'fc000000-0000-4000-8000-000000000001', 'Test MCP Client', 'test-hash-123', array['read', 'write']);

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-000000000003', 'fc000000-0000-4000-8000-000000000001', 'web', 'revokeMcpSession',
  jsonb_build_object('sessionId', 'fc500000-0000-4000-8000-000000000001'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-000000000003'::uuid, 'web'::audit_actor);
$$, 'C1 revokeMcpSession confirms without error (previously failed: column mcp_sessions.updated_at does not exist)');
reset role;
select isnt((select revoked_at from public.mcp_sessions where id = 'fc500000-0000-4000-8000-000000000001'), null::timestamptz, 'C2 mcp_session revoked_at is set');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-000000000003'), 'confirmed'::confirmation_status, 'C3 confirmation status is confirmed');

-- ── D. createBill -- real table via create_bill(), not bill_predictions ──

-- D1: with initialExpectedDate -- also creates a bill_predictions row.
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-000000000004', 'fc000000-0000-4000-8000-000000000001', 'mcp', 'createBill',
  jsonb_build_object('merchantPattern', 'D1 Netflix', 'recurrenceInterval', 'monthly', 'expectedAmountMinor', 49900,
    'categoryId', 'fc200000-0000-4000-8000-000000000001', 'initialExpectedDate', '2027-01-15'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-000000000004'::uuid, 'mcp'::audit_actor);
$$, 'D1a createBill confirms without error (previously inserted into bill_predictions, which requires a not-null bill_definition_id)');
reset role;
select is((select recurrence_interval::text from public.bill_definitions where merchant_pattern = 'D1 Netflix' and user_id = 'fc000000-0000-4000-8000-000000000001'), 'monthly', 'D1b bill_definitions row created with the correct recurrence_interval');
select is((select expected_amount_minor from public.bill_definitions where merchant_pattern = 'D1 Netflix'), 49900::bigint, 'D1c bill_definitions row has the correct expected_amount_minor');
select is((select category_id from public.bill_definitions where merchant_pattern = 'D1 Netflix'), 'fc200000-0000-4000-8000-000000000001'::uuid, 'D1d bill_definitions row has the correct category_id');
select is((select count(*)::int from public.bill_predictions bp join public.bill_definitions bd on bd.id = bp.bill_definition_id where bd.merchant_pattern = 'D1 Netflix' and bp.expected_date = '2027-01-15'), 1, 'D1e a bill_predictions row was created for the supplied initialExpectedDate');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-000000000004'), 'confirmed'::confirmation_status, 'D1f confirmation status is confirmed');

-- D2: without initialExpectedDate -- bill_definitions only, degraded not wrong.
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-000000000005', 'fc000000-0000-4000-8000-000000000001', 'mcp', 'createBill',
  jsonb_build_object('merchantPattern', 'D2 Spotify', 'recurrenceInterval', 'weekly', 'expectedAmountMinor', 19900),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-000000000005'::uuid, 'mcp'::audit_actor);
$$, 'D2a createBill without initialExpectedDate still confirms without error');
reset role;
select is((select count(*)::int from public.bill_definitions where merchant_pattern = 'D2 Spotify' and user_id = 'fc000000-0000-4000-8000-000000000001'), 1, 'D2b bill_definitions row was created');
select is((select count(*)::int from public.bill_predictions bp join public.bill_definitions bd on bd.id = bp.bill_definition_id where bd.merchant_pattern = 'D2 Spotify'), 0, 'D2c no bill_predictions row was created -- degraded, not wrong, matching create_bill''s own behavior');

-- ── E. updateBill -- updates bill_definitions directly ───────────────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-000000000006', 'fc000000-0000-4000-8000-000000000001', 'mcp', 'updateBill',
  jsonb_build_object(
    'billId', (select id from public.bill_definitions where merchant_pattern = 'D1 Netflix' and user_id = 'fc000000-0000-4000-8000-000000000001'),
    'merchantPattern', 'E1 Netflix Premium', 'expectedAmountMinor', 59900
  ),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-000000000006'::uuid, 'mcp'::audit_actor);
$$, 'E1 updateBill confirms without error (previously updated bill_predictions, the wrong table)');
reset role;
select is((select merchant_pattern from public.bill_definitions where merchant_pattern = 'E1 Netflix Premium'), 'E1 Netflix Premium', 'E2 merchant_pattern updated');
select is((select expected_amount_minor from public.bill_definitions where merchant_pattern = 'E1 Netflix Premium'), 59900::bigint, 'E3 expected_amount_minor updated');
select is((select recurrence_interval::text from public.bill_definitions where merchant_pattern = 'E1 Netflix Premium'), 'monthly', 'E4 recurrence_interval left unchanged (coalesce -- not supplied in this payload)');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-000000000006'), 'confirmed'::confirmation_status, 'E5 confirmation status is confirmed');

-- ── F. Regression: the two dead branches are byte-for-byte unchanged ─────
-- acceptGmailCandidate / rejectGmailCandidate are confirmed unreachable (no
-- code anywhere creates a pending_confirmations row with either command_type
-- as a string literal -- the real Gmail accept/reject path calls the
-- identically-named domain functions directly, never through
-- confirm_command) and were deliberately left untouched by the migration
-- under test. These checks assert that literally, against the exact text
-- these two branches have carried since 20261128000003_fix_budget_confirm_command.sql.

select ok(
  strpos(
    pg_get_functiondef('public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure),
    $acc$    when 'acceptGmailCandidate' then
      select * into v_candidate from gmail_financial_candidates
        where id = (v_payload->>'candidateId')::uuid and user_id = p_user_id;
      if not found then raise exception 'record_not_found'; end if;
      v_txn := create_transaction(
        p_user_id    => p_user_id,
        p_account_id => (v_payload->>'accountId')::uuid,
        p_type       => (v_candidate.parsed_amount > 0)::int::text::transaction_type,
        p_amount_minor => abs(v_candidate.parsed_amount),
        p_category_id => (v_payload->>'categoryId')::uuid,
        p_occurred_at => v_candidate.email_date,
        p_merchant    => v_candidate.merchant_name,
        p_description => null,
        p_actor       => p_actor
      );
      update gmail_financial_candidates
        set status = 'accepted', reviewed_at = now()
        where id = v_candidate.id;
      v_result := to_jsonb(v_txn);
$acc$
  ) > 0,
  'F1 acceptGmailCandidate branch is byte-for-byte unchanged (still the pre-existing, unreachable dead code)'
);

select ok(
  strpos(
    pg_get_functiondef('public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure),
    $rej$    when 'rejectGmailCandidate' then
      update gmail_financial_candidates
        set status = 'rejected', reviewed_at = now()
        where id = (v_payload->>'candidateId')::uuid and user_id = p_user_id;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('rejected', true);
$rej$
  ) > 0,
  'F2 rejectGmailCandidate branch is byte-for-byte unchanged (still the pre-existing, unreachable dead code)'
);

-- ── G. Non-regression: neighboring, unaffected branches ──────────────────

-- G1: transfer (source = 'spensa' -- 'mcp' is intercepted by an unrelated fix)
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-000000000007', 'fc000000-0000-4000-8000-000000000001', 'spensa', 'transfer',
  jsonb_build_object('fromAccountId', 'fc100000-0000-4000-8000-000000000001', 'toAccountId', 'fc100000-0000-4000-8000-000000000002',
    'amountMinor', 15000, 'occurredAt', '2026-12-27T09:00:00+05:30'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-000000000007'::uuid, 'spensa'::audit_actor);
$$, 'G1a transfer still confirms without error (non-regression)');
reset role;
select is((select balance_minor from public.accounts where id = 'fc100000-0000-4000-8000-000000000001'), 485000::bigint, 'G1b from-account debited correctly');
select is((select balance_minor from public.accounts where id = 'fc100000-0000-4000-8000-000000000002'), 115000::bigint, 'G1c to-account credited correctly');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-000000000007'), 'confirmed'::confirmation_status, 'G1d confirmation status is confirmed');

-- G2: createAccount
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-000000000008', 'fc000000-0000-4000-8000-000000000001', 'spensa', 'createAccount',
  jsonb_build_object('name', 'G2 New Cash', 'type', 'cash', 'currency', 'INR', 'balanceMinor', 30000),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-000000000008'::uuid, 'spensa'::audit_actor);
$$, 'G2a createAccount still confirms without error (non-regression)');
reset role;
select is((select type::text from public.accounts where user_id = 'fc000000-0000-4000-8000-000000000001' and name = 'G2 New Cash'), 'cash', 'G2b account created with the correct type');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-000000000008'), 'confirmed'::confirmation_status, 'G2c confirmation status is confirmed');

-- G3: createTransaction
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-000000000009', 'fc000000-0000-4000-8000-000000000001', 'spensa', 'createTransaction',
  jsonb_build_object('accountId', 'fc100000-0000-4000-8000-000000000001', 'type', 'expense', 'amountMinor', 2500,
    'categoryId', 'fc200000-0000-4000-8000-000000000001', 'occurredAt', '2026-12-27T10:00:00+05:30', 'merchant', 'G3 Test Merchant'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-000000000009'::uuid, 'spensa'::audit_actor);
$$, 'G3a createTransaction still confirms without error (non-regression)');
reset role;
select is((select count(*)::int from public.transactions where account_id = 'fc100000-0000-4000-8000-000000000001' and merchant = 'G3 Test Merchant'), 1, 'G3b expense transaction was created');
select is((select balance_minor from public.accounts where id = 'fc100000-0000-4000-8000-000000000001'), 482500::bigint, 'G3c account balance debited by the expense (485000 after G1, minus 2500)');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-000000000009'), 'confirmed'::confirmation_status, 'G3d confirmation status is confirmed');

-- G4: createCategory
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-00000000000a', 'fc000000-0000-4000-8000-000000000001', 'spensa', 'createCategory',
  jsonb_build_object('name', 'G4 New Category', 'icon', 'shopping-cart'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-00000000000a'::uuid, 'spensa'::audit_actor);
$$, 'G4a createCategory still confirms without error (non-regression)');
reset role;
select is((select count(*)::int from public.categories where user_id = 'fc000000-0000-4000-8000-000000000001' and name = 'G4 New Category'), 1, 'G4b category was created');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-00000000000a'), 'confirmed'::confirmation_status, 'G4c confirmation status is confirmed');

-- ── H. Cross-user funding_account_id ownership (AppSec live finding) ────
-- H1-H3: createGoal with fundingAccountId pointing at user2's account.

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-00000000000b', 'fc000000-0000-4000-8000-000000000001', 'spensa', 'createGoal',
  jsonb_build_object('name', 'H1 Stolen Funding Goal', 'targetAmountMinor', 10000000, 'targetDate', '2027-06-01',
    'fundingAccountId', 'fc100000-0000-4000-8000-000000000004'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-00000000000b'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'account_not_eligible', 'H1 createGoal with another user''s fundingAccountId is rejected (the exact AppSec-verified-live cross-user gap)');
reset role;
select is((select count(*)::int from public.goals where user_id = 'fc000000-0000-4000-8000-000000000001' and name = 'H1 Stolen Funding Goal'), 0, 'H2 no goal was created for the rejected cross-user attempt');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-00000000000b'), 'pending'::confirmation_status, 'H3 the rejected confirmation reverts to pending, not left confirmed');

-- H4-H5: the legitimate same-user case still succeeds right after the
-- rejected cross-user attempt -- no lingering corruption or stuck state.

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-00000000000c', 'fc000000-0000-4000-8000-000000000001', 'spensa', 'createGoal',
  jsonb_build_object('name', 'H4 Own Funding Goal', 'targetAmountMinor', 8000000, 'targetDate', '2027-07-01',
    'fundingAccountId', 'fc100000-0000-4000-8000-000000000001'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-00000000000c'::uuid, 'spensa'::audit_actor);
$$, 'H4 createGoal with the user''s own fundingAccountId still confirms without error (non-regression)');
reset role;
select is((select funding_account_id from public.goals where name = 'H4 Own Funding Goal'), 'fc100000-0000-4000-8000-000000000001'::uuid, 'H5a funding_account_id stored correctly for the legitimate same-user case');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-00000000000c'), 'confirmed'::confirmation_status, 'H5b confirmation status is confirmed');

-- H6-H8: updateGoal with fundingAccountId pointing at user2's account,
-- targeting user1's own goal (the earlier B section's goal).

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-00000000000d', 'fc000000-0000-4000-8000-000000000001', 'spensa', 'updateGoal',
  jsonb_build_object('goalId', 'fc400000-0000-4000-8000-000000000001', 'fundingAccountId', 'fc100000-0000-4000-8000-000000000004'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-00000000000d'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'account_not_eligible', 'H6 updateGoal with another user''s fundingAccountId is rejected (the exact AppSec-verified-live cross-user gap)');
reset role;
select is((select funding_account_id from public.goals where id = 'fc400000-0000-4000-8000-000000000001'), 'fc100000-0000-4000-8000-000000000003'::uuid, 'H7 funding_account_id is untouched by the rejected cross-user update (still the value B4 set)');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-00000000000d'), 'pending'::confirmation_status, 'H8 the rejected confirmation reverts to pending, not left confirmed');

-- H9-H10: the legitimate same-user case still succeeds right after the
-- rejected cross-user attempt, on the same goal.

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fc300000-0000-4000-8000-00000000000e', 'fc000000-0000-4000-8000-000000000001', 'spensa', 'updateGoal',
  jsonb_build_object('goalId', 'fc400000-0000-4000-8000-000000000001', 'fundingAccountId', 'fc100000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fc000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fc000000-0000-4000-8000-000000000001'::uuid, 'fc300000-0000-4000-8000-00000000000e'::uuid, 'spensa'::audit_actor);
$$, 'H9 updateGoal with the user''s own fundingAccountId still confirms without error (non-regression)');
reset role;
select is((select funding_account_id from public.goals where id = 'fc400000-0000-4000-8000-000000000001'), 'fc100000-0000-4000-8000-000000000002'::uuid, 'H10a funding_account_id updated correctly for the legitimate same-user case');
select is((select status from public.pending_confirmations where id = 'fc300000-0000-4000-8000-00000000000e'), 'confirmed'::confirmation_status, 'H10b confirmation status is confirmed');

select * from finish();
rollback;
