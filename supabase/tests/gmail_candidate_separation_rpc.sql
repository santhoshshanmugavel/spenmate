-- pgTAP: DE08-B-3 record_identifier_separation RPC
--
-- Run:  psql -U postgres -d postgres -f supabase/tests/gmail_candidate_separation_rpc.sql
--       (requires migrations through 20261224000003)
--
-- Coverage:
--   A  Successful separation recording (service_role path)
--   B  Both candidates belong to the authenticated user
--   C  Shared identifier validation (key must belong to user)
--   D  Deterministic pair ordering (a < b regardless of argument order)
--   E  Reverse-order duplicate request is idempotent
--   F  Cross-user candidate rejection
--   G  Cross-user key rejection
--   H  Unauthorized execution (anon role)
--   I  Invalid candidate IDs (non-existent UUIDs)
--   J  Invalid key ID (non-existent UUID)
--   K  Same-candidate guard (invalid_pair)
--   L  Direct authenticated INSERT into separations is denied
--   M  Existing separation recognized by accept_gmail_candidate_atomic v4
--   N  No financial transaction changes
--   O  No unintended updates to candidate records

begin;
create extension if not exists pgtap with schema extensions;
select plan(23);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
insert into auth.users(id, email) values
  ('b3aa0000-0000-4000-8000-000000000001', 'b3-u1@seprpc.invalid'),
  ('b3aa0000-0000-4000-8000-000000000002', 'b3-u2@seprpc.invalid');

-- accounts for user-1 (required by accept_gmail_candidate_atomic)
insert into public.accounts(id, user_id, name, type, balance_minor, currency)
values ('b3aa0000-ac70-4000-8000-000000000001', 'b3aa0000-0000-4000-8000-000000000001',
        'B3 Checking', 'bank', 100000, 'INR');

-- categories
insert into public.categories(id, user_id, name)
values ('b3aa0000-ca7e-4000-8000-000000000001', 'b3aa0000-0000-4000-8000-000000000001', 'B3 Cat');

-- candidates for user-1: cand-01 and cand-02 share VPA001; cand-03 is unrelated
insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, parser_version, candidate_type, direction,
   review_status, confidence_score, normalized_amount_minor, currency,
   normalized_date, normalized_merchant, reference_ids)
values
  ('b3aa0000-ca4d-4000-8000-000000000001', 'b3aa0000-0000-4000-8000-000000000001',
   'b3-m1', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B3 Merchant A',
   '[{"type":"upi_ref","value":"VPA-B3-001","namespace":null}]'),
  ('b3aa0000-ca4d-4000-8000-000000000002', 'b3aa0000-0000-4000-8000-000000000001',
   'b3-m2', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B3 Merchant B',
   '[{"type":"upi_ref","value":"VPA-B3-001","namespace":null}]'),
  ('b3aa0000-ca4d-4000-8000-000000000003', 'b3aa0000-0000-4000-8000-000000000001',
   'b3-m3', 'test@1', 'transaction', 'expense', 'pending', 0.9, 60000, 'INR',
   '2026-12-24', 'B3 Merchant C',
   '[{"type":"utr","value":"UTR-B3-003","namespace":null}]'),
  -- user-2 candidates: cand-04 and cand-05 (needed to test cross-user key rejection with two distinct UUIDs)
  ('b3aa0000-ca4d-4000-8000-000000000004', 'b3aa0000-0000-4000-8000-000000000002',
   'b3-m4', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B3 Merchant D',
   '[{"type":"upi_ref","value":"VPA-B3-001","namespace":null}]'),
  ('b3aa0000-ca4d-4000-8000-000000000005', 'b3aa0000-0000-4000-8000-000000000002',
   'b3-m5', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B3 Merchant E',
   '[{"type":"upi_ref","value":"VPA-B3-001","namespace":null}]');

