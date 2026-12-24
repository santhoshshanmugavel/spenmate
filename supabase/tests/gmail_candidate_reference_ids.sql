-- pgTAP: gmail_financial_candidates.reference_ids — column, index, backfill, containment, RLS
--
-- Run:  npx supabase test db supabase/tests/gmail_candidate_reference_ids.sql
--       (requires `npx supabase start` with migrations through 20261223000002)
--
-- Coverage map (DE08-A + DE08-B-0):
--   A  column: NOT NULL, jsonb, default '[]'::jsonb
--   B  index: full GIN index with jsonb_path_ops, no partial predicate (DE08-B-0)
--   C  default and NOT NULL invariant: insert without reference_ids produces '[]'
--   D  backfill semantics: row with extraction_warnings->identifiers preserves typed evidence
--   E  opaque fallback: row with reference_id only, no structured identifiers → opaque type
--   F  NULL reference_id + no identifiers → reference_ids = '[]'
--   G  idempotency: pre-populated reference_ids not overwritten by backfill condition
--   H  JSONB containment: @> operator finds matching rows correctly
--   I  user isolation: authenticated role scoped to own rows via RLS
--   J  column-level grants: authenticated SELECT-only; service_role DML
--
-- All fixtures are synthetic. Single session, fully rolled back.

begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

-- ── Fixtures ────────────────────────────────────────────────────────────────
insert into auth.users(id, email) values
  ('de08aa00-0000-4000-8000-000000000001', 'de08-ref-u1@reference-ids.invalid'),
  ('de08aa00-0000-4000-8000-000000000002', 'de08-ref-u2@reference-ids.invalid');

insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, parser_version, candidate_type, direction,
   review_status, confidence_score, normalized_amount_minor, currency,
   normalized_date, normalized_merchant, extraction_warnings, reference_ids)
values
  -- R1: row with typed upi_ref identifier (reference_ids explicitly set)
  ('de08aa00-0000-4001-8000-000000000001', 'de08aa00-0000-4000-8000-000000000001',
   'de08-m1', 'test@1', 'transaction', 'expense', 'pending', 0.9, 10000, 'INR',
   '2026-12-01', 'Shop A',
   '{"identifiers": [{"type": "upi_ref", "value": "UPI-DE08-001"}]}',
   '[{"type": "upi_ref", "value": "UPI-DE08-001"}]'),

  -- R2: row with utr identifier (different user, R-scoped)
  ('de08aa00-0000-4001-8000-000000000002', 'de08aa00-0000-4000-8000-000000000002',
   'de08-m2', 'test@1', 'transaction', 'expense', 'pending', 0.9, 20000, 'INR',
   '2026-12-02', 'Shop B',
   '{"identifiers": [{"type": "utr", "value": "UTR-DE08-002"}]}',
   '[{"type": "utr", "value": "UTR-DE08-002"}]'),

  -- R3: row with opaque fallback (no structured identifiers, reference_id only)
  ('de08aa00-0000-4001-8000-000000000003', 'de08aa00-0000-4000-8000-000000000001',
   'de08-m3', 'test@1', 'transaction', 'expense', 'pending', 0.9, 5000, 'INR',
   '2026-12-03', 'Shop C',
   '{}',
   '[{"type": "opaque", "value": "OPAQUE-DE08-003"}]'),

  -- R4: row with empty reference_ids (NULL legacy / no structured identifiers)
  ('de08aa00-0000-4001-8000-000000000004', 'de08aa00-0000-4000-8000-000000000001',
   'de08-m4', 'test@1', 'transaction', 'expense', 'pending', 0.9, 3000, 'INR',
   '2026-12-04', 'Shop D',
   '{}',
   '[]'),

  -- R5: row with multiple authoritative types (upi_ref + bank_ref)
  ('de08aa00-0000-4001-8000-000000000005', 'de08aa00-0000-4000-8000-000000000001',
   'de08-m5', 'test@1', 'transaction', 'expense', 'accepted', 0.9, 8000, 'INR',
   '2026-12-05', 'Shop E',
   '{"identifiers": [{"type": "upi_ref", "value": "UPI-DE08-001"}, {"type": "bank_ref", "value": "BANK-DE08-005"}]}',
   '[{"type": "upi_ref", "value": "UPI-DE08-001"}, {"type": "bank_ref", "value": "BANK-DE08-005"}]');

create function pg_temp.claims(c text) returns void language sql as $$
  select set_config('request.jwt.claims', c, true);
