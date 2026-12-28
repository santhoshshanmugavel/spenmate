-- pgTAP: transactions.account_id / category_id / merchant_identity_id
-- ownership trigger.
--
-- Fix under test: supabase/migrations/20261227000006_enforce_transaction_ownership_references.sql
--
-- Run (requires `npx supabase start` / the local Docker stack with migration
-- 20261227000006 applied):
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/transactions_ownership_references.sql
--
-- Conventions: synthetic fixtures only, fully rolled back (one outer
-- transaction, `rollback` at the end). Role switches use `set local role` +
-- `request.jwt.claims` via a pg_temp.as_user() helper, the same pattern as
-- supabase/tests/bill_definitions_category_merchant_ownership.sql and
-- supabase/tests/confirm_command_pre_refund_stale_columns.sql.
--
-- Sentinel UUIDs use the ea prefix (checked unused via
-- `grep -rlE "'ea[0-9a-f]{6}-0000-4000-8000" supabase/tests/*.sql` before
-- picking it, mirroring the bill_definitions test's own prefix check).
--
-- Entry points exercised, per case:
--   * create_transaction / update_transaction / create_itemized_transaction /
--     add_goal_contribution / withdraw_goal_contribution / transfer RPCs
--     directly
--   * a raw `insert`/`update transactions set ...` under
--     `set local role authenticated` + `request.jwt.claims` (the same RLS
--     context confirm_import_batch's shape and a direct client write run
--     under)
--   * the full `confirm_command()` flow for createTransaction/
--     updateTransaction/transfer/addContribution/withdrawContribution
--
-- Coverage:
--   A  Legitimate same-user operations -- zero regression across every
--      already-correct RPC: create_transaction, update_transaction,
--      create_itemized_transaction, add_goal_contribution, transfer.
--   B  Legitimate shared (user_id IS NULL) category/merchant references
--      accepted -- create_transaction and a raw direct UPDATE.
--   C  Cross-user account reference rejected on create AND update, via the
--      RPC (create_transaction, update_transaction) AND via a raw direct
--      INSERT/UPDATE.
--   D  Cross-user private category rejected -- via confirm_command_pre_refund's
--      updateTransaction branch specifically (through the full
--      confirm_command() flow), via a raw direct UPDATE, and via a simulated
--      confirm_import_batch-shaped raw INSERT.
--   E  Cross-user private merchant rejected -- raw direct UPDATE (the exact
--      shape of the live, RPC-free exploit reproduced before this fix).
--   F  Archived account rejected -- matching the existing is_archived
--      requirement every legitimate RPC already enforces -- create_transaction
--      and a raw direct UPDATE.
--   G  An unrelated-column update (description only) does not re-trigger the
--      ownership check, even when account_id/category_id/merchant_identity_id
--      on that row are not currently valid.
--   H  Full confirm_command() end-to-end non-regression for
--      createTransaction / updateTransaction / transfer / addContribution /
--      withdrawContribution.

begin;
create extension if not exists pgtap with schema extensions;
select plan(47);

-- ── Fixtures ────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('ea000000-0000-4000-8000-000000000001', 'u1-txn-ownership-references@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('ea000000-0000-4000-8000-000000000002', 'u2-txn-ownership-references@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

insert into public.accounts (id, user_id, type, name, currency, balance_minor, is_archived)
values
  ('ea100000-0000-4000-8000-000000000001', 'ea000000-0000-4000-8000-000000000001', 'cash', 'A Cash One', 'INR', 500000, false),
  ('ea100000-0000-4000-8000-000000000002', 'ea000000-0000-4000-8000-000000000001', 'cash', 'A Cash Two', 'INR', 500000, false),
  ('ea100000-0000-4000-8000-000000000003', 'ea000000-0000-4000-8000-000000000001', 'cash', 'A Cash Archived', 'INR', 500000, true),
  ('ea100000-0000-4000-8000-000000000004', 'ea000000-0000-4000-8000-000000000002', 'cash', 'B Cash Private', 'INR', 500000, false);

insert into public.categories (id, user_id, name, is_system)
values
  ('ea200000-0000-4000-8000-000000000001', 'ea000000-0000-4000-8000-000000000001', 'EA A Own Category', false),
  ('ea200000-0000-4000-8000-000000000002', 'ea000000-0000-4000-8000-000000000002', 'EA B Private Category', false),
  ('ea200000-0000-4000-8000-000000000003', null, 'EA Shared System Category', true);

insert into public.merchants (id, user_id, canonical_name, normalized_name)
values
  ('ea300000-0000-4000-8000-000000000001', 'ea000000-0000-4000-8000-000000000001', 'EA A Own Merchant', 'ea a own merchant'),
  ('ea300000-0000-4000-8000-000000000002', 'ea000000-0000-4000-8000-000000000002', 'EA B Private Merchant', 'ea b private merchant'),
  ('ea300000-0000-4000-8000-000000000003', null, 'EA Shared Merchant', 'ea shared merchant');

insert into public.goals (id, user_id, name, target_amount_minor, funding_account_id)
values ('ea400000-0000-4000-8000-000000000001', 'ea000000-0000-4000-8000-000000000001', 'EA Goal', 1000000, 'ea100000-0000-4000-8000-000000000001');

insert into public.transactions (id, user_id, account_id, type, amount_minor, currency, category_id, occurred_at)
values ('ea500000-0000-4000-8000-000000000001', 'ea000000-0000-4000-8000-000000000001', 'ea100000-0000-4000-8000-000000000001', 'expense', 5000, 'INR', 'ea200000-0000-4000-8000-000000000001', now());

-- ── A. Legitimate same-user operations -- zero regression ───────────────

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_transaction(
    p_user_id => 'ea000000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'ea100000-0000-4000-8000-000000000001'::uuid,
    p_type => 'expense'::transaction_type,
    p_amount_minor => 1000,
    p_category_id => 'ea200000-0000-4000-8000-000000000001'::uuid,
    p_occurred_at => now()
  );
$$, 'A1 create_transaction with the caller''s own account + own category succeeds (no regression)');
reset role;
select is((select count(*)::int from public.transactions where user_id = 'ea000000-0000-4000-8000-000000000001' and account_id = 'ea100000-0000-4000-8000-000000000001' and amount_minor = 1000), 1, 'A2 create_transaction row stored correctly');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  select update_transaction(
    p_user_id => 'ea000000-0000-4000-8000-000000000001'::uuid,
    p_transaction_id => 'ea500000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'ea100000-0000-4000-8000-000000000002'::uuid,
    p_amount_minor => 6000,
    p_category_id => 'ea200000-0000-4000-8000-000000000001'::uuid,
    p_occurred_at => now()
  );
$$, 'A3 update_transaction moving to the caller''s own second account succeeds (no regression)');
reset role;
select is((select account_id from public.transactions where id = 'ea500000-0000-4000-8000-000000000001'), 'ea100000-0000-4000-8000-000000000002'::uuid, 'A4 account_id updated correctly');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_itemized_transaction(
    p_user_id => 'ea000000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'ea100000-0000-4000-8000-000000000001'::uuid,
    p_amount_minor => 2000,
    p_merchant => null,
    p_item_name => 'EA Itemized Test',
    p_description => null,
    p_occurred_at => now(),
    p_items => jsonb_build_array(jsonb_build_object('name', 'Item 1', 'categoryId', 'ea200000-0000-4000-8000-000000000001', 'amountMinor', 2000))
  );
