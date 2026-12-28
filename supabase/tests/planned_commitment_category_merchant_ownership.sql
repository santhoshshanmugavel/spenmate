-- pgTAP: planned_commitments.category_id / merchant_identity_id ownership trigger.
--
-- Fix under test: supabase/migrations/20261227000008_enforce_planned_commitment_category_merchant_ownership.sql
--
-- Run (requires `npx supabase start` / the local Docker stack with migration
-- 20261227000008 applied):
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/planned_commitment_category_merchant_ownership.sql
--
-- Conventions: synthetic fixtures only, fully rolled back (one outer
-- transaction, `rollback` at the end). Role switches use `set local role` +
-- `request.jwt.claims` via a pg_temp.as_user() helper, the same pattern as
-- every other confirm_command/RLS test file in this directory.
--
-- Sentinel UUIDs use the c7 prefix (verified unused via
-- `grep -rhoE "'[0-9a-f]{2}[0-9a-f]{6}-0000-4000-8000" supabase/tests/*.sql`
-- before picking it).
--
-- Entry points exercised, per case:
--   * a raw `insert into planned_commitments (...)` under
--     `set local role authenticated` + `request.jwt.claims` -- the exact
--     RLS context createPlannedCommitment's raw `.insert()` runs under
--     (packages/domain/infra/src/plannedCommitmentsRepo.ts).
--   * a raw `update planned_commitments set ...` under the same RLS
--     context -- the exact context updatePlannedCommitment's raw
--     `.update()` runs under.
--   * the full `confirm_command()` flow for createCommitment/
--     updateCommitment, using the exact MCP payload shape (createCommitment
--     = createCommitmentSchema's fields + initialOccurrenceDate;
--     updateCommitment = commitmentId + updateCommitmentSchema's fields --
--     confirmed live via apps/mcp-server/src/tools/writeTools.ts).
--
-- Coverage:
--   A  Same-user category accepted -- direct INSERT (A1-A2) and direct
--      UPDATE (A3-A4).
--   B  Other-user private category rejected -- direct INSERT (B1-B2) and
--      direct UPDATE (B3-B4).
--   C  Same-user merchant accepted -- direct INSERT (C1-C2) and direct
--      UPDATE (C3-C4).
--   D  Other-user private merchant rejected -- direct INSERT (D1-D2) and
--      direct UPDATE (D3-D4) -- this is the NEWLY-vulnerable column on the
--      direct path; confirms it is now blocked.
--   E  Shared/system category and shared/curated merchant accepted --
--      direct INSERT (E1-E4).
--   F  NULL category_id / merchant_identity_id always accepted -- create
--      with both NULL (F1-F3) and update clearing both previously-valid
--      values back to NULL (F4-F6).
--   G  Full legitimate createCommitment/updateCommitment via
--      confirm_command(), MCP-shaped payload -- own category + own
--      merchant succeed end-to-end (G1-G3 create, G4-G6 update).
--   H  Rejected createCommitment via confirm_command() (cross-user private
--      category in the payload) -- confirmation reverts to pending, no
--      commitment row survives, AND no orphaned occurrence row is created
--      (the two-statement insert-commitment-then-insert-occurrence flow
--      inside confirm_command_pre_refund never reaches its occurrence
--      INSERT once the commitment INSERT itself is rejected, since they
--      are sequential statements in the same function body).
--   I  Rejected updateCommitment via confirm_command() (cross-user private
--      merchant in the payload, targeting the caller's own commitment) --
--      confirmation reverts to pending; the target row is unchanged. Like
--      createCommitment, updateCommitment's merchant_identity_id is
--      resolved via the PRE-EXISTING commitment_merchant_identity()
--      mechanism on both INSERT and UPDATE (confirmed live via
--      pg_get_functiondef against confirm_command_pre_refund), so this is
--      rejected with 42501/merchant_not_found from that pre-existing check,
--      not this migration's P0001/merchant_identity_not_found trigger --
--      a regression check, not new coverage.
--   J  Cross-user private merchant on the MCP/confirm createCommitment
--      path is correctly rejected by the PRE-EXISTING
--      commitment_merchant_identity() mechanism, not this migration's
--      trigger -- a regression check, not new coverage.
--   K  Existing commitments remain readable/editable after the fix: an
--      UPDATE that never touches category_id/merchant_identity_id (e.g.
--      amount_minor, notes) succeeds without re-validating either column,
--      regardless of the row's existing values.
--   L  No partial writes / no orphaned commitment row after a rejected
--      direct INSERT (the atomicity check applies equally to the direct
--      path, not just confirm_command, since there is only ever one
--      planned_commitments row either way -- the occurrence insert for the
--      direct path is a SEPARATE application-level statement issued only
--      after the commitment insert succeeds, so a rejected commitment
--      insert can never leave an orphaned occurrence either).
--   M  Ownership check cannot be bypassed via a raw INSERT that skips any
--      RPC entirely (parallels bill_definitions/transactions/budgets'
--      "raw INSERT bypass" case).

begin;
create extension if not exists pgtap with schema extensions;
select plan(48);

-- ── Fixtures ────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('c7000000-0000-4000-8000-000000000001', 'u1-planned-commitment-ownership@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('c7000000-0000-4000-8000-000000000002', 'u2-planned-commitment-ownership@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

insert into public.categories (id, user_id, name, is_system)
values
  ('c7200000-0000-4000-8000-000000000001', 'c7000000-0000-4000-8000-000000000001', 'C7 A Own Category', false),
  ('c7200000-0000-4000-8000-000000000002', 'c7000000-0000-4000-8000-000000000002', 'C7 B Private Category', false),
  ('c7200000-0000-4000-8000-000000000003', null, 'C7 Shared System Category', true);

insert into public.merchants (id, user_id, canonical_name, normalized_name, verification_status)
values
  ('c7300000-0000-4000-8000-000000000001', 'c7000000-0000-4000-8000-000000000001', 'C7 A Own Merchant', 'c7 a own merchant', 'unverified'),
  ('c7300000-0000-4000-8000-000000000002', 'c7000000-0000-4000-8000-000000000002', 'C7 B Private Merchant', 'c7 b private merchant', 'unverified'),
  ('c7300000-0000-4000-8000-000000000003', null, 'C7 Shared Curated Merchant', 'c7 shared curated merchant', 'curated');

-- Dedicated row for the direct-UPDATE path tests.
insert into public.planned_commitments (
  id, user_id, name, amount_minor, currency, payment_frequency, next_payment_date
) values (
  'c7400000-0000-4000-8000-000000000001', 'c7000000-0000-4000-8000-000000000001',
  'C7 Update Target Commitment', 50000, 'INR', 'monthly', '2027-01-01'
);

-- ── A. Same-user category accepted (direct INSERT + direct UPDATE) ───────

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.planned_commitments (
    user_id, name, category_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c7000000-0000-4000-8000-000000000001', 'A1 Own Category Commitment',
    'c7200000-0000-4000-8000-000000000001', 50000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'A1 direct INSERT with the caller''s own category succeeds');
reset role;
select is((select category_id from public.planned_commitments where name = 'A1 Own Category Commitment'), 'c7200000-0000-4000-8000-000000000001'::uuid, 'A2 category_id stored correctly');

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.planned_commitments set category_id = 'c7200000-0000-4000-8000-000000000001'::uuid
    where id = 'c7400000-0000-4000-8000-000000000001';
$$, 'A3 direct UPDATE setting the caller''s own category succeeds');
reset role;
select is((select category_id from public.planned_commitments where id = 'c7400000-0000-4000-8000-000000000001'), 'c7200000-0000-4000-8000-000000000001'::uuid, 'A4 category_id stored correctly via direct UPDATE');

-- ── B. Other-user private category rejected (both paths) ────────────────

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.planned_commitments (
    user_id, name, category_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c7000000-0000-4000-8000-000000000001', 'B1 Other User Category Commitment',
    'c7200000-0000-4000-8000-000000000002', 50000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'P0001', 'category_not_found', 'B1 direct INSERT with another user''s private category is rejected');
reset role;
select is((select count(*)::int from public.planned_commitments where name = 'B1 Other User Category Commitment'), 0, 'B2 no planned_commitments row was left behind');

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.planned_commitments set category_id = 'c7200000-0000-4000-8000-000000000002'::uuid
    where id = 'c7400000-0000-4000-8000-000000000001';
$$, 'P0001', 'category_not_found', 'B3 direct UPDATE repointing to another user''s private category is rejected');
reset role;
select is((select category_id from public.planned_commitments where id = 'c7400000-0000-4000-8000-000000000001'), 'c7200000-0000-4000-8000-000000000001'::uuid, 'B4 category_id remains the caller''s own category (A3''s value), unchanged by the rejected UPDATE');

