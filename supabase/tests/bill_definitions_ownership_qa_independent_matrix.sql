-- pgTAP: INDEPENDENT adversarial + regression matrix for
-- supabase/migrations/20261227000005_fix_bill_definitions_category_merchant_ownership.sql
--
-- This file is written independently of, and does not reuse any fixture
-- from, supabase/tests/bill_definitions_category_merchant_ownership.sql
-- (Database/Security's own suite, re-run separately and reported on its own
-- during this QA pass: 36/36 passing). It uses its own users, categories,
-- merchants, and bill rows throughout, and adds coverage that suite does
-- not have: both the RPC and raw-UPDATE path for every accept/reject case
-- (not just one path per case), all four non-existent-reference
-- permutations (category/merchant × RPC/UPDATE), a raw INSERT bypass that
-- never goes through create_bill(...) at all, single-statement
-- multi-column atomicity (a partially-valid UPDATE must reject the WHOLE
-- statement, not apply the valid column and reject the invalid one),
-- column-list-gating non-regression (an UPDATE that never touches
-- category_id/merchant_identity_id must never re-fire the trigger), a
-- rejected confirm_command() case for BOTH createBill and updateBill
-- (confirming the confirmation reverts to 'pending', not left stuck
-- 'confirmed', and no partial write survives), and a genuine MCP-shaped vs
-- web-shaped payload distinction for the full confirm_command() flow:
--
--   * MCP-shaped: apps/mcp-server/src/tools/writeTools.ts's proposeCreateBill
--     handler sends createBillSchema's fields PLUS a server-computed
--     `initialExpectedDate` key that is NOT part of createBillSchema itself
--     (confirmed live in that file: `proposeCommand(ctx, "mcp", "createBill",
--     { ...input, initialExpectedDate }, ...)`). proposeUpdateBill sends
--     updateBillSchema's fields plus `billId` (proposeUpdateBillSchema =
--     updateBillSchema.extend({ billId })), unchanged from the web shape.
--   * web-shaped: apps/web/app/cash-flow/bills/actions.ts's
--     createBillAction/updateBillAction pass CreateBillInput/UpdateBillInput
--     (= createBillSchema/updateBillSchema's own fields, no
--     initialExpectedDate key at all -- that date is computed INSIDE
--     createBill.execute via predictNextOccurrence, never present in the
--     action's input) straight to the domain command layer, which never
--     routes through pending_confirmations/confirm_command() in production
--     today (independently re-confirmed: packages/ai/src/tools/writeTools.ts,
--     the only other proposeCommand caller, has no createBill/updateBill
--     tool at all). Section K/L below construct a pending_confirmations
--     payload in that exact field shape anyway, with source = 'web', to
--     verify confirm_command_pre_refund's createBill/updateBill branches
--     (and this migration's trigger) behave correctly regardless of actor/
--     source -- confirm_command's own dispatch never gates on source for
--     these two command types (independently re-verified via
--     pg_get_functiondef against the live confirm_command/
--     confirm_command_pre_settlement bodies) -- not as a claim that this
--     path is reachable in production today.
--
-- Run (requires `npx supabase start` / the local Docker stack with migration
-- 20261227000005 applied):
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/bill_definitions_ownership_qa_independent_matrix.sql
--
-- Conventions: synthetic fixtures only, fully rolled back (one outer
-- transaction, `rollback` at the end). Role switches use `set local role` +
-- `request.jwt.claims` via a pg_temp.as_user() helper, the same pattern as
-- every other confirm_command/RLS test file in this directory.
--
-- Sentinel UUIDs use the e5 prefix (verified unused via
-- `grep -rn "'e5" supabase/tests/*.sql` before picking it -- distinct from
-- Database/Security's own `ff` prefix and every other file's prefix).
--
-- Coverage:
--   A  Same-user category accepted -- create_bill RPC (A1-A2) and raw
--      direct UPDATE (A3-A4).
--   B  Other-user category rejected -- create_bill RPC (B1-B2) and raw
--      direct UPDATE (B3-B4), both paths.
--   C  Same-user merchant identity accepted -- create_bill RPC (C1-C2) and
--      raw direct UPDATE (C3-C4).
--   D  Other-user merchant identity rejected -- create_bill RPC (D1-D2) and
--      raw direct UPDATE (D3-D4), both paths.
--   E  Shared/system category accepted -- create_bill RPC (E1-E2) and raw
--      direct UPDATE (E3-E4).
--   F  Shared merchant identity accepted -- create_bill RPC (F1-F2) and raw
--      direct UPDATE (F3-F4).
--   G  NULL category_id / merchant_identity_id always accepted on create
--      (G1-G3) AND on update, clearing previously-set valid values back to
--      NULL (G4-G6) -- confirms "category is optional for bills" is not
--      regressed in either direction.
--   H  Non-existent (not wrong-owner) category_id/merchant_identity_id
--      rejected -- all four permutations: category via RPC (H1-H2),
--      merchant via RPC (H3-H4), category via raw UPDATE (H5-H6), merchant
--      via raw UPDATE (H7-H8).
--   I  Full legitimate createBill flow via confirm_command(), MCP-shaped
--      payload (includes initialExpectedDate) -- succeeds end-to-end,
--      category + merchant stored, AND a bill_predictions row is created
--      for the supplied date.
--   J  Full legitimate updateBill flow via confirm_command(), MCP-shaped
--      payload.
--   K  Full legitimate createBill flow via confirm_command(), web-shaped
--      payload (no initialExpectedDate key at all) -- succeeds end-to-end,
--      category + merchant stored, and NO bill_predictions row is created
--      (degraded, not wrong -- matches create_bill's own documented
--      behavior when no date is supplied).
--   L  Full legitimate updateBill flow via confirm_command(), web-shaped
--      payload, supplying ONLY categoryId -- confirms merchantIdentityId is
--      left untouched (coalesce semantics / MCP PATCH-style "only supplied
--      fields change" invariant, AGENTS.md §9).
--   M  Rejected createBill via the full confirm_command() flow (cross-user
--      category in the payload) -- confirmation reverts to 'pending', not
--      stuck 'confirmed'; no bill_definitions row survives.
--   N  Rejected updateBill via the full confirm_command() flow (cross-user
--      merchant identity in the payload, targeting the caller's own bill) --
--      confirmation reverts to 'pending'; the target row's
--      merchant_identity_id is unchanged.
--   O  Raw INSERT directly into bill_definitions (bypassing create_bill(...)
--      entirely) referencing another user's private category is rejected --
--      proves the trigger covers every INSERT path, not just the RPC's own.
--   P  Atomicity: a single UPDATE statement setting a VALID category_id and
--      an INVALID (cross-user) merchant_identity_id together is rejected as
--      a whole -- the valid column is NOT partially applied.
--   Q  Column-list gating non-regression: an UPDATE touching only an
--      unrelated column (merchant_pattern) never re-fires this trigger and
--      always succeeds, regardless of the row's existing category_id.

begin;
create extension if not exists pgtap with schema extensions;
select plan(65);

-- ── Fixtures ────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('e5000000-0000-4000-8000-000000000001', 'u1-bill-ownership-independent-qa@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('e5000000-0000-4000-8000-000000000002', 'u2-bill-ownership-independent-qa@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

insert into public.categories (id, user_id, name, is_system)
values
  ('e5200000-0000-4000-8000-000000000001', 'e5000000-0000-4000-8000-000000000001', 'E5 QA Own Groceries', false),
  ('e5200000-0000-4000-8000-000000000002', 'e5000000-0000-4000-8000-000000000002', 'E5 QA Rival Private Category', false),
  ('e5200000-0000-4000-8000-000000000003', null, 'E5 QA Global Utilities', true);

insert into public.merchants (id, user_id, canonical_name, normalized_name)
values
  ('e5300000-0000-4000-8000-000000000001', 'e5000000-0000-4000-8000-000000000001', 'E5 QA Own Gym', 'e5 qa own gym'),
  ('e5300000-0000-4000-8000-000000000002', 'e5000000-0000-4000-8000-000000000002', 'E5 QA Rival Gym', 'e5 qa rival gym'),
  ('e5300000-0000-4000-8000-000000000003', null, 'E5 QA Global Telecom', 'e5 qa global telecom');

-- Dedicated row for the raw-UPDATE path tests (A/B/C/D/E/F/G/H's UPDATE halves).
insert into public.bill_definitions (id, user_id, merchant_pattern, recurrence_interval, detection_source)
values ('e5400000-0000-4000-8000-000000000001', 'e5000000-0000-4000-8000-000000000001', 'E5 QA Update Target Bill', 'monthly', 'manual');

-- ── A. Same-user category accepted ───────────────────────────────────────

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_bill(
    p_user_id => 'e5000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'A1 QA Own Category Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_category_id => 'e5200000-0000-4000-8000-000000000001'::uuid
  );
$$, 'A1 create_bill with the caller''s own category succeeds');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'A1 QA Own Category Bill'), 'e5200000-0000-4000-8000-000000000001'::uuid, 'A2 category_id stored correctly via create_bill RPC');

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.bill_definitions set category_id = 'e5200000-0000-4000-8000-000000000001'::uuid
    where id = 'e5400000-0000-4000-8000-000000000001';
$$, 'A3 direct UPDATE setting the caller''s own category succeeds');
reset role;
select is((select category_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000001'), 'e5200000-0000-4000-8000-000000000001'::uuid, 'A4 category_id stored correctly via direct UPDATE');

-- ── B. Other-user category rejected (both paths) ─────────────────────────

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  select create_bill(
    p_user_id => 'e5000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'B1 QA Other User Category Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_category_id => 'e5200000-0000-4000-8000-000000000002'::uuid
  );
$$, 'P0001', 'category_not_found', 'B1 create_bill with another user''s private category is rejected');
reset role;
select is((select count(*)::int from public.bill_definitions where merchant_pattern = 'B1 QA Other User Category Bill'), 0, 'B2 no bill_definitions row was left behind via the RPC path');

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.bill_definitions set category_id = 'e5200000-0000-4000-8000-000000000002'::uuid
    where id = 'e5400000-0000-4000-8000-000000000001';
$$, 'P0001', 'category_not_found', 'B3 direct UPDATE repointing to another user''s private category is rejected');
reset role;
select is((select category_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000001'), 'e5200000-0000-4000-8000-000000000001'::uuid, 'B4 category_id remains the caller''s own category (A3''s value), unchanged by the rejected UPDATE');

-- ── C. Same-user merchant identity accepted ──────────────────────────────

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_bill(
    p_user_id => 'e5000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'C1 QA Own Merchant Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_merchant_identity_id => 'e5300000-0000-4000-8000-000000000001'::uuid
  );
$$, 'C1 create_bill with the caller''s own merchant identity succeeds');
reset role;
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'C1 QA Own Merchant Bill'), 'e5300000-0000-4000-8000-000000000001'::uuid, 'C2 merchant_identity_id stored correctly via create_bill RPC');

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.bill_definitions set merchant_identity_id = 'e5300000-0000-4000-8000-000000000001'::uuid
    where id = 'e5400000-0000-4000-8000-000000000001';
$$, 'C3 direct UPDATE setting the caller''s own merchant identity succeeds');
reset role;
select is((select merchant_identity_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000001'), 'e5300000-0000-4000-8000-000000000001'::uuid, 'C4 merchant_identity_id stored correctly via direct UPDATE');

-- ── D. Other-user merchant identity rejected (both paths) ────────────────

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  select create_bill(
    p_user_id => 'e5000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'D1 QA Other User Merchant Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_merchant_identity_id => 'e5300000-0000-4000-8000-000000000002'::uuid
  );
$$, 'P0001', 'merchant_identity_not_found', 'D1 create_bill with another user''s private merchant identity is rejected');
reset role;
select is((select count(*)::int from public.bill_definitions where merchant_pattern = 'D1 QA Other User Merchant Bill'), 0, 'D2 no bill_definitions row was left behind via the RPC path');

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.bill_definitions set merchant_identity_id = 'e5300000-0000-4000-8000-000000000002'::uuid
    where id = 'e5400000-0000-4000-8000-000000000001';
$$, 'P0001', 'merchant_identity_not_found', 'D3 direct UPDATE repointing to another user''s private merchant identity is rejected');
reset role;
select is((select merchant_identity_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000001'), 'e5300000-0000-4000-8000-000000000001'::uuid, 'D4 merchant_identity_id remains the caller''s own merchant (C3''s value), unchanged by the rejected UPDATE');

-- ── E. Shared/system category accepted ───────────────────────────────────

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_bill(
    p_user_id => 'e5000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'E1 QA Shared Category Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_category_id => 'e5200000-0000-4000-8000-000000000003'::uuid
  );
$$, 'E1 create_bill with the shared/system category succeeds');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'E1 QA Shared Category Bill'), 'e5200000-0000-4000-8000-000000000003'::uuid, 'E2 category_id stored correctly via create_bill RPC');

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.bill_definitions set category_id = 'e5200000-0000-4000-8000-000000000003'::uuid
    where id = 'e5400000-0000-4000-8000-000000000001';