-- canonical identifier key shared by cand-01 and cand-02 (user-1)
insert into public.canonical_identifier_keys
  (id, user_id, identifier_type, identifier_value, identifier_namespace)
values
  ('b3aa0000-ae00-4000-8000-000000000001', 'b3aa0000-0000-4000-8000-000000000001',
   'upi_ref', 'VPA-B3-001', null),
  -- user-2's key for the same value (cross-user)
  ('b3aa0000-ae00-4000-8000-000000000002', 'b3aa0000-0000-4000-8000-000000000002',
   'upi_ref', 'VPA-B3-001', null),
  -- user-1 key for cand-03's UTR
  ('b3aa0000-ae00-4000-8000-000000000003', 'b3aa0000-0000-4000-8000-000000000001',
   'utr', 'UTR-B3-003', null);

-- ── A–G: Tests that use the service_role path ───────────────────────────────
-- Set service_role JWT so the function's fail-closed auth check passes.
set local "request.jwt.claims" to '{"role":"service_role"}';
set local role service_role;

-- ── A: Successful separation (service_role path) ────────────────────────────
select lives_ok(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000001',
    'b3aa0000-ae00-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000002'
  )
  $$,
  'A1: record_identifier_separation succeeds for valid user-1 pair'
);

select is(count(*)::int, 1,
  'A2: separation row was inserted'
) from public.canonical_identifier_separations
  where key_id = 'b3aa0000-ae00-4000-8000-000000000001'
    and candidate_a_id = 'b3aa0000-ca4d-4000-8000-000000000001'
    and candidate_b_id = 'b3aa0000-ca4d-4000-8000-000000000002';

select is(
  (select user_id from public.canonical_identifier_separations
    where key_id = 'b3aa0000-ae00-4000-8000-000000000001'
      and candidate_a_id = 'b3aa0000-ca4d-4000-8000-000000000001'
      and candidate_b_id = 'b3aa0000-ca4d-4000-8000-000000000002'),
  'b3aa0000-0000-4000-8000-000000000001'::uuid,
  'A3: user_id on separation row matches the caller'
);

-- ── B: Both candidates belong to the caller ─────────────────────────────────
-- cand-04 belongs to user-2; user-1 cannot pair it with their own candidate
select throws_like(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000001',
    'b3aa0000-ae00-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000004'
  )
  $$,
  '%candidate_not_found%',
  'B1: cross-user candidate rejected with candidate_not_found'
);

-- ── C: Key must belong to the user ──────────────────────────────────────────
select throws_like(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000001',
    'b3aa0000-ae00-4000-8000-000000000002',  -- user-2's key
    'b3aa0000-ca4d-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000002'
  )
  $$,
  '%key_not_found%',
  'C1: user-2 key rejected for user-1 caller'
);

-- ── D: Deterministic pair ordering (a < b regardless of arg order) ───────────
-- Delete the A1 separation first so we can test reverse-arg insert
delete from public.canonical_identifier_separations
  where key_id = 'b3aa0000-ae00-4000-8000-000000000001';

select lives_ok(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000001',
    'b3aa0000-ae00-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000002',  -- reversed: larger UUID first
    'b3aa0000-ca4d-4000-8000-000000000001'
  )
  $$,
  'D1: reversed argument order succeeds'
);

select is(
  (select candidate_a_id from public.canonical_identifier_separations
    where key_id = 'b3aa0000-ae00-4000-8000-000000000001'),
  'b3aa0000-ca4d-4000-8000-000000000001'::uuid,
  'D2: candidate_a_id is LEAST of the pair regardless of argument order'
);

select is(
  (select candidate_b_id from public.canonical_identifier_separations
    where key_id = 'b3aa0000-ae00-4000-8000-000000000001'),
  'b3aa0000-ca4d-4000-8000-000000000002'::uuid,
  'D3: candidate_b_id is GREATEST of the pair regardless of argument order'
);

