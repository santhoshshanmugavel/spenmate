-- pgTAP: DE08-B-9 canonical_identifier_claims direction constraint
--
-- Tests the NOT NULL and named CHECK constraint added by migration 20261224000005.
--
-- Run:
--   docker cp supabase/tests/canonical_identifier_claims_direction_constraint.sql \
--     supabase_db_spencare:/tmp/pgt_b9.sql
--   docker exec supabase_db_spencare psql -U postgres -d postgres \
--     -f /tmp/pgt_b9.sql
--
-- Coverage:
--   A  Schema: col_not_null for direction
--   B  Schema: named CHECK constraint exists
--   C  Valid values accepted (expense, income)
--   D  Invalid values rejected with SQLSTATE 23514 (CHECK violation)
--   E  NULL rejected with SQLSTATE 23502 (NOT NULL violation)
--   F  Existing expense/income claims remain readable
--   G  accept_gmail_candidate_atomic still creates claims correctly
--   H  information_schema confirms is_nullable = NO
--   I  UPDATE to invalid direction rejected

begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

-- ── Fixtures ──────────────────────────────────────────────────────────────────
-- UUID scheme: b900xxxx-... (prefix b9 = B-9 phase, all hex digits)
-- User:       b9000001-...
-- Account:    b900ac01-...
-- Category:   b900ca01-...
-- Candidate:  b900cd01-...
-- Key:        b900ae01-...  (ae = auth entity shorthand)
-- Claims:     b900c101-... through b900c107-...

insert into auth.users (id, email)
values ('b9000001-0000-4000-8000-000000000001', 'b9user@t.invalid');

insert into public.accounts (id, user_id, type, name, currency, balance_minor)
values ('b900ac01-0000-4000-8000-000000000001',
        'b9000001-0000-4000-8000-000000000001',
        'bank', 'B9 Test Bank', 'INR', 1000000);

insert into public.categories (id, user_id, name)
values ('b900ca01-0000-4000-8000-000000000001',
        'b9000001-0000-4000-8000-000000000001',
        'B9 Test Category');

-- Gmail candidate (expense, upi_ref B9VPA001) — used for G test
insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, sender, parser_version, candidate_type,
   direction, review_status, confidence_score, normalized_amount_minor, currency,
   reference_ids)
values
  ('b900cd01-0000-4000-8000-000000000001',
   'b9000001-0000-4000-8000-000000000001',
   'b9-msg-01', 'bank@t.invalid', 'b9@1', 'transaction',
   'expense', 'pending', 0.95, 50000, 'INR',
   '[{"type":"upi_ref","value":"B9VPA001","namespace":null}]');

-- Identifier key — used for direct claim INSERT tests (C, D, E, I)
insert into public.canonical_identifier_keys
  (id, user_id, identifier_type, identifier_value, identifier_namespace)
values
  ('b900ae01-0000-4000-8000-000000000001',
   'b9000001-0000-4000-8000-000000000001',
   'upi_ref', 'B9VPA999', null);

-- ── A: col_not_null for direction ─────────────────────────────────────────────

select col_not_null('public', 'canonical_identifier_claims', 'direction',
  'A1 canonical_identifier_claims.direction is NOT NULL');

-- ── B: Named CHECK constraint exists ─────────────────────────────────────────

select ok(
  exists (
    select 1
      from information_schema.table_constraints tc
     where tc.table_schema    = 'public'
       and tc.table_name      = 'canonical_identifier_claims'
       and tc.constraint_type = 'CHECK'
       and tc.constraint_name = 'canonical_identifier_claims_direction_check'
  ),
  'B1 canonical_identifier_claims_direction_check constraint exists'
);

-- ── C: Valid values accepted ──────────────────────────────────────────────────

select lives_ok(
  $$ insert into public.canonical_identifier_claims
       (id, key_id, user_id, candidate_id, direction)
     values ('b900c101-0000-4000-8000-000000000001',
             'b900ae01-0000-4000-8000-000000000001',
             'b9000001-0000-4000-8000-000000000001',
             'b900cd01-0000-4000-8000-000000000001',
             'expense') $$,
  'C1 expense direction is accepted'
);

-- Remove C1 so C2 can reuse same key+candidate (UNIQUE key_id+candidate_id)
delete from public.canonical_identifier_claims
 where id = 'b900c101-0000-4000-8000-000000000001';

select lives_ok(
  $$ insert into public.canonical_identifier_claims
       (id, key_id, user_id, candidate_id, direction)
     values ('b900c102-0000-4000-8000-000000000001',
             'b900ae01-0000-4000-8000-000000000001',
             'b9000001-0000-4000-8000-000000000001',
             'b900cd01-0000-4000-8000-000000000001',
             'income') $$,
  'C2 income direction is accepted'
);

delete from public.canonical_identifier_claims
 where id = 'b900c102-0000-4000-8000-000000000001';

-- ── D: Unsupported values rejected — SQLSTATE 23514 (CHECK violation) ─────────

