-- pgTAP: MCP proposal end-to-end execution remediation (migration
-- 20270101000001) -- the P0 incident path and the broader MCP write lifecycle.
--
-- Coverage map
--   A  metadata + grant hygiene (create_transaction no longer PUBLIC-execute;
--      itemized writer + confirm available to authenticated/service_role)
--   B  P0 incident: MCP-sourced createItemizedTransaction confirm persists the
--      transaction with creation_source='mcp', full occurred_at timestamp,
--      exact item totals, single debit, status 'confirmed', no duplicate on
--      replay
--   C  createTransaction (income + expense) preserves time-of-day via
--      confirm_command and stamps creation_source='mcp'
--   D  updateTransaction via MCP confirm: PATCH semantics (only supplied
--      fields), account move with two-legged balance rebalance, time
--      preservation, cross-currency move rejected
--   E  deleteTransaction via MCP confirm reverses the balance (pos/neg effect)
--   F  lifecycle: expired -> confirmation_expired + no mutation; cancelled ->
--      confirmation_not_pending; replay -> confirmation_not_pending, one row
--   G  cross-user confirm rejected at the RPC guard, row stays pending
--   H  financial-Plan createPlan confirm (restored branches) and
--      createGoalContributionPlan cast fix
--   I  credit-card itemized expense raises credit_used_minor (liability), not
--      the balance
--
-- Auth pattern mirrors gmail_candidate_acceptance_atomic.sql:
--   set_config('request.jwt.claims', …) + SET LOCAL ROLE authenticated.
--
-- Run:  cat supabase/tests/mcp_proposal_e2e_remediation.sql | \
--         docker exec -i supabase_db_spencare psql -U postgres -d postgres

begin;
create extension if not exists pgtap with schema extensions;
select plan(48);

