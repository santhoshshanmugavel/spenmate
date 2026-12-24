-- pgTAP: DE08-B-4 key-candidate linkage validation in record_identifier_separation
--
-- Run:  psql -U postgres -d postgres -f supabase/tests/gmail_candidate_separation_linkage.sql
--       (requires migrations through 20261224000004)
--
-- Coverage:
--   A  Valid key associated with candidate A only → succeeds
--   B  Valid key associated with candidate B only → succeeds
--   C  Valid key associated with both candidates → succeeds
--   D  Key not associated with either candidate → identifier_not_associated
--   E  Wrong identifier type → identifier_not_associated
--   F  Wrong identifier value → identifier_not_associated
--   G  Wrong namespace → identifier_not_associated
--   H  Cross-user key → key_not_found (regression)
--   I  Cross-user candidate → candidate_not_found (regression)
--   J  Idempotency preserved after valid separation
--   K  Unauthorized execution (authenticated mismatch) → not_authorized
--   L  Direct authenticated INSERT denial
--   M  B-2 separation recognition: accept_gmail_candidate_atomic succeeds after separation
--   N  No financial changes from RPC alone

begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
insert into auth.users(id, email) values
  ('b4aa0000-0000-4000-8000-000000000001', 'b4-u1@linkage.invalid'),
  ('b4aa0000-0000-4000-8000-000000000002', 'b4-u2@linkage.invalid');

-- accounts + categories for user-1 (required by accept_gmail_candidate_atomic in M)
insert into public.accounts(id, user_id, name, type, balance_minor, currency)
values ('b4aa0000-ac70-4000-8000-000000000001', 'b4aa0000-0000-4000-8000-000000000001',
        'B4 Checking', 'bank', 200000, 'INR');

insert into public.categories(id, user_id, name)
values ('b4aa0000-ca7e-4000-8000-000000000001', 'b4aa0000-0000-4000-8000-000000000001', 'B4 Cat');

-- Candidates with correct JSON format: {"type":..., "value":..., "namespace":...}
insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, parser_version, candidate_type, direction,
   review_status, confidence_score, normalized_amount_minor, currency,
   normalized_date, normalized_merchant, reference_ids)
values
  -- cand-01: has VPA-B4-001 only
  ('b4aa0000-ca4d-4000-8000-000000000001', 'b4aa0000-0000-4000-8000-000000000001',
   'b4-m1', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B4 Merchant A',
   '[{"type":"upi_ref","value":"VPA-B4-001","namespace":null}]'),
  -- cand-02: has VPA-B4-001 only (same identifier as cand-01, duplicate candidate)
  ('b4aa0000-ca4d-4000-8000-000000000002', 'b4aa0000-0000-4000-8000-000000000001',
   'b4-m2', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B4 Merchant B',
   '[{"type":"upi_ref","value":"VPA-B4-001","namespace":null}]'),
  -- cand-03: has VPA-B4-001 + UTR-B4-001 (two identifiers)
  ('b4aa0000-ca4d-4000-8000-000000000003', 'b4aa0000-0000-4000-8000-000000000001',
   'b4-m3', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B4 Merchant C',
   '[{"type":"upi_ref","value":"VPA-B4-001","namespace":null},{"type":"utr","value":"UTR-B4-001","namespace":null}]'),
  -- cand-04: has an entirely different identifier (VPA-B4-999)
  ('b4aa0000-ca4d-4000-8000-000000000004', 'b4aa0000-0000-4000-8000-000000000001',
   'b4-m4', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B4 Merchant D',
   '[{"type":"upi_ref","value":"VPA-B4-999","namespace":null}]'),
  -- cand-05: has UTR only (different type, same value as VPA-B4-001 would be mismatched)
  ('b4aa0000-ca4d-4000-8000-000000000005', 'b4aa0000-0000-4000-8000-000000000001',
   'b4-m5', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B4 Merchant E',
   '[{"type":"utr","value":"VPA-B4-001","namespace":null}]'),
  -- cand-06: has bank_ref with namespace (for namespace mismatch test)
  ('b4aa0000-ca4d-4000-8000-000000000006', 'b4aa0000-0000-4000-8000-000000000001',
   'b4-m6', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B4 Merchant F',
   '[{"type":"bank_ref","value":"BREF-B4-001","namespace":"HDFC"}]'),
  -- cand-07: has same bank_ref but different namespace
  ('b4aa0000-ca4d-4000-8000-000000000007', 'b4aa0000-0000-4000-8000-000000000001',
   'b4-m7', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B4 Merchant G',
   '[{"type":"bank_ref","value":"BREF-B4-001","namespace":"ICICI"}]'),
  -- cand-08: user-2 candidate
  ('b4aa0000-ca4d-4000-8000-000000000008', 'b4aa0000-0000-4000-8000-000000000002',
   'b4-m8', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B4 Merchant H',
   '[{"type":"upi_ref","value":"VPA-B4-001","namespace":null}]'),
  -- cand-09: user-2 second candidate (for cross-user key test pairing)
  ('b4aa0000-ca4d-4000-8000-000000000009', 'b4aa0000-0000-4000-8000-000000000002',
   'b4-m9', 'test@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '2026-12-24', 'B4 Merchant I',
   '[{"type":"upi_ref","value":"VPA-B4-001","namespace":null}]');

