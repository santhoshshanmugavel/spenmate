-- pgTAP: independent QA matrix for planned_commitments.category_id /
-- merchant_identity_id ownership (Prompt 18 — independent of Database/
-- Security's own suite in planned_commitment_category_merchant_ownership.sql).
--
-- Fix under test: supabase/migrations/20261227000008_enforce_planned_commitment_category_merchant_ownership.sql
--
-- Run (requires the local Docker stack with migration 20261227000008 applied):
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/planned_commitment_ownership_qa_independent_matrix.sql
--
-- Independent fixtures: own two users, own sentinel UUID prefix (c8, verified
-- unused via `grep -rhoE "'[0-9a-f]{2}[0-9a-f]{6}-0000-4000-8000" supabase/tests/*.sql`
-- before picking it), fully isolated in one outer transaction + `rollback`.
--
-- This file deliberately covers two gaps found while re-reviewing Database/
-- Security's own suite (reported separately to the Lead):
--   1. No case there exercises confirm_command's updateCommitment branch
--      rejecting a cross-user PRIVATE CATEGORY (their suite's case for
--      updateCommitment via confirm_command only ever used a cross-user
--      MERCHANT payload) -- see section T below.
--   2. Their case "I" (updateCommitment via confirm_command with a cross-user
--      merchant) asserted the wrong error: it expected this migration's new
--      trigger (P0001/merchant_identity_not_found) to fire, but
--      updateCommitment resolves merchant_identity_id through the
--      PRE-EXISTING commitment_merchant_identity() function before the
--      UPDATE statement's NEW row is even formed (confirmed live via
--      pg_get_functiondef on confirm_command_pre_refund and via
--      20261213003000_mcp_commitment_merchant_identity.sql), so the actual,
--      correct error is 42501/merchant_not_found -- their suite's test 37
--      genuinely fails against the live database ("not ok 37"). Section V
--      below asserts the correct code for both createCommitment and
--      updateCommitment, as a regression check on commitment_merchant_identity(),
--      not as new coverage from this migration's trigger.
--
-- Coverage:
--   N  Same-user category accepted — direct INSERT (N1-N2) + direct UPDATE (N3-N4).
--   O  Same-user merchant accepted — direct INSERT (O1-O2) + direct UPDATE (O3-O4).
--   P  Shared/system category + shared/curated merchant accepted together,
--      INSERT (P1-P3) and UPDATE (P4-P5).
--   Q  Cross-user private category rejected — (a) direct raw INSERT.
--   R  Cross-user private category rejected — (b) direct raw UPDATE.
--   S  Cross-user private category rejected — (c) confirm_command createCommitment,
--      including no-orphaned-occurrence verification.
--   T  Cross-user private category rejected — (d) confirm_command updateCommitment
--      (the gap missing from Database/Security's own suite).
--   U  Cross-user private merchant rejected via the direct web path specifically
--      — create (U1-U2) and update (U3-U4).
--   V  Cross-user merchant on the MCP/confirm path still correctly rejected by
--      the PRE-EXISTING commitment_merchant_identity() mechanism, for BOTH
--      createCommitment (V1-V3) and updateCommitment (V4-V6), with the
--      CORRECT error code (42501/merchant_not_found).
--   W  NULL category_id/merchant_identity_id preserved — create with both NULL
--      (W1-W3), update clearing both back to NULL (W4-W6).
--   X  Archived-but-owned category is ACCEPTED, not rejected — matches
--      create_transaction's own precedent of no archived_at filter.
--   Y  Recurring commitment creation (initialOccurrenceDate set) via full
--      confirm_command() createCommitment, then the occurrence-advance flow
--      (mark paid, insert next occurrence, update next_payment_date only)
--      end-to-end, proving the fix does not break ordinary recurring commitments.
--   Z  Existing commitments remain readable/editable after the fix.
--  AA  Defense-in-depth: planned_commitment_occurrences' own FK makes an
--      orphaned occurrence impossible even if a caller ignored a rejected
--      commitment INSERT and tried anyway.
--  BB  Ownership check cannot be bypassed by a single combined malicious
--      INSERT that sets both category_id AND merchant_identity_id to another
--      user's private resources at once.

begin;
create extension if not exists pgtap with schema extensions;
select plan(57);

-- ── Fixtures ────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('c8000000-0000-4000-8000-000000000001', 'u1-planned-commitment-qa-matrix@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('c8000000-0000-4000-8000-000000000002', 'u2-planned-commitment-qa-matrix@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

insert into public.categories (id, user_id, name, is_system, archived_at)
values
  ('c8200000-0000-4000-8000-000000000001', 'c8000000-0000-4000-8000-000000000001', 'C8 Own Category', false, null),
  ('c8200000-0000-4000-8000-000000000002', 'c8000000-0000-4000-8000-000000000002', 'C8 Other Private Category', false, null),
  ('c8200000-0000-4000-8000-000000000003', null, 'C8 Shared System Category', true, null),
  ('c8200000-0000-4000-8000-000000000004', 'c8000000-0000-4000-8000-000000000001', 'C8 Own Archived Category', false, now());

insert into public.merchants (id, user_id, canonical_name, normalized_name, verification_status)
values
  ('c8300000-0000-4000-8000-000000000001', 'c8000000-0000-4000-8000-000000000001', 'C8 Own Merchant', 'c8 own merchant', 'unverified'),
  ('c8300000-0000-4000-8000-000000000002', 'c8000000-0000-4000-8000-000000000002', 'C8 Other Private Merchant', 'c8 other private merchant', 'unverified'),
  ('c8300000-0000-4000-8000-000000000003', null, 'C8 Shared Curated Merchant', 'c8 shared curated merchant', 'curated');

-- Dedicated row for every direct/confirm_command UPDATE-path test below.
insert into public.planned_commitments (
  id, user_id, name, amount_minor, currency, payment_frequency, next_payment_date
) values (
  'c8400000-0000-4000-8000-000000000001', 'c8000000-0000-4000-8000-000000000001',
  'C8 Update Target Commitment', 40000, 'INR', 'monthly', '2027-01-01'
);

-- ── N. Same-user category accepted (direct INSERT + direct UPDATE) ──────

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.planned_commitments (
    user_id, name, category_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c8000000-0000-4000-8000-000000000001', 'N1 Own Category Commitment',
    'c8200000-0000-4000-8000-000000000001', 40000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'N1 direct INSERT with the caller''s own category succeeds');
reset role;
select is((select category_id from public.planned_commitments where name = 'N1 Own Category Commitment'), 'c8200000-0000-4000-8000-000000000001'::uuid, 'N2 category_id stored correctly');

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.planned_commitments set category_id = 'c8200000-0000-4000-8000-000000000001'::uuid
    where id = 'c8400000-0000-4000-8000-000000000001';
$$, 'N3 direct UPDATE setting the caller''s own category succeeds');
reset role;
select is((select category_id from public.planned_commitments where id = 'c8400000-0000-4000-8000-000000000001'), 'c8200000-0000-4000-8000-000000000001'::uuid, 'N4 category_id stored correctly via direct UPDATE');

-- ── O. Same-user merchant accepted (direct INSERT + direct UPDATE) ──────

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.planned_commitments (
    user_id, name, merchant_identity_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c8000000-0000-4000-8000-000000000001', 'O1 Own Merchant Commitment',
    'c8300000-0000-4000-8000-000000000001', 40000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'O1 direct INSERT with the caller''s own merchant succeeds');
reset role;
select is((select merchant_identity_id from public.planned_commitments where name = 'O1 Own Merchant Commitment'), 'c8300000-0000-4000-8000-000000000001'::uuid, 'O2 merchant_identity_id stored correctly');

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.planned_commitments set merchant_identity_id = 'c8300000-0000-4000-8000-000000000001'::uuid
    where id = 'c8400000-0000-4000-8000-000000000001';
$$, 'O3 direct UPDATE setting the caller''s own merchant succeeds');
reset role;
select is((select merchant_identity_id from public.planned_commitments where id = 'c8400000-0000-4000-8000-000000000001'), 'c8300000-0000-4000-8000-000000000001'::uuid, 'O4 merchant_identity_id stored correctly via direct UPDATE');