-- ── Fixtures (as postgres) ───────────────────────────────────────────────────
insert into auth.users(id, email) values
  ('b5111111-0000-4000-8000-000000000001', 'mcp-e2e@u1.invalid'),
  ('b5111111-0000-4000-8000-000000000002', 'mcp-e2e@u2.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor, institution, last4) values
  ('b5111111-0000-4000-8000-000000000011', 'b5111111-0000-4000-8000-000000000001', 'bank', 'E2E Bank', 'INR', 1000000, null, null, 'Test Bank', '0021'),
  ('b5111111-0000-4000-8000-000000000012', 'b5111111-0000-4000-8000-000000000001', 'bank', 'E2E Bank 2', 'INR', 500000, null, null, 'Test Bank', '0022'),
  ('b5111111-0000-4000-8000-000000000013', 'b5111111-0000-4000-8000-000000000001', 'credit_card', 'E2E Card', 'INR', 0, 10000000, 0, 'Test Bank', '2168'),
  ('b5111111-0000-4000-8000-000000000021', 'b5111111-0000-4000-8000-000000000002', 'bank', 'U2 Bank', 'INR', 1000000, null, null, 'Test Bank', '0023');

insert into public.categories(id, user_id, name) values
  ('b5111111-0000-4000-8000-000000000031', 'b5111111-0000-4000-8000-000000000001', 'E2E Cat'),
  ('b5111111-0000-4000-8000-000000000032', 'b5111111-0000-4000-8000-000000000001', 'E2E Cat 2');
insert into public.categories(id, user_id, name) values
  ('b5111111-0000-4000-8000-000000000033', 'b5111111-0000-4000-8000-000000000002', 'U2 Cat');

-- helper: act as an authenticated user with the given sub
create or replace function pg_temp.claims(p_sub uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', p_sub::text, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.claims(uuid) to public;

-- helper: run confirm_command and capture result or sqlstate
create or replace function pg_temp.confirm_capture(p_user uuid, p_conf uuid) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  begin
    v := public.confirm_command(p_user, p_conf, 'spensa');
    return jsonb_build_object('ran', true, 'result', v);
  exception when others then
    return jsonb_build_object('ran', false, 'sqlstate', sqlstate, 'error', sqlerrm);
  end;
end $$;
grant execute on function pg_temp.confirm_capture(uuid, uuid) to public;

-- helper: run confirm_itemized_transaction and capture result or sqlstate
create or replace function pg_temp.confirm_itemized_capture(p_user uuid, p_conf uuid) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  begin
    v := public.confirm_itemized_transaction(p_user, p_conf, 'spensa');
    return jsonb_build_object('ran', true, 'result', v);
  exception when others then
    return jsonb_build_object('ran', false, 'sqlstate', sqlstate, 'error', sqlerrm);
  end;
end $$;
grant execute on function pg_temp.confirm_itemized_capture(uuid, uuid) to public;

-- utility: make a pending MCP proposal row
create or replace function pg_temp.mcp_proposal(p_id uuid, p_user uuid, p_cmd text, p_payload jsonb, p_expires_at timestamptz default now() + interval '10 minutes') returns void language sql as $$
  insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
  values (p_id, p_user, 'mcp', p_cmd, p_payload, '{}'::jsonb, 'pending', p_expires_at);
$$;
grant execute on function pg_temp.mcp_proposal(uuid, uuid, text, jsonb, timestamptz) to public;

-- ── A. Metadata + grant hygiene ──────────────────────────────────────────────
select has_function('public', 'create_itemized_transaction',
  array['uuid','uuid','bigint','text','text','text','timestamp with time zone','jsonb','public.audit_actor','text'],
  'A1 create_itemized_transaction now accepts p_creation_source');
select has_function('public', 'confirm_itemized_transaction', array['uuid','uuid','public.audit_actor'],
  'A2 confirm_itemized_transaction exists');
select has_function('public', 'update_transaction',
  array['uuid','uuid','uuid','bigint','uuid','timestamp with time zone','text','text','text','public.audit_actor'],
  'A3 canonical update_transaction present');
select has_function('public', 'delete_transaction', array['uuid','uuid','public.audit_actor'],
  'A4 canonical delete_transaction present');
select ok(not has_function_privilege('anon', 'public.create_transaction(uuid, uuid, transaction_type, bigint, uuid, timestamptz, text, text, text, audit_actor, text)', 'EXECUTE'),
  'A5 create_transaction 11-param is no longer executable by anon (grant gap closed)');
select ok(has_function_privilege('authenticated', 'public.create_transaction(uuid, uuid, transaction_type, bigint, uuid, timestamptz, text, text, text, audit_actor, text)', 'EXECUTE'),
  'A6 create_transaction remains executable by authenticated');

-- ── B. P0 incident: itemized expense via MCP ─────────────────────────────────
select pg_temp.claims('b5111111-0000-4000-8000-000000000001');
set local role authenticated;

select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000101',
  'b5111111-0000-4000-8000-000000000001', 'createItemizedTransaction',
  jsonb_build_object(
    'accountId', 'b5111111-0000-4000-8000-000000000011',
    'type', 'expense', 'amountMinor', 25569,
    'merchant', 'Setron Retail Pvt Ltd Alandur',
    'itemName', null, 'description', null,
    'occurredAt', '2026-12-27T20:20:00+05:30',
    'items', jsonb_build_array(
      jsonb_build_object('name','Snacks','brand',null,'amountMinor',25569,
        'categoryId','b5111111-0000-4000-8000-000000000031'))));

select is(
  pg_temp.confirm_itemized_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000101') ->> 'ran', 'true',
  'B1 itemized MCP confirm executes without error');
select is(
  (select creation_source from public.transactions where merchant = 'Setron Retail Pvt Ltd Alandur'),
  'mcp', 'B2 itemized MCP confirm stamps creation_source = mcp');
select is(
  (select occurred_at from public.transactions where merchant = 'Setron Retail Pvt Ltd Alandur'),
  '2026-12-27 14:50:00+00'::timestamptz,
  'B3 itemized occurred_at preserves time-of-day (20:20+05:30)');
select is(
  (select is_itemized from public.transactions where merchant = 'Setron Retail Pvt Ltd Alandur'),
  true, 'B4 itemized flag set');
select ok(
  (select sum(i.amount_minor) from public.transaction_items i
    join public.transactions t on t.id = i.transaction_id where t.merchant = 'Setron Retail Pvt Ltd Alandur') = 25569,
  'B5 item totals equal the parent amount exactly');
select ok(
  (select balance_minor from public.accounts where id = 'b5111111-0000-4000-8000-000000000011') = 1000000 - 25569,
  'B6 exactly one debit applied to the bank balance');
select is(
  (select status from public.pending_confirmations where id = 'b5111111-0000-4000-8000-000000000101'),
  'confirmed', 'B7 proposal marked confirmed');
select is(
  (pg_temp.confirm_itemized_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000101') ->> 'error'),
  'confirmation_not_pending', 'B8 replay of the same confirm is rejected, no duplicate');

-- ── C. Plain createTransaction (income + expense) time preservation ─────────
select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000102',
  'b5111111-0000-4000-8000-000000000001', 'createTransaction',
  jsonb_build_object(
    'accountId', 'b5111111-0000-4000-8000-000000000011',
    'type', 'expense', 'amountMinor', 2500,
    'categoryId', 'b5111111-0000-4000-8000-000000000031',
    'occurredAt', '2026-12-27T20:20:00+05:30', 'merchant', 'Time Expense'));
select is(
  (pg_temp.confirm_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000102') ->> 'ran'), 'true',
  'C1 plain expense confirm executes');
select is(
  (select occurred_at from public.transactions where merchant = 'Time Expense'),
  '2026-12-27 14:50:00+00'::timestamptz,
  'C2 plain expense preserves time-of-day (was truncated to midnight before the fix)');
select is(
  (select creation_source from public.transactions where merchant = 'Time Expense'),
  'mcp', 'C3 plain MCP expense stamps creation_source = mcp');

select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000103',
  'b5111111-0000-4000-8000-000000000001', 'createTransaction',
  jsonb_build_object(
    'accountId', 'b5111111-0000-4000-8000-000000000011',
    'type', 'income', 'amountMinor', 90000,
    'categoryId', 'b5111111-0000-4000-8000-000000000031',
    'occurredAt', '2026-12-28T09:05:00-05:00'));
select is(
  (pg_temp.confirm_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000103') ->> 'ran'), 'true',
  'C4 plain income confirm executes');
select is(
  (select occurred_at from public.transactions where merchant is null and amount_minor = 90000),
  '2026-12-28 14:05:00+00'::timestamptz,
  'C5 income preserves the instant across a non-IST offset (-05:00)');
select ok(
  (select balance_minor from public.accounts where id = 'b5111111-0000-4000-8000-000000000011') = (1000000 - 25569 - 2500 + 90000),
  'C6 income credits the balance exactly');

-- ── D. updateTransaction via MCP confirm ─────────────────────────────────────
-- seed a plain purchase, then update only merchant/category/date (PATCH)
select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000104',
  'b5111111-0000-4000-8000-000000000001', 'createTransaction',
  jsonb_build_object(
    'accountId', 'b5111111-0000-4000-8000-000000000011',
    'type', 'expense', 'amountMinor', 1000,
    'categoryId', 'b5111111-0000-4000-8000-000000000031',
    'occurredAt', '2026-12-26T00:00:00+00:00', 'merchant', 'Update Me'));
select public.confirm_command('b5111111-0000-4000-8000-000000000001',
  'b5111111-0000-4000-8000-000000000104', 'spensa');

select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000105',
  'b5111111-0000-4000-8000-000000000001', 'updateTransaction',
  jsonb_build_object(
    'transactionId', (select id from public.transactions where merchant = 'Update Me'),
    'merchant', 'Renamed', 'categoryId', 'b5111111-0000-4000-8000-000000000032',
    'occurredAt', '2026-12-27T09:15:00+00:00'));