-- Canonical identifier keys
insert into public.canonical_identifier_keys
  (id, user_id, identifier_type, identifier_value, identifier_namespace)
values
  -- user-1 key for VPA-B4-001
  ('b4aa0000-ae00-4000-8000-000000000001', 'b4aa0000-0000-4000-8000-000000000001',
   'upi_ref', 'VPA-B4-001', null),
  -- user-1 key for UTR-B4-001
  ('b4aa0000-ae00-4000-8000-000000000002', 'b4aa0000-0000-4000-8000-000000000001',
   'utr', 'UTR-B4-001', null),
  -- user-1 key for BREF-B4-001 with HDFC namespace
  ('b4aa0000-ae00-4000-8000-000000000003', 'b4aa0000-0000-4000-8000-000000000001',
   'bank_ref', 'BREF-B4-001', 'HDFC'),
  -- user-1 key for BREF-B4-001 with ICICI namespace (different key same value)
  ('b4aa0000-ae00-4000-8000-000000000004', 'b4aa0000-0000-4000-8000-000000000001',
   'bank_ref', 'BREF-B4-001', 'ICICI'),
  -- user-1 key for a value not present in any candidate
  ('b4aa0000-ae00-4000-8000-000000000005', 'b4aa0000-0000-4000-8000-000000000001',
   'upi_ref', 'VPA-B4-UNRELATED', null),
  -- user-2 key
  ('b4aa0000-ae00-4000-8000-000000000006', 'b4aa0000-0000-4000-8000-000000000002',
   'upi_ref', 'VPA-B4-001', null);

-- ── A–J: Use service_role JWT so the fail-closed auth check passes ───────────
set local "request.jwt.claims" to '{"role":"service_role"}';
set local role service_role;

-- ── A: Valid key associated with candidate A only ────────────────────────────
-- cand-04 has VPA-B4-999 (not VPA-B4-001); cand-01 has VPA-B4-001.
-- Key ae01 (VPA-B4-001) is in cand-01 but not cand-04. Should succeed.
select lives_ok(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000001',
    'b4aa0000-ca4d-4000-8000-000000000001',  -- cand-01 has VPA-B4-001
    'b4aa0000-ca4d-4000-8000-000000000004'   -- cand-04 has VPA-B4-999
  )
  $$,
  'A1: key in candidate A only → separation recorded'
);

-- cleanup so it doesn''t interfere with later tests
delete from public.canonical_identifier_separations
  where key_id = 'b4aa0000-ae00-4000-8000-000000000001'
    and candidate_a_id = 'b4aa0000-ca4d-4000-8000-000000000001';

-- ── B: Valid key associated with candidate B only ────────────────────────────
-- cand-04 has VPA-B4-999; cand-02 has VPA-B4-001.
select lives_ok(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000001',
    'b4aa0000-ca4d-4000-8000-000000000004',  -- cand-04 has VPA-B4-999
    'b4aa0000-ca4d-4000-8000-000000000002'   -- cand-02 has VPA-B4-001
  )
  $$,
  'B1: key in candidate B only → separation recorded'
);

delete from public.canonical_identifier_separations
  where key_id = 'b4aa0000-ae00-4000-8000-000000000001'
    and candidate_b_id = 'b4aa0000-ca4d-4000-8000-000000000004';

-- ── C: Valid key associated with both candidates ─────────────────────────────
select lives_ok(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000001',
    'b4aa0000-ca4d-4000-8000-000000000001',  -- cand-01 has VPA-B4-001
    'b4aa0000-ca4d-4000-8000-000000000002'   -- cand-02 has VPA-B4-001
  )
  $$,
  'C1: key in both candidates → separation recorded'
);

