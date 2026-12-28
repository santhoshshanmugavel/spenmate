-- pgTAP: INDEPENDENT adversarial + regression matrix for
-- 20261227000006_enforce_transaction_ownership_references.sql
-- (enforce_transaction_ownership_references_trigger on public.transactions).
--
-- Authored separately from Database/Security's own suite for this migration:
-- own sentinel UUID prefix (a7, unused by any other test file as of this
-- session -- fa through ff are already taken), own fixtures, own test
-- labels. Covers the three root-cause paths named in the migration
-- (confirm_command_pre_refund's updateTransaction branch, confirm_import_batch,
-- raw direct UPDATE/INSERT) plus legitimate-path non-regression checks,
-- transfers, goal movements, replay/idempotency, and two additional
-- entry points not explicitly named in the migration text:
--   Q: a single UPDATE statement tampering category_id AND merchant_identity_id
--      simultaneously (atomicity -- neither column may be partially applied).
--   R: a raw INSERT setting merchant_identity_id directly (not via the
--      merchant-text resolver) at CREATE time, not just UPDATE time.
--
-- Run:
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/transactions_ownership_qa_independent_matrix.sql
--
-- Local Docker stack only (supabase_db_spencare, 127.0.0.1:54322). Never
-- production. Entire file runs inside begin/rollback; zero lasting rows.

begin;
create extension if not exists pgtap with schema extensions;
select plan(72);

-- ── Fixtures ──────────────────────────────────────────────────────────────

insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('a7000000-0000-4000-8000-000000000001', 'qa16-u1@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('a7000000-0000-4000-8000-000000000002', 'qa16-u2@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

-- Accounts (bank-type accounts require institution/last4 per
-- enforce_account_identity_contract, 20261226000001)
insert into public.accounts (id, user_id, type, name, currency, balance_minor, is_archived, institution, last4)
values
  ('a7100000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', 'bank', 'U1 Bank A', 'INR', 1000000, false, 'A7 Bank', '0001'),
  ('a7100000-0000-4000-8000-000000000002', 'a7000000-0000-4000-8000-000000000001', 'bank', 'U1 Bank B', 'INR', 500000, false, 'A7 Bank', '0002'),
  ('a7100000-0000-4000-8000-000000000004', 'a7000000-0000-4000-8000-000000000001', 'bank', 'U1 Archived Bank', 'INR', 300000, true, 'A7 Bank', '0004'),
  ('a7100000-0000-4000-8000-000000000005', 'a7000000-0000-4000-8000-000000000002', 'bank', 'U2 Private Bank', 'INR', 400000, false, 'A7 Bank', '0005');

insert into public.accounts (id, user_id, type, name, currency, balance_minor, is_archived)
values ('a7100000-0000-4000-8000-000000000003', 'a7000000-0000-4000-8000-000000000001', 'cash', 'U1 Cash', 'INR', 200000, false);

-- Account with deleted_at set but is_archived = false (soft-deleted, informational case)
insert into public.accounts (id, user_id, type, name, currency, balance_minor, is_archived, deleted_at, institution, last4)
values ('a7100000-0000-4000-8000-000000000006', 'a7000000-0000-4000-8000-000000000001', 'bank', 'U1 Soft-Deleted Bank', 'INR', 100000, false, now(), 'A7 Bank', '0006');

-- Categories: shared/system, U1 private, U2 private
insert into public.categories (id, user_id, name, is_system)
values
  ('a7200000-0000-4000-8000-000000000001', null, 'A7 Shared Category', true),
  ('a7200000-0000-4000-8000-000000000002', 'a7000000-0000-4000-8000-000000000001', 'U1 Private Category', false),
  ('a7200000-0000-4000-8000-000000000003', 'a7000000-0000-4000-8000-000000000002', 'U2 Private Category', false);

-- Merchants: shared, U1 private, U2 private
insert into public.merchants (id, user_id, canonical_name, normalized_name)
values
  ('a7300000-0000-4000-8000-000000000001', null, 'A7 Shared Merchant', 'a7 shared merchant'),
  ('a7300000-0000-4000-8000-000000000002', 'a7000000-0000-4000-8000-000000000001', 'U1 Private Merchant', 'u1 private merchant'),
  ('a7300000-0000-4000-8000-000000000003', 'a7000000-0000-4000-8000-000000000002', 'U2 Private Merchant', 'u2 private merchant');

-- Goal for U1
insert into public.goals (id, user_id, name, target_amount_minor, target_date, funding_account_id)
values ('a7400000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', 'A7 Goal', 1000000, '2027-06-01', 'a7100000-0000-4000-8000-000000000001');

-- ── A. Legitimate same-user transaction creation via create_transaction ────

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.create_transaction(
    p_user_id => 'a7000000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'a7100000-0000-4000-8000-000000000001'::uuid,
    p_type => 'expense'::transaction_type,
    p_amount_minor => 15000,
    p_category_id => 'a7200000-0000-4000-8000-000000000002'::uuid,
    p_occurred_at => '2026-12-01'::timestamptz,
    p_merchant => 'A1 Test'
  );
$$, 'A1 legitimate same-user create_transaction (own account + own private category) succeeds');
reset role;
select is((select count(*)::int from public.transactions where account_id = 'a7100000-0000-4000-8000-000000000001' and category_id = 'a7200000-0000-4000-8000-000000000002' and merchant = 'A1 Test'), 1, 'A2 transaction row created with correct account_id/category_id');
select is((select balance_minor from public.accounts where id = 'a7100000-0000-4000-8000-000000000001'), 985000::bigint, 'A3 account balance decreased correctly after legitimate expense');