select is(
  (pg_temp.confirm_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000105') ->> 'ran'), 'true',
  'D1 metadata-only update confirms');
select is(
  (select merchant from public.transactions where merchant = 'Renamed'),
  'Renamed', 'D2 merchant updated');
select is(
  (select category_id from public.transactions where merchant = 'Renamed'),
  'b5111111-0000-4000-8000-000000000032', 'D3 category updated');
select is(
  (select occurred_at from public.transactions where merchant = 'Renamed'),
  '2026-12-27 09:15:00+00'::timestamptz, 'D4 update preserves time-of-day');
select ok(
  (select amount_minor from public.transactions where merchant = 'Renamed') = 1000,
  'D5 PATCH semantics: omitted amount stays unchanged');
select is(
  (select account_id from public.transactions where merchant = 'Renamed'),
  'b5111111-0000-4000-8000-000000000011', 'D6 PATCH semantics: omitted account stays unchanged');

-- account move + amount change → two-legged rebalance
select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000106',
  'b5111111-0000-4000-8000-000000000001', 'updateTransaction',
  jsonb_build_object(
    'transactionId', (select id from public.transactions where merchant = 'Renamed'),
    'accountId', 'b5111111-0000-4000-8000-000000000012',
    'amountMinor', 2000));
select is(
  (pg_temp.confirm_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000106') ->> 'ran'), 'true',
  'D7 account-move update confirms');
select is(
  (select account_id from public.transactions where merchant = 'Renamed'),
  'b5111111-0000-4000-8000-000000000012', 'D8 account move applied');
select ok(
  (select balance_minor from public.accounts where id = 'b5111111-0000-4000-8000-000000000011') = (1000000 - 25569 - 2500 + 90000),
  'D9 old account balance restored on move');
select ok(
  (select balance_minor from public.accounts where id = 'b5111111-0000-4000-8000-000000000012') = 500000 - 2000,
  'D10 new account balance debited exactly 2000 on move');

-- cross-currency move rejected
insert into public.accounts(id, user_id, type, name, currency, balance_minor, institution, last4)
values ('b5111111-0000-4000-8000-000000000014', 'b5111111-0000-4000-8000-000000000001',
  'bank', 'USD Bank', 'USD', 100000, 'Test Bank', '0024');
select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000107',
  'b5111111-0000-4000-8000-000000000001', 'updateTransaction',
  jsonb_build_object(
    'transactionId', (select id from public.transactions where merchant = 'Renamed'),
    'accountId', 'b5111111-0000-4000-8000-000000000014'));