-- ── P. Shared/system category + shared/curated merchant accepted ────────

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.planned_commitments (
    user_id, name, category_id, merchant_identity_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c8000000-0000-4000-8000-000000000001', 'P1 Shared Category And Merchant Commitment',
    'c8200000-0000-4000-8000-000000000003', 'c8300000-0000-4000-8000-000000000003',
    40000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'P1 direct INSERT with the shared/system category and shared/curated merchant succeeds');
reset role;
select is((select category_id from public.planned_commitments where name = 'P1 Shared Category And Merchant Commitment'), 'c8200000-0000-4000-8000-000000000003'::uuid, 'P2 category_id stored correctly');
select is((select merchant_identity_id from public.planned_commitments where name = 'P1 Shared Category And Merchant Commitment'), 'c8300000-0000-4000-8000-000000000003'::uuid, 'P3 merchant_identity_id stored correctly');

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.planned_commitments set category_id = 'c8200000-0000-4000-8000-000000000003'::uuid
    where id = 'c8400000-0000-4000-8000-000000000001';
$$, 'P4 direct UPDATE setting the shared/system category succeeds');
reset role;
select is((select category_id from public.planned_commitments where id = 'c8400000-0000-4000-8000-000000000001'), 'c8200000-0000-4000-8000-000000000003'::uuid, 'P5 category_id stored correctly via direct UPDATE (now shared, replacing N4''s own category)');