-- ── B. Legitimate shared category reference accepted ────────────────────────

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.create_transaction(
    p_user_id => 'a7000000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'a7100000-0000-4000-8000-000000000001'::uuid,
    p_type => 'expense'::transaction_type,
    p_amount_minor => 5000,
    p_category_id => 'a7200000-0000-4000-8000-000000000001'::uuid,
    p_occurred_at => '2026-12-01'::timestamptz,
    p_merchant => 'B1 Shared Cat Test'
  );
$$, 'B1 legitimate create_transaction with shared/system category succeeds');
reset role;
select is((select category_id from public.transactions where merchant = 'B1 Shared Cat Test'), 'a7200000-0000-4000-8000-000000000001'::uuid, 'B2 shared category stored correctly');

-- ── C. Legitimate shared merchant reference accepted (direct UPDATE) ───────

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.transactions set merchant_identity_id = 'a7300000-0000-4000-8000-000000000001'::uuid
    where merchant = 'A1 Test';
$$, 'C1 direct UPDATE setting merchant_identity_id to a shared merchant succeeds');
reset role;
select is((select merchant_identity_id from public.transactions where merchant = 'A1 Test'), 'a7300000-0000-4000-8000-000000000001'::uuid, 'C2 shared merchant_identity_id stored correctly');

-- ── D. Cross-user account reference rejected on CREATE via RPC ─────────────

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.create_transaction(
    p_user_id => 'a7000000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'a7100000-0000-4000-8000-000000000005'::uuid,
    p_type => 'expense'::transaction_type,
    p_amount_minor => 1000,
    p_category_id => 'a7200000-0000-4000-8000-000000000002'::uuid,
    p_occurred_at => '2026-12-01'::timestamptz
  );
$$, 'P0001', 'account_not_eligible', 'D1 create_transaction with another user''s account is rejected (RPC path)');
reset role;
select is((select count(*)::int from public.transactions where account_id = 'a7100000-0000-4000-8000-000000000005' and user_id = 'a7000000-0000-4000-8000-000000000001'), 0, 'D2 no transaction row created pointing a7000...1''s transaction at a7000...2''s account');

-- ── E. Cross-user account reference rejected on CREATE via raw direct INSERT (RPC bypass) ──

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.transactions (user_id, account_id, type, amount_minor, currency, category_id, occurred_at)
  values ('a7000000-0000-4000-8000-000000000001', 'a7100000-0000-4000-8000-000000000005', 'expense', 2000, 'INR', 'a7200000-0000-4000-8000-000000000002', now());
$$, 'P0001', 'account_not_eligible', 'E1 raw direct INSERT bypassing every RPC, pointing account_id at another user''s account, is rejected by the trigger');
reset role;
select is((select count(*)::int from public.transactions where account_id = 'a7100000-0000-4000-8000-000000000005' and amount_minor = 2000), 0, 'E2 no row was created by the rejected raw INSERT');
select is((select balance_minor from public.accounts where id = 'a7100000-0000-4000-8000-000000000005'), 400000::bigint, 'E3 U2''s private account balance is untouched by the rejected attempt');