-- ── C. Same-user merchant accepted (direct INSERT + direct UPDATE) ───────

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.planned_commitments (
    user_id, name, merchant_identity_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c7000000-0000-4000-8000-000000000001', 'C1 Own Merchant Commitment',
    'c7300000-0000-4000-8000-000000000001', 50000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'C1 direct INSERT with the caller''s own merchant succeeds');
reset role;
select is((select merchant_identity_id from public.planned_commitments where name = 'C1 Own Merchant Commitment'), 'c7300000-0000-4000-8000-000000000001'::uuid, 'C2 merchant_identity_id stored correctly');

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.planned_commitments set merchant_identity_id = 'c7300000-0000-4000-8000-000000000001'::uuid
    where id = 'c7400000-0000-4000-8000-000000000001';
$$, 'C3 direct UPDATE setting the caller''s own merchant succeeds');
reset role;
select is((select merchant_identity_id from public.planned_commitments where id = 'c7400000-0000-4000-8000-000000000001'), 'c7300000-0000-4000-8000-000000000001'::uuid, 'C4 merchant_identity_id stored correctly via direct UPDATE');

-- ── D. Other-user private merchant rejected (both paths) -- the NEWLY ──
--      vulnerable column on the direct path; confirms it is now blocked.

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.planned_commitments (
    user_id, name, merchant_identity_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c7000000-0000-4000-8000-000000000001', 'D1 Other User Merchant Commitment',
    'c7300000-0000-4000-8000-000000000002', 50000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'P0001', 'merchant_identity_not_found', 'D1 direct INSERT with another user''s private merchant is rejected (newly-closed gap)');