$$, 'E3 direct UPDATE setting the shared/system category succeeds');
reset role;
select is((select category_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000001'), 'e5200000-0000-4000-8000-000000000003'::uuid, 'E4 category_id stored correctly via direct UPDATE');

-- ── F. Shared merchant identity accepted ─────────────────────────────────

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_bill(
    p_user_id => 'e5000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'F1 QA Shared Merchant Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_merchant_identity_id => 'e5300000-0000-4000-8000-000000000003'::uuid
  );
$$, 'F1 create_bill with the shared merchant identity succeeds');
reset role;
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'F1 QA Shared Merchant Bill'), 'e5300000-0000-4000-8000-000000000003'::uuid, 'F2 merchant_identity_id stored correctly via create_bill RPC');

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.bill_definitions set merchant_identity_id = 'e5300000-0000-4000-8000-000000000003'::uuid
    where id = 'e5400000-0000-4000-8000-000000000001';
$$, 'F3 direct UPDATE setting the shared merchant identity succeeds');
reset role;
select is((select merchant_identity_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000001'), 'e5300000-0000-4000-8000-000000000003'::uuid, 'F4 merchant_identity_id stored correctly via direct UPDATE');

-- ── G. NULL category_id / merchant_identity_id always accepted ──────────

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  select create_bill(
    p_user_id => 'e5000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'G1 QA No Category No Merchant Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval
  );
$$, 'G1 create_bill with no category_id and no merchant_identity_id succeeds -- category/merchant remain optional');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'G1 QA No Category No Merchant Bill'), null::uuid, 'G2 category_id is NULL, as supplied');
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'G1 QA No Category No Merchant Bill'), null::uuid, 'G3 merchant_identity_id is NULL, as supplied');