-- ── Q. Cross-user private category rejected — (a) direct raw INSERT ─────

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.planned_commitments (
    user_id, name, category_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c8000000-0000-4000-8000-000000000001', 'Q1 Other User Category Commitment',
    'c8200000-0000-4000-8000-000000000002', 40000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'P0001', 'category_not_found', 'Q1 direct INSERT with another user''s private category is rejected');
reset role;
select is((select count(*)::int from public.planned_commitments where name = 'Q1 Other User Category Commitment'), 0, 'Q2 no planned_commitments row was left behind');

-- ── R. Cross-user private category rejected — (b) direct raw UPDATE ─────

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.planned_commitments set category_id = 'c8200000-0000-4000-8000-000000000002'::uuid
    where id = 'c8400000-0000-4000-8000-000000000001';
$$, 'P0001', 'category_not_found', 'R1 direct UPDATE repointing to another user''s private category is rejected');
reset role;
select is((select category_id from public.planned_commitments where id = 'c8400000-0000-4000-8000-000000000001'), 'c8200000-0000-4000-8000-000000000003'::uuid, 'R2 category_id remains P5''s shared category, unchanged by the rejected UPDATE');

-- ── S. Cross-user private category rejected — (c) confirm_command ───────
--      createCommitment, including no-orphaned-occurrence verification.

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c8500000-0000-4000-8000-000000000001', 'c8000000-0000-4000-8000-000000000001', 'mcp', 'createCommitment',
  jsonb_build_object('name', 'S1 Rejected Confirm Create Category', 'categoryId', 'c8200000-0000-4000-8000-000000000002',
    'amountMinor', 60000, 'amountIsEstimate', false, 'currency', 'INR', 'paymentFrequency', 'monthly',
    'nextPaymentDate', '2027-03-01', 'tenureType', 'none', 'initialOccurrenceDate', '2027-03-01'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('c8000000-0000-4000-8000-000000000001'::uuid, 'c8500000-0000-4000-8000-000000000001'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'category_not_found', 'S1 createCommitment via confirm_command() with another user''s private category in the payload is rejected end-to-end');
reset role;
select is((select status from public.pending_confirmations where id = 'c8500000-0000-4000-8000-000000000001'), 'pending'::confirmation_status, 'S2 the rejected confirmation reverts to pending, not left stuck confirmed');
select is((select count(*)::int from public.planned_commitments where name = 'S1 Rejected Confirm Create Category'), 0, 'S3 no planned_commitments row survives the rejected confirm_command() flow');
select is((select count(*)::int from public.planned_commitment_occurrences pco join public.planned_commitments pc on pc.id = pco.commitment_id where pc.name = 'S1 Rejected Confirm Create Category'), 0, 'S4 no orphaned planned_commitment_occurrences row was created — the commitment INSERT and the occurrence INSERT are sequential statements inside one function body sharing one transaction, so a commitment INSERT rejected before the occurrence INSERT runs leaves zero rows of either kind');

-- ── T. Cross-user private category rejected — (d) confirm_command ───────
--      updateCommitment. THE GAP: Database/Security's own suite never
--      exercises this combination (their suite's only updateCommitment
--      confirm_command rejection test used a cross-user MERCHANT payload,
--      not a cross-user CATEGORY payload).

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c8500000-0000-4000-8000-000000000002', 'c8000000-0000-4000-8000-000000000001', 'mcp', 'updateCommitment',
  jsonb_build_object('commitmentId', 'c8400000-0000-4000-8000-000000000001',
    'categoryId', 'c8200000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('c8000000-0000-4000-8000-000000000001'::uuid, 'c8500000-0000-4000-8000-000000000002'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'category_not_found', 'T1 updateCommitment via confirm_command() with another user''s private category in the payload, against the caller''s OWN commitment, is rejected end-to-end — THIS migration''s trigger is the blocking mechanism (category has no pre-existing resolver, unlike merchant)');
reset role;
select is((select status from public.pending_confirmations where id = 'c8500000-0000-4000-8000-000000000002'), 'pending'::confirmation_status, 'T2 the rejected confirmation reverts to pending, not left stuck confirmed');
select is((select category_id from public.planned_commitments where id = 'c8400000-0000-4000-8000-000000000001'), 'c8200000-0000-4000-8000-000000000003'::uuid, 'T3 category_id remains R2''s shared category, unchanged by the rejected confirm_command() update');

-- ── U. Cross-user private merchant rejected via the direct web path ─────
--      specifically — create (U1-U2) and update (U3-U4).

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.planned_commitments (
    user_id, name, merchant_identity_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c8000000-0000-4000-8000-000000000001', 'U1 Other User Merchant Commitment',
    'c8300000-0000-4000-8000-000000000002', 40000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'P0001', 'merchant_identity_not_found', 'U1 direct INSERT with another user''s private merchant is rejected (newly-closed gap on the direct web/mobile path)');
reset role;
select is((select count(*)::int from public.planned_commitments where name = 'U1 Other User Merchant Commitment'), 0, 'U2 no planned_commitments row was left behind');

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.planned_commitments set merchant_identity_id = 'c8300000-0000-4000-8000-000000000002'::uuid
    where id = 'c8400000-0000-4000-8000-000000000001';
$$, 'P0001', 'merchant_identity_not_found', 'U3 direct UPDATE repointing to another user''s private merchant is rejected (newly-closed gap on the direct web/mobile path)');
reset role;
select is((select merchant_identity_id from public.planned_commitments where id = 'c8400000-0000-4000-8000-000000000001'), 'c8300000-0000-4000-8000-000000000001'::uuid, 'U4 merchant_identity_id remains O4''s own merchant, unchanged by the rejected direct UPDATE');

-- ── V. Cross-user merchant on the MCP/confirm path still correctly ──────
--      rejected by the PRE-EXISTING commitment_merchant_identity() mechanism
--      — regression check, not new coverage from this migration — for BOTH
--      createCommitment (V1-V3) and updateCommitment (V4-V6), asserting the
--      CORRECT error code (42501/merchant_not_found, raised by
--      commitment_merchant_identity() before the INSERT/UPDATE's NEW row
--      even forms, never this migration's trigger's P0001/
--      merchant_identity_not_found).

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c8500000-0000-4000-8000-000000000003', 'c8000000-0000-4000-8000-000000000001', 'mcp', 'createCommitment',
  jsonb_build_object('name', 'V1 Rejected Confirm Create Merchant', 'merchantIdentityId', 'c8300000-0000-4000-8000-000000000002',
    'amountMinor', 60000, 'amountIsEstimate', false, 'currency', 'INR', 'paymentFrequency', 'monthly',
    'nextPaymentDate', '2027-03-01', 'tenureType', 'none', 'initialOccurrenceDate', '2027-03-01'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('c8000000-0000-4000-8000-000000000001'::uuid, 'c8500000-0000-4000-8000-000000000003'::uuid, 'mcp'::audit_actor);
$$, '42501', 'merchant_not_found', 'V1 createCommitment via confirm_command() with another user''s private merchant is rejected by the PRE-EXISTING commitment_merchant_identity() check, with the correct error code');
reset role;
select is((select status from public.pending_confirmations where id = 'c8500000-0000-4000-8000-000000000003'), 'pending'::confirmation_status, 'V2 the rejected confirmation reverts to pending, not left stuck confirmed');
select is((select count(*)::int from public.planned_commitments where name = 'V1 Rejected Confirm Create Merchant'), 0, 'V3 no planned_commitments row survives the rejected confirm_command() flow');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c8500000-0000-4000-8000-000000000004', 'c8000000-0000-4000-8000-000000000001', 'mcp', 'updateCommitment',
  jsonb_build_object('commitmentId', 'c8400000-0000-4000-8000-000000000001',
    'merchantIdentityId', 'c8300000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('c8000000-0000-4000-8000-000000000001'::uuid, 'c8500000-0000-4000-8000-000000000004'::uuid, 'mcp'::audit_actor);
$$, '42501', 'merchant_not_found', 'V4 updateCommitment via confirm_command() with another user''s private merchant, against the caller''s OWN commitment, is rejected by the PRE-EXISTING commitment_merchant_identity() check, with the correct error code (fixes Database/Security''s own test 37, which asserted P0001/merchant_identity_not_found here and genuinely fails)');
reset role;
select is((select status from public.pending_confirmations where id = 'c8500000-0000-4000-8000-000000000004'), 'pending'::confirmation_status, 'V5 the rejected confirmation reverts to pending, not left stuck confirmed');
select is((select merchant_identity_id from public.planned_commitments where id = 'c8400000-0000-4000-8000-000000000001'), 'c8300000-0000-4000-8000-000000000001'::uuid, 'V6 merchant_identity_id remains U4''s own merchant, unchanged by the rejected confirm_command() update');

-- ── W. NULL category_id/merchant_identity_id preserved on create + update ──

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.planned_commitments (
    user_id, name, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c8000000-0000-4000-8000-000000000001', 'W1 No Category No Merchant Commitment',
    40000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'W1 direct INSERT with no category_id and no merchant_identity_id succeeds — both remain optional');
reset role;
select is((select category_id from public.planned_commitments where name = 'W1 No Category No Merchant Commitment'), null::uuid, 'W2 category_id is NULL, as supplied');
select is((select merchant_identity_id from public.planned_commitments where name = 'W1 No Category No Merchant Commitment'), null::uuid, 'W3 merchant_identity_id is NULL, as supplied');

-- c8400000...0001 currently has category_id = R2/T3's shared category and
-- merchant_identity_id = U4/V6's own merchant (both valid, non-NULL) — clear
-- both back to NULL in one statement.
set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.planned_commitments set category_id = null, merchant_identity_id = null
    where id = 'c8400000-0000-4000-8000-000000000001';
$$, 'W4 direct UPDATE clearing both previously-valid category_id and merchant_identity_id to NULL succeeds');
reset role;
select is((select category_id from public.planned_commitments where id = 'c8400000-0000-4000-8000-000000000001'), null::uuid, 'W5 category_id cleared to NULL');
select is((select merchant_identity_id from public.planned_commitments where id = 'c8400000-0000-4000-8000-000000000001'), null::uuid, 'W6 merchant_identity_id cleared to NULL');