$$, 'A5 create_itemized_transaction with the caller''s own account succeeds (no regression)');
reset role;
select is((select count(*)::int from public.transactions where user_id = 'ea000000-0000-4000-8000-000000000001' and item_name = 'EA Itemized Test' and is_itemized = true), 1, 'A6 itemized transaction row stored correctly');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  select add_goal_contribution(
    p_user_id => 'ea000000-0000-4000-8000-000000000001'::uuid,
    p_goal_id => 'ea400000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'ea100000-0000-4000-8000-000000000001'::uuid,
    p_amount_minor => 1500
  );
$$, 'A7 add_goal_contribution with the caller''s own account succeeds (no regression)');
reset role;
select is((select saved_amount_minor from public.goals where id = 'ea400000-0000-4000-8000-000000000001'), 1500::bigint, 'A8 goal saved_amount_minor increased correctly');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  select transfer(
    p_user_id => 'ea000000-0000-4000-8000-000000000001'::uuid,
    p_from_account_id => 'ea100000-0000-4000-8000-000000000001'::uuid,
    p_to_account_id => 'ea100000-0000-4000-8000-000000000002'::uuid,
    p_amount_minor => 750,
    p_occurred_at => now()
  );
$$, 'A9 transfer between the caller''s own two accounts succeeds (no regression)');
reset role;
select is((select count(*)::int from public.transactions where user_id = 'ea000000-0000-4000-8000-000000000001' and type = 'transfer' and amount_minor = 750), 2, 'A10 both transfer legs were created');