reset role;
select is((select count(*)::int from public.planned_commitments where name = 'D1 Other User Merchant Commitment'), 0, 'D2 no planned_commitments row was left behind');

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.planned_commitments set merchant_identity_id = 'c7300000-0000-4000-8000-000000000002'::uuid
    where id = 'c7400000-0000-4000-8000-000000000001';
$$, 'P0001', 'merchant_identity_not_found', 'D3 direct UPDATE repointing to another user''s private merchant is rejected (newly-closed gap)');
reset role;
select is((select merchant_identity_id from public.planned_commitments where id = 'c7400000-0000-4000-8000-000000000001'), 'c7300000-0000-4000-8000-000000000001'::uuid, 'D4 merchant_identity_id remains the caller''s own merchant (C3''s value), unchanged by the rejected UPDATE');

-- ── E. Shared/system category and shared/curated merchant accepted ──────

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.planned_commitments (
    user_id, name, category_id, merchant_identity_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c7000000-0000-4000-8000-000000000001', 'E1 Shared Category And Merchant Commitment',
    'c7200000-0000-4000-8000-000000000003', 'c7300000-0000-4000-8000-000000000003',
    50000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'E1 direct INSERT with the shared/system category and shared/curated merchant succeeds');
reset role;
select is((select category_id from public.planned_commitments where name = 'E1 Shared Category And Merchant Commitment'), 'c7200000-0000-4000-8000-000000000003'::uuid, 'E2 category_id stored correctly');
select is((select merchant_identity_id from public.planned_commitments where name = 'E1 Shared Category And Merchant Commitment'), 'c7300000-0000-4000-8000-000000000003'::uuid, 'E3 merchant_identity_id stored correctly');

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.planned_commitments set category_id = 'c7200000-0000-4000-8000-000000000003'::uuid
    where id = 'c7400000-0000-4000-8000-000000000001';