-- ── X. Archived-but-owned category is ACCEPTED, not rejected ────────────
--      Matches create_transaction's own precedent of no archived_at filter
--      (confirmed via the migration's own comment and via pg_get_functiondef
--      on create_transaction).

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.planned_commitments (
    user_id, name, category_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c8000000-0000-4000-8000-000000000001', 'X1 Archived Own Category Commitment',
    'c8200000-0000-4000-8000-000000000004', 40000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'X1 direct INSERT with the caller''s own ARCHIVED category succeeds — archived_at is deliberately not checked by this trigger, matching create_transaction''s precedent');
reset role;
select is((select category_id from public.planned_commitments where name = 'X1 Archived Own Category Commitment'), 'c8200000-0000-4000-8000-000000000004'::uuid, 'X2 category_id stored correctly despite the category being archived');

-- ── Y. Recurring commitment creation + occurrence-advance flow end-to-end ──

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c8500000-0000-4000-8000-000000000005', 'c8000000-0000-4000-8000-000000000001', 'mcp', 'createCommitment',
  jsonb_build_object('name', 'Y1 Recurring Commitment', 'categoryId', 'c8200000-0000-4000-8000-000000000001',
    'merchantIdentityId', 'c8300000-0000-4000-8000-000000000001', 'amountMinor', 100000, 'amountIsEstimate', false,
    'currency', 'INR', 'paymentFrequency', 'monthly', 'nextPaymentDate', '2027-04-01',
    'tenureType', 'none', 'initialOccurrenceDate', '2027-04-01'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('c8000000-0000-4000-8000-000000000001'::uuid, 'c8500000-0000-4000-8000-000000000005'::uuid, 'mcp'::audit_actor);
$$, 'Y1 full confirm_command() createCommitment flow (monthly, own category + own merchant, initialOccurrenceDate set) succeeds end-to-end');
reset role;
select is((select due_date from public.planned_commitment_occurrences pco join public.planned_commitments pc on pc.id = pco.commitment_id where pc.name = 'Y1 Recurring Commitment'), '2027-04-01'::date, 'Y2 the first occurrence was created with the correct due_date');
select is((select pco.amount_minor from public.planned_commitment_occurrences pco join public.planned_commitments pc on pc.id = pco.commitment_id where pc.name = 'Y1 Recurring Commitment'), 100000::bigint, 'Y3 the first occurrence has the correct amount_minor');

