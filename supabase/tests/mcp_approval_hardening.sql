-- A2b1 MCP approval hardening tests. Disposable local database only.
-- Run after `supabase db reset`:
--   docker exec -i supabase_db_spencare psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres \
--     < supabase/tests/mcp_approval_hardening.sql
-- Everything happens in one transaction and is rolled back.
\set ON_ERROR_STOP on
begin;

-- ============================================================
-- Fixtures (as postgres)
-- ============================================================
insert into auth.users (id) values
  ('11111111-1111-1111-1111-111111111111'),
  ('22222222-2222-2222-2222-222222222222'),
  ('33333333-3333-3333-3333-333333333333');

insert into public.mcp_sessions (id, user_id, client_name, token_hash, scopes, expires_at, revoked_at) values
  ('a0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'QA rw', 'qa-hash-1', array['read','write'], now() + interval '1 day', null),
  ('a0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'QA read-only', 'qa-hash-2', array['read'], now() + interval '1 day', null),
  ('a0000000-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', 'QA other user', 'qa-hash-3', array['read','write'], now() + interval '1 day', null),
  ('a0000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'QA revoked', 'qa-hash-4', array['write'], now() + interval '1 day', now()),
  ('a0000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'QA expired', 'qa-hash-5', array['write'], now() - interval '1 day', null),
  ('a0000000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'QA rw 2', 'qa-hash-6', array['read','write'], now() + interval '1 day', null),
  ('a0000000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 'QA executor revoked', 'qa-hash-7', array['read','write'], now() + interval '1 day', null),
  ('a0000000-0000-0000-0000-000000000008', '11111111-1111-1111-1111-111111111111', 'QA executor downgraded', 'qa-hash-8', array['read','write'], now() + interval '1 day', null),
  ('a0000000-0000-0000-0000-000000000009', '33333333-3333-3333-3333-333333333333', 'QA account deletion', 'qa-hash-9', array['read','write'], now() + interval '1 day', null);

insert into public.accounts (id, user_id, type, name, currency, balance_minor)
values ('b0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'bank', 'QA bank', 'INR', 1000000);
insert into public.categories (id, user_id, name, is_system)
values ('c0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'QA category', false);

-- One canonical approvable payload.
-- P = {"accountId":"b...1","type":"expense","amountMinor":1234,
--      "categoryId":"c...1","occurredAt":"2026-12-17T10:00:00+05:30",
--      "merchant":"QA merchant","description":"QA approval"}

insert into public.pending_confirmations
  (id, user_id, source, command_type, payload, preview, status, expires_at, session_id) values
  -- mint success + duplicate
  ('d0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction',
   '{"accountId":"b0000000-0000-0000-0000-000000000001","type":"expense","amountMinor":1234,"categoryId":"c0000000-0000-0000-0000-000000000001","occurredAt":"2026-12-17T10:00:00+05:30","merchant":"QA merchant","description":"QA approval"}',
   '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- payload mismatch
  ('d0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":2}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- rebinding
  ('d0000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":3}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- null session
  ('d0000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":4}', '{}', 'pending', now() + interval '1 hour', null),
  -- other user's proposal
  ('d0000000-0000-0000-0000-000000000005', '22222222-2222-2222-2222-222222222222', 'mcp', 'createTransaction', '{"qa":5}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000003'),
  -- session owned by another user
  ('d0000000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":6}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000003'),
  -- read-only session
  ('d0000000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":7}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000002'),
  -- revoked session
  ('d0000000-0000-0000-0000-000000000008', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":8}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000004'),
  -- expired session
  ('d0000000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":9}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000005'),
  -- expired proposal
  ('d0000000-0000-0000-0000-000000000010', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":10}', '{}', 'pending', now() - interval '1 second', 'a0000000-0000-0000-0000-000000000001'),
  -- allowlist: transfer
  ('d0000000-0000-0000-0000-000000000011', '11111111-1111-1111-1111-111111111111', 'mcp', 'transfer', '{"qa":11}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- allowlist: createBudget
  ('d0000000-0000-0000-0000-000000000012', '11111111-1111-1111-1111-111111111111', 'mcp', 'createBudget', '{"qa":12}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- non-MCP source
  ('d0000000-0000-0000-0000-000000000013', '11111111-1111-1111-1111-111111111111', 'spensa', 'createTransaction', '{"qa":13}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- already confirmed
  ('d0000000-0000-0000-0000-000000000014', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":14}', '{}', 'confirmed', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- mint conflict: existing used approval
  ('d0000000-0000-0000-0000-000000000015', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":15}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- execute success
  ('d0000000-0000-0000-0000-000000000016', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction',
   '{"accountId":"b0000000-0000-0000-0000-000000000001","type":"expense","amountMinor":2000,"categoryId":"c0000000-0000-0000-0000-000000000001","occurredAt":"2026-12-17T10:00:00+05:30","merchant":"QA merchant","description":"QA execute"}',
   '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- execute: payload mismatch
  ('d0000000-0000-0000-0000-000000000017', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":17}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- execute: session mismatch
  ('d0000000-0000-0000-0000-000000000018', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":18}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- execute: approval expired
  ('d0000000-0000-0000-0000-000000000019', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":19}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- execute: proposal confirmed but approval unused
  ('d0000000-0000-0000-0000-000000000020', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":20}', '{}', 'confirmed', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- execute: approval used without a stored result
  ('d0000000-0000-0000-0000-000000000021', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":21}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- execute: no approval
  ('d0000000-0000-0000-0000-000000000022', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":22}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- transfer approval session guard
  ('d0000000-0000-0000-0000-000000000023', '11111111-1111-1111-1111-111111111111', 'mcp', 'transfer', '{"qa":23}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- legacy transfer proposal with no session
  ('d0000000-0000-0000-0000-000000000024', '11111111-1111-1111-1111-111111111111', 'mcp', 'transfer', '{"qa":24}', '{}', 'pending', now() + interval '1 hour', null),
  -- privacy (u1)
  ('d0000000-0000-0000-0000-000000000025', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":25}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- immutability target
  ('d0000000-0000-0000-0000-000000000026', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":26}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- immutability: cancel allowed
  ('d0000000-0000-0000-0000-000000000027', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":27}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- execute: session revoked after mint
  ('d0000000-0000-0000-0000-000000000028', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":28}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000007'),
  -- execute: itemized executor
  ('d0000000-0000-0000-0000-000000000029', '11111111-1111-1111-1111-111111111111', 'mcp', 'createItemizedTransaction',
   '{"accountId":"b0000000-0000-0000-0000-000000000001","amountMinor":500,"merchant":"QA itemized merchant","itemName":"QA item","description":"QA itemized approval","occurredAt":"2026-12-17T10:00:00+05:30","items":[{"name":"QA item","amountMinor":500,"categoryId":"c0000000-0000-0000-0000-000000000001"}]}',
   '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- mint retry: expired unused approval
  ('d0000000-0000-0000-0000-000000000030', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":30}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001'),
  -- execute: session scope downgraded after mint
  ('d0000000-0000-0000-0000-000000000034', '11111111-1111-1111-1111-111111111111', 'mcp', 'createTransaction', '{"qa":34}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000008'),
  -- account deletion cascade
  ('d0000000-0000-0000-0000-000000000035', '33333333-3333-3333-3333-333333333333', 'mcp', 'createTransaction', '{"qa":35}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000009'),
  -- routing fixture: plain updateTransaction
  ('d0000000-0000-0000-0000-000000000036', '11111111-1111-1111-1111-111111111111', 'mcp', 'updateTransaction', '{"qa":36}', '{}', 'pending', now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001');

insert into public.mcp_approvals
  (confirmation_id, user_id, session_id, approved_payload, command_type, expires_at, used_at, result) values
  -- used approval blocks re-mint of d...15
  ('d0000000-0000-0000-0000-000000000015', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001', '{"qa":15}', 'createTransaction', now() + interval '5 minutes', now(), '{"ok":true}'),
  -- execute success
  ('d0000000-0000-0000-0000-000000000016', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001',
   '{"accountId":"b0000000-0000-0000-0000-000000000001","type":"expense","amountMinor":2000,"categoryId":"c0000000-0000-0000-0000-000000000001","occurredAt":"2026-12-17T10:00:00+05:30","merchant":"QA merchant","description":"QA execute"}',
   'createTransaction', now() + interval '5 minutes', null, null),
  -- execute: payload mismatch (proposal is tampered after this)
  ('d0000000-0000-0000-0000-000000000017', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001', '{"qa":17}', 'createTransaction', now() + interval '5 minutes', null, null),
  -- execute: session mismatch (proposal session changed after this)
  ('d0000000-0000-0000-0000-000000000018', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001', '{"qa":18}', 'createTransaction', now() + interval '5 minutes', null, null),
  -- execute: approval expired
  ('d0000000-0000-0000-0000-000000000019', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001', '{"qa":19}', 'createTransaction', now() - interval '1 minute', null, null),
  -- execute: proposal confirmed but approval unused
  ('d0000000-0000-0000-0000-000000000020', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001', '{"qa":20}', 'createTransaction', now() + interval '5 minutes', null, null),
  -- execute: used without result
  ('d0000000-0000-0000-0000-000000000021', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001', '{"qa":21}', 'createTransaction', now() + interval '5 minutes', now(), null),
  -- transfer guard: valid row inserted later; mismatching row attempted in test
  ('d0000000-0000-0000-0000-000000000023', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001', '{"qa":23}', 'transfer', now() + interval '5 minutes', null, null),
  -- execute: session revoked after mint
  ('d0000000-0000-0000-0000-000000000028', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000007', '{"qa":28}', 'createTransaction', now() + interval '5 minutes', null, null),
  -- execute: itemized executor
  ('d0000000-0000-0000-0000-000000000029', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001',
   '{"accountId":"b0000000-0000-0000-0000-000000000001","amountMinor":500,"merchant":"QA itemized merchant","itemName":"QA item","description":"QA itemized approval","occurredAt":"2026-12-17T10:00:00+05:30","items":[{"name":"QA item","amountMinor":500,"categoryId":"c0000000-0000-0000-0000-000000000001"}]}',
   'createItemizedTransaction', now() + interval '5 minutes', null, null),
  -- mint retry: expired unused approval
  ('d0000000-0000-0000-0000-000000000030', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001', '{"qa":30}', 'createTransaction', now() - interval '1 minute', null, null),
  -- execute: session scope downgraded after mint
  ('d0000000-0000-0000-0000-000000000034', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000008', '{"qa":34}', 'createTransaction', now() + interval '5 minutes', null, null),
  -- account deletion cascade
  ('d0000000-0000-0000-0000-000000000035', '33333333-3333-3333-3333-333333333333', 'a0000000-0000-0000-0000-000000000009', '{"qa":35}', 'createTransaction', now() + interval '5 minutes', null, null);

-- Tamper the proposal after its approval was minted.
update public.pending_confirmations
   set payload = '{"qa":17,"tampered":true}'
 where id = 'd0000000-0000-0000-0000-000000000017';
update public.pending_confirmations
   set session_id = 'a0000000-0000-0000-0000-000000000006'
 where id = 'd0000000-0000-0000-0000-000000000018';

-- Execute-time session re-checks: these sessions are no longer valid after mint.
update public.mcp_sessions set revoked_at = now()
 where id = 'a0000000-0000-0000-0000-000000000007';
update public.mcp_sessions set scopes = array['read']
 where id = 'a0000000-0000-0000-0000-000000000008';

-- Routing fixture: a transaction linked to a refund event.
insert into public.transactions
  (id, user_id, account_id, type, amount_minor, currency, category_id, merchant, occurred_at)
values
  ('e0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111',
   'b0000000-0000-0000-0000-000000000001', 'expense', 100, 'INR',
   'c0000000-0000-0000-0000-000000000001', 'QA refund route', current_date);
insert into public.transaction_refunds
  (id, user_id, original_transaction_id, account_id, event_type, amount_minor, occurred_at)
values
  ('e0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111',
   'e0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001',
   'partial_refund', 100, current_date);
update public.transactions set refund_event_id = 'e0000000-0000-0000-0000-000000000002'
 where id = 'e0000000-0000-0000-0000-000000000001';

-- ============================================================
-- Grants
-- ============================================================
do $$
begin
  if has_function_privilege('authenticated', 'public.cancel_mcp_proposal(uuid)', 'EXECUTE') is not true
    then raise exception 'cancel_mcp_proposal must be executable by authenticated'; end if;
  if has_function_privilege('anon', 'public.cancel_mcp_proposal(uuid)', 'EXECUTE')
    then raise exception 'cancel_mcp_proposal must not be executable by anon'; end if;
  if has_function_privilege('service_role', 'public.cancel_mcp_proposal(uuid)', 'EXECUTE')
    then raise exception 'cancel_mcp_proposal must not be executable by service_role'; end if;

  if has_function_privilege('authenticated', 'public.mint_mcp_approval(uuid, jsonb)', 'EXECUTE') is not true
    then raise exception 'mint_mcp_approval must be executable by authenticated'; end if;
  if has_function_privilege('anon', 'public.mint_mcp_approval(uuid, jsonb)', 'EXECUTE')
    then raise exception 'mint_mcp_approval must not be executable by anon'; end if;
  if has_function_privilege('service_role', 'public.mint_mcp_approval(uuid, jsonb)', 'EXECUTE')
    then raise exception 'mint_mcp_approval must not be executable by service_role'; end if;

  if has_function_privilege('service_role', 'public.execute_mcp_approval(uuid)', 'EXECUTE') is not true
    then raise exception 'execute_mcp_approval must be executable by service_role'; end if;
  if has_function_privilege('authenticated', 'public.execute_mcp_approval(uuid)', 'EXECUTE')
    then raise exception 'execute_mcp_approval must not be executable by authenticated'; end if;
  if has_function_privilege('anon', 'public.execute_mcp_approval(uuid)', 'EXECUTE')
    then raise exception 'execute_mcp_approval must not be executable by anon'; end if;

  if has_function_privilege('authenticated', 'public.confirm_command(uuid, uuid, audit_actor)', 'EXECUTE') is not true
    then raise exception 'confirm_command must stay executable by authenticated'; end if;
  if has_function_privilege('service_role', 'public.confirm_command(uuid, uuid, audit_actor)', 'EXECUTE')
    then raise exception 'confirm_command must not be executable by service_role'; end if;
  if has_function_privilege('authenticated', 'public.confirm_itemized_transaction(uuid, uuid, audit_actor)', 'EXECUTE') is not true
    then raise exception 'confirm_itemized_transaction must stay executable by authenticated'; end if;
  if has_function_privilege('service_role', 'public.confirm_itemized_transaction(uuid, uuid, audit_actor)', 'EXECUTE')
    then raise exception 'confirm_itemized_transaction must not be executable by service_role'; end if;
  if has_function_privilege('authenticated', 'public.confirm_refund_transaction_delete(uuid, uuid, audit_actor)', 'EXECUTE') is not true
    then raise exception 'confirm_refund_transaction_delete must stay executable by authenticated'; end if;
  if has_function_privilege('service_role', 'public.confirm_refund_transaction_delete(uuid, uuid, audit_actor)', 'EXECUTE')
    then raise exception 'confirm_refund_transaction_delete must not be executable by service_role'; end if;
  if has_function_privilege('service_role', 'public.confirm_approved_mcp_transfer(uuid, uuid)', 'EXECUTE') is not true
    then raise exception 'confirm_approved_mcp_transfer service-role grant must be preserved'; end if;

  if has_table_privilege('authenticated', 'public.mcp_approvals', 'SELECT')
    or has_table_privilege('authenticated', 'public.mcp_approvals', 'INSERT')
    or has_table_privilege('service_role', 'public.mcp_approvals', 'SELECT')
    or has_table_privilege('service_role', 'public.mcp_approvals', 'INSERT')
    or has_table_privilege('anon', 'public.mcp_approvals', 'SELECT')
    then raise exception 'mcp_approvals must have no client-role privileges'; end if;

  if has_table_privilege('service_role', 'public.pending_confirmations', 'DELETE')
    then raise exception 'service_role must not hold DELETE on pending_confirmations'; end if;
  if has_table_privilege('anon', 'public.pending_confirmations', 'DELETE')
    then raise exception 'anon must not hold DELETE on pending_confirmations'; end if;
  if has_function_privilege('authenticated', 'public.mcp_confirmation_executor(uuid, text, jsonb)', 'EXECUTE')
    or has_function_privilege('service_role', 'public.mcp_confirmation_executor(uuid, text, jsonb)', 'EXECUTE')
    then raise exception 'mcp_confirmation_executor must not be client-callable'; end if;

end $$;

-- ============================================================
-- Immutability trigger per role
-- ============================================================
-- postgres (definer / migration role): unrestricted.
do $$
begin
  update public.pending_confirmations
     set expires_at = expires_at + interval '1 hour'
   where id = 'd0000000-0000-0000-0000-000000000026';
  if not found then raise exception 'postgres must be allowed to update proposals'; end if;
end $$;

-- authenticated: only pending -> cancelled with cancelled_at, nothing else.
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
set local role authenticated;
do $$
declare
  v_id uuid := 'd0000000-0000-0000-0000-000000000026';
begin
  begin
    update public.pending_confirmations set payload = '{"hacked":true}' where id = v_id;
    raise exception 'expected payload mutation to be rejected';
  exception when insufficient_privilege then
    if sqlerrm not like '%pending_confirmation_immutable%' then raise; end if;
  end;
  begin
    update public.pending_confirmations set status = 'confirmed', confirmed_at = now() where id = v_id;
    raise exception 'expected status confirmed to be rejected';
  exception when insufficient_privilege then
    if sqlerrm not like '%pending_confirmation_immutable%' then raise; end if;
  end;
  begin
    update public.pending_confirmations set status = 'cancelled' where id = v_id;
    raise exception 'expected cancel without cancelled_at to be rejected';
  exception when insufficient_privilege then
    if sqlerrm not like '%pending_confirmation_immutable%' then raise; end if;
  end;
  begin
    update public.pending_confirmations
       set status = 'cancelled', cancelled_at = now(), expires_at = now() + interval '3 hours'
     where id = v_id;
    raise exception 'expected cancel plus extra column change to be rejected';
  exception when insufficient_privilege then
    if sqlerrm not like '%pending_confirmation_immutable%' then raise; end if;
  end;
  begin
    update public.pending_confirmations
       set session_id = 'a0000000-0000-0000-0000-000000000002'
     where id = v_id;
    raise exception 'expected session rebinding to be rejected';
  exception when insufficient_privilege then
    if sqlerrm not like '%pending_confirmation_immutable%' then raise; end if;
  end;
  -- other user's proposal is invisible under RLS: no rows, no error
  update public.pending_confirmations set payload = '{"x":1}'
   where id = 'd0000000-0000-0000-0000-000000000005';
  if found then raise exception 'authenticated must not see another user''s proposal'; end if;
  -- the existing web cancel path keeps working
  update public.pending_confirmations
     set status = 'cancelled', cancelled_at = now()
   where id = 'd0000000-0000-0000-0000-000000000027';
  if not found then raise exception 'authenticated cancel path must be allowed'; end if;
  -- execute_mcp_approval is not callable by authenticated
  begin
    perform public.execute_mcp_approval('d0000000-0000-0000-0000-000000000016');
    raise exception 'expected execute_mcp_approval denial for authenticated';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- service_role: every direct update rejected.
set local role service_role;
do $$
begin
  begin
    update public.pending_confirmations set status = 'cancelled', cancelled_at = now()
     where id = 'd0000000-0000-0000-0000-000000000026';
    raise exception 'expected service_role cancel to be rejected';
  exception when insufficient_privilege then
    if sqlerrm not like '%pending_confirmation_immutable%' then raise; end if;
  end;
  begin
    update public.pending_confirmations set payload = '{"hacked":true}'
     where id = 'd0000000-0000-0000-0000-000000000026';
    raise exception 'expected service_role payload mutation to be rejected';
  exception when insufficient_privilege then
    if sqlerrm not like '%pending_confirmation_immutable%' then raise; end if;
  end;
end $$;
reset role;

-- anon: RLS normally hides every row; grant a temporary policy so the update
-- reaches the trigger and prove it still raises 42501.
create policy qa_anon_can_attempt_update on public.pending_confirmations
  for update to anon using (true) with check (true);
set local role anon;
do $$
begin
  begin
    update public.pending_confirmations set payload = '{"hacked":true}'
     where id = 'd0000000-0000-0000-0000-000000000026';
    raise exception 'expected anon payload mutation to be rejected';
  exception when insufficient_privilege then
    if sqlerrm not like '%pending_confirmation_immutable%' then raise; end if;
  end;
end $$;
reset role;
drop policy qa_anon_can_attempt_update on public.pending_confirmations;

-- ============================================================
-- mint_mcp_approval
-- ============================================================
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
set local role authenticated;
do $$
declare
  v_payload jsonb;
  v_ts timestamptz;
  v_ts2 timestamptz;
begin
  -- success + idempotent duplicate
  select payload into v_payload from public.pending_confirmations
   where id = 'd0000000-0000-0000-0000-000000000001';
  v_ts := public.mint_mcp_approval('d0000000-0000-0000-0000-000000000001', v_payload);
  if v_ts <= now() or v_ts > now() + interval '5 minutes 1 second' then
    raise exception 'minted expiry must be capped at now()+5m, got %', v_ts;
  end if;
  v_ts2 := public.mint_mcp_approval('d0000000-0000-0000-0000-000000000001', v_payload);
  if v_ts2 is distinct from v_ts then raise exception 'duplicate mint must be idempotent'; end if;

  -- an unused approval past its execution window may be re-minted
  v_ts := public.mint_mcp_approval('d0000000-0000-0000-0000-000000000030', '{"qa":30}');
  if v_ts <= now() then raise exception 'retry mint must return a fresh expiry'; end if;
  perform set_config('test.retry_ts', v_ts::text, true);
  v_ts2 := public.mint_mcp_approval('d0000000-0000-0000-0000-000000000030', '{"qa":30}');
  if v_ts2 is distinct from v_ts then raise exception 'retry mint must then be idempotent'; end if;

  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000002', '{"qa":2,"changed":true}');
    raise exception 'expected proposal_changed';
  exception when others then
    if sqlerrm <> 'proposal_changed' then raise; end if;
  end;

  -- first mint on the rebinding target succeeds
  perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000003', '{"qa":3}');

  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000004', '{"qa":4}');
    raise exception 'expected mcp_session_required';
  exception when others then
    if sqlerrm <> 'mcp_session_required' then raise; end if;
  end;
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000006', '{"qa":6}');
    raise exception 'expected mcp_session_not_authorized for foreign session';
  exception when others then
    if sqlerrm <> 'mcp_session_not_authorized' then raise; end if;
  end;
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000007', '{"qa":7}');
    raise exception 'expected mcp_session_not_authorized for read-only session';
  exception when others then
    if sqlerrm <> 'mcp_session_not_authorized' then raise; end if;
  end;
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000008', '{"qa":8}');
    raise exception 'expected mcp_session_not_authorized for revoked session';
  exception when others then
    if sqlerrm <> 'mcp_session_not_authorized' then raise; end if;
  end;
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000009', '{"qa":9}');
    raise exception 'expected mcp_session_not_authorized for expired session';
  exception when others then
    if sqlerrm <> 'mcp_session_not_authorized' then raise; end if;
  end;
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000010', '{"qa":10}');
    raise exception 'expected confirmation_expired';
  exception when others then
    if sqlerrm <> 'confirmation_expired' then raise; end if;
  end;
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000011', '{"qa":11}');
    raise exception 'expected command_type_not_approvable for transfer';
  exception when others then
    if sqlerrm <> 'command_type_not_approvable' then raise; end if;
  end;
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000012', '{"qa":12}');
    raise exception 'expected command_type_not_approvable for createBudget';
  exception when others then
    if sqlerrm <> 'command_type_not_approvable' then raise; end if;
  end;
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000013', '{"qa":13}');
    raise exception 'expected confirmation_not_pending for non-MCP source';
  exception when others then
    if sqlerrm <> 'confirmation_not_pending' then raise; end if;
  end;
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000014', '{"qa":14}');
    raise exception 'expected confirmation_not_pending for confirmed proposal';
  exception when others then
    if sqlerrm <> 'confirmation_not_pending' then raise; end if;
  end;
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000015', '{"qa":15}');
    raise exception 'expected approval_conflict for used approval';
  exception when others then
    if sqlerrm <> 'approval_conflict' then raise; end if;
  end;
  begin
    perform public.mint_mcp_approval(gen_random_uuid(), '{}');
    raise exception 'expected confirmation_not_found';
  exception when others then
    if sqlerrm <> 'confirmation_not_found' then raise; end if;
  end;
end $$;
reset role;

-- Rebinding after mint: the session on the proposal changes.
update public.pending_confirmations
   set session_id = 'a0000000-0000-0000-0000-000000000006'
 where id = 'd0000000-0000-0000-0000-000000000003';
set local role authenticated;
do $$
begin
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000003', '{"qa":3}');
    raise exception 'expected approval_conflict after rebinding';
  exception when others then
    if sqlerrm <> 'approval_conflict' then raise; end if;
  end;
end $$;
reset role;

-- Cross-user and privacy.
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
delete from public.profiles where user_id = '22222222-2222-2222-2222-222222222222';
set local role authenticated;
do $$
begin
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000001', '{}');
    raise exception 'expected confirmation_not_found for another user''s proposal';
  exception when others then
    if sqlerrm <> 'confirmation_not_found' then raise; end if;
  end;
  -- no profile row: privacy mode is treated as on (fail closed)
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000005', '{"qa":5}');
    raise exception 'expected privacy_mode_active when profile is missing';
  exception when others then
    if sqlerrm <> 'privacy_mode_active' then raise; end if;
  end;
end $$;
reset role;

update public.profiles set privacy_mode_enabled = true
 where user_id = '11111111-1111-1111-1111-111111111111';
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
set local role authenticated;
do $$
begin
  begin
    perform public.mint_mcp_approval('d0000000-0000-0000-0000-000000000025', '{"qa":25}');
    raise exception 'expected privacy_mode_active when privacy mode is on';
  exception when others then
    if sqlerrm <> 'privacy_mode_active' then raise; end if;
  end;
end $$;
reset role;
update public.profiles set privacy_mode_enabled = false
 where user_id = '11111111-1111-1111-1111-111111111111';

-- The expired approval was replaced in place, not duplicated.
do $$
declare
  v_ts timestamptz := current_setting('test.retry_ts')::timestamptz;
begin
  if (select count(*) from public.mcp_approvals
       where confirmation_id = 'd0000000-0000-0000-0000-000000000030') <> 1 then
    raise exception 'retry must keep exactly one approval row';
  end if;
  if (select expires_at from public.mcp_approvals
       where confirmation_id = 'd0000000-0000-0000-0000-000000000030') <> v_ts then
    raise exception 'retry must store the new expiry';
  end if;
  if (select used_at from public.mcp_approvals
       where confirmation_id = 'd0000000-0000-0000-0000-000000000030') is not null then
    raise exception 'retry must not mark the approval used';
  end if;
end $$;

-- ============================================================
-- Allowlist iteration: every type routes to an executor or is rejected at mint
-- ============================================================
do $$
declare
  v_type text;
  v_exec text;
begin
  if array_length(public.mcp_approvable_command_types(), 1) <> 25 then
    raise exception 'unexpected allowlist size %',
      array_length(public.mcp_approvable_command_types(), 1);
  end if;
  foreach v_type in array public.mcp_approvable_command_types() loop
    v_exec := public.mcp_confirmation_executor(
      '11111111-1111-1111-1111-111111111111', v_type, '{"qa":true}'::jsonb);
    if v_exec is null
       or v_exec not in ('confirm_command', 'confirm_itemized_transaction', 'confirm_refund_transaction_delete') then
      raise exception 'allowlisted type % has no executor', v_type;
    end if;
  end loop;
end $$;

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
set local role authenticated;
do $$
declare
  v_type text;
  v_id uuid;
  v_excluded text[] := array[
    'transfer', 'createBudget', 'updateBudget', 'deleteBudget', 'deleteBudgetAndUpcoming',
    'updatePrivacyMode', 'revokeMcpSession', 'acceptGmailCandidate', 'rejectGmailCandidate',
    'recordRefund', 'updateRefund', 'deleteRefund', 'transitionRefund', 'reverseRefund',
    'createGoal', 'updateGoal', 'createBill', 'updateBill', 'updateCategory',
    'createGoalContributionPlan', 'createCommitment',
    'createPlan', 'updatePlan', 'updatePlanBudget', 'updatePlanStatus', 'deletePlan',
    'addPlanItem', 'updatePlanItem', 'updatePlanItemStatus', 'associatePlanGoal',
    'dissociatePlanGoal', 'associatePlanCommitment', 'dissociatePlanCommitment',
    'associatePlanAccount', 'dissociatePlanAccount', 'setTransactionPlan'
  ];
  v_all text[] := array[
    'createTransaction', 'createItemizedTransaction', 'addContribution', 'markBillPaid',
    'createBudget', 'createGoal', 'updateTransaction', 'deleteTransaction', 'transfer',
    'createAccount', 'updateAccount', 'archiveAccount', 'createBill', 'updateBill',
    'createCategory', 'updateCategory', 'deleteCategory', 'updateGoal', 'archiveGoal',
    'withdrawContribution', 'updateBudget', 'deleteBudget', 'deleteBudgetAndUpcoming',
    'updateProfile', 'updatePrivacyMode', 'acceptGmailCandidate', 'rejectGmailCandidate',
    'revokeMcpSession', 'createGoalContributionPlan', 'updateGoalContributionPlan',
    'pauseGoalContributionPlan', 'resumeGoalContributionPlan', 'deleteGoalContributionPlan',
    'createCommitment', 'updateCommitment', 'deleteCommitment', 'pauseCommitment',
    'resumeCommitment', 'reserveOccurrence', 'skipOccurrence', 'markOccurrencePaid',
    'createPlan', 'updatePlan', 'updatePlanBudget', 'updatePlanStatus', 'deletePlan',
    'addPlanItem', 'updatePlanItem', 'updatePlanItemStatus', 'associatePlanGoal',
    'dissociatePlanGoal', 'associatePlanCommitment', 'dissociatePlanCommitment',
    'associatePlanAccount', 'dissociatePlanAccount', 'setTransactionPlan',
    'recordRefund', 'updateRefund', 'deleteRefund', 'transitionRefund', 'reverseRefund'
  ];
begin
  foreach v_type in array v_all loop
    insert into public.pending_confirmations
      (user_id, source, command_type, payload, preview, status, expires_at, session_id)
    values
      (auth.uid(), 'mcp', v_type, '{"qa":"iteration"}', '{}', 'pending',
       now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001')
    returning id into v_id;
    begin
      perform public.mint_mcp_approval(v_id, '{"qa":"iteration"}');
      if v_type = any (v_excluded) then
        raise exception 'excluded type % must be rejected at mint', v_type;
      end if;
    exception when others then
      if sqlerrm = 'command_type_not_approvable' then
        if not (v_type = any (v_excluded)) then
          raise exception 'allowlisted type % was rejected at mint', v_type;
        end if;
      else
        raise;
      end if;
    end;
  end loop;
end $$;
reset role;

-- ============================================================
-- execute_mcp_approval (service_role only)
-- ============================================================
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', 'service_role', true);
set local role service_role;
do $$
declare
  v_result jsonb;
  v_again jsonb;
begin
  v_result := public.execute_mcp_approval('d0000000-0000-0000-0000-000000000016');
  if v_result is null or v_result->>'id' is null then
    raise exception 'execute must return the confirmed transaction, got %', v_result;
  end if;
  perform set_config('test.exec_ok_result', v_result::text, true);
  v_again := public.execute_mcp_approval('d0000000-0000-0000-0000-000000000016');
  if v_again is distinct from v_result then
    raise exception 're-execute must return the stored result, got % vs %', v_again, v_result;
  end if;

  -- itemized executor route
  v_result := public.execute_mcp_approval('d0000000-0000-0000-0000-000000000029');
  if v_result is null or v_result->>'id' is null then
    raise exception 'itemized execute must return a transaction, got %', v_result;
  end if;
  perform set_config('test.itemized_txn', v_result->>'id', true);

  -- session re-check at execution time
  begin
    perform public.execute_mcp_approval('d0000000-0000-0000-0000-000000000028');
    raise exception 'expected mcp_session_not_authorized for revoked session';
  exception when others then
    if sqlerrm <> 'mcp_session_not_authorized' then raise; end if;
  end;
  begin
    perform public.execute_mcp_approval('d0000000-0000-0000-0000-000000000034');
    raise exception 'expected mcp_session_not_authorized for downgraded session';
  exception when others then
    if sqlerrm <> 'mcp_session_not_authorized' then raise; end if;
  end;

  begin
    perform public.execute_mcp_approval('d0000000-0000-0000-0000-000000000017');
    raise exception 'expected proposal_changed for tampered payload';
  exception when others then
    if sqlerrm <> 'proposal_changed' then raise; end if;
  end;
  begin
    perform public.execute_mcp_approval('d0000000-0000-0000-0000-000000000018');
    raise exception 'expected approval_mismatch for rebound session';
  exception when others then
    if sqlerrm <> 'approval_mismatch' then raise; end if;
  end;
  begin
    perform public.execute_mcp_approval('d0000000-0000-0000-0000-000000000019');
    raise exception 'expected human_approval_expired';
  exception when others then
    if sqlerrm <> 'human_approval_expired' then raise; end if;
  end;
  begin
    perform public.execute_mcp_approval('d0000000-0000-0000-0000-000000000020');
    raise exception 'expected confirmation_not_pending when proposal is already confirmed';
  exception when others then
    if sqlerrm <> 'confirmation_not_pending' then raise; end if;
  end;
  begin
    perform public.execute_mcp_approval('d0000000-0000-0000-0000-000000000021');
    raise exception 'expected approval_already_used when result is missing';
  exception when others then
    if sqlerrm <> 'approval_already_used' then raise; end if;
  end;
  begin
    perform public.execute_mcp_approval('d0000000-0000-0000-0000-000000000022');
    raise exception 'expected human_approval_required';
  exception when others then
    if sqlerrm <> 'human_approval_required' then raise; end if;
  end;
  begin
    perform public.execute_mcp_approval(gen_random_uuid());
    raise exception 'expected confirmation_not_found';
  exception when others then
    if sqlerrm <> 'confirmation_not_found' then raise; end if;
  end;
end $$;
reset role;

-- Result persistence and single execution.
do $$
declare
  v jsonb := current_setting('test.exec_ok_result')::jsonb;
begin
  if (select status from public.pending_confirmations where id = 'd0000000-0000-0000-0000-000000000016') <> 'confirmed' then
    raise exception 'proposal must be confirmed';
  end if;
  if (select used_at from public.mcp_approvals where confirmation_id = 'd0000000-0000-0000-0000-000000000016') is null then
    raise exception 'approval must be marked used';
  end if;
  if (select result from public.mcp_approvals where confirmation_id = 'd0000000-0000-0000-0000-000000000016') is distinct from v then
    raise exception 'approval result must persist';
  end if;
  if (select count(*) from public.transactions
       where user_id = '11111111-1111-1111-1111-111111111111'
         and description = 'QA execute' and deleted_at is null) <> 1 then
    raise exception 'exactly one transaction must be created';
  end if;
  if not exists (
    select 1 from public.audit_log
     where entity_id = 'd0000000-0000-0000-0000-000000000016'
       and action = 'mcp_proposal_executed' and actor = 'web'
  ) then
    raise exception 'execute must audit as the human web actor';
  end if;
end $$;

-- Itemized executor really created an itemized transaction.
do $$
declare
  v_id uuid := current_setting('test.itemized_txn')::uuid;
begin
  if not exists (
    select 1 from public.transactions
     where id = v_id and is_itemized and user_id = '11111111-1111-1111-1111-111111111111'
  ) then
    raise exception 'itemized executor must create an itemized transaction';
  end if;
  if (select status from public.pending_confirmations
       where id = 'd0000000-0000-0000-0000-000000000029') <> 'confirmed' then
    raise exception 'itemized proposal must be confirmed';
  end if;
end $$;

-- Executor routing mirrors callConfirmCommand.
do $$
declare
  v_itemized uuid := current_setting('test.itemized_txn')::uuid;
  v_user uuid := '11111111-1111-1111-1111-111111111111';
begin
  if public.mcp_confirmation_executor(v_user, 'createItemizedTransaction', '{}')
     <> 'confirm_itemized_transaction' then
    raise exception 'createItemizedTransaction must route to the itemized executor';
  end if;
  if public.mcp_confirmation_executor(v_user, 'updateTransaction',
       jsonb_build_object('transactionId', v_itemized, 'items', '[]'::jsonb))
     <> 'confirm_itemized_transaction' then
    raise exception 'itemized updateTransaction must route to the itemized executor';
  end if;
  if public.mcp_confirmation_executor(v_user, 'deleteTransaction',
       jsonb_build_object('transactionId', v_itemized))
     <> 'confirm_itemized_transaction' then
    raise exception 'itemized deleteTransaction must route to the itemized executor';
  end if;
  if public.mcp_confirmation_executor(v_user, 'deleteTransaction',
       jsonb_build_object('transactionId', 'e0000000-0000-0000-0000-000000000001'))
     <> 'confirm_refund_transaction_delete' then
    raise exception 'refund-event deleteTransaction must route to the refund-delete executor';
  end if;
  if public.mcp_confirmation_executor(v_user, 'updateTransaction',
       jsonb_build_object('transactionId', v_itemized))
     <> 'confirm_command' then
    raise exception 'plain updateTransaction must route to confirm_command';
  end if;
end $$;

-- Account deletion still works with an approval row present (FK cascade).
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
set local role authenticated;
do $$ begin
  perform public.delete_own_account('33333333-3333-3333-3333-333333333333');
end $$;
reset role;
do $$
begin
  if exists (select 1 from auth.users where id = '33333333-3333-3333-3333-333333333333') then
    raise exception 'account deletion must remove the auth user';
  end if;
  if exists (select 1 from public.mcp_approvals where user_id = '33333333-3333-3333-3333-333333333333') then
    raise exception 'account deletion must remove mcp approvals via cascade';
  end if;
  if exists (select 1 from public.mcp_sessions where user_id = '33333333-3333-3333-3333-333333333333') then
    raise exception 'account deletion must remove mcp sessions';
  end if;
  if exists (select 1 from public.pending_confirmations where user_id = '33333333-3333-3333-3333-333333333333') then
    raise exception 'account deletion must remove pending confirmations';
  end if;
end $$;

-- ============================================================
-- Transfer approval session guard
-- ============================================================
do $$
begin
  begin
    insert into public.mcp_transfer_approvals
      (confirmation_id, session_id, user_id, approved_payload, expires_at)
    values
      ('d0000000-0000-0000-0000-000000000023', 'a0000000-0000-0000-0000-000000000002',
       '11111111-1111-1111-1111-111111111111', '{"qa":23}', now() + interval '5 minutes');
    raise exception 'expected mismatched transfer approval session to be rejected';
  exception when insufficient_privilege then
    if sqlerrm not like '%mcp_approval_session_mismatch%' then raise; end if;
  end;
  begin
    insert into public.mcp_transfer_approvals
      (confirmation_id, session_id, user_id, approved_payload, expires_at)
    values
      ('d0000000-0000-0000-0000-000000000024', 'a0000000-0000-0000-0000-000000000001',
       '11111111-1111-1111-1111-111111111111', '{"qa":24}', now() + interval '5 minutes');
    raise exception 'expected legacy null-session transfer approval to be rejected';
  exception when insufficient_privilege then
    if sqlerrm not like '%mcp_approval_session_mismatch%' then raise; end if;
  end;
  -- matching session is allowed
  insert into public.mcp_transfer_approvals
    (confirmation_id, session_id, user_id, approved_payload, expires_at)
  values
    ('d0000000-0000-0000-0000-000000000023', 'a0000000-0000-0000-0000-000000000001',
     '11111111-1111-1111-1111-111111111111', '{"qa":23}', now() + interval '5 minutes');
  -- and cannot be rebound afterwards
  begin
    update public.mcp_transfer_approvals
       set session_id = 'a0000000-0000-0000-0000-000000000002'
     where confirmation_id = 'd0000000-0000-0000-0000-000000000023';
    raise exception 'expected transfer approval session rebinding to be rejected';
  exception when insufficient_privilege then
    if sqlerrm not like '%mcp_approval_session_mismatch%' then raise; end if;
  end;
end $$;

rollback;
\echo 'PASS mcp approval hardening'