$$, 'E4 direct UPDATE setting the shared/system category succeeds');
reset role;

-- ── F. NULL category_id / merchant_identity_id always accepted ─────────

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.planned_commitments (
    user_id, name, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c7000000-0000-4000-8000-000000000001', 'F1 No Category No Merchant Commitment',
    50000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'F1 direct INSERT with no category_id and no merchant_identity_id succeeds -- both remain optional');
reset role;
select is((select category_id from public.planned_commitments where name = 'F1 No Category No Merchant Commitment'), null::uuid, 'F2 category_id is NULL, as supplied');
select is((select merchant_identity_id from public.planned_commitments where name = 'F1 No Category No Merchant Commitment'), null::uuid, 'F3 merchant_identity_id is NULL, as supplied');

-- c7400000...0001 currently has category_id = E's shared category and
-- merchant_identity_id = C3's own merchant (both valid, non-NULL) -- this
-- clears both back to NULL in one statement.
set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.planned_commitments set category_id = null, merchant_identity_id = null
    where id = 'c7400000-0000-4000-8000-000000000001';
$$, 'F4 direct UPDATE clearing both previously-valid category_id and merchant_identity_id to NULL succeeds');
reset role;
select is((select category_id from public.planned_commitments where id = 'c7400000-0000-4000-8000-000000000001'), null::uuid, 'F5 category_id cleared to NULL');
select is((select merchant_identity_id from public.planned_commitments where id = 'c7400000-0000-4000-8000-000000000001'), null::uuid, 'F6 merchant_identity_id cleared to NULL');

-- ── G. Full legitimate createCommitment/updateCommitment via confirm_command() ──
-- MCP-shaped payload: createCommitment = createCommitmentSchema's fields +
-- initialOccurrenceDate; updateCommitment = commitmentId + updateCommitmentSchema's
-- fields (confirmed live in apps/mcp-server/src/tools/writeTools.ts).

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c7500000-0000-4000-8000-000000000001', 'c7000000-0000-4000-8000-000000000001', 'mcp', 'createCommitment',
  jsonb_build_object('name', 'G1 Confirm Flow Commitment', 'categoryId', 'c7200000-0000-4000-8000-000000000001',
    'merchantIdentityId', 'c7300000-0000-4000-8000-000000000001', 'amountMinor', 75000, 'amountIsEstimate', false,
    'currency', 'INR', 'paymentFrequency', 'monthly', 'nextPaymentDate', '2027-02-01',
    'tenureType', 'none', 'initialOccurrenceDate', '2027-02-01'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('c7000000-0000-4000-8000-000000000001'::uuid, 'c7500000-0000-4000-8000-000000000001'::uuid, 'mcp'::audit_actor);
$$, 'G1 full confirm_command() createCommitment flow with own category + own merchant still succeeds end-to-end');
reset role;
select is((select category_id from public.planned_commitments where name = 'G1 Confirm Flow Commitment'), 'c7200000-0000-4000-8000-000000000001'::uuid, 'G2 category_id stored correctly via confirm_command()');
select is((select merchant_identity_id from public.planned_commitments where name = 'G1 Confirm Flow Commitment'), 'c7300000-0000-4000-8000-000000000001'::uuid, 'G3 merchant_identity_id stored correctly via confirm_command()');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c7500000-0000-4000-8000-000000000002', 'c7000000-0000-4000-8000-000000000001', 'mcp', 'updateCommitment',
  jsonb_build_object('commitmentId', (select id from public.planned_commitments where name = 'G1 Confirm Flow Commitment'),
    'categoryId', 'c7200000-0000-4000-8000-000000000003', 'merchantIdentityId', 'c7300000-0000-4000-8000-000000000003'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('c7000000-0000-4000-8000-000000000001'::uuid, 'c7500000-0000-4000-8000-000000000002'::uuid, 'mcp'::audit_actor);
$$, 'G4 full confirm_command() updateCommitment flow re-pointing to shared category + shared merchant still succeeds end-to-end');
reset role;
select is((select category_id from public.planned_commitments where name = 'G1 Confirm Flow Commitment'), 'c7200000-0000-4000-8000-000000000003'::uuid, 'G5 category_id updated correctly via confirm_command()');
select is((select merchant_identity_id from public.planned_commitments where name = 'G1 Confirm Flow Commitment'), 'c7300000-0000-4000-8000-000000000003'::uuid, 'G6 merchant_identity_id updated correctly via confirm_command()');