-- ── E: Idempotent repeated request ──────────────────────────────────────────
select lives_ok(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000001',
    'b3aa0000-ae00-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000002'
  )
  $$,
  'E1: second call with same pair does not raise an error'
);

select is(count(*)::int, 1,
  'E2: exactly one separation row exists after two identical calls'
) from public.canonical_identifier_separations
  where key_id = 'b3aa0000-ae00-4000-8000-000000000001';

-- ── F: Cross-user candidate rejection ───────────────────────────────────────
-- (covered by B1 above; this tests the user-2 perspective)
select throws_like(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000002',
    'b3aa0000-ae00-4000-8000-000000000002',
    'b3aa0000-ca4d-4000-8000-000000000001',  -- user-1's candidate
    'b3aa0000-ca4d-4000-8000-000000000004'
  )
  $$,
  '%candidate_not_found%',
  'F1: user-2 cannot pair user-1 candidate with their own'
);

-- ── G: Cross-user key rejection ─────────────────────────────────────────────
-- user-2 has two valid candidates (cand-04, cand-05) but cannot use user-1's key
select throws_like(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000002',
    'b3aa0000-ae00-4000-8000-000000000001',  -- user-1's key
    'b3aa0000-ca4d-4000-8000-000000000004',  -- user-2's cand-04
    'b3aa0000-ca4d-4000-8000-000000000005'   -- user-2's cand-05
  )
  $$,
  '%key_not_found%',
  'G1: user-2 cannot use user-1 key — Step 3 fires key_not_found'
);

-- Reset service_role context before H–L tests
reset role;
reset "request.jwt.claims";

-- ── H: Unauthorized execution (anon role) ───────────────────────────────────
-- Calling as anon with a non-matching JWT triggers not_authorized
set local role authenticated;
set local "request.jwt.claims" to '{"sub":"b3aa0000-0000-4000-8000-000000000099","role":"authenticated"}';

select throws_like(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000001',  -- user-1 passed but JWT is unknown user
    'b3aa0000-ae00-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000002'
  )
  $$,
  '%not_authorized%',
  'H1: authenticated user cannot act for a different user_id'
);

-- Reset to superuser for the rest
reset role;
reset "request.jwt.claims";

-- ── H2: authenticated user acting for their own user_id succeeds ─────────────
-- (symmetric to H1: verifies the success branch of the authenticated path)
set local role authenticated;
set local "request.jwt.claims" to '{"sub":"b3aa0000-0000-4000-8000-000000000001","role":"authenticated"}';

select lives_ok(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000001',
    'b3aa0000-ae00-4000-8000-000000000003',  -- user-1's UTR key (cand-03)
    'b3aa0000-ca4d-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000003'   -- cand-03 belongs to user-1
  )
  $$,
  'H2: authenticated user can record separation for their own user_id'
);

reset role;
reset "request.jwt.claims";

-- Clean up H2 side-effect so later tests are not affected (must run as superuser)
delete from public.canonical_identifier_separations
  where key_id = 'b3aa0000-ae00-4000-8000-000000000003';

-- ── I–K: Error paths — also require service_role to get past auth check ─────
set local "request.jwt.claims" to '{"role":"service_role"}';
set local role service_role;

-- ── I: Invalid candidate IDs ────────────────────────────────────────────────
select throws_like(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000001',
    'b3aa0000-ae00-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-ffffff000001',  -- non-existent
    'b3aa0000-ca4d-4000-8000-000000000002'
  )
  $$,
  '%candidate_not_found%',
  'I1: non-existent candidate A is rejected'
);

select throws_like(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000001',
    'b3aa0000-ae00-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-ffffff000002'  -- non-existent
  )
  $$,
  '%candidate_not_found%',
  'I2: non-existent candidate B is rejected'
);

-- ── J: Invalid key ID ───────────────────────────────────────────────────────
select throws_like(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000001',
    'b3aa0000-ae00-4000-8000-ffffff000001',  -- non-existent key
    'b3aa0000-ca4d-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000002'
  )
  $$,
  '%key_not_found%',
  'J1: non-existent key is rejected'
);