-- ── F. Cross-user account reference rejected on UPDATE via RPC (update_transaction) ──

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.update_transaction(
    p_user_id => 'a7000000-0000-4000-8000-000000000001'::uuid,
    p_transaction_id => (select id from public.transactions where merchant = 'A1 Test'),
    p_account_id => 'a7100000-0000-4000-8000-000000000005'::uuid,
    p_amount_minor => 15000,
    p_category_id => 'a7200000-0000-4000-8000-000000000002'::uuid,
    p_occurred_at => '2026-12-01'::timestamptz
  );
$$, 'P0001', 'account_not_eligible', 'F1 update_transaction re-pointing an own transaction at another user''s account is rejected (RPC path)');
reset role;
select is((select account_id from public.transactions where merchant = 'A1 Test'), 'a7100000-0000-4000-8000-000000000001'::uuid, 'F2 transaction''s account_id remains the user''s own account, unchanged');

-- ── G. Cross-user account reference rejected on UPDATE via raw direct UPDATE (RPC bypass) ──

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.transactions set account_id = 'a7100000-0000-4000-8000-000000000005'::uuid
    where merchant = 'A1 Test';
$$, 'P0001', 'account_not_eligible', 'G1 raw direct UPDATE re-pointing account_id at another user''s account is rejected by the trigger');
reset role;
select is((select account_id from public.transactions where merchant = 'A1 Test'), 'a7100000-0000-4000-8000-000000000001'::uuid, 'G2 account_id remains unchanged after the rejected raw UPDATE');

-- ── H. Cross-user private category rejected via confirm_command's updateTransaction branch ──

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'a7500000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', 'spensa', 'updateTransaction',
  jsonb_build_object('transactionId', (select id from public.transactions where merchant = 'A1 Test'), 'categoryId', 'a7200000-0000-4000-8000-000000000003'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('a7000000-0000-4000-8000-000000000001'::uuid, 'a7500000-0000-4000-8000-000000000001'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'category_not_found', 'H1 confirm_command''s updateTransaction branch with another user''s private categoryId is rejected');
reset role;
select is((select category_id from public.transactions where merchant = 'A1 Test'), 'a7200000-0000-4000-8000-000000000002'::uuid, 'H2 transaction''s category_id remains unchanged after the rejected confirm_command call');
select is((select status::text from public.pending_confirmations where id = 'a7500000-0000-4000-8000-000000000001'), 'pending', 'H3 the pending_confirmations row remains pending (confirmed-status write was rolled back with the rest of the failed function call)');

-- ── I. Cross-user private category rejected via raw direct UPDATE ──────────

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.transactions set category_id = 'a7200000-0000-4000-8000-000000000003'::uuid
    where merchant = 'A1 Test';
$$, 'P0001', 'category_not_found', 'I1 raw direct UPDATE repointing category_id at another user''s private category is rejected');
reset role;
select is((select category_id from public.transactions where merchant = 'A1 Test'), 'a7200000-0000-4000-8000-000000000002'::uuid, 'I2 category_id remains unchanged after the rejected raw UPDATE');

-- ── J. Cross-user private category rejected via confirm_import_batch (real RPC, tampered suggested_category_id) ──

insert into public.import_batches (id, user_id, source_type, account_id, status)
values ('a7600000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', 'csv', 'a7100000-0000-4000-8000-000000000002', 'awaiting_review');

insert into public.import_staged_transactions (id, import_batch_id, user_id, raw_payload, normalized_amount_minor, normalized_date, normalized_merchant, suggested_category_id, confidence_score, review_status, staged_transaction_type)
values ('a7600000-0000-4000-8000-000000000002', 'a7600000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', '{}'::jsonb, 7500, '2026-12-05', 'J1 Import Row', 'a7200000-0000-4000-8000-000000000003', 0.900, 'accepted', 'expense');

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_import_batch('a7000000-0000-4000-8000-000000000001'::uuid, 'a7600000-0000-4000-8000-000000000001'::uuid);
$$, 'P0001', 'category_not_found', 'J1 confirm_import_batch with a staged row''s suggested_category_id tampered to another user''s private category is rejected end-to-end via the real RPC');
reset role;
select is((select created_transaction_id from public.import_staged_transactions where id = 'a7600000-0000-4000-8000-000000000002'), null, 'J2 no transaction was linked to the staged row after the rejected confirm_import_batch call');
select is((select status::text from public.import_batches where id = 'a7600000-0000-4000-8000-000000000001'), 'awaiting_review', 'J3 the import_batches row remains awaiting_review (not partially confirmed)');
select is((select balance_minor from public.accounts where id = 'a7100000-0000-4000-8000-000000000002'), 500000::bigint, 'J4 the import''s target account balance is untouched by the rejected attempt');
select is((select count(*)::int from public.transactions where merchant = 'J1 Import Row'), 0, 'J5 no transaction row was created for the tampered staged row');

