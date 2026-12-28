-- pgTAP: bill_definitions.category_id / merchant_identity_id ownership trigger.
--
-- Fix under test: supabase/migrations/20261227000005_fix_bill_definitions_category_merchant_ownership.sql
--
-- Run (requires `npx supabase start` / the local Docker stack with migration
-- 20261227000005 applied):
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/bill_definitions_category_merchant_ownership.sql
--
-- Conventions: synthetic fixtures only, fully rolled back (one outer
-- transaction, `rollback` at the end). Role switches use `set local role` +
-- `request.jwt.claims` via a pg_temp.as_user() helper, the same pattern as
-- supabase/tests/confirm_command_appsec_funding_account_ownership_gap.sql
-- and supabase/tests/confirm_command_pre_refund_stale_columns.sql.
--
-- Sentinel UUIDs use the ff prefix (fa-fe already used by other test files,
-- verified via `grep -rhoE "'[0-9a-f]{2}[0-9a-f]{6}-0000-4000-8000"
-- supabase/tests/*.sql` before picking ff).
--
-- Entry points exercised, per case:
--   * create_bill(...) RPC directly (the createBill path, also reached via
--     confirm_command's createBill branch)
--   * a raw `update bill_definitions set ...` under
--     `set local role authenticated` + `request.jwt.claims` (the same RLS
--     context updateBillDefinition's direct `.update()` runs under)
--   * the full `confirm_command()` flow for createBill/updateBill, using the
--     exact MCP/web payload shape (section H)
--
-- Coverage:
--   A  Same-user category accepted -- createBill (create_bill RPC) and
--      updateBill (raw UPDATE).
--   B  Other-user category rejected -- createBill via create_bill RPC AND a
--      raw direct UPDATE, both paths.
--   C  Same-user merchant identity accepted -- create_bill RPC.
--   D  Other-user merchant identity rejected -- create_bill RPC AND a raw
--      direct UPDATE, both paths.
--   E  Shared/system category (user_id IS NULL, is_system = true) accepted
--      for both create (create_bill RPC) and update (raw UPDATE).
--   F  Shared merchant identity (user_id IS NULL) accepted -- create_bill RPC.
--   G  NULL category_id / NULL merchant_identity_id always accepted, no
--      validation triggered -- create (create_bill RPC with both NULL) and
--      update (raw UPDATE clearing both to NULL) -- confirms "category is
--      optional for bills" is not regressed.
--   H  Legitimate full bill-creation and bill-update flows via
--      confirm_command(), using the exact MCP/web payload shape, still
--      succeed end-to-end (non-regression).
--   I  Non-existent (not just wrong-owner) category_id/merchant_identity_id
--      still rejected -- create_bill RPC (category) and a raw direct UPDATE
--      (merchant), distinct from the ownership case, same error code
--      acceptable.

begin;
create extension if not exists pgtap with schema extensions;
select plan(36);

-- ── Fixtures ────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('ff000000-0000-4000-8000-000000000001', 'u1-bill-category-merchant-ownership@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('ff000000-0000-4000-8000-000000000002', 'u2-bill-category-merchant-ownership@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

insert into public.categories (id, user_id, name, is_system)
values
  ('ff200000-0000-4000-8000-000000000001', 'ff000000-0000-4000-8000-000000000001', 'FF A Own Category', false),
  ('ff200000-0000-4000-8000-000000000002', 'ff000000-0000-4000-8000-000000000002', 'FF B Private Category', false),
  ('ff200000-0000-4000-8000-000000000003', null, 'FF Shared System Category', true);

insert into public.merchants (id, user_id, canonical_name, normalized_name)
values
  ('ff300000-0000-4000-8000-000000000001', 'ff000000-0000-4000-8000-000000000001', 'FF A Own Merchant', 'ff a own merchant'),
  ('ff300000-0000-4000-8000-000000000002', 'ff000000-0000-4000-8000-000000000002', 'FF B Private Merchant', 'ff b private merchant'),
  ('ff300000-0000-4000-8000-000000000003', null, 'FF Shared Merchant', 'ff shared merchant');

-- ── A. Same-user category accepted (createBill + updateBill) ─────────────

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_bill(
    p_user_id => 'ff000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'A1 Own Category Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_category_id => 'ff200000-0000-4000-8000-000000000001'::uuid
  );
$$, 'A1 create_bill with the caller''s own category succeeds');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'A1 Own Category Bill'), 'ff200000-0000-4000-8000-000000000001'::uuid, 'A2 category_id stored correctly');