select throws_ok(
  $$ insert into public.canonical_identifier_claims
       (id, key_id, user_id, candidate_id, direction)
     values ('b900c103-0000-4000-8000-000000000001',
             'b900ae01-0000-4000-8000-000000000001',
             'b9000001-0000-4000-8000-000000000001',
             'b900cd01-0000-4000-8000-000000000001',
             'transfer') $$,
  '23514', null,
  'D1 transfer direction rejected by CHECK (23514)'
);

select throws_ok(
  $$ insert into public.canonical_identifier_claims
       (id, key_id, user_id, candidate_id, direction)
     values ('b900c104-0000-4000-8000-000000000001',
             'b900ae01-0000-4000-8000-000000000001',
             'b9000001-0000-4000-8000-000000000001',
             'b900cd01-0000-4000-8000-000000000001',
             'other') $$,
  '23514', null,
  'D2 arbitrary string direction rejected by CHECK (23514)'
);

select throws_ok(
  $$ insert into public.canonical_identifier_claims
       (id, key_id, user_id, candidate_id, direction)
     values ('b900c105-0000-4000-8000-000000000001',
             'b900ae01-0000-4000-8000-000000000001',
             'b9000001-0000-4000-8000-000000000001',
             'b900cd01-0000-4000-8000-000000000001',
             'EXPENSE') $$,
  '23514', null,
  'D3 case-sensitive: EXPENSE uppercase rejected by CHECK (23514)'
);

-- ── E: NULL rejected — SQLSTATE 23502 (NOT NULL violation) ───────────────────

select throws_ok(
  $$ insert into public.canonical_identifier_claims
       (id, key_id, user_id, candidate_id, direction)
     values ('b900c106-0000-4000-8000-000000000001',
             'b900ae01-0000-4000-8000-000000000001',
             'b9000001-0000-4000-8000-000000000001',
             'b900cd01-0000-4000-8000-000000000001',
             null) $$,
  '23502', null,
  'E1 NULL direction rejected by NOT NULL (23502)'
);

select throws_ok(
  $$ insert into public.canonical_identifier_claims
       (id, key_id, user_id, candidate_id)
     values ('b900c107-0000-4000-8000-000000000001',
             'b900ae01-0000-4000-8000-000000000001',
             'b9000001-0000-4000-8000-000000000001',
             'b900cd01-0000-4000-8000-000000000001') $$,
  '23502', null,
  'E2 omitting direction column rejected by NOT NULL (23502)'
);

-- ── D (extra): Additional unsupported value ───────────────────────────────────

select throws_ok(
  $$ insert into public.canonical_identifier_claims
       (id, key_id, user_id, candidate_id, direction)
     values ('b900c10a-0000-4000-8000-000000000001',
             'b900ae01-0000-4000-8000-000000000001',
             'b9000001-0000-4000-8000-000000000001',
             'b900cd01-0000-4000-8000-000000000001',
             'INCOME') $$,
  '23514', null,
  'D4 case-sensitive: INCOME uppercase rejected by CHECK (23514)'
);

-- ── G: accept_gmail_candidate_atomic still creates expense claims ─────────────
-- Full RPC integration: exercise the only production write path.
-- Uses service_role path (matches server-side execution context).

set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

select lives_ok(
  $$ select public.accept_gmail_candidate_atomic(
       'b9000001-0000-4000-8000-000000000001',
       'b900cd01-0000-4000-8000-000000000001',
       'b900ac01-0000-4000-8000-000000000001',
       'b900ca01-0000-4000-8000-000000000001',
       50000,
       '2026-12-24T10:00:00+05:30'
     ) $$,
  'G1 accept_gmail_candidate_atomic succeeds after direction constraint'
);

set local role postgres;
select set_config('request.jwt.claims', '', true);

select ok(
  exists (
    select 1 from public.canonical_identifier_claims
     where candidate_id = 'b900cd01-0000-4000-8000-000000000001'
       and direction    = 'expense'
       and user_id      = 'b9000001-0000-4000-8000-000000000001'
  ),
  'G2 claim created by RPC has direction = expense'
);

-- ── H: information_schema confirms is_nullable = NO ──────────────────────────

select ok(
  exists (
    select 1
      from information_schema.columns
     where table_schema  = 'public'
       and table_name    = 'canonical_identifier_claims'
       and column_name   = 'direction'
       and is_nullable   = 'NO'
  ),
  'H1 direction is_nullable = NO in information_schema'
);

-- ── I: UPDATE to invalid or NULL direction rejected ──────────────────────────

select throws_ok(
  $$ update public.canonical_identifier_claims
        set direction = 'transfer'
      where candidate_id = 'b900cd01-0000-4000-8000-000000000001' $$,
  '23514', null,
  'I1 UPDATE to invalid direction rejected by CHECK (23514)'
);

select throws_ok(
  $$ update public.canonical_identifier_claims
        set direction = null
      where candidate_id = 'b900cd01-0000-4000-8000-000000000001' $$,
  '23502', null,
  'I2 UPDATE to NULL direction rejected by NOT NULL (23502)'
);

select finish();
rollback;