-- ── D: Key not associated with either candidate ───────────────────────────────
-- key ae05 is VPA-B4-UNRELATED; neither cand-04 (VPA-B4-999) nor cand-05 (utr VPA-B4-001) has it.
select throws_like(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000005',  -- VPA-B4-UNRELATED
    'b4aa0000-ca4d-4000-8000-000000000004',  -- VPA-B4-999
    'b4aa0000-ca4d-4000-8000-000000000005'   -- utr VPA-B4-001
  )
  $$,
  '%identifier_not_associated%',
  'D1: key not in either candidate → identifier_not_associated'
);

-- ── E: Wrong identifier type ─────────────────────────────────────────────────
-- cand-01 has type=upi_ref value=VPA-B4-001; cand-05 has type=utr value=VPA-B4-001.
-- key ae01 is upi_ref VPA-B4-001. We pair cand-05 (utr) with cand-04 (VPA-B4-999).
-- Neither has upi_ref VPA-B4-001 → identifier_not_associated.
select throws_like(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000001',  -- upi_ref VPA-B4-001
    'b4aa0000-ca4d-4000-8000-000000000005',  -- utr VPA-B4-001 (type mismatch)
    'b4aa0000-ca4d-4000-8000-000000000004'   -- VPA-B4-999
  )
  $$,
  '%identifier_not_associated%',
  'E1: type mismatch (utr vs upi_ref for same value) → identifier_not_associated'
);

-- ── F: Wrong identifier value ────────────────────────────────────────────────
-- key ae01 is upi_ref VPA-B4-001. cand-04 has VPA-B4-999.
-- Pairing cand-04 with itself is blocked by K, so pair with another VPA-B4-999 candidate.
-- Use cand-04 (VPA-B4-999) paired with cand-05 (utr VPA-B4-001) — neither has upi_ref VPA-B4-001.
select throws_like(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000001',  -- upi_ref VPA-B4-001
    'b4aa0000-ca4d-4000-8000-000000000004',  -- VPA-B4-999 (value mismatch)
    'b4aa0000-ca4d-4000-8000-000000000005'   -- utr VPA-B4-001 (type mismatch too)
  )
  $$,
  '%identifier_not_associated%',
  'F1: neither candidate has upi_ref VPA-B4-001 → identifier_not_associated'
);

-- ── G: Wrong namespace ───────────────────────────────────────────────────────
-- key ae03 is bank_ref BREF-B4-001 namespace=HDFC.
-- cand-07 has bank_ref BREF-B4-001 namespace=ICICI (namespace mismatch).
-- cand-04 has VPA-B4-999. Neither has bank_ref BREF-B4-001 namespace=HDFC.
select throws_like(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000003',  -- bank_ref BREF-B4-001 ns=HDFC
    'b4aa0000-ca4d-4000-8000-000000000007',  -- bank_ref BREF-B4-001 ns=ICICI
    'b4aa0000-ca4d-4000-8000-000000000004'   -- VPA-B4-999
  )
  $$,
  '%identifier_not_associated%',
  'G1: namespace mismatch (ICICI vs HDFC) → identifier_not_associated'
);

-- Confirm the correct namespace key succeeds for the matching candidate (HDFC)
select lives_ok(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000003',  -- bank_ref BREF-B4-001 ns=HDFC
    'b4aa0000-ca4d-4000-8000-000000000006',  -- bank_ref BREF-B4-001 ns=HDFC ✓
    'b4aa0000-ca4d-4000-8000-000000000004'   -- VPA-B4-999
  )
  $$,
  'G2: correct namespace (HDFC) → separation recorded'
);

delete from public.canonical_identifier_separations
  where key_id = 'b4aa0000-ae00-4000-8000-000000000003';

-- ── H: Cross-user key → key_not_found (regression) ───────────────────────────
-- user-1 passes user-2's key with two user-2 candidates (valid pair for user-2 but wrong user)
select throws_like(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000006',  -- user-2's key
    'b4aa0000-ca4d-4000-8000-000000000001',
    'b4aa0000-ca4d-4000-8000-000000000002'
  )
  $$,
  '%key_not_found%',
  'H1: cross-user key rejected before linkage check'
);