-- J6: literal confirm_import_batch-shaped raw INSERT (same column list the RPC body uses), bypassing the RPC entirely, with a directly tampered category_id.
set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.transactions (user_id, account_id, type, amount_minor, currency, category_id, merchant, occurred_at, import_batch_id)
  values ('a7000000-0000-4000-8000-000000000001', 'a7100000-0000-4000-8000-000000000002', 'expense', 7500, 'INR', 'a7200000-0000-4000-8000-000000000003', 'J6 Raw Import Shape', '2026-12-05', 'a7600000-0000-4000-8000-000000000001');
$$, 'P0001', 'category_not_found', 'J6 a raw INSERT matching confirm_import_batch''s exact column shape, with a tampered category_id, is independently rejected by the trigger');
reset role;
select is((select count(*)::int from public.transactions where merchant = 'J6 Raw Import Shape'), 0, 'J7 no row was created by the J6 raw-shape INSERT');

-- ── K. Cross-user private merchant rejected on UPDATE ───────────────────────

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.transactions set merchant_identity_id = 'a7300000-0000-4000-8000-000000000003'::uuid
    where merchant = 'A1 Test';
$$, 'P0001', 'merchant_identity_not_found', 'K1 raw direct UPDATE repointing merchant_identity_id at another user''s private merchant is rejected');
reset role;
select is((select merchant_identity_id from public.transactions where merchant = 'A1 Test'), 'a7300000-0000-4000-8000-000000000001'::uuid, 'K2 merchant_identity_id remains the previously-set shared merchant, unchanged by the rejected UPDATE');

-- ── L. Soft-deleted/archived referenced account rejected ───────────────────

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.transactions (user_id, account_id, type, amount_minor, currency, category_id, occurred_at)
  values ('a7000000-0000-4000-8000-000000000001', 'a7100000-0000-4000-8000-000000000004', 'expense', 1000, 'INR', 'a7200000-0000-4000-8000-000000000002', now());
$$, 'P0001', 'account_not_eligible', 'L1 raw INSERT using the caller''s OWN archived account is rejected (archived, not cross-user)');
reset role;
select is((select count(*)::int from public.transactions where account_id = 'a7100000-0000-4000-8000-000000000004'), 0, 'L2 no row was created pointing at the archived account');

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.transactions set account_id = 'a7100000-0000-4000-8000-000000000004'::uuid
    where merchant = 'A1 Test';
$$, 'P0001', 'account_not_eligible', 'L3 raw UPDATE re-pointing an own transaction at the caller''s OWN archived account is rejected');
reset role;
select is((select account_id from public.transactions where merchant = 'A1 Test'), 'a7100000-0000-4000-8000-000000000001'::uuid, 'L4 account_id remains unchanged after the rejected archived-account UPDATE');

-- L5 (informational, not a regression): the trigger's account predicate deliberately
-- mirrors create_transaction's own filter (user_id + is_archived = false only, no
-- deleted_at check -- confirmed live via pg_get_functiondef and documented explicitly
-- in the migration's own comments). A row with deleted_at set but is_archived = false
-- is therefore still accepted, identically to pre-existing create_transaction behavior.
-- This is NOT a new gap introduced by this migration; it is pre-existing, documented,
-- unchanged behavior, verified here so it is not mistaken for one.
set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.create_transaction(
    p_user_id => 'a7000000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'a7100000-0000-4000-8000-000000000006'::uuid,
    p_type => 'expense'::transaction_type,
    p_amount_minor => 500,
    p_category_id => 'a7200000-0000-4000-8000-000000000002'::uuid,
    p_occurred_at => '2026-12-01'::timestamptz,
    p_merchant => 'L5 Soft-Deleted Account Informational'
  );