-- ── B. Legitimate shared category/merchant accepted ──────────────────────

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_transaction(
    p_user_id => 'ea000000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'ea100000-0000-4000-8000-000000000001'::uuid,
    p_type => 'expense'::transaction_type,
    p_amount_minor => 300,
    p_category_id => 'ea200000-0000-4000-8000-000000000003'::uuid,
    p_occurred_at => now()
  );
$$, 'B1 create_transaction with the shared/system category succeeds');
reset role;
select is((select count(*)::int from public.transactions where user_id = 'ea000000-0000-4000-8000-000000000001' and category_id = 'ea200000-0000-4000-8000-000000000003' and amount_minor = 300), 1, 'B2 category_id stored correctly');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.transactions set merchant_identity_id = 'ea300000-0000-4000-8000-000000000003'::uuid
    where id = 'ea500000-0000-4000-8000-000000000001';
$$, 'B3 direct UPDATE setting the shared merchant identity succeeds');
reset role;
select is((select merchant_identity_id from public.transactions where id = 'ea500000-0000-4000-8000-000000000001'), 'ea300000-0000-4000-8000-000000000003'::uuid, 'B4 merchant_identity_id stored correctly via direct UPDATE');

-- ── C. Cross-user account reference rejected (create AND update, RPC AND raw) ──

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select throws_ok($$
  select create_transaction(
    p_user_id => 'ea000000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'ea100000-0000-4000-8000-000000000004'::uuid,
    p_type => 'expense'::transaction_type,
    p_amount_minor => 400,
    p_category_id => 'ea200000-0000-4000-8000-000000000001'::uuid,
    p_occurred_at => now()
  );
$$, 'P0001', 'account_not_eligible', 'C1 create_transaction with another user''s account is rejected');
reset role;
select is((select count(*)::int from public.transactions where amount_minor = 400), 0, 'C2 no transaction row was left behind');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select throws_ok($$
  select update_transaction(
    p_user_id => 'ea000000-0000-4000-8000-000000000001'::uuid,
    p_transaction_id => 'ea500000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'ea100000-0000-4000-8000-000000000004'::uuid,
    p_amount_minor => 6000,
    p_category_id => 'ea200000-0000-4000-8000-000000000001'::uuid,
    p_occurred_at => now()
  );
$$, 'P0001', 'account_not_eligible', 'C3 update_transaction repointing to another user''s account is rejected');
reset role;
select is((select account_id from public.transactions where id = 'ea500000-0000-4000-8000-000000000001'), 'ea100000-0000-4000-8000-000000000002'::uuid, 'C4 account_id remains unchanged by the rejected update_transaction call');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.transactions (user_id, account_id, type, amount_minor, currency, category_id, occurred_at)
  values ('ea000000-0000-4000-8000-000000000001', 'ea100000-0000-4000-8000-000000000004', 'expense', 450, 'INR', 'ea200000-0000-4000-8000-000000000001', now());
$$, 'P0001', 'account_not_eligible', 'C5 a raw INSERT with another user''s account_id is rejected');
reset role;
select is((select count(*)::int from public.transactions where amount_minor = 450), 0, 'C6 no transaction row was left behind');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.transactions set account_id = 'ea100000-0000-4000-8000-000000000004'::uuid
    where id = 'ea500000-0000-4000-8000-000000000001';
$$, 'P0001', 'account_not_eligible', 'C7 a raw direct UPDATE repointing account_id to another user''s account is rejected');
reset role;
select is((select account_id from public.transactions where id = 'ea500000-0000-4000-8000-000000000001'), 'ea100000-0000-4000-8000-000000000002'::uuid, 'C8 account_id remains unchanged by the rejected raw UPDATE');