-- ── I: Cross-user candidate → candidate_not_found (regression) ───────────────
select throws_like(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000001',
    'b4aa0000-ca4d-4000-8000-000000000001',
    'b4aa0000-ca4d-4000-8000-000000000008'  -- user-2's candidate
  )
  $$,
  '%candidate_not_found%',
  'I1: cross-user candidate rejected before linkage check'
);

-- ── J: Idempotency preserved after valid separation ───────────────────────────
-- C1 already recorded the separation (cand-01, cand-02, key ae01).
select lives_ok(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000001',
    'b4aa0000-ca4d-4000-8000-000000000001',
    'b4aa0000-ca4d-4000-8000-000000000002'
  )
  $$,
  'J1: second call for existing separation does not raise an error'
);

select is(count(*)::int, 1,
  'J2: exactly one separation row after two identical calls'
) from public.canonical_identifier_separations
  where key_id = 'b4aa0000-ae00-4000-8000-000000000001'
    and candidate_a_id = 'b4aa0000-ca4d-4000-8000-000000000001'
    and candidate_b_id = 'b4aa0000-ca4d-4000-8000-000000000002';

-- Reset service_role before K–L tests
reset role;
reset "request.jwt.claims";

-- ── K: Unauthorized execution (authenticated mismatch) ────────────────────────
set local role authenticated;
set local "request.jwt.claims" to '{"sub":"b4aa0000-0000-4000-8000-000000000099","role":"authenticated"}';

select throws_like(
  $$
  select public.record_identifier_separation(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ae00-4000-8000-000000000001',
    'b4aa0000-ca4d-4000-8000-000000000001',
    'b4aa0000-ca4d-4000-8000-000000000002'
  )
  $$,
  '%not_authorized%',
  'K1: authenticated user acting for different user_id → not_authorized'
);

reset role;
reset "request.jwt.claims";

-- ── L: Direct authenticated INSERT denial ─────────────────────────────────────
set local role authenticated;
set local "request.jwt.claims" to '{"sub":"b4aa0000-0000-4000-8000-000000000001","role":"authenticated"}';

select throws_ok(
  $$
  insert into public.canonical_identifier_separations
    (user_id, key_id, candidate_a_id, candidate_b_id)
  values
    ('b4aa0000-0000-4000-8000-000000000001',
     'b4aa0000-ae00-4000-8000-000000000002',
     'b4aa0000-ca4d-4000-8000-000000000001',
     'b4aa0000-ca4d-4000-8000-000000000003')
  $$,
  '42501', null,
  'L1: direct authenticated INSERT into canonical_identifier_separations is denied'
);

reset role;
reset "request.jwt.claims";

-- ── M–N: Use service_role for accept_gmail_candidate_atomic call ──────────────
set local "request.jwt.claims" to '{"role":"service_role"}';
set local role service_role;

-- ── M: B-2 separation recognition ────────────────────────────────────────────
-- C1 recorded the separation for cand-01 and cand-02 on key ae01.
-- Seed a claim for cand-01 so accept of cand-02 would be blocked without separation.
insert into public.canonical_identifier_claims
  (id, key_id, user_id, candidate_id, transaction_id, direction)
values
  ('b4aa0000-c100-4000-8000-000000000001',
   'b4aa0000-ae00-4000-8000-000000000001',
   'b4aa0000-0000-4000-8000-000000000001',
   'b4aa0000-ca4d-4000-8000-000000000001',
   null, 'expense');

select lives_ok(
  $$
  select public.accept_gmail_candidate_atomic(
    'b4aa0000-0000-4000-8000-000000000001',
    'b4aa0000-ca4d-4000-8000-000000000002',
    'b4aa0000-ac70-4000-8000-000000000001',
    'b4aa0000-ca7e-4000-8000-000000000001',
    50000,
    '2026-12-24T10:00:00+05:30',
    'B4 Merchant B',
    null
  )
  $$,
  'M1: accept_gmail_candidate_atomic succeeds for cand-02 when pairwise separation exists'
);

select is(
  (select review_status from public.gmail_financial_candidates
    where id = 'b4aa0000-ca4d-4000-8000-000000000002'),
  'accepted',
  'M2: cand-02 review_status is accepted after M1'
);

-- ── N: No financial changes from RPC alone ────────────────────────────────────
-- record_identifier_separation does not create transactions.
-- Only M1 created a transaction; all other sections used only the RPC.
select is(count(*)::int, 1,
  'N1: exactly one transaction (from M1 only, not from separation RPC)'
) from public.transactions
  where user_id = 'b4aa0000-0000-4000-8000-000000000001';

select finish();
rollback;