$$, 'L5 INFORMATIONAL (not a new gap, pre-existing create_transaction behavior unchanged): an own account with deleted_at set but is_archived = false is still accepted by the trigger, same as create_transaction''s own pre-existing filter');
reset role;

-- ── M. Legitimate transaction edits via update_transaction remain fully functional ──

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.create_transaction(
    p_user_id => 'a7000000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'a7100000-0000-4000-8000-000000000003'::uuid,
    p_type => 'expense'::transaction_type,
    p_amount_minor => 8000,
    p_category_id => 'a7200000-0000-4000-8000-000000000002'::uuid,
    p_occurred_at => '2026-12-02'::timestamptz,
    p_merchant => 'M1 Edit Source'
  );
$$, 'M1 setup: legitimate transaction for the update_transaction edit test');
reset role;
select is((select balance_minor from public.accounts where id = 'a7100000-0000-4000-8000-000000000003'), 192000::bigint, 'M2 account A (cash) balance decreased by the original amount');

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.update_transaction(
    p_user_id => 'a7000000-0000-4000-8000-000000000001'::uuid,
    p_transaction_id => (select id from public.transactions where merchant = 'M1 Edit Source'),
    p_account_id => 'a7100000-0000-4000-8000-000000000001'::uuid,
    p_amount_minor => 12000,
    p_category_id => 'a7200000-0000-4000-8000-000000000001'::uuid,
    p_occurred_at => '2026-12-02'::timestamptz,
    p_merchant => 'M1 Edit Source'
  );
$$, 'M3 legitimate update_transaction moving account and amount succeeds after the ownership fix (non-regression)');
reset role;
select is((select balance_minor from public.accounts where id = 'a7100000-0000-4000-8000-000000000003'), 200000::bigint, 'M4 account A (cash, old account) balance correctly restored (+original amount)');
select is((select balance_minor from public.accounts where id = 'a7100000-0000-4000-8000-000000000001'), 968000::bigint, 'M5 account B (bank, new account) balance correctly decreased by the new amount');
select is((select (account_id, amount_minor, category_id) from public.transactions where merchant = 'M1 Edit Source'), ('a7100000-0000-4000-8000-000000000001'::uuid, 12000::bigint, 'a7200000-0000-4000-8000-000000000001'::uuid), 'M6 transaction row reflects the new account_id/amount_minor/category_id correctly');

-- ── N. Transfers remain transfers ────────────────────────────────────────

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.transfer(
    p_user_id => 'a7000000-0000-4000-8000-000000000001'::uuid,
    p_from_account_id => 'a7100000-0000-4000-8000-000000000001'::uuid,
    p_to_account_id => 'a7100000-0000-4000-8000-000000000002'::uuid,
    p_amount_minor => 40000,
    p_occurred_at => '2026-12-03'::timestamptz,
    p_description => 'N1 Test Transfer'
  );
$$, 'N1 legitimate transfer between the user''s own two accounts succeeds, unaffected by the new trigger');
reset role;
select is((select count(*)::int from public.transactions where description = 'N1 Test Transfer' and type = 'transfer'), 2, 'N2 both transfer legs are typed as transfer, never income/expense');
select is((select count(*)::int from public.transactions where description = 'N1 Test Transfer' and type in ('income','expense')), 0, 'N3 zero transfer legs are misclassified as income or expense');
select is((
  select count(*)::int from public.transactions t1
  join public.transactions t2 on t1.transfer_pair_id = t2.id and t2.transfer_pair_id = t1.id
  where t1.description = 'N1 Test Transfer' and t2.description = 'N1 Test Transfer'
), 2, 'N4 both legs are correctly, symmetrically linked via transfer_pair_id');
select is((select balance_minor from public.accounts where id = 'a7100000-0000-4000-8000-000000000001'), 928000::bigint, 'N5 from-account balance decreased by the transfer amount');
select is((select balance_minor from public.accounts where id = 'a7100000-0000-4000-8000-000000000002'), 540000::bigint, 'N6 to-account balance increased by the transfer amount');