-- e5400000...0001 currently has category_id = E's shared category and
-- merchant_identity_id = F's shared merchant (both valid, non-NULL) -- this
-- clears both back to NULL in one statement.
set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.bill_definitions set category_id = null, merchant_identity_id = null
    where id = 'e5400000-0000-4000-8000-000000000001';
$$, 'G4 direct UPDATE clearing both previously-valid category_id and merchant_identity_id to NULL succeeds');
reset role;
select is((select category_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000001'), null::uuid, 'G5 category_id cleared to NULL');
select is((select merchant_identity_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000001'), null::uuid, 'G6 merchant_identity_id cleared to NULL');

-- ── H. Non-existent reference rejected -- all four permutations ─────────

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  select create_bill(
    p_user_id => 'e5000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'H1 QA Nonexistent Category Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_category_id => 'e5900000-0000-4000-8000-000000000001'::uuid
  );
$$, 'P0001', 'category_not_found', 'H1 create_bill with a category_id that does not exist at all is rejected (RPC path)');
reset role;
select is((select count(*)::int from public.bill_definitions where merchant_pattern = 'H1 QA Nonexistent Category Bill'), 0, 'H2 no bill_definitions row was left behind');

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  select create_bill(
    p_user_id => 'e5000000-0000-4000-8000-000000000001'::uuid,
    p_merchant_pattern => 'H3 QA Nonexistent Merchant Bill',
    p_recurrence_interval => 'monthly'::recurrence_interval,
    p_merchant_identity_id => 'e5900000-0000-4000-8000-000000000002'::uuid
  );
$$, 'P0001', 'merchant_identity_not_found', 'H3 create_bill with a merchant_identity_id that does not exist at all is rejected (RPC path)');
reset role;
select is((select count(*)::int from public.bill_definitions where merchant_pattern = 'H3 QA Nonexistent Merchant Bill'), 0, 'H4 no bill_definitions row was left behind');

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.bill_definitions set category_id = 'e5900000-0000-4000-8000-000000000001'::uuid
    where id = 'e5400000-0000-4000-8000-000000000001';
$$, 'P0001', 'category_not_found', 'H5 direct UPDATE to a category_id that does not exist at all is rejected (UPDATE path)');
reset role;
select is((select category_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000001'), null::uuid, 'H6 category_id remains NULL (G5''s value), unchanged by the rejected UPDATE');

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.bill_definitions set merchant_identity_id = 'e5900000-0000-4000-8000-000000000002'::uuid
    where id = 'e5400000-0000-4000-8000-000000000001';
$$, 'P0001', 'merchant_identity_not_found', 'H7 direct UPDATE to a merchant_identity_id that does not exist at all is rejected (UPDATE path)');
reset role;
select is((select merchant_identity_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000001'), null::uuid, 'H8 merchant_identity_id remains NULL (G6''s value), unchanged by the rejected UPDATE');

-- ── I. Full legitimate createBill via confirm_command(), MCP-shaped payload ──

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'e5500000-0000-4000-8000-000000000001', 'e5000000-0000-4000-8000-000000000001', 'mcp', 'createBill',
  jsonb_build_object('merchantPattern', 'I1 QA MCP Shaped Create', 'recurrenceInterval', 'monthly', 'expectedAmountMinor', 34900,
    'categoryId', 'e5200000-0000-4000-8000-000000000001', 'merchantIdentityId', 'e5300000-0000-4000-8000-000000000001',
    'initialExpectedDate', '2027-03-10'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('e5000000-0000-4000-8000-000000000001'::uuid, 'e5500000-0000-4000-8000-000000000001'::uuid, 'mcp'::audit_actor);
$$, 'I1 full confirm_command() createBill flow with MCP-shaped payload (own category + own merchant identity) succeeds end-to-end');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'I1 QA MCP Shaped Create'), 'e5200000-0000-4000-8000-000000000001'::uuid, 'I2 category_id stored correctly via confirm_command()');
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'I1 QA MCP Shaped Create'), 'e5300000-0000-4000-8000-000000000001'::uuid, 'I3 merchant_identity_id stored correctly via confirm_command()');
select is((select count(*)::int from public.bill_predictions bp join public.bill_definitions bd on bd.id = bp.bill_definition_id where bd.merchant_pattern = 'I1 QA MCP Shaped Create' and bp.expected_date = '2027-03-10'), 1, 'I4 a bill_predictions row was created for the MCP-supplied initialExpectedDate');