insert into public.bill_definitions (id, user_id, merchant_pattern, recurrence_interval, detection_source)
values ('ff400000-0000-4000-8000-000000000001', 'ff000000-0000-4000-8000-000000000001', 'A3 Update Target Bill', 'monthly', 'manual');

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.bill_definitions set category_id = 'ff200000-0000-4000-8000-000000000001'::uuid
    where id = 'ff400000-0000-4000-8000-000000000001';
$$, 'A4 direct UPDATE setting the caller''s own category succeeds');
reset role;
select is((select category_id from public.bill_definitions where id = 'ff400000-0000-4000-8000-000000000001'), 'ff200000-0000-4000-8000-000000000001'::uuid, 'A5 category_id stored correctly via direct UPDATE');

-- ── B. Other-user category rejected (createBill RPC + raw UPDATE) ────────

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select throws_ok($$
  select create_bill(
    p_user_id => 'ff000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'B1 Other User Category Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_category_id => 'ff200000-0000-4000-8000-000000000002'::uuid
  );
$$, 'P0001', 'category_not_found', 'B1 create_bill with another user''s private category is rejected');
reset role;
select is((select count(*)::int from public.bill_definitions where merchant_pattern = 'B1 Other User Category Bill'), 0, 'B2 no bill_definitions row was left behind');

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.bill_definitions set category_id = 'ff200000-0000-4000-8000-000000000002'::uuid
    where id = 'ff400000-0000-4000-8000-000000000001';
$$, 'P0001', 'category_not_found', 'B3 direct UPDATE repointing to another user''s private category is rejected');
reset role;
select is((select category_id from public.bill_definitions where id = 'ff400000-0000-4000-8000-000000000001'), 'ff200000-0000-4000-8000-000000000001'::uuid, 'B4 category_id remains the caller''s own category, unchanged by the rejected UPDATE');

-- ── C. Same-user merchant identity accepted (create_bill RPC) ────────────

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_bill(
    p_user_id => 'ff000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'C1 Own Merchant Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_merchant_identity_id => 'ff300000-0000-4000-8000-000000000001'::uuid
  );
$$, 'C1 create_bill with the caller''s own merchant identity succeeds');
reset role;
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'C1 Own Merchant Bill'), 'ff300000-0000-4000-8000-000000000001'::uuid, 'C2 merchant_identity_id stored correctly');

-- ── D. Other-user merchant identity rejected (create_bill RPC + raw UPDATE) ──

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select throws_ok($$
  select create_bill(
    p_user_id => 'ff000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'D1 Other User Merchant Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_merchant_identity_id => 'ff300000-0000-4000-8000-000000000002'::uuid
  );
$$, 'P0001', 'merchant_identity_not_found', 'D1 create_bill with another user''s private merchant identity is rejected');
reset role;
select is((select count(*)::int from public.bill_definitions where merchant_pattern = 'D1 Other User Merchant Bill'), 0, 'D2 no bill_definitions row was left behind');

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.bill_definitions set merchant_identity_id = 'ff300000-0000-4000-8000-000000000002'::uuid
    where id = 'ff400000-0000-4000-8000-000000000001';
$$, 'P0001', 'merchant_identity_not_found', 'D3 direct UPDATE repointing to another user''s private merchant identity is rejected');
reset role;
select is((select merchant_identity_id from public.bill_definitions where id = 'ff400000-0000-4000-8000-000000000001'), null::uuid, 'D4 merchant_identity_id remains NULL, unchanged by the rejected UPDATE');

-- ── E. Shared/system category accepted for create and update ────────────

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_bill(
    p_user_id => 'ff000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'E1 Shared Category Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_category_id => 'ff200000-0000-4000-8000-000000000003'::uuid
  );
$$, 'E1 create_bill with the shared/system category succeeds');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'E1 Shared Category Bill'), 'ff200000-0000-4000-8000-000000000003'::uuid, 'E2 category_id stored correctly');

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.bill_definitions set category_id = 'ff200000-0000-4000-8000-000000000003'::uuid
    where id = 'ff400000-0000-4000-8000-000000000001';
$$, 'E3 direct UPDATE setting the shared/system category succeeds');
reset role;
select is((select category_id from public.bill_definitions where id = 'ff400000-0000-4000-8000-000000000001'), 'ff200000-0000-4000-8000-000000000003'::uuid, 'E4 category_id stored correctly via direct UPDATE');

-- ── F. Shared merchant identity accepted (create_bill RPC) ───────────────

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_bill(
    p_user_id => 'ff000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'F1 Shared Merchant Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_merchant_identity_id => 'ff300000-0000-4000-8000-000000000003'::uuid
  );
$$, 'F1 create_bill with the shared merchant identity succeeds');
reset role;
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'F1 Shared Merchant Bill'), 'ff300000-0000-4000-8000-000000000003'::uuid, 'F2 merchant_identity_id stored correctly');