-- ── O. Goal movements excluded from income/expense, saved amount updates correctly ──

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.add_goal_contribution(
    p_user_id => 'a7000000-0000-4000-8000-000000000001'::uuid,
    p_goal_id => 'a7400000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'a7100000-0000-4000-8000-000000000001'::uuid,
    p_amount_minor => 50000
  );
$$, 'O1 legitimate add_goal_contribution succeeds, unaffected by the new trigger');
reset role;
select is((select count(*)::int from public.transactions where goal_id = 'a7400000-0000-4000-8000-000000000001' and type = 'goal_contribution'), 1, 'O2 the contribution transaction is correctly typed goal_contribution');
select is((select saved_amount_minor from public.goals where id = 'a7400000-0000-4000-8000-000000000001'), 50000::bigint, 'O3 goal.saved_amount_minor increased correctly by the contribution amount');
select is((select balance_minor from public.accounts where id = 'a7100000-0000-4000-8000-000000000001'), 878000::bigint, 'O4 funding account balance decreased correctly by the contribution amount');
select is((select count(*)::int from public.transactions where goal_id = 'a7400000-0000-4000-8000-000000000001' and type in ('income','expense')), 0, 'O5 goal_contribution movement is excluded from income/expense classification');

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.withdraw_goal_contribution(
    p_user_id => 'a7000000-0000-4000-8000-000000000001'::uuid,
    p_goal_id => 'a7400000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'a7100000-0000-4000-8000-000000000001'::uuid,
    p_amount_minor => 20000
  );
$$, 'O6 legitimate withdraw_goal_contribution succeeds, unaffected by the new trigger');
reset role;
select is((select count(*)::int from public.transactions where goal_id = 'a7400000-0000-4000-8000-000000000001' and type = 'goal_withdrawal'), 1, 'O7 the withdrawal transaction is correctly typed goal_withdrawal');
select is((select saved_amount_minor from public.goals where id = 'a7400000-0000-4000-8000-000000000001'), 30000::bigint, 'O8 goal.saved_amount_minor decreased correctly by the withdrawal amount');
select is((select balance_minor from public.accounts where id = 'a7100000-0000-4000-8000-000000000001'), 898000::bigint, 'O9 funding account balance increased correctly by the withdrawal amount');
select is((select count(*)::int from public.transactions where goal_id = 'a7400000-0000-4000-8000-000000000001' and type in ('income','expense')), 0, 'O10 goal_withdrawal movement is excluded from income/expense classification');

-- ── P. No duplicate movements / double-spending on repeated/replayed confirmation ──

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'a7500000-0000-4000-8000-000000000002', 'a7000000-0000-4000-8000-000000000001', 'spensa', 'updateTransaction',
  jsonb_build_object('transactionId', (select id from public.transactions where merchant = 'B1 Shared Cat Test'), 'categoryId', 'a7200000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('a7000000-0000-4000-8000-000000000001'::uuid, 'a7500000-0000-4000-8000-000000000002'::uuid, 'spensa'::audit_actor);
$$, 'P1 legitimate updateTransaction confirmation (own private category) succeeds once');
reset role;
select is((select category_id from public.transactions where merchant = 'B1 Shared Cat Test'), 'a7200000-0000-4000-8000-000000000002'::uuid, 'P2 category updated correctly by the first, legitimate confirmation');

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('a7000000-0000-4000-8000-000000000001'::uuid, 'a7500000-0000-4000-8000-000000000002'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'confirmation_not_pending', 'P3 replaying the SAME already-confirmed confirmation id a second time is rejected (no double-spend), independent of and in addition to the new trigger');
reset role;
select is((select category_id from public.transactions where merchant = 'B1 Shared Cat Test'), 'a7200000-0000-4000-8000-000000000002'::uuid, 'P4 category_id is unaffected by the rejected replay -- exactly one effect total, not two');

-- ── Q. Creative alternate path #1: simultaneous multi-column cross-user UPDATE (atomicity) ──
-- Not explicitly named in the migration (which lists each column individually):
-- a single UPDATE statement tampering BOTH category_id and merchant_identity_id to
-- different other-user private resources at once. Neither should be partially applied.

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  update public.transactions
    set category_id = 'a7200000-0000-4000-8000-000000000003'::uuid,
        merchant_identity_id = 'a7300000-0000-4000-8000-000000000003'::uuid
    where merchant = 'A1 Test';