-- ── D. Cross-user private category rejected ──────────────────────────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'ea600000-0000-4000-8000-000000000001', 'ea000000-0000-4000-8000-000000000001', 'web', 'updateTransaction',
  jsonb_build_object('transactionId', 'ea500000-0000-4000-8000-000000000001', 'categoryId', 'ea200000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('ea000000-0000-4000-8000-000000000001'::uuid, 'ea600000-0000-4000-8000-000000000001'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'category_not_found', 'D1 confirm_command''s updateTransaction branch with another user''s private category is rejected');
reset role;
select is((select category_id from public.transactions where id = 'ea500000-0000-4000-8000-000000000001'), 'ea200000-0000-4000-8000-000000000001'::uuid, 'D2 category_id remains the caller''s own category, unchanged by the rejected confirm_command() call');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.transactions set category_id = 'ea200000-0000-4000-8000-000000000002'::uuid
    where id = 'ea500000-0000-4000-8000-000000000001';
$$, 'P0001', 'category_not_found', 'D3 a raw direct UPDATE repointing category_id to another user''s private category is rejected');
reset role;
select is((select category_id from public.transactions where id = 'ea500000-0000-4000-8000-000000000001'), 'ea200000-0000-4000-8000-000000000001'::uuid, 'D4 category_id remains unchanged by the rejected raw UPDATE');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.transactions (user_id, account_id, type, amount_minor, currency, category_id, merchant, occurred_at)
  values ('ea000000-0000-4000-8000-000000000001', 'ea100000-0000-4000-8000-000000000001', 'expense', 999, 'INR', 'ea200000-0000-4000-8000-000000000002', 'Imported Merchant', current_date);
$$, 'P0001', 'category_not_found', 'D5 a confirm_import_batch-shaped raw INSERT with another user''s private suggested category is rejected');
reset role;
select is((select count(*)::int from public.transactions where amount_minor = 999), 0, 'D6 no transaction row was left behind');

-- ── E. Cross-user private merchant rejected ──────────────────────────────

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.transactions set merchant_identity_id = 'ea300000-0000-4000-8000-000000000002'::uuid
    where id = 'ea500000-0000-4000-8000-000000000001';
$$, 'P0001', 'merchant_identity_not_found', 'E1 a raw direct UPDATE repointing merchant_identity_id to another user''s private merchant is rejected (the exact RPC-free live exploit this fix closes)');
reset role;
select is((select merchant_identity_id from public.transactions where id = 'ea500000-0000-4000-8000-000000000001'), 'ea300000-0000-4000-8000-000000000003'::uuid, 'E2 merchant_identity_id remains the shared merchant set in B3, unchanged by the rejected UPDATE');

-- ── F. Archived account rejected ─────────────────────────────────────────

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select throws_ok($$
  select create_transaction(
    p_user_id => 'ea000000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'ea100000-0000-4000-8000-000000000003'::uuid,
    p_type => 'expense'::transaction_type,
    p_amount_minor => 275,
    p_category_id => 'ea200000-0000-4000-8000-000000000001'::uuid,
    p_occurred_at => now()
  );
$$, 'P0001', 'account_not_eligible', 'F1 create_transaction with the caller''s own but archived account is rejected');
reset role;
select is((select count(*)::int from public.transactions where amount_minor = 275), 0, 'F2 no transaction row was left behind');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.transactions set account_id = 'ea100000-0000-4000-8000-000000000003'::uuid
    where id = 'ea500000-0000-4000-8000-000000000001';
$$, 'P0001', 'account_not_eligible', 'F3 a raw direct UPDATE repointing account_id to the caller''s own but archived account is rejected');
reset role;
select is((select account_id from public.transactions where id = 'ea500000-0000-4000-8000-000000000001'), 'ea100000-0000-4000-8000-000000000002'::uuid, 'F4 account_id remains unchanged by the rejected raw UPDATE');

-- ── G. Unrelated-column update does not re-trigger the check ────────────

insert into public.transactions (id, user_id, account_id, type, amount_minor, currency, category_id, occurred_at)
values ('ea500000-0000-4000-8000-000000000002', 'ea000000-0000-4000-8000-000000000001', 'ea100000-0000-4000-8000-000000000001', 'expense', 1234, 'INR', 'ea200000-0000-4000-8000-000000000001', now());

set local session_replication_role = replica;
update public.transactions set category_id = 'ea200000-0000-4000-8000-000000000002'::uuid where id = 'ea500000-0000-4000-8000-000000000002';
set local session_replication_role = default;
select is((select category_id from public.transactions where id = 'ea500000-0000-4000-8000-000000000002'), 'ea200000-0000-4000-8000-000000000002'::uuid, 'G1 setup: category_id was forced (triggers suspended via session_replication_role) to another user''s private category, to prove column-scoped non-interference below');

set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.transactions set description = 'G test: unrelated column only'
    where id = 'ea500000-0000-4000-8000-000000000002';
$$, 'G2 updating only description (not account_id/category_id/merchant_identity_id) succeeds even though category_id on this row is currently invalid -- the OF column list means this update never re-triggers the ownership check');
reset role;
select is((select category_id from public.transactions where id = 'ea500000-0000-4000-8000-000000000002'), 'ea200000-0000-4000-8000-000000000002'::uuid, 'G3 category_id is untouched by the description-only update, confirming the trigger genuinely did not fire (not merely that it fired and happened to pass)');