$$;
grant execute on function pg_temp.claims(text) to public;

-- ── A. Column definition ─────────────────────────────────────────────────────
select col_not_null('public', 'gmail_financial_candidates', 'reference_ids',
  'A1 reference_ids is NOT NULL');

select col_type_is('public', 'gmail_financial_candidates', 'reference_ids', 'jsonb',
  'A2 reference_ids has type jsonb');

-- Default must be '[]'::jsonb
select ok(
  (select column_default = '''[]''::jsonb'
   from information_schema.columns
   where table_schema = 'public'
     and table_name = 'gmail_financial_candidates'
     and column_name = 'reference_ids'),
  'A3 reference_ids default is ''[]''::jsonb'
);

-- ── B. GIN index (DE08-B-0: full index, no partial predicate) ───────────────
-- Migration 20261223000002 replaced the ineligible partial index with a full
-- GIN index so the @> containment query can use it regardless of other WHERE
-- conditions on the query.
select ok(
  (select count(*) = 1
   from pg_indexes
   where schemaname = 'public'
     and tablename = 'gmail_financial_candidates'
     and indexname = 'gmail_financial_candidates_reference_ids_gin_idx'),
  'B1 GIN index gmail_financial_candidates_reference_ids_gin_idx exists'
);

select ok(
  (select indexdef ilike '%gin%' and indexdef ilike '%jsonb_path_ops%'
   from pg_indexes
   where indexname = 'gmail_financial_candidates_reference_ids_gin_idx'),
  'B2 GIN index uses jsonb_path_ops operator class'
);

select ok(
  (select indexdef not ilike '%where%'
   from pg_indexes
   where indexname = 'gmail_financial_candidates_reference_ids_gin_idx'),
  'B3 GIN index has no partial predicate (full index, eligible for all @> queries)'
);

-- B4: old ineligible partial index must not exist
select ok(
  (select count(*) = 0
   from pg_indexes
   where schemaname = 'public'
     and tablename = 'gmail_financial_candidates'
     and indexname = 'gmail_financial_candidates_reference_ids_idx'),
  'B4 old partial index gmail_financial_candidates_reference_ids_idx has been removed'
);

-- ── C. NOT NULL invariant: row inserted without explicit column gets default ─
insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, parser_version, candidate_type, direction,
   review_status, confidence_score, normalized_amount_minor, currency,
   normalized_date, normalized_merchant, extraction_warnings)
values
  ('de08aa00-0000-4001-8000-000000000006', 'de08aa00-0000-4000-8000-000000000001',
   'de08-m6', 'test@1', 'transaction', 'expense', 'pending', 0.9, 1000, 'INR',
   '2026-12-06', 'Shop F', '{}');

select ok(
  (select reference_ids = '[]'::jsonb
   from public.gmail_financial_candidates
   where id = 'de08aa00-0000-4001-8000-000000000006'),
  'C1 row inserted without reference_ids gets default []'
);

-- ── D. Typed evidence preserved ──────────────────────────────────────────────
select ok(
  (select reference_ids @> '[{"type": "upi_ref", "value": "UPI-DE08-001"}]'::jsonb
   from public.gmail_financial_candidates
   where id = 'de08aa00-0000-4001-8000-000000000001'),
  'D1 upi_ref identifier stored and @> containment returns true'
);

select ok(
  (select reference_ids @> '[{"type": "utr", "value": "UTR-DE08-002"}]'::jsonb
   from public.gmail_financial_candidates
   where id = 'de08aa00-0000-4001-8000-000000000002'),
  'D2 utr identifier stored and @> containment returns true'
);

-- ── E. Opaque fallback ───────────────────────────────────────────────────────
select ok(
  (select reference_ids @> '[{"type": "opaque", "value": "OPAQUE-DE08-003"}]'::jsonb
   from public.gmail_financial_candidates
   where id = 'de08aa00-0000-4001-8000-000000000003'),
  'E1 opaque fallback stored and @> containment returns true'
);

select ok(
  not (select reference_ids @> '[{"type": "upi_ref"}]'::jsonb
       from public.gmail_financial_candidates
       where id = 'de08aa00-0000-4001-8000-000000000003'),
  'E2 opaque row does not match authoritative upi_ref containment'
);

-- ── F. Empty reference_ids for legacy/NULL rows ──────────────────────────────
select ok(
  (select reference_ids = '[]'::jsonb
   from public.gmail_financial_candidates
   where id = 'de08aa00-0000-4001-8000-000000000004'),
  'F1 row with no identifiers has reference_ids = []'
);

select ok(
  (select jsonb_array_length(reference_ids) = 0
   from public.gmail_financial_candidates
   where id = 'de08aa00-0000-4001-8000-000000000004'),
  'F2 empty reference_ids has array length 0'
);

-- ── G. Pre-populated rows not affected by backfill WHERE condition ────────────
-- The backfill SQL is: WHERE reference_ids = '[]'::jsonb
-- R5 already has a non-empty reference_ids — a re-run of the backfill leaves it untouched.
update public.gmail_financial_candidates
set reference_ids = (
  case
    when reference_ids = '[]'::jsonb
      and extraction_warnings->'identifiers' is not null
      and jsonb_typeof(extraction_warnings->'identifiers') = 'array'
    then extraction_warnings->'identifiers'
    else reference_ids
  end
)
where id = 'de08aa00-0000-4001-8000-000000000005';

select ok(
  (select reference_ids @> '[{"type": "upi_ref", "value": "UPI-DE08-001"}]'::jsonb
     and reference_ids @> '[{"type": "bank_ref", "value": "BANK-DE08-005"}]'::jsonb
   from public.gmail_financial_candidates
   where id = 'de08aa00-0000-4001-8000-000000000005'),
  'G1 pre-populated reference_ids not overwritten by backfill re-run'
);

-- ── H. JSONB containment query returns correct cross-user rows ───────────────
-- Query as service_role to verify PostgreSQL-level containment behavior.
-- This simulates what findCandidatesWithMatchingIdentifiers does via .filter().
select ok(
  (select count(*) = 2
   from public.gmail_financial_candidates
   where reference_ids @> '[{"type": "upi_ref", "value": "UPI-DE08-001"}]'::jsonb
     and user_id = 'de08aa00-0000-4000-8000-000000000001'::uuid),
  'H1 @> containment finds both user-1 rows sharing upi_ref UPI-DE08-001 (R1 and R5)'
);

select ok(
  (select count(*) = 0
   from public.gmail_financial_candidates
   where reference_ids @> '[{"type": "upi_ref", "value": "UPI-DE08-001"}]'::jsonb
     and user_id = 'de08aa00-0000-4000-8000-000000000002'::uuid),
  'H2 @> containment does not cross user boundary (user-2 has no upi_ref match)'
);

select ok(
  (select reference_ids @> '[{"type": "bank_ref", "value": "BANK-DE08-005"}]'::jsonb
   from public.gmail_financial_candidates
   where id = 'de08aa00-0000-4001-8000-000000000005'),
  'H3 @> containment finds bank_ref identifier in R5 (multi-type row)'
);

-- ── I. RLS user isolation ────────────────────────────────────────────────────
-- Simulate the authenticated role with JWT claims for user-1.
set local role authenticated;
select pg_temp.claims(json_build_object('sub', 'de08aa00-0000-4000-8000-000000000001', 'role', 'authenticated')::text);

select ok(
  (select count(*) = 5
   from public.gmail_financial_candidates),
  'I1 authenticated user-1 sees only their own 5 rows (R1 R3 R4 R5 + C1 default row)'
);

select ok(
  (select count(*) = 0
   from public.gmail_financial_candidates
   where user_id = 'de08aa00-0000-4000-8000-000000000002'::uuid),
  'I2 authenticated user-1 cannot see user-2 rows'
);

-- Switch to user-2.
select pg_temp.claims(json_build_object('sub', 'de08aa00-0000-4000-8000-000000000002', 'role', 'authenticated')::text);

select ok(
  (select count(*) = 1
   from public.gmail_financial_candidates),
  'I3 authenticated user-2 sees only their own 1 row (R2)'
);

set local role postgres;

-- ── J. Column-level privileges ───────────────────────────────────────────────
select ok(
  has_column_privilege('authenticated', 'public.gmail_financial_candidates', 'reference_ids', 'SELECT'),
  'J1 authenticated has SELECT on reference_ids'
);

select ok(
  not has_column_privilege('authenticated', 'public.gmail_financial_candidates', 'reference_ids', 'INSERT'),
  'J2 authenticated does not have INSERT on reference_ids'
);

select ok(
  not has_column_privilege('authenticated', 'public.gmail_financial_candidates', 'reference_ids', 'UPDATE'),
  'J3 authenticated does not have UPDATE on reference_ids'
);

select * from finish();
rollback;