$$, 'P0001', 'category_not_found', 'Q1 a single UPDATE tampering both category_id AND merchant_identity_id to different other users'' private resources is rejected (category checked first)');
reset role;
select is((select category_id from public.transactions where merchant = 'A1 Test'), 'a7200000-0000-4000-8000-000000000002'::uuid, 'Q2 category_id is unchanged -- the rejected multi-column UPDATE was not partially applied');
select is((select merchant_identity_id from public.transactions where merchant = 'A1 Test'), 'a7300000-0000-4000-8000-000000000001'::uuid, 'Q3 merchant_identity_id is unchanged -- the rejected multi-column UPDATE was not partially applied');

-- ── R. Creative alternate path #2: raw INSERT setting merchant_identity_id directly at CREATE time ──
-- Not explicitly named in the migration (which only describes the merchant gap as an
-- UPDATE-time issue): a raw INSERT setting merchant_identity_id directly (bypassing the
-- text-based resolve_transaction_merchant trigger entirely) at transaction-creation time.

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.transactions (user_id, account_id, type, amount_minor, currency, category_id, merchant_identity_id, occurred_at)
  values ('a7000000-0000-4000-8000-000000000001', 'a7100000-0000-4000-8000-000000000001', 'expense', 3000, 'INR', 'a7200000-0000-4000-8000-000000000002', 'a7300000-0000-4000-8000-000000000003', now());
$$, 'P0001', 'merchant_identity_not_found', 'R1 a raw INSERT setting merchant_identity_id directly to another user''s private merchant at CREATE time is rejected (not just on UPDATE)');
reset role;
select is((select count(*)::int from public.transactions where account_id = 'a7100000-0000-4000-8000-000000000001' and amount_minor = 3000), 0, 'R2 no row was created by the rejected R1 INSERT');

-- ── S. Existing RLS/authorization (row-level user_id = auth.uid() isolation) remains intact ──

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000002');
select is((select count(*)::int from public.transactions where merchant = 'A1 Test'), 0, 'S1 U2 cannot SELECT U1''s transaction at all -- RLS isolation intact');
select results_eq($$
  update public.transactions set item_name = 'hacked-by-u2' where merchant = 'A1 Test' returning 1;
$$, $$ select 1 where false $$, 'S2 U2 raw UPDATE targeting U1''s transaction by content affects zero rows -- RLS isolation intact, independent of the new ownership trigger');
reset role;
select is((select item_name from public.transactions where merchant = 'A1 Test'), null, 'S3 U1''s transaction item_name is unaffected by U2''s blocked UPDATE attempt');

set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000002');
select throws_ok($$
  select public.create_transaction(
    p_user_id => 'a7000000-0000-4000-8000-000000000001'::uuid,
    p_account_id => 'a7100000-0000-4000-8000-000000000001'::uuid,
    p_type => 'expense'::transaction_type,
    p_amount_minor => 1000,
    p_category_id => 'a7200000-0000-4000-8000-000000000002'::uuid,
    p_occurred_at => '2026-12-01'::timestamptz
  );
$$, 'P0001', 'not_authorized', 'S4 U2 cannot impersonate U1 via create_transaction''s p_user_id parameter -- pre-existing auth.uid() check intact');
reset role;

-- S5: the other user's own legitimate same-user flow still works fine -- no collateral
-- damage from any of the above adversarial attempts against them.
set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000002');
select lives_ok($$
  select public.create_transaction(
    p_user_id => 'a7000000-0000-4000-8000-000000000002'::uuid,
    p_account_id => 'a7100000-0000-4000-8000-000000000005'::uuid,
    p_type => 'expense'::transaction_type,
    p_amount_minor => 9000,
    p_category_id => 'a7200000-0000-4000-8000-000000000003'::uuid,
    p_occurred_at => '2026-12-01'::timestamptz,
    p_merchant => 'S5 U2 Own Legitimate Txn'
  );
$$, 'S5 U2''s own legitimate same-user create_transaction (own account + own private category) still succeeds, unaffected by every adversarial attempt above');
reset role;
select is((select balance_minor from public.accounts where id = 'a7100000-0000-4000-8000-000000000005'), 391000::bigint, 'S6 U2''s own account balance updated correctly for the legitimate same-user case');

select * from finish();
rollback;