-- ── H. Full confirm_command() end-to-end non-regression ──────────────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'ea600000-0000-4000-8000-000000000002', 'ea000000-0000-4000-8000-000000000001', 'web', 'createTransaction',
  jsonb_build_object('accountId', 'ea100000-0000-4000-8000-000000000001', 'type', 'expense', 'amountMinor', 1111, 'categoryId', 'ea200000-0000-4000-8000-000000000001', 'occurredAt', now()::text),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('ea000000-0000-4000-8000-000000000001'::uuid, 'ea600000-0000-4000-8000-000000000002'::uuid, 'spensa'::audit_actor);
$$, 'H1 full confirm_command() createTransaction flow with the caller''s own account + category still succeeds end-to-end');
reset role;
select is((select count(*)::int from public.transactions where user_id = 'ea000000-0000-4000-8000-000000000001' and amount_minor = 1111), 1, 'H2 transaction row created correctly via confirm_command()');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'ea600000-0000-4000-8000-000000000003', 'ea000000-0000-4000-8000-000000000001', 'web', 'updateTransaction',
  jsonb_build_object('transactionId', 'ea500000-0000-4000-8000-000000000001', 'categoryId', 'ea200000-0000-4000-8000-000000000003'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('ea000000-0000-4000-8000-000000000001'::uuid, 'ea600000-0000-4000-8000-000000000003'::uuid, 'spensa'::audit_actor);
$$, 'H3 full confirm_command() updateTransaction flow re-pointing to a shared category still succeeds end-to-end');
reset role;
select is((select category_id from public.transactions where id = 'ea500000-0000-4000-8000-000000000001'), 'ea200000-0000-4000-8000-000000000003'::uuid, 'H4 category_id updated correctly via confirm_command()');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'ea600000-0000-4000-8000-000000000004', 'ea000000-0000-4000-8000-000000000001', 'web', 'transfer',
  jsonb_build_object('fromAccountId', 'ea100000-0000-4000-8000-000000000001', 'toAccountId', 'ea100000-0000-4000-8000-000000000002', 'amountMinor', 850, 'occurredAt', now()::text),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('ea000000-0000-4000-8000-000000000001'::uuid, 'ea600000-0000-4000-8000-000000000004'::uuid, 'spensa'::audit_actor);
$$, 'H5 full confirm_command() transfer flow between the caller''s own two accounts still succeeds end-to-end');
reset role;
select is((select count(*)::int from public.transactions where user_id = 'ea000000-0000-4000-8000-000000000001' and type = 'transfer' and amount_minor = 850), 2, 'H6 both transfer legs were created via confirm_command()');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'ea600000-0000-4000-8000-000000000005', 'ea000000-0000-4000-8000-000000000001', 'web', 'addContribution',
  jsonb_build_object('goalId', 'ea400000-0000-4000-8000-000000000001', 'accountId', 'ea100000-0000-4000-8000-000000000001', 'amountMinor', 600),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('ea000000-0000-4000-8000-000000000001'::uuid, 'ea600000-0000-4000-8000-000000000005'::uuid, 'spensa'::audit_actor);
$$, 'H7 full confirm_command() addContribution flow still succeeds end-to-end');
reset role;
select is((select saved_amount_minor from public.goals where id = 'ea400000-0000-4000-8000-000000000001'), 2100::bigint, 'H8 goal saved_amount_minor increased correctly via confirm_command() (1500 from A7 + 600)');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'ea600000-0000-4000-8000-000000000006', 'ea000000-0000-4000-8000-000000000001', 'web', 'withdrawContribution',
  jsonb_build_object('goalId', 'ea400000-0000-4000-8000-000000000001', 'accountId', 'ea100000-0000-4000-8000-000000000001', 'amountMinor', 400),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('ea000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('ea000000-0000-4000-8000-000000000001'::uuid, 'ea600000-0000-4000-8000-000000000006'::uuid, 'spensa'::audit_actor);
$$, 'H9 full confirm_command() withdrawContribution flow still succeeds end-to-end');
reset role;
select is((select saved_amount_minor from public.goals where id = 'ea400000-0000-4000-8000-000000000001'), 1700::bigint, 'H10 goal saved_amount_minor decreased correctly via confirm_command() (2100 - 400)');

select * from finish();
rollback;
