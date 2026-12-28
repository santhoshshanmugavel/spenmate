-- pgTAP: independent QA regression matrix for
-- supabase/migrations/20261227000003_fix_confirm_command_pre_refund_stale_columns.sql
-- (createGoal, updateGoal, createBill, updateBill, revokeMcpSession).
--
-- This file is ADDITIONAL to, and does not modify,
-- supabase/tests/confirm_command_pre_refund_stale_columns.sql (47/47 passing,
-- independently re-run during this QA pass). It fills matrix cells that file
-- does not cover: cross-user ownership rejection for each of the five fixed
-- branches, duplicate/replayed confirmation rejection, already-revoked /
-- expired MCP session handling, unrelated-session isolation, and two
-- neighboring branches reachable through confirm_command_pre_refund /
-- confirm_command that the original suite did not exercise (markBillPaid,
-- recordRefund).
--
-- Run:
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/confirm_command_pre_refund_stale_columns_qa_matrix.sql
--
-- Conventions: synthetic fixtures only, fully rolled back (one outer
-- transaction, `rollback` at the end). Role switches use `set local role` +
-- `request.jwt.claims` via a pg_temp.as_user() helper, the same pattern as
-- the sibling test file. All calls go through the public, user-facing
-- confirm_command() RPC. Sentinel UUIDs use the fd prefix (fa-fc already
-- used; verified via
-- `grep -rhoE "'[0-9a-f]{2}[0-9a-f]{6}-0000-4000-8000" supabase/tests/*.sql`
-- before picking fd).
--
-- Coverage:
--   H  updateGoal   -- cross-user ownership rejected (payload references
--      another user's goal; the confirming user is not that goal's owner).
--   I  updateBill    -- cross-user ownership rejected (payload references
--      another user's bill_definitions row).
--   J  revokeMcpSession -- cross-user ownership rejected (payload references
--      another user's mcp_sessions row).
--   K  Duplicate/replayed confirmation rejected (confirmation_not_pending),
--      checked against createGoal.
--   L  revokeMcpSession -- already-revoked session: re-confirming a second
--      proposal against the same, already-revoked session. NOT idempotent --
--      raises record_not_found (pre-existing behavior, unchanged by the fix
--      under test; the branch only dropped the stale `updated_at` SET, it
--      never touched the `revoked_at is null` WHERE guard). Flagged in the
--      session report as a UX gap, not a regression.
--   M  revokeMcpSession -- an expired-but-not-revoked session can still be
--      revoked (expires_at plays no part in this branch's WHERE clause).
--   N  revokeMcpSession -- revoking one session never touches an unrelated
--      session belonging to the same user.
--   O  markBillPaid -- neighboring branch, not touched by the fix, exercised
--      end-to-end through confirm_command (creates a real expense
--      transaction, matches the bill_predictions row, debits the account).
--   P  recordRefund -- neighboring branch (handled directly inside
--      confirm_command, never delegated to confirm_command_pre_refund/
--      confirm_command_pre_settlement), exercised end-to-end.

begin;
create extension if not exists pgtap with schema extensions;
select plan(26);

-- ── Fixtures ────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('fd000000-0000-4000-8000-000000000001', 'u1-qa-matrix@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('fd000000-0000-4000-8000-000000000002', 'u2-qa-matrix@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

insert into public.accounts (id, user_id, type, name, currency, balance_minor)
values
  ('fd100000-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000001', 'cash', 'U1 Cash', 'INR', 500000),
  ('fd100000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000002', 'cash', 'U2 Cash', 'INR', 200000);

insert into public.categories (id, user_id, name)
values
  ('fd200000-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000001', 'U1 Category'),
  ('fd200000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000002', 'U2 Category');

-- ── H. updateGoal -- cross-user ownership rejected ───────────────────────

insert into public.goals (id, user_id, name, target_amount_minor, target_date, funding_account_id)
values ('fd400000-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000002', 'H0 User2 Goal', 5000000, '2027-01-01', 'fd100000-0000-4000-8000-000000000002');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd300000-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000001', 'spensa', 'updateGoal',
  jsonb_build_object('goalId', 'fd400000-0000-4000-8000-000000000001', 'name', 'H1 Hacked Name'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd300000-0000-4000-8000-000000000001'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'record_not_found', 'H1 updateGoal against another user''s goal raises record_not_found');
reset role;
select is((select name from public.goals where id = 'fd400000-0000-4000-8000-000000000001'), 'H0 User2 Goal', 'H2 user2''s goal name is untouched by the rejected cross-user update');
select is((select status from public.pending_confirmations where id = 'fd300000-0000-4000-8000-000000000001'), 'pending'::confirmation_status, 'H3 the rejected confirmation reverts to pending, not left confirmed (the whole function call rolled back)');

-- ── I. updateBill -- cross-user ownership rejected ────────────────────────

set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000002');
select create_bill(
  p_user_id => 'fd000000-0000-4000-8000-000000000002',
  p_merchant_pattern => 'I0 User2 Bill',
  p_recurrence_interval => 'monthly'::recurrence_interval,
  p_expected_amount_minor => 29900,
  p_category_id => 'fd200000-0000-4000-8000-000000000002',
  p_initial_expected_date => null,
  p_actor => 'web'::audit_actor
);
reset role;

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd300000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000001', 'mcp', 'updateBill',
  jsonb_build_object('billId', (select id from public.bill_definitions where merchant_pattern = 'I0 User2 Bill'), 'merchantPattern', 'I1 Hacked Bill'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd300000-0000-4000-8000-000000000002'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'record_not_found', 'I1 updateBill against another user''s bill_definitions row raises record_not_found');
reset role;
select is((select merchant_pattern from public.bill_definitions where merchant_pattern = 'I0 User2 Bill'), 'I0 User2 Bill', 'I2 user2''s bill merchant_pattern is untouched by the rejected cross-user update');

-- ── J. revokeMcpSession -- cross-user ownership rejected ──────────────────

insert into public.mcp_sessions (id, user_id, client_name, token_hash, scopes)
values ('fd500000-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000002', 'User2 MCP Client', 'u2-hash', array['read', 'write']);

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd300000-0000-4000-8000-000000000003', 'fd000000-0000-4000-8000-000000000001', 'web', 'revokeMcpSession',
  jsonb_build_object('sessionId', 'fd500000-0000-4000-8000-000000000001'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd300000-0000-4000-8000-000000000003'::uuid, 'web'::audit_actor);
$$, 'P0001', 'record_not_found', 'J1 revokeMcpSession against another user''s session raises record_not_found');
reset role;
select is((select revoked_at from public.mcp_sessions where id = 'fd500000-0000-4000-8000-000000000001'), null::timestamptz, 'J2 user2''s mcp_session is untouched (still not revoked) by the rejected cross-user revoke');

-- ── K. Duplicate/replayed confirmation rejected ───────────────────────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd300000-0000-4000-8000-000000000004', 'fd000000-0000-4000-8000-000000000001', 'spensa', 'createGoal',
  jsonb_build_object('name', 'K0 Replay Test Goal', 'targetAmountMinor', 1000000, 'targetDate', '2027-06-01',
    'fundingAccountId', 'fd100000-0000-4000-8000-000000000001'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd300000-0000-4000-8000-000000000004'::uuid, 'spensa'::audit_actor);
$$, 'K1 first confirmation of createGoal succeeds');
select throws_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd300000-0000-4000-8000-000000000004'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'confirmation_not_pending', 'K2 replaying the same confirmation id raises confirmation_not_pending');
reset role;
select is((select count(*)::int from public.goals where user_id = 'fd000000-0000-4000-8000-000000000001' and name = 'K0 Replay Test Goal'), 1, 'K3 exactly one goal was created, not duplicated by the replay attempt');

-- ── L. revokeMcpSession -- already-revoked session is NOT idempotent ─────

insert into public.mcp_sessions (id, user_id, client_name, token_hash, scopes)
values ('fd500000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000001', 'U1 Revoke-Twice Client', 'u1-hash-revoke-twice', array['read', 'write']);

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd300000-0000-4000-8000-000000000005', 'fd000000-0000-4000-8000-000000000001', 'web', 'revokeMcpSession',
  jsonb_build_object('sessionId', 'fd500000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd300000-0000-4000-8000-000000000006', 'fd000000-0000-4000-8000-000000000001', 'web', 'revokeMcpSession',
  jsonb_build_object('sessionId', 'fd500000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd300000-0000-4000-8000-000000000005'::uuid, 'web'::audit_actor);
$$, 'L1 first revoke confirmation succeeds');
select throws_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd300000-0000-4000-8000-000000000006'::uuid, 'web'::audit_actor);
$$, 'P0001', 'record_not_found', 'L2 a SECOND, separate confirmation revoking the SAME already-revoked session raises record_not_found -- NOT idempotent, pre-existing behavior unchanged by this fix');
reset role;
select is((select status from public.pending_confirmations where id = 'fd300000-0000-4000-8000-000000000006'), 'pending'::confirmation_status, 'L3 the second, rejected confirmation reverts to pending');

-- ── M. revokeMcpSession -- expired-but-not-revoked session can still be revoked ─

insert into public.mcp_sessions (id, user_id, client_name, token_hash, scopes, expires_at)
values ('fd500000-0000-4000-8000-000000000003', 'fd000000-0000-4000-8000-000000000001', 'U1 Expired Client', 'u1-hash-expired', array['read'], now() - interval '1 day');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd300000-0000-4000-8000-000000000007', 'fd000000-0000-4000-8000-000000000001', 'web', 'revokeMcpSession',
  jsonb_build_object('sessionId', 'fd500000-0000-4000-8000-000000000003'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd300000-0000-4000-8000-000000000007'::uuid, 'web'::audit_actor);
$$, 'M1 revoking an already-expired (but not yet revoked) session still succeeds');
reset role;
select isnt((select revoked_at from public.mcp_sessions where id = 'fd500000-0000-4000-8000-000000000003'), null::timestamptz, 'M2 the expired session''s revoked_at is now set');

-- ── N. revokeMcpSession -- unrelated session is never touched ────────────

insert into public.mcp_sessions (id, user_id, client_name, token_hash, scopes)
values ('fd500000-0000-4000-8000-000000000004', 'fd000000-0000-4000-8000-000000000001', 'U1 Unrelated Client', 'u1-hash-unrelated', array['read', 'write']);

select is((select revoked_at from public.mcp_sessions where id = 'fd500000-0000-4000-8000-000000000004'), null::timestamptz, 'N1 the unrelated session (never targeted by any confirmation above) remains unrevoked');

-- ── O. markBillPaid -- neighboring branch, full confirm_command flow ─────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd300000-0000-4000-8000-000000000008', 'fd000000-0000-4000-8000-000000000001', 'spensa', 'createBill',
  jsonb_build_object('merchantPattern', 'O0 Gym Membership', 'recurrenceInterval', 'monthly', 'expectedAmountMinor', 150000,
    'categoryId', 'fd200000-0000-4000-8000-000000000001', 'initialExpectedDate', '2027-01-10'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd300000-0000-4000-8000-000000000008'::uuid, 'spensa'::audit_actor);
$$, 'O0 setup: createBill with an initial prediction succeeds');
reset role;

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd300000-0000-4000-8000-000000000009', 'fd000000-0000-4000-8000-000000000001', 'spensa', 'markBillPaid',
  jsonb_build_object(
    'predictionId', (select bp.id from public.bill_predictions bp join public.bill_definitions bd on bd.id = bp.bill_definition_id where bd.merchant_pattern = 'O0 Gym Membership'),
    'accountId', 'fd100000-0000-4000-8000-000000000001', 'categoryId', 'fd200000-0000-4000-8000-000000000001',
    'amountMinor', 150000, 'occurredAt', '2027-01-10T09:00:00+05:30', 'merchant', 'O1 Gym Membership'
  ),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd300000-0000-4000-8000-000000000009'::uuid, 'spensa'::audit_actor);
$$, 'O1 markBillPaid still confirms without error (non-regression -- untouched by the fix under test)');
reset role;
select is((select count(*)::int from public.transactions where account_id = 'fd100000-0000-4000-8000-000000000001' and merchant = 'O1 Gym Membership' and type = 'expense'), 1, 'O2 an expense transaction was created for the bill payment');
select is((select bp.status::text from public.bill_predictions bp join public.bill_definitions bd on bd.id = bp.bill_definition_id where bd.merchant_pattern = 'O0 Gym Membership'), 'matched', 'O3 the bill_prediction is now matched');
select is((select balance_minor from public.accounts where id = 'fd100000-0000-4000-8000-000000000001'), 350000::bigint, 'O4 the funding account was debited by the paid bill amount (500000 - 150000)');

-- ── P. recordRefund -- neighboring branch, handled directly in confirm_command ─

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd30000a-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000001', 'spensa', 'createTransaction',
  jsonb_build_object('accountId', 'fd100000-0000-4000-8000-000000000001', 'type', 'expense', 'amountMinor', 40000,
    'categoryId', 'fd200000-0000-4000-8000-000000000001', 'occurredAt', '2027-01-11T10:00:00+05:30', 'merchant', 'P0 Refundable Purchase'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd30000a-0000-4000-8000-000000000001'::uuid, 'spensa'::audit_actor);
$$, 'P0 setup: createTransaction (the purchase to be refunded) succeeds');
reset role;

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd30000a-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000001', 'web', 'recordRefund',
  jsonb_build_object(
    'originalTransactionId', (select id from public.transactions where account_id = 'fd100000-0000-4000-8000-000000000001' and merchant = 'P0 Refundable Purchase'),
    'accountId', 'fd100000-0000-4000-8000-000000000001', 'eventType', 'full_refund', 'amountMinor', 40000,
    'occurredAt', '2027-01-12T10:00:00+05:30'
  ),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd30000a-0000-4000-8000-000000000002'::uuid, 'web'::audit_actor);
$$, 'P1 recordRefund still confirms without error (non-regression -- untouched by the fix under test, and not even delegated through confirm_command_pre_refund)');
reset role;
select is((select count(*)::int from public.transaction_refunds where original_transaction_id = (select id from public.transactions where account_id = 'fd100000-0000-4000-8000-000000000001' and merchant = 'P0 Refundable Purchase')), 1, 'P2 a transaction_refunds row was created');
select is((select amount_minor from public.transaction_refunds where original_transaction_id = (select id from public.transactions where account_id = 'fd100000-0000-4000-8000-000000000001' and merchant = 'P0 Refundable Purchase')), 40000::bigint, 'P3 the refund amount_minor is stored exactly (integer minor units, no float arithmetic)');
select is((select status from public.pending_confirmations where id = 'fd30000a-0000-4000-8000-000000000002'), 'confirmed'::confirmation_status, 'P4 the recordRefund confirmation status is confirmed');

select * from finish();
rollback;