select is(
  (pg_temp.confirm_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000107') ->> 'error'),
  'currency_mismatch', 'D11 cross-currency account move is rejected');

-- ── E. deleteTransaction via MCP confirm reverses the balance ────────────────
select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000108',
  'b5111111-0000-4000-8000-000000000001', 'deleteTransaction',
  jsonb_build_object('transactionId', (select id from public.transactions where merchant = 'Renamed')));
select is(
  (pg_temp.confirm_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000108') ->> 'ran'), 'true',
  'E1 delete confirms');
select is(
  (select deleted_at is not null from public.transactions where merchant = 'Renamed'),
  true, 'E2 transaction soft-deleted');
select ok(
  (select balance_minor from public.accounts where id = 'b5111111-0000-4000-8000-000000000012') = 500000,
  'E3 deleted amount credited back (no balance desync)');

-- ── F. Lifecycle: expired / cancelled / replay ───────────────────────────────
select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000109',
  'b5111111-0000-4000-8000-000000000001', 'createTransaction',
  jsonb_build_object(
    'accountId', 'b5111111-0000-4000-8000-000000000011',
    'type', 'expense', 'amountMinor', 500,
    'categoryId', 'b5111111-0000-4000-8000-000000000031',
    'occurredAt', '2026-12-27T00:00:00+00:00', 'merchant', 'Never Recorded'),
  now() - interval '1 minute');
select is(
  (pg_temp.confirm_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000109') -> 'result' ->> 'error'),
  'confirmation_expired', 'F1 expired proposal returns confirmation_expired');
select is(
  (select count(*) from public.transactions where merchant = 'Never Recorded')::text,
  '0', 'F2 expired proposal mutates nothing');
select is(
  (select status from public.pending_confirmations where id = 'b5111111-0000-4000-8000-000000000109'),
  'expired', 'F3 expired proposal status flipped');

select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000110',
  'b5111111-0000-4000-8000-000000000001', 'createTransaction',
  jsonb_build_object(
    'accountId', 'b5111111-0000-4000-8000-000000000011',
    'type', 'expense', 'amountMinor', 500,
    'categoryId', 'b5111111-0000-4000-8000-000000000031',
    'occurredAt', '2026-12-27T00:00:00+00:00', 'merchant', 'Cancelled One'));