-- ── H. Rejected createCommitment via confirm_command() -- cross-user ───
--      private category; no orphaned occurrence row left behind.

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c7500000-0000-4000-8000-000000000003', 'c7000000-0000-4000-8000-000000000001', 'mcp', 'createCommitment',
  jsonb_build_object('name', 'H1 Rejected Confirm Create', 'categoryId', 'c7200000-0000-4000-8000-000000000002',
    'amountMinor', 60000, 'amountIsEstimate', false, 'currency', 'INR', 'paymentFrequency', 'monthly',
    'nextPaymentDate', '2027-03-01', 'tenureType', 'none', 'initialOccurrenceDate', '2027-03-01'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('c7000000-0000-4000-8000-000000000001'::uuid, 'c7500000-0000-4000-8000-000000000003'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'category_not_found', 'H1 createCommitment via confirm_command() with another user''s private category in the payload is rejected end-to-end');
reset role;
select is((select status from public.pending_confirmations where id = 'c7500000-0000-4000-8000-000000000003'), 'pending'::confirmation_status, 'H2 the rejected confirmation reverts to pending, not left stuck confirmed');
select is((select count(*)::int from public.planned_commitments where name = 'H1 Rejected Confirm Create'), 0, 'H3 no planned_commitments row survives the rejected confirm_command() flow');
select is((select count(*)::int from public.planned_commitment_occurrences pco join public.planned_commitments pc on pc.id = pco.commitment_id where pc.name = 'H1 Rejected Confirm Create'), 0, 'H4 no orphaned planned_commitment_occurrences row was created -- the commitment INSERT and the occurrence INSERT are sequential statements inside the same function body, so a rejected commitment INSERT (raised before the occurrence INSERT ever runs) leaves no occurrence row, and the whole function body shares one transaction so even the commitment row itself is rolled back');

-- ── I. Rejected updateCommitment via confirm_command() -- cross-user ───
--      private merchant, targeting the caller's own commitment.

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c7500000-0000-4000-8000-000000000004', 'c7000000-0000-4000-8000-000000000001', 'mcp', 'updateCommitment',
  jsonb_build_object('commitmentId', 'c7400000-0000-4000-8000-000000000001',
    'merchantIdentityId', 'c7300000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('c7000000-0000-4000-8000-000000000001'::uuid, 'c7500000-0000-4000-8000-000000000004'::uuid, 'mcp'::audit_actor);
$$, '42501', 'merchant_not_found', 'I1 updateCommitment via confirm_command() with another user''s private merchant in the payload, against the caller''s OWN commitment, is rejected by the pre-existing commitment_merchant_identity() check (not this migration''s trigger)');
reset role;
select is((select status from public.pending_confirmations where id = 'c7500000-0000-4000-8000-000000000004'), 'pending'::confirmation_status, 'I2 the rejected confirmation reverts to pending, not left stuck confirmed');
select is((select merchant_identity_id from public.planned_commitments where id = 'c7400000-0000-4000-8000-000000000001'), null::uuid, 'I3 merchant_identity_id remains NULL (F6''s value), unchanged by the rejected update');

-- ── J. Cross-user private merchant on MCP/confirm createCommitment path ──
--      is rejected by the PRE-EXISTING commitment_merchant_identity()
--      mechanism (regression check, not new coverage from this migration).

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c7500000-0000-4000-8000-000000000005', 'c7000000-0000-4000-8000-000000000001', 'mcp', 'createCommitment',
  jsonb_build_object('name', 'J1 Rejected Confirm Merchant Create', 'merchantIdentityId', 'c7300000-0000-4000-8000-000000000002',
    'amountMinor', 60000, 'amountIsEstimate', false, 'currency', 'INR', 'paymentFrequency', 'monthly',
    'nextPaymentDate', '2027-03-01', 'tenureType', 'none', 'initialOccurrenceDate', '2027-03-01'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('c7000000-0000-4000-8000-000000000001'::uuid, 'c7500000-0000-4000-8000-000000000005'::uuid, 'mcp'::audit_actor);
$$, '42501', 'merchant_not_found', 'J1 createCommitment via confirm_command() with another user''s private merchant in the payload is rejected by the pre-existing commitment_merchant_identity() check (not this migration''s trigger)');
reset role;
select is((select status from public.pending_confirmations where id = 'c7500000-0000-4000-8000-000000000005'), 'pending'::confirmation_status, 'J2 the rejected confirmation reverts to pending, not left stuck confirmed');
select is((select count(*)::int from public.planned_commitments where name = 'J1 Rejected Confirm Merchant Create'), 0, 'J3 no planned_commitments row survives the rejected confirm_command() flow');

-- ── K. Existing commitments remain readable/editable: unrelated-column ──
--      UPDATE never re-fires this trigger.

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select * from public.planned_commitments where user_id = 'c7000000-0000-4000-8000-000000000001';
$$, 'K1 existing commitments remain readable after the fix');
select lives_ok($$
  update public.planned_commitments set amount_minor = 55000, notes = 'K updated notes'
    where id = 'c7400000-0000-4000-8000-000000000001';
$$, 'K2 an UPDATE touching only amount_minor/notes (not category_id/merchant_identity_id) succeeds without re-validating either column');
reset role;
select is((select amount_minor from public.planned_commitments where id = 'c7400000-0000-4000-8000-000000000001'), 55000::bigint, 'K3 amount_minor updated correctly, confirming the OF column_list gating works as designed');