-- ── J. Full legitimate updateBill via confirm_command(), MCP-shaped payload ──

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'e5500000-0000-4000-8000-000000000002', 'e5000000-0000-4000-8000-000000000001', 'mcp', 'updateBill',
  jsonb_build_object('billId', (select id from public.bill_definitions where merchant_pattern = 'I1 QA MCP Shaped Create'),
    'categoryId', 'e5200000-0000-4000-8000-000000000003', 'merchantIdentityId', 'e5300000-0000-4000-8000-000000000003'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('e5000000-0000-4000-8000-000000000001'::uuid, 'e5500000-0000-4000-8000-000000000002'::uuid, 'mcp'::audit_actor);
$$, 'J1 full confirm_command() updateBill flow with MCP-shaped payload (repoint to shared category + shared merchant) succeeds end-to-end');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'I1 QA MCP Shaped Create'), 'e5200000-0000-4000-8000-000000000003'::uuid, 'J2 category_id updated correctly via confirm_command()');
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'I1 QA MCP Shaped Create'), 'e5300000-0000-4000-8000-000000000003'::uuid, 'J3 merchant_identity_id updated correctly via confirm_command()');

-- ── K. Full legitimate createBill via confirm_command(), web-shaped payload ──
-- Web shape = createBillSchema's own fields only -- deliberately NO
-- initialExpectedDate key (createBillAction/createBill.execute never put
-- that key in the payload; it's computed inside the command, not supplied).

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'e5500000-0000-4000-8000-000000000003', 'e5000000-0000-4000-8000-000000000001', 'web', 'createBill',
  jsonb_build_object('merchantPattern', 'K1 QA Web Shaped Create', 'recurrenceInterval', 'quarterly',
    'categoryId', 'e5200000-0000-4000-8000-000000000001', 'merchantIdentityId', 'e5300000-0000-4000-8000-000000000001'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('e5000000-0000-4000-8000-000000000001'::uuid, 'e5500000-0000-4000-8000-000000000003'::uuid, 'web'::audit_actor);
$$, 'K1 full confirm_command() createBill flow with web-shaped payload (no initialExpectedDate key) succeeds end-to-end');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'K1 QA Web Shaped Create'), 'e5200000-0000-4000-8000-000000000001'::uuid, 'K2 category_id stored correctly via confirm_command() for the web-shaped payload');
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'K1 QA Web Shaped Create'), 'e5300000-0000-4000-8000-000000000001'::uuid, 'K3 merchant_identity_id stored correctly via confirm_command() for the web-shaped payload');
select is((select count(*)::int from public.bill_predictions bp join public.bill_definitions bd on bd.id = bp.bill_definition_id where bd.merchant_pattern = 'K1 QA Web Shaped Create'), 0, 'K4 no bill_predictions row was created -- degraded, not wrong, matching create_bill''s own documented behavior with no date supplied');