update public.pending_confirmations set status = 'cancelled', cancelled_at = now()
where id = 'b5111111-0000-4000-8000-000000000110';
select is(
  (pg_temp.confirm_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000110') ->> 'error'),
  'confirmation_not_pending', 'F4 cancelled proposal cannot be confirmed');
select is(
  (select count(*) from public.transactions where merchant = 'Cancelled One')::text,
  '0', 'F5 cancelled proposal mutates nothing');

-- ── G. Cross-user rejection ──────────────────────────────────────────────────
select pg_temp.claims('b5111111-0000-4000-8000-000000000002');
set local role authenticated;
select ok(
  (pg_temp.confirm_capture('b5111111-0000-4000-8000-000000000002',
    'b5111111-0000-4000-8000-000000000105') ->> 'ran') = 'false',
  'G1 another user''s confirm attempt is rejected outright (no mutation)');
select pg_temp.claims('b5111111-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (select status from public.pending_confirmations where id = 'b5111111-0000-4000-8000-000000000105'),
  'confirmed', 'G2 status of the confirmed row is untouched by the foreign attempt');

-- ── H. Financial-Plan restore + Goal contribution plan cast fix ─────────────
select pg_temp.claims('b5111111-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000111',
  'b5111111-0000-4000-8000-000000000001', 'createPlan',
  jsonb_build_object('name', 'Trip', 'baseCurrency', 'INR', 'description', 'Holiday'));
select is(
  (pg_temp.confirm_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000111') ->> 'ran'), 'true',
  'H1 createPlan confirm no longer raises unsupported_command_type');
select is(
  (select name from public.financial_plans where user_id = 'b5111111-0000-4000-8000-000000000001'),
  'Trip', 'H2 Plan row persisted');

insert into public.goals(id, user_id, name, target_amount_minor, funding_account_id)
values ('b5111111-0000-4000-8000-000000000041', 'b5111111-0000-4000-8000-000000000001',
  'Goal', 100000, 'b5111111-0000-4000-8000-000000000011');
select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000112',
  'b5111111-0000-4000-8000-000000000001', 'createGoalContributionPlan',
  jsonb_build_object('goalId', 'b5111111-0000-4000-8000-000000000041',
    'frequency', 'monthly', 'amountMinor', 5000, 'timezone', 'Asia/Kolkata'));
select is(
  (pg_temp.confirm_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000112') -> 'result' ->> 'created'),
  'true', 'H3 createGoalContributionPlan confirm returns its persisted id');

-- ── I. Credit-card itemized expense: liability, not balance ─────────────────
select pg_temp.mcp_proposal('b5111111-0000-4000-8000-000000000113',
  'b5111111-0000-4000-8000-000000000001', 'createItemizedTransaction',
  jsonb_build_object(
    'accountId', 'b5111111-0000-4000-8000-000000000013',
    'type', 'expense', 'amountMinor', 7599,
    'merchant', 'Card Purchase',
    'occurredAt', '2026-12-29T12:00:00+00:00',
    'items', jsonb_build_array(
      jsonb_build_object('name','Item','brand',null,'amountMinor',7599,
        'categoryId','b5111111-0000-4000-8000-000000000031'))));
select is(
  (pg_temp.confirm_itemized_capture('b5111111-0000-4000-8000-000000000001',
    'b5111111-0000-4000-8000-000000000113') ->> 'ran'), 'true',
  'I1 credit-card itemized expense confirms');
select ok(
  (select credit_used_minor from public.accounts where id = 'b5111111-0000-4000-8000-000000000013') = 7599,
  'I2 credit-card purchase raises credit used (liability)');
select ok(
  (select coalesce(balance_minor, 0) from public.accounts where id = 'b5111111-0000-4000-8000-000000000013') = 0,
  'I3 credit-card purchase never touches the balance');
select ok(
  (select count(*) from public.transactions where merchant = 'Card Purchase') = 1,
  'I4 exactly one credit-card transaction recorded');

rollback;