-- ── G. NULL category_id / merchant_identity_id always accepted ──────────

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_bill(
    p_user_id => 'ff000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'G1 No Category No Merchant Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval
  );
$$, 'G1 create_bill with no category_id and no merchant_identity_id succeeds -- category/merchant remain optional');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'G1 No Category No Merchant Bill'), null::uuid, 'G2 category_id is NULL, as supplied');
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'G1 No Category No Merchant Bill'), null::uuid, 'G3 merchant_identity_id is NULL, as supplied');

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.bill_definitions set category_id = null, merchant_identity_id = null
    where id = 'ff400000-0000-4000-8000-000000000001';
$$, 'G4 direct UPDATE clearing both category_id and merchant_identity_id to NULL succeeds');
reset role;
select is((select category_id from public.bill_definitions where id = 'ff400000-0000-4000-8000-000000000001'), null::uuid, 'G5 category_id cleared to NULL');
select is((select merchant_identity_id from public.bill_definitions where id = 'ff400000-0000-4000-8000-000000000001'), null::uuid, 'G6 merchant_identity_id cleared to NULL (was already NULL)');

-- ── H. Legitimate full bill-creation/update flows via confirm_command() ──

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'ff500000-0000-4000-8000-000000000001', 'ff000000-0000-4000-8000-000000000001', 'mcp', 'createBill',
  jsonb_build_object('merchantPattern', 'H1 Confirm Flow Bill', 'recurrenceInterval', 'monthly', 'expectedAmountMinor', 29900,
    'categoryId', 'ff200000-0000-4000-8000-000000000001', 'merchantIdentityId', 'ff300000-0000-4000-8000-000000000001',
    'initialExpectedDate', '2027-02-01'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('ff000000-0000-4000-8000-000000000001'::uuid, 'ff500000-0000-4000-8000-000000000001'::uuid, 'mcp'::audit_actor);
$$, 'H1 full confirm_command() createBill flow with own category + own merchant identity still succeeds end-to-end');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'H1 Confirm Flow Bill'), 'ff200000-0000-4000-8000-000000000001'::uuid, 'H2 category_id stored correctly via confirm_command()');
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'H1 Confirm Flow Bill'), 'ff300000-0000-4000-8000-000000000001'::uuid, 'H3 merchant_identity_id stored correctly via confirm_command()');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'ff500000-0000-4000-8000-000000000002', 'ff000000-0000-4000-8000-000000000001', 'mcp', 'updateBill',
  jsonb_build_object('billId', (select id from public.bill_definitions where merchant_pattern = 'H1 Confirm Flow Bill'),
    'categoryId', 'ff200000-0000-4000-8000-000000000003', 'merchantIdentityId', 'ff300000-0000-4000-8000-000000000003'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('ff000000-0000-4000-8000-000000000001'::uuid, 'ff500000-0000-4000-8000-000000000002'::uuid, 'mcp'::audit_actor);
$$, 'H4 full confirm_command() updateBill flow re-pointing to a shared category + shared merchant identity still succeeds end-to-end');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'H1 Confirm Flow Bill'), 'ff200000-0000-4000-8000-000000000003'::uuid, 'H5 category_id updated correctly via confirm_command()');
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'H1 Confirm Flow Bill'), 'ff300000-0000-4000-8000-000000000003'::uuid, 'H6 merchant_identity_id updated correctly via confirm_command()');

-- ── I. Non-existent category_id/merchant_identity_id still rejected ─────

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select throws_ok($$
  select create_bill(
    p_user_id => 'ff000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'I1 Nonexistent Category Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_category_id => 'ff900000-0000-4000-8000-000000000001'::uuid
  );
$$, 'P0001', 'category_not_found', 'I1 create_bill with a category_id that does not exist at all is rejected (distinct from the ownership case, same error acceptable)');
reset role;
select is((select count(*)::int from public.bill_definitions where merchant_pattern = 'I1 Nonexistent Category Bill'), 0, 'I2 no bill_definitions row was left behind');

set local role authenticated;
select pg_temp.as_user('ff000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.bill_definitions set merchant_identity_id = 'ff900000-0000-4000-8000-000000000002'::uuid
    where id = 'ff400000-0000-4000-8000-000000000001';
$$, 'P0001', 'merchant_identity_not_found', 'I3 direct UPDATE to a merchant_identity_id that does not exist at all is rejected');
reset role;
select is((select merchant_identity_id from public.bill_definitions where id = 'ff400000-0000-4000-8000-000000000001'), null::uuid, 'I4 merchant_identity_id remains NULL, unchanged by the rejected UPDATE');

select * from finish();
rollback;