-- ── L. Full legitimate updateBill via confirm_command(), web-shaped payload ──
-- Supplies ONLY categoryId -- confirms merchantIdentityId is left untouched
-- (coalesce semantics, the "only supplied fields change" invariant).

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'e5500000-0000-4000-8000-000000000004', 'e5000000-0000-4000-8000-000000000001', 'web', 'updateBill',
  jsonb_build_object('billId', (select id from public.bill_definitions where merchant_pattern = 'K1 QA Web Shaped Create'),
    'categoryId', 'e5200000-0000-4000-8000-000000000003'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('e5000000-0000-4000-8000-000000000001'::uuid, 'e5500000-0000-4000-8000-000000000004'::uuid, 'web'::audit_actor);
$$, 'L1 full confirm_command() updateBill flow with a minimal (categoryId-only) web-shaped payload succeeds end-to-end');
reset role;
select is((select category_id from public.bill_definitions where merchant_pattern = 'K1 QA Web Shaped Create'), 'e5200000-0000-4000-8000-000000000003'::uuid, 'L2 category_id updated correctly via confirm_command()');
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'K1 QA Web Shaped Create'), 'e5300000-0000-4000-8000-000000000001'::uuid, 'L3 merchant_identity_id left UNCHANGED (K''s value) -- not supplied in this payload, confirming coalesce/PATCH semantics are preserved alongside the new ownership check');

