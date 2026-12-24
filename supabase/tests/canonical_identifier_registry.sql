-- pgTAP: DE08-B-1 canonical identifier registry schema
--
-- Run:  psql -U postgres -d postgres -f supabase/tests/canonical_identifier_registry.sql
--       (requires migrations through 20261223000003)
--
-- Coverage:
--   A  canonical_identifier_keys: table, columns, PK, UNIQUE, CHECK, indexes, RLS
--   B  canonical_identifier_claims: table, columns, PK, UNIQUE, FK delete behavior, indexes, RLS
--   C  canonical_identifier_separations: table, columns, PK, UNIQUE, CHECK, indexes, RLS
--   D  cross-user isolation: authenticated user cannot see another user's rows
--   E  anon access: no access to any of the three tables
--   F  authenticated write restriction: INSERT/UPDATE/DELETE denied
--   G  referential integrity: FK cascade and SET NULL behavior
--   H  identifier normalization: CHECK constraints enforce type and bank_ref namespace rule
--   I  pairwise ordering: CHECK (candidate_a_id < candidate_b_id) enforced
--   J  grants: exact privilege sets confirmed

begin;
create extension if not exists pgtap with schema extensions;
select plan(66);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
insert into auth.users(id, email) values
  ('b1aa0000-0000-4000-8000-000000000001', 'b1-u1@canonical.invalid'),
  ('b1aa0000-0000-4000-8000-000000000002', 'b1-u2@canonical.invalid');

insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, parser_version, candidate_type, direction,
   review_status, confidence_score, normalized_amount_minor, currency,
   normalized_date, normalized_merchant, reference_ids)