-- ── K: Same-candidate guard ──────────────────────────────────────────────────
select throws_like(
  $$
  select public.record_identifier_separation(
    'b3aa0000-0000-4000-8000-000000000001',
    'b3aa0000-ae00-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000001'  -- same ID
  )
  $$,
  '%invalid_pair%',
  'K1: pairing a candidate with itself raises invalid_pair'
);

-- Reset before L (direct INSERT test uses authenticated role)
reset role;
reset "request.jwt.claims";

-- ── L: Direct authenticated INSERT denied ───────────────────────────────────
set local role authenticated;
set local "request.jwt.claims" to '{"sub":"b3aa0000-0000-4000-8000-000000000001","role":"authenticated"}';

select throws_ok(
  $$
  insert into public.canonical_identifier_separations
    (user_id, key_id, candidate_a_id, candidate_b_id)
  values
    ('b3aa0000-0000-4000-8000-000000000001',
     'b3aa0000-ae00-4000-8000-000000000003',
     'b3aa0000-ca4d-4000-8000-000000000001',
     'b3aa0000-ca4d-4000-8000-000000000003')
  $$,
  '42501',
  null,
  'L1: authenticated direct INSERT into canonical_identifier_separations is denied'
);

reset role;
reset "request.jwt.claims";

-- ── M–O: Use service_role to call accept_gmail_candidate_atomic ──────────────
set local "request.jwt.claims" to '{"role":"service_role"}';
set local role service_role;

-- ── M: Separation recognized by accept_gmail_candidate_atomic v4 ─────────────
-- Seed a claim for cand-01 so the accept of cand-02 would normally be blocked.
-- The separation recorded in D1 (and E1) means accept_gmail_candidate_atomic
-- must NOT raise duplicate_blocked when accepting cand-02.
insert into public.canonical_identifier_claims
  (id, key_id, user_id, candidate_id, transaction_id, direction)
values
  ('b3aa0000-c100-4000-8000-000000000001',
   'b3aa0000-ae00-4000-8000-000000000001',
   'b3aa0000-0000-4000-8000-000000000001',
   'b3aa0000-ca4d-4000-8000-000000000001',
   null, 'expense');

-- Now accept cand-02 (same VPA, same direction, but separation exists):
select lives_ok(
  $$
  select public.accept_gmail_candidate_atomic(
    'b3aa0000-0000-4000-8000-000000000001',
    'b3aa0000-ca4d-4000-8000-000000000002',
    'b3aa0000-ac70-4000-8000-000000000001',
    'b3aa0000-ca7e-4000-8000-000000000001',
    50000,
    '2026-12-24T10:00:00+05:30',
    'B3 Merchant B',
    null
  )
  $$,
  'M1: accept_gmail_candidate_atomic succeeds for cand-02 when pairwise separation exists'
);

select is(
  (select review_status from public.gmail_financial_candidates
    where id = 'b3aa0000-ca4d-4000-8000-000000000002'),
  'accepted',
  'M2: cand-02 review_status is accepted after successful acceptance'
);

-- ── N: No financial transaction changes from the RPC alone ──────────────────
-- record_identifier_separation does not create/modify transactions.
-- After A1–E1, no transactions exist in the DB for these fixtures
-- (the only transaction was created by M1).
select is(count(*)::int, 1,
  'N1: exactly one transaction exists (from M1 acceptance, not from separation RPC)'
) from public.transactions
  where user_id = 'b3aa0000-0000-4000-8000-000000000001';

-- ── O: No unintended updates to candidate records ───────────────────────────
select is(
  (select review_status from public.gmail_financial_candidates
    where id = 'b3aa0000-ca4d-4000-8000-000000000001'),
  'pending',
  'O1: cand-01 review_status unchanged (still pending) after separation recording'
);

select finish();
rollback;