-- Simulate advanceCommitmentOccurrence's real write sequence (packages/
-- domain/application/src/queries/plannedCommitments.ts): mark the current
-- occurrence paid, insert the next occurrence, then update ONLY
-- next_payment_date on the parent commitment (never category_id/
-- merchant_identity_id).
set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.planned_commitment_occurrences set status = 'paid', paid_at = now()
    where commitment_id = (select id from public.planned_commitments where name = 'Y1 Recurring Commitment')
    and due_date = '2027-04-01';
$$, 'Y4 marking the first occurrence paid succeeds (planned_commitment_occurrences has no category_id/merchant_identity_id column at all, so this migration''s trigger cannot and does not fire for it)');
select lives_ok($$
  insert into public.planned_commitment_occurrences (commitment_id, user_id, due_date, amount_minor, reserved_minor, status)
  values ((select id from public.planned_commitments where name = 'Y1 Recurring Commitment'),
    'c8000000-0000-4000-8000-000000000001', '2027-05-01', 100000, 0, 'upcoming');
$$, 'Y5 inserting the next occurrence (the occurrence-advance flow) succeeds');
select lives_ok($$
  update public.planned_commitments set next_payment_date = '2027-05-01'
    where id = (select id from public.planned_commitments where name = 'Y1 Recurring Commitment')
    and user_id = 'c8000000-0000-4000-8000-000000000001' and deleted_at is null;
$$, 'Y6 updating next_payment_date only (not category_id/merchant_identity_id) on the parent commitment succeeds — the OF column_list gating means this never re-fires the ownership trigger, matching advanceCommitmentOccurrence''s exact real write');
reset role;
select is((select status::text from public.planned_commitment_occurrences where commitment_id = (select id from public.planned_commitments where name = 'Y1 Recurring Commitment') and due_date = '2027-05-01'), 'upcoming'::text, 'Y7 the newly-advanced occurrence has status=upcoming, as the real flow always inserts');
select is((select reserved_minor from public.planned_commitment_occurrences where commitment_id = (select id from public.planned_commitments where name = 'Y1 Recurring Commitment') and due_date = '2027-05-01'), 0::bigint, 'Y8 the newly-advanced occurrence has reserved_minor=0, as the real flow always inserts');
select is((select category_id from public.planned_commitments where name = 'Y1 Recurring Commitment'), 'c8200000-0000-4000-8000-000000000001'::uuid, 'Y9 category_id is still intact after the next_payment_date-only update — the recurring/advance flow never disturbs it');