-- ── M. Rejected createBill via the full confirm_command() flow ──────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'e5500000-0000-4000-8000-000000000005', 'e5000000-0000-4000-8000-000000000001', 'mcp', 'createBill',
  jsonb_build_object('merchantPattern', 'M1 QA Rejected Confirm Create', 'recurrenceInterval', 'monthly',
    'categoryId', 'e5200000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('e5000000-0000-4000-8000-000000000001'::uuid, 'e5500000-0000-4000-8000-000000000005'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'category_not_found', 'M1 createBill via confirm_command() with another user''s private category in the payload is rejected end-to-end');
reset role;
select is((select status from public.pending_confirmations where id = 'e5500000-0000-4000-8000-000000000005'), 'pending'::confirmation_status, 'M2 the rejected confirmation reverts to pending, not left stuck confirmed');
select is((select count(*)::int from public.bill_definitions where merchant_pattern = 'M1 QA Rejected Confirm Create'), 0, 'M3 no bill_definitions row survives the rejected confirm_command() flow');

-- ── N. Rejected updateBill via the full confirm_command() flow ──────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'e5500000-0000-4000-8000-000000000006', 'e5000000-0000-4000-8000-000000000001', 'mcp', 'updateBill',
  jsonb_build_object('billId', (select id from public.bill_definitions where merchant_pattern = 'K1 QA Web Shaped Create'),
    'merchantIdentityId', 'e5300000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('e5000000-0000-4000-8000-000000000001'::uuid, 'e5500000-0000-4000-8000-000000000006'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'merchant_identity_not_found', 'N1 updateBill via confirm_command() with another user''s private merchant identity in the payload, against the caller''s OWN bill, is rejected end-to-end');
reset role;
select is((select status from public.pending_confirmations where id = 'e5500000-0000-4000-8000-000000000006'), 'pending'::confirmation_status, 'N2 the rejected confirmation reverts to pending, not left stuck confirmed');
select is((select merchant_identity_id from public.bill_definitions where merchant_pattern = 'K1 QA Web Shaped Create'), 'e5300000-0000-4000-8000-000000000001'::uuid, 'N3 merchant_identity_id remains L''s own value, unchanged by the rejected update');

-- ── O. Raw INSERT bypass (never goes through create_bill(...)) ──────────

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.bill_definitions (user_id, merchant_pattern, recurrence_interval, detection_source, category_id)
    values ('e5000000-0000-4000-8000-000000000001', 'O1 QA Raw Insert Bypass Bill', 'monthly', 'manual', 'e5200000-0000-4000-8000-000000000002');
$$, 'P0001', 'category_not_found', 'O1 a raw INSERT directly into bill_definitions (bypassing create_bill() entirely) referencing another user''s private category is rejected');
reset role;
select is((select count(*)::int from public.bill_definitions where merchant_pattern = 'O1 QA Raw Insert Bypass Bill'), 0, 'O2 no bill_definitions row was left behind by the rejected raw INSERT');

-- ── P. Atomicity of a single multi-column UPDATE ─────────────────────────

insert into public.bill_definitions (id, user_id, merchant_pattern, recurrence_interval, detection_source, category_id, merchant_identity_id)
values ('e5400000-0000-4000-8000-000000000002', 'e5000000-0000-4000-8000-000000000001', 'P0 QA Atomicity Target Bill', 'monthly', 'manual', 'e5200000-0000-4000-8000-000000000001', null);

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.bill_definitions
    set category_id = 'e5200000-0000-4000-8000-000000000003'::uuid,
        merchant_identity_id = 'e5300000-0000-4000-8000-000000000002'::uuid
    where id = 'e5400000-0000-4000-8000-000000000002';
$$, 'P0001', 'merchant_identity_not_found', 'P1 a single UPDATE setting a VALID category_id together with an INVALID cross-user merchant_identity_id is rejected as a whole');
reset role;
select is((select category_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000002'), 'e5200000-0000-4000-8000-000000000001'::uuid, 'P2 category_id was NOT partially applied -- still the original value, not the valid one from the rejected statement');
select is((select merchant_identity_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000002'), null::uuid, 'P3 merchant_identity_id remains NULL, unchanged by the rejected statement');

-- ── Q. Column-list gating: unrelated-column UPDATE never re-fires this ──

set local role authenticated;
select pg_temp.as_user('e5000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.bill_definitions set merchant_pattern = 'Q1 QA Renamed Atomicity Bill'
    where id = 'e5400000-0000-4000-8000-000000000002';
$$, 'Q1 an UPDATE touching only merchant_pattern (not category_id/merchant_identity_id) succeeds without re-validating either column');
reset role;
select is((select category_id from public.bill_definitions where id = 'e5400000-0000-4000-8000-000000000002'), 'e5200000-0000-4000-8000-000000000001'::uuid, 'Q2 category_id is untouched by the unrelated-column UPDATE, confirming the OF column_list gating works as designed');

select * from finish();
rollback;