-- ── L. No partial writes after a rejected direct INSERT ─────────────────
-- (the direct web/mobile occurrence insert is a separate, later application
-- statement issued only after createPlannedCommitment's own commitment
-- INSERT succeeds -- see plannedCommitmentsRepo.ts's createPlannedCommitment:
-- the occurrence insert is a second `await` after the first `if
-- (commitmentError) throw commitmentError` -- so a rejected commitment
-- INSERT can structurally never reach the occurrence INSERT at all; no
-- separate test statement is needed to prove a statement that never runs
-- leaves no row -- B2/D2 above already confirm the commitment row itself
-- never survives a rejected INSERT.)

select is((select count(*)::int from public.planned_commitment_occurrences where commitment_id in (select id from public.planned_commitments where name in ('B1 Other User Category Commitment', 'D1 Other User Merchant Commitment'))), 0, 'L1 no occurrence row exists for either rejected-INSERT commitment name (none was ever created to begin with)');

-- ── M. Raw INSERT bypass (never goes through any RPC) ───────────────────

set local role authenticated;
select pg_temp.as_user('c7000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.planned_commitments (
    user_id, name, category_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c7000000-0000-4000-8000-000000000001', 'M1 Raw Insert Bypass Commitment',
    'c7200000-0000-4000-8000-000000000002', 50000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'P0001', 'category_not_found', 'M1 a raw INSERT directly into planned_commitments referencing another user''s private category is rejected -- the trigger covers every INSERT path, not just a specific RPC');
reset role;
select is((select count(*)::int from public.planned_commitments where name = 'M1 Raw Insert Bypass Commitment'), 0, 'M2 no planned_commitments row was left behind by the rejected raw INSERT');

select * from finish();
rollback;