values
  ('b1aa0000-ca4d-4000-8000-000000000001', 'b1aa0000-0000-4000-8000-000000000001',
   'b1-m1', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-23', 'Test Merchant A', '[]'),
  ('b1aa0000-ca4d-4000-8000-000000000002', 'b1aa0000-0000-4000-8000-000000000001',
   'b1-m2', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-23', 'Test Merchant B', '[]'),
  ('b1aa0000-ca4d-4000-8000-000000000003', 'b1aa0000-0000-4000-8000-000000000002',
   'b1-m3', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-23', 'Test Merchant C', '[]');

-- Insert a key for user-1
insert into public.canonical_identifier_keys
  (id, user_id, identifier_type, identifier_value, identifier_namespace)
values
  ('b1aa0000-ae00-4000-8000-000000000001', 'b1aa0000-0000-4000-8000-000000000001',
   'upi_ref', 'UPI-TEST-001', null),
  ('b1aa0000-ae00-4000-8000-000000000002', 'b1aa0000-0000-4000-8000-000000000002',
   'utr', 'UTR-USER2-001', null);

-- Insert claims for user-1
insert into public.canonical_identifier_claims
  (id, key_id, user_id, candidate_id, transaction_id, direction)
values
  ('b1aa0000-c100-4000-8000-000000000001',
   'b1aa0000-ae00-4000-8000-000000000001',
   'b1aa0000-0000-4000-8000-000000000001',
   'b1aa0000-ca4d-4000-8000-000000000001',
   null, 'expense');

-- User-2 claim on user-2's key (for cross-user isolation tests D3)
insert into public.canonical_identifier_claims
  (id, key_id, user_id, candidate_id, direction)
values
  ('b1aa0000-c100-4000-8000-000000000002',
   'b1aa0000-ae00-4000-8000-000000000002',
   'b1aa0000-0000-4000-8000-000000000002',
   'b1aa0000-ca4d-4000-8000-000000000003',
   'expense');

-- Insert a separation for user-1 (cand-1 < cand-2 uuid ordering)
insert into public.canonical_identifier_separations
  (id, user_id, key_id, candidate_a_id, candidate_b_id)
values
  ('b1aa0000-5e00-4000-8000-000000000001',
   'b1aa0000-0000-4000-8000-000000000001',
   'b1aa0000-ae00-4000-8000-000000000001',
   'b1aa0000-ca4d-4000-8000-000000000001',
   'b1aa0000-ca4d-4000-8000-000000000002');

-- ── A. canonical_identifier_keys ─────────────────────────────────────────────

select has_table('public', 'canonical_identifier_keys',
  'A1 canonical_identifier_keys table exists');

select col_not_null('public', 'canonical_identifier_keys', 'id',
  'A2 keys.id is NOT NULL');
select col_not_null('public', 'canonical_identifier_keys', 'user_id',
  'A3 keys.user_id is NOT NULL');
select col_not_null('public', 'canonical_identifier_keys', 'identifier_type',
  'A4 keys.identifier_type is NOT NULL');
select col_not_null('public', 'canonical_identifier_keys', 'identifier_value',
  'A5 keys.identifier_value is NOT NULL');
select col_is_null('public', 'canonical_identifier_keys', 'identifier_namespace',
  'A6 keys.identifier_namespace allows NULL');
select col_not_null('public', 'canonical_identifier_keys', 'created_at',
  'A7 keys.created_at is NOT NULL');

-- PK
select col_is_pk('public', 'canonical_identifier_keys', 'id',
  'A8 keys.id is PK');

-- UNIQUE constraint enforces deduplication
select ok(
  (select count(*) = 1 from pg_indexes
   where schemaname='public' and tablename='canonical_identifier_keys'
     and indexname='canonical_identifier_keys_unique'),
  'A9 canonical_identifier_keys_unique index exists'
);

-- CHECK: type must be one of the three authoritative types
select throws_ok(
  $$ insert into public.canonical_identifier_keys
       (user_id, identifier_type, identifier_value)
     values ('b1aa0000-0000-4000-8000-000000000001', 'card_auth_code', 'X') $$,
  '23514',
  null,
  'A10 keys type_check rejects card_auth_code'
);

-- CHECK: bank_ref requires namespace
select throws_ok(
  $$ insert into public.canonical_identifier_keys
       (user_id, identifier_type, identifier_value, identifier_namespace)
     values ('b1aa0000-0000-4000-8000-000000000001', 'bank_ref', 'BANKREF001', null) $$,
  '23514',
  null,
  'A11 keys bank_ref_namespace_check rejects bank_ref with NULL namespace'
);

-- bank_ref with namespace is allowed
select lives_ok(
  $$ insert into public.canonical_identifier_keys
       (user_id, identifier_type, identifier_value, identifier_namespace)
     values ('b1aa0000-0000-4000-8000-000000000001', 'bank_ref', 'BANKREF001', 'HDFC') $$,
  'A12 keys allows bank_ref with non-null namespace'
);

-- NULLS NOT DISTINCT: required for upi_ref/utr NULL-namespace serialization
select ok(
  (select indexdef ilike '%nulls not distinct%'
   from pg_indexes
   where schemaname='public' and tablename='canonical_identifier_keys'
     and indexname='canonical_identifier_keys_unique'),
  'A13 canonical_identifier_keys_unique uses NULLS NOT DISTINCT'
);

-- RLS enabled
select ok(
  (select rowsecurity from pg_tables
   where schemaname='public' and tablename='canonical_identifier_keys'),
  'A14 canonical_identifier_keys has RLS enabled'
);

-- ── B. canonical_identifier_claims ───────────────────────────────────────────

select has_table('public', 'canonical_identifier_claims',
  'B1 canonical_identifier_claims table exists');

select col_not_null('public', 'canonical_identifier_claims', 'id',
  'B2 claims.id is NOT NULL');
select col_not_null('public', 'canonical_identifier_claims', 'key_id',
  'B3 claims.key_id is NOT NULL');
select col_not_null('public', 'canonical_identifier_claims', 'user_id',
  'B4 claims.user_id is NOT NULL');
select col_not_null('public', 'canonical_identifier_claims', 'candidate_id',
  'B5 claims.candidate_id is NOT NULL');
select col_is_null('public', 'canonical_identifier_claims', 'transaction_id',
  'B6 claims.transaction_id allows NULL');
select col_not_null('public', 'canonical_identifier_claims', 'claimed_at',
  'B7 claims.claimed_at is NOT NULL');

select col_is_pk('public', 'canonical_identifier_claims', 'id',
  'B8 claims.id is PK');

-- UNIQUE (key_id, candidate_id)
select throws_ok(
  $$ insert into public.canonical_identifier_claims
       (key_id, user_id, candidate_id, direction)
     values ('b1aa0000-ae00-4000-8000-000000000001',
             'b1aa0000-0000-4000-8000-000000000001',
             'b1aa0000-ca4d-4000-8000-000000000001', 'expense') $$,
  '23505',
  null,
  'B9 claims UNIQUE (key_id, candidate_id) prevents duplicate'
);

-- transaction_id SET NULL on transaction hard-delete (FK behavior)
select ok(
  (select delete_rule = 'SET NULL'
   from information_schema.referential_constraints rc
   join information_schema.table_constraints tc on rc.constraint_name=tc.constraint_name
   where tc.table_name='canonical_identifier_claims'
     and rc.constraint_name ilike '%transaction%'),
  'B10 claims.transaction_id FK uses ON DELETE SET NULL'
);

-- candidate_id CASCADE on candidate delete
select ok(
  (select delete_rule = 'CASCADE'
   from information_schema.referential_constraints rc
   join information_schema.table_constraints tc on rc.constraint_name=tc.constraint_name
   where tc.table_name='canonical_identifier_claims'
     and rc.constraint_name ilike '%candidate%'),
  'B11 claims.candidate_id FK uses ON DELETE CASCADE'
);

-- RLS enabled
select ok(
  (select rowsecurity from pg_tables
   where schemaname='public' and tablename='canonical_identifier_claims'),
  'B12 canonical_identifier_claims has RLS enabled'
);

-- key_idx exists
select ok(
  (select count(*) >= 1 from pg_indexes
   where schemaname='public' and tablename='canonical_identifier_claims'
     and indexname='canonical_identifier_claims_key_idx'),
  'B13 canonical_identifier_claims_key_idx exists'
);

-- candidate_idx exists (for idempotency lookup in acceptance RPC)
select ok(
  (select count(*) >= 1 from pg_indexes
   where schemaname='public' and tablename='canonical_identifier_claims'
     and indexname='canonical_identifier_claims_candidate_idx'),
  'B14 canonical_identifier_claims_candidate_idx exists'
);

-- ── C. canonical_identifier_separations ──────────────────────────────────────

select has_table('public', 'canonical_identifier_separations',
  'C1 canonical_identifier_separations table exists');

select col_is_pk('public', 'canonical_identifier_separations', 'id',
  'C2 separations.id is PK');

select col_not_null('public', 'canonical_identifier_separations', 'user_id',
  'C3 separations.user_id is NOT NULL');
select col_not_null('public', 'canonical_identifier_separations', 'key_id',
  'C4 separations.key_id is NOT NULL');
select col_not_null('public', 'canonical_identifier_separations', 'candidate_a_id',
  'C5 separations.candidate_a_id is NOT NULL');
select col_not_null('public', 'canonical_identifier_separations', 'candidate_b_id',
  'C6 separations.candidate_b_id is NOT NULL');

-- CHECK: canonical pair ordering (a < b)
select throws_ok(
  $$ insert into public.canonical_identifier_separations
       (user_id, key_id, candidate_a_id, candidate_b_id)
     values ('b1aa0000-0000-4000-8000-000000000001',
             'b1aa0000-ae00-4000-8000-000000000001',
             'b1aa0000-ca4d-4000-8000-000000000002',
             'b1aa0000-ca4d-4000-8000-000000000001') $$,
  '23514',
  null,
  'C7 separations pair_order_check rejects b_id < a_id'
);

-- UNIQUE (key_id, a, b) prevents duplicate separation
select throws_ok(
  $$ insert into public.canonical_identifier_separations
       (user_id, key_id, candidate_a_id, candidate_b_id)
     values ('b1aa0000-0000-4000-8000-000000000001',
             'b1aa0000-ae00-4000-8000-000000000001',
             'b1aa0000-ca4d-4000-8000-000000000001',
             'b1aa0000-ca4d-4000-8000-000000000002') $$,
  '23505',
  null,
  'C8 separations UNIQUE (key_id, a, b) prevents duplicate'
);

-- RLS enabled
select ok(
  (select rowsecurity from pg_tables
   where schemaname='public' and tablename='canonical_identifier_separations'),
  'C9 canonical_identifier_separations has RLS enabled'
);

-- key_a and key_b indexes exist
select ok(
  (select count(*) >= 1 from pg_indexes
   where schemaname='public' and tablename='canonical_identifier_separations'
     and indexname='canonical_identifier_separations_key_a_idx'),
  'C10 canonical_identifier_separations_key_a_idx exists'
);

select ok(
  (select count(*) >= 1 from pg_indexes
   where schemaname='public' and tablename='canonical_identifier_separations'
     and indexname='canonical_identifier_separations_key_b_idx'),
  'C11 canonical_identifier_separations_key_b_idx exists'
);

-- ── D. Cross-user isolation ───────────────────────────────────────────────────

set local role authenticated;
set local "request.jwt.claims" to '{"sub":"b1aa0000-0000-4000-8000-000000000001","role":"authenticated"}';

-- User-1 sees own keys (fixture + any added during A section); not user-2's
select ok(
  (select count(*) >= 1 from public.canonical_identifier_keys
   where user_id = 'b1aa0000-0000-4000-8000-000000000001'),
  'D1 authenticated user-1 sees own key rows'
);

select ok(
  (select count(*) = 0 from public.canonical_identifier_keys
   where user_id = 'b1aa0000-0000-4000-8000-000000000002'),
  'D2 authenticated user-1 cannot see user-2 keys'
);

-- User-1 sees own claim, not user-2's claim
select ok(
  (select count(*) = 1 from public.canonical_identifier_claims
   where user_id = 'b1aa0000-0000-4000-8000-000000000001'),
  'D3 authenticated user-1 sees own claim row'
);

select ok(
  (select count(*) = 0 from public.canonical_identifier_claims
   where user_id = 'b1aa0000-0000-4000-8000-000000000002'),
  'D3b authenticated user-1 cannot see user-2 claims'
);

-- User-1 sees own separation, not user-2's (no sep inserted for user-2)
select ok(
  (select count(*) = 1 from public.canonical_identifier_separations
   where user_id = 'b1aa0000-0000-4000-8000-000000000001'),
  'D4 authenticated user-1 sees own separation row'
);

set local role postgres;

-- ── E. Anon access ────────────────────────────────────────────────────────────

set local role anon;

select throws_ok(
  $$ select count(*) from public.canonical_identifier_keys $$,
  '42501',
  null,
  'E1 anon cannot SELECT from canonical_identifier_keys'
);

select throws_ok(
  $$ select count(*) from public.canonical_identifier_claims $$,
  '42501',
  null,
  'E2 anon cannot SELECT from canonical_identifier_claims'
);

select throws_ok(
  $$ select count(*) from public.canonical_identifier_separations $$,
  '42501',
  null,
  'E3 anon cannot SELECT from canonical_identifier_separations'
);

set local role postgres;

-- ── F. Authenticated write restriction ───────────────────────────────────────

set local role authenticated;
set local "request.jwt.claims" to '{"sub":"b1aa0000-0000-4000-8000-000000000001","role":"authenticated"}';

select throws_ok(
  $$ insert into public.canonical_identifier_keys
       (user_id, identifier_type, identifier_value)
     values ('b1aa0000-0000-4000-8000-000000000001', 'upi_ref', 'SHOULD-FAIL') $$,
  '42501',
  null,
  'F1 authenticated cannot INSERT into canonical_identifier_keys'
);

select throws_ok(
  $$ insert into public.canonical_identifier_claims
       (key_id, user_id, candidate_id)
     values ('b1aa0000-ae00-4000-8000-000000000001',
             'b1aa0000-0000-4000-8000-000000000001',
             'b1aa0000-ca4d-4000-8000-000000000002') $$,
  '42501',
  null,
  'F2 authenticated cannot INSERT into canonical_identifier_claims'
);

select throws_ok(
  $$ insert into public.canonical_identifier_separations
       (user_id, key_id, candidate_a_id, candidate_b_id)
     values ('b1aa0000-0000-4000-8000-000000000001',
             'b1aa0000-ae00-4000-8000-000000000001',
             'b1aa0000-ca4d-4000-8000-000000000001',
             'b1aa0000-ca4d-4000-8000-000000000002') $$,
  '42501',
  null,
  'F3 authenticated cannot INSERT into canonical_identifier_separations'
);

-- UPDATE also denied for authenticated role
select throws_ok(
  $$ update public.canonical_identifier_keys
     set identifier_value = 'TAMPERED'
     where user_id = 'b1aa0000-0000-4000-8000-000000000001' $$,
  '42501',
  null,
  'F4 authenticated cannot UPDATE canonical_identifier_keys'
);

select throws_ok(
  $$ update public.canonical_identifier_claims
     set direction = 'income'
     where user_id = 'b1aa0000-0000-4000-8000-000000000001' $$,
  '42501',
  null,
  'F5 authenticated cannot UPDATE canonical_identifier_claims'
);

-- DELETE also denied
select throws_ok(
  $$ delete from public.canonical_identifier_keys
     where user_id = 'b1aa0000-0000-4000-8000-000000000001' $$,
  '42501',
  null,
  'F6 authenticated cannot DELETE from canonical_identifier_keys'
);

set local role postgres;

-- ── G. Referential integrity ──────────────────────────────────────────────────

-- claims ON DELETE CASCADE from canonical_identifier_keys
delete from public.canonical_identifier_keys
 where id = 'b1aa0000-ae00-4000-8000-000000000001';

select ok(
  (select count(*) = 0 from public.canonical_identifier_claims
   where key_id = 'b1aa0000-ae00-4000-8000-000000000001'),
  'G1 claims cascade-deleted when key is deleted'
);

select ok(
  (select count(*) = 0 from public.canonical_identifier_separations
   where key_id = 'b1aa0000-ae00-4000-8000-000000000001'),
  'G2 separations cascade-deleted when key is deleted'
);

-- ── H. Identifier normalization (CHECK constraints) ──────────────────────────

-- upi_ref without namespace is allowed
select lives_ok(
  $$ insert into public.canonical_identifier_keys
       (user_id, identifier_type, identifier_value)
     values ('b1aa0000-0000-4000-8000-000000000001', 'upi_ref', 'UPI-NORM-001') $$,
  'H1 upi_ref without namespace is allowed'
);

-- utr without namespace is allowed
select lives_ok(
  $$ insert into public.canonical_identifier_keys
       (user_id, identifier_type, identifier_value)
     values ('b1aa0000-0000-4000-8000-000000000001', 'utr', 'UTR-NORM-001') $$,
  'H2 utr without namespace is allowed'
);

-- bank_ref with namespace is allowed
select lives_ok(
  $$ insert into public.canonical_identifier_keys
       (user_id, identifier_type, identifier_value, identifier_namespace)
     values ('b1aa0000-0000-4000-8000-000000000001', 'bank_ref', 'BREF-001', 'ICICI') $$,
  'H3 bank_ref with namespace is allowed'
);

-- ── I. Pairwise ordering enforcement ─────────────────────────────────────────
-- (Already covered by C7; add one positive case)

-- Need a valid key to reference in this test
insert into public.canonical_identifier_keys
  (id, user_id, identifier_type, identifier_value)
values
  ('b1aa0000-ae00-4000-8000-000000000003', 'b1aa0000-0000-4000-8000-000000000001',
   'upi_ref', 'UPI-SEP-TEST');

select lives_ok(
  $$ insert into public.canonical_identifier_separations
       (user_id, key_id, candidate_a_id, candidate_b_id)
     values ('b1aa0000-0000-4000-8000-000000000001',
             'b1aa0000-ae00-4000-8000-000000000003',
             'b1aa0000-ca4d-4000-8000-000000000001',
             'b1aa0000-ca4d-4000-8000-000000000002') $$,
  'I1 separations allows a_id < b_id (correct canonical ordering)'
);

-- Equal UUIDs must be rejected (a < b is strict; a == b fails the check)
select throws_ok(
  $$ insert into public.canonical_identifier_separations
       (user_id, key_id, candidate_a_id, candidate_b_id)
     values ('b1aa0000-0000-4000-8000-000000000001',
             'b1aa0000-ae00-4000-8000-000000000003',
             'b1aa0000-ca4d-4000-8000-000000000001',
             'b1aa0000-ca4d-4000-8000-000000000001') $$,
  '23514',
  null,
  'I2 separations rejects a_id == b_id (not strictly less than)'
);

-- ── J. Grants ─────────────────────────────────────────────────────────────────

select ok(
  (select count(*) >= 1
   from information_schema.role_table_grants
   where table_name='canonical_identifier_keys' AND grantee='authenticated' AND privilege_type='SELECT'),
  'J1 authenticated has SELECT on canonical_identifier_keys'
);

select ok(
  (select count(*) = 0
   from information_schema.role_table_grants
   where table_name='canonical_identifier_keys' AND grantee='authenticated' AND privilege_type='INSERT'),
  'J2 authenticated does not have INSERT on canonical_identifier_keys'
);

select ok(
  (select count(*) >= 1
   from information_schema.role_table_grants
   where table_name='canonical_identifier_claims' AND grantee='authenticated' AND privilege_type='SELECT'),
  'J3 authenticated has SELECT on canonical_identifier_claims'
);

select ok(
  (select count(*) = 0
   from information_schema.role_table_grants
   where table_name='canonical_identifier_claims' AND grantee='authenticated' AND privilege_type='INSERT'),
  'J4 authenticated does not have INSERT on canonical_identifier_claims'
);

select ok(
  (select count(*) >= 1
   from information_schema.role_table_grants
   where table_name='canonical_identifier_separations' AND grantee='authenticated' AND privilege_type='SELECT'),
  'J5 authenticated has SELECT on canonical_identifier_separations'
);

select ok(
  (select count(*) = 0
   from information_schema.role_table_grants
   where table_name='canonical_identifier_separations' AND grantee='authenticated' AND privilege_type='INSERT'),
  'J6 authenticated does not have INSERT on canonical_identifier_separations'
);

select finish();
rollback;