-- ── Z. Existing commitments remain readable/editable after the fix ──────

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select lives_ok($$
  select * from public.planned_commitments where user_id = 'c8000000-0000-4000-8000-000000000001';
$$, 'Z1 existing commitments remain readable after the fix');
select lives_ok($$
  update public.planned_commitments set notes = 'Z updated notes'
    where id = 'c8400000-0000-4000-8000-000000000001';
$$, 'Z2 an UPDATE touching only notes (not category_id/merchant_identity_id) succeeds without re-validating either column, even though both are currently NULL on this row');
reset role;
select is((select notes from public.planned_commitments where id = 'c8400000-0000-4000-8000-000000000001'), 'Z updated notes', 'Z3 notes updated correctly, confirming existing commitments remain editable');

-- ── AA. Defense-in-depth: the occurrences table's own FK makes an orphaned ──
--       occurrence impossible even if a caller ignored a rejected commitment
--       INSERT and (incorrectly) tried the occurrence INSERT anyway.

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.planned_commitment_occurrences (commitment_id, user_id, due_date, amount_minor, reserved_minor, status)
  values ('c8ffffff-0000-4000-8000-000000000099', 'c8000000-0000-4000-8000-000000000001', '2027-01-01', 40000, 0, 'upcoming');
$$, '23503', 'insert or update on table "planned_commitment_occurrences" violates foreign key constraint "planned_commitment_occurrences_commitment_id_fkey"', 'AA1 inserting an occurrence against a commitment_id that was never created (e.g. because the commitment INSERT half was rejected) fails its own foreign-key constraint, independent of this migration''s trigger');
reset role;

-- ── BB. Combined malicious INSERT cannot bypass either column's check ───

set local role authenticated;
select pg_temp.as_user('c8000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.planned_commitments (
    user_id, name, category_id, merchant_identity_id, amount_minor, currency, payment_frequency, next_payment_date
  ) values (
    'c8000000-0000-4000-8000-000000000001', 'BB1 Combined Cross-User Attack Commitment',
    'c8200000-0000-4000-8000-000000000002', 'c8300000-0000-4000-8000-000000000002',
    40000, 'INR', 'monthly', '2027-01-01'
  );
$$, 'P0001', 'category_not_found', 'BB1 a single INSERT setting BOTH category_id AND merchant_identity_id to another user''s private resources is rejected (category is checked first in the trigger body)');
reset role;
select is((select count(*)::int from public.planned_commitments where name = 'BB1 Combined Cross-User Attack Commitment'), 0, 'BB2 no planned_commitments row was left behind by the combined attack');

select * from finish();
rollback;
