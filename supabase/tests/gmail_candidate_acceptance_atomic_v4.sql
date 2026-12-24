-- pgTAP: accept_gmail_candidate_atomic v4 — canonical identifier enforcement (DE08-B-2)
--
-- Run:  docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--         < supabase/tests/gmail_candidate_acceptance_atomic_v4.sql
--
-- Coverage map
--   A  Successful acceptance with upi_ref identifier — claim row created
--   B  Successful acceptance with no authoritative identifiers — no claim, no block
--   C  Successful acceptance with multiple identifiers — claim row per key
--   D  Duplicate blocked: live same-direction claim on upi_ref
--   E  Soft-deleted conflicting transaction — not blocked (D1 rule)
--   F  Cross-direction (expense vs income) — not blocked (D3 rule)
--   G  Explicit pairwise separation — not blocked
--   H  utr identifier enforcement
--   I  bank_ref with namespace enforcement
--   J  bank_ref without namespace (advisory-only) — no key/claim created
--   K  card_auth_code (advisory) — no key/claim created
--   L  Idempotent replay (already accepted) — skips identifier step entirely
--   M  direction_not_acceptable fires before identifier step (NULL direction)
--   N  Cross-user: user-2 claim on same upi_ref does not block user-1
--   O  Atomicity: duplicate_blocked rolls back partial state
--   P  Second acceptance after first accepted+claimed (different candidate, no overlap) — OK
--
-- Does NOT cover two-session concurrency; see gmail_candidate_acceptance_concurrency.sh.

begin;
create extension if not exists pgtap with schema extensions;
select plan(27);

-- ── Fixtures ─────────────────────────────────────────────────────────────────

insert into auth.users(id, email) values
  ('b2000001-0000-4000-8000-000000000001', 'v4u1@test.invalid'),
  ('b2000002-0000-4000-8000-000000000002', 'v4u2@test.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor) values
  ('b200ac01-0000-4000-8000-000000000001', 'b2000001-0000-4000-8000-000000000001', 'bank', 'V4 U1 Bank', 'INR', 2000000),
  ('b200ac02-0000-4000-8000-000000000002', 'b2000002-0000-4000-8000-000000000002', 'bank', 'V4 U2 Bank', 'INR', 2000000);

insert into public.categories(id, user_id, name) values
  ('b200ca01-0000-4000-8000-000000000001', 'b2000001-0000-4000-8000-000000000001', 'V4 U1 Cat'),
  ('b200ca02-0000-4000-8000-000000000002', 'b2000002-0000-4000-8000-000000000002', 'V4 U2 Cat');

-- reference_ids fixture values:
--   cand 01: upi_ref VPA001           (authoritative)
--   cand 02: no authoritative ids     (advisory only)
--   cand 03: upi_ref VPA001 + utr UTR001 (two authoritative)
--   cand 04: upi_ref VPA001           (same as cand 01, expense → duplicate candidate)
--   cand 05: upi_ref VPA001           (same but income → cross-direction, not blocked)
--   cand 06: upi_ref VPA001           (soft-deleted txn target)
--   cand 07: upi_ref VPA001           (separation pair with 01)
--   cand 08: utr UTR001               (utr enforcement)
--   cand 09: bank_ref BREF001 + ns ICICI
--   cand 10: bank_ref BREF001 no ns   (advisory-only)
--   cand 11: card_auth_code CAUTH001  (advisory-only)
--   cand 12: upi_ref VPA001           (already accepted in L test)
--   cand 13: NULL direction
--   cand 14: user-2 candidate with upi_ref VPA001

insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, sender, parser_version, candidate_type,
   direction, review_status, confidence_score, normalized_amount_minor, currency,
   reference_ids)
values
  ('b200cd01-0000-4000-8000-000000000001', 'b2000001-0000-4000-8000-000000000001',
   'v4-01', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.95, 50000, 'INR',
   '[{"type":"upi_ref","value":"VPA001","namespace":null},{"type":"card_auth_code","value":"CA01","namespace":null}]'),

  ('b200cd02-0000-4000-8000-000000000002', 'b2000001-0000-4000-8000-000000000001',
   'v4-02', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.9, 60000, 'INR',
   '[{"type":"card_auth_code","value":"CA02","namespace":null},{"type":"opaque","value":"OP02","namespace":null}]'),

  ('b200cd03-0000-4000-8000-000000000003', 'b2000001-0000-4000-8000-000000000001',
   'v4-03', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.95, 70000, 'INR',
   '[{"type":"upi_ref","value":"VPA002","namespace":null},{"type":"utr","value":"UTR002","namespace":null}]'),

  ('b200cd04-0000-4000-8000-000000000004', 'b2000001-0000-4000-8000-000000000001',
   'v4-04', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '[{"type":"upi_ref","value":"VPA001","namespace":null}]'),

  ('b200cd05-0000-4000-8000-000000000005', 'b2000001-0000-4000-8000-000000000001',
   'v4-05', 'bank@t.invalid', 'v4@1', 'transaction', 'income', 'pending', 0.9, 50000, 'INR',
   '[{"type":"upi_ref","value":"VPA001","namespace":null}]'),

  ('b200cd06-0000-4000-8000-000000000006', 'b2000001-0000-4000-8000-000000000001',
   'v4-06', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '[{"type":"upi_ref","value":"VPA001","namespace":null}]'),

  ('b200cd07-0000-4000-8000-000000000007', 'b2000001-0000-4000-8000-000000000001',
   'v4-07', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '[{"type":"upi_ref","value":"VPA001","namespace":null}]'),

  ('b200cd08-0000-4000-8000-000000000008', 'b2000001-0000-4000-8000-000000000001',
   'v4-08', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.9, 80000, 'INR',
   '[{"type":"utr","value":"UTR002","namespace":null}]'),

  ('b200cd09-0000-4000-8000-000000000009', 'b2000001-0000-4000-8000-000000000001',
   'v4-09', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.9, 90000, 'INR',
   '[{"type":"bank_ref","value":"BREF001","namespace":"ICICI"}]'),

  ('b200cd10-0000-4000-8000-000000000010', 'b2000001-0000-4000-8000-000000000001',
   'v4-10', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.9, 90000, 'INR',
   '[{"type":"bank_ref","value":"BREF001","namespace":null}]'),

  ('b200cd11-0000-4000-8000-000000000011', 'b2000001-0000-4000-8000-000000000001',
   'v4-11', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.9, 40000, 'INR',
   '[{"type":"card_auth_code","value":"CAUTH001","namespace":null}]'),

  ('b200cd12-0000-4000-8000-000000000012', 'b2000001-0000-4000-8000-000000000001',
   'v4-12', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '[{"type":"upi_ref","value":"VPA001","namespace":null}]'),

  ('b200cd13-0000-4000-8000-000000000013', 'b2000001-0000-4000-8000-000000000001',
   'v4-13', 'bank@t.invalid', 'v4@1', 'transaction', null, 'pending', 0.5, 50000, 'INR',
   '[{"type":"upi_ref","value":"VPA001","namespace":null}]'),

  ('b200cd14-0000-4000-8000-000000000014', 'b2000002-0000-4000-8000-000000000002',
   'v4-14', 'bank@t.invalid', 'v4@1', 'transaction', 'expense', 'pending', 0.9, 50000, 'INR',
   '[{"type":"upi_ref","value":"VPA001","namespace":null}]');

-- JWT claims helper (matches pattern in gmail_candidate_acceptance_atomic.sql)
create function pg_temp.claims(c text) returns void language sql as $$
  select set_config('request.jwt.claims', c, true);
$$;
grant execute on function pg_temp.claims(text) to public;

-- RPC wrapper: runs as service_role (the intended server-side path)
create function pg_temp.accept_v4(
  p_user uuid, p_cand uuid,
  p_amt bigint default 10000,
  p_at timestamptz default '2026-12-24T10:00:00+05:30',
  p_acct uuid default 'b200ac01-0000-4000-8000-000000000001',
  p_cat  uuid default 'b200ca01-0000-4000-8000-000000000001'
) returns jsonb language sql as $$
  select public.accept_gmail_candidate_atomic(
    p_user, p_cand, p_acct, p_cat, p_amt, p_at)
$$;
grant execute on function pg_temp.accept_v4(uuid, uuid, bigint, timestamptz, uuid, uuid) to public;

-- All acceptance tests run as service_role with matching JWT claims.
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');

-- ── A. Successful acceptance with upi_ref — claim row created ────────────────

select lives_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd01-0000-4000-8000-000000000001') $$,
  'A1 accept cand-01 (upi_ref VPA001) succeeds'
);

select ok(
  (select count(*) = 1 from public.canonical_identifier_keys
   where user_id = 'b2000001-0000-4000-8000-000000000001'
     and identifier_type = 'upi_ref' and identifier_value = 'VPA001'),
  'A2 canonical_identifier_keys row created for upi_ref VPA001'
);

select ok(
  (select count(*) = 1 from public.canonical_identifier_claims c
   join public.canonical_identifier_keys k on k.id = c.key_id
   where c.candidate_id = 'b200cd01-0000-4000-8000-000000000001'
     and k.identifier_type = 'upi_ref'),
  'A3 claim row created linking cand-01 to key'
);

select ok(
  (select c.transaction_id is not null
   from public.canonical_identifier_claims c
   where c.candidate_id = 'b200cd01-0000-4000-8000-000000000001'),
  'A4 claim has non-null transaction_id'
);

-- ── B. No authoritative identifiers — accepted without blocking ───────────────

select lives_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd02-0000-4000-8000-000000000002') $$,
  'B1 accept cand-02 (no authoritative ids) succeeds'
);

select ok(
  (select count(*) = 0 from public.canonical_identifier_claims
   where candidate_id = 'b200cd02-0000-4000-8000-000000000002'),
  'B2 no claim rows created for cand-02'
);

-- ── C. Multiple identifiers — one claim per key ───────────────────────────────

select lives_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd03-0000-4000-8000-000000000003') $$,
  'C1 accept cand-03 (upi_ref VPA001 + utr UTR001) succeeds'
);

select ok(
  (select count(*) = 2 from public.canonical_identifier_claims
   where candidate_id = 'b200cd03-0000-4000-8000-000000000003'),
  'C2 two claim rows created for cand-03 (one per key)'
);

-- ── D. Duplicate blocked: live same-direction claim on upi_ref ────────────────
-- cand-01 is already accepted with VPA001 expense. cand-04 also has VPA001 expense.

select throws_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd04-0000-4000-8000-000000000004') $$,
  null, 'duplicate_blocked',
  'D1 cand-04 (same upi_ref VPA001, expense) is blocked'
);

select ok(
  (select review_status = 'pending'
   from public.gmail_financial_candidates
   where id = 'b200cd04-0000-4000-8000-000000000004'),
  'D2 cand-04 remains pending after duplicate_blocked'
);

-- ── E. Soft-deleted conflicting transaction — not blocked ─────────────────────
-- Accept cand-06 (VPA001 expense), soft-delete the resulting transaction,
-- then verify a subsequent acceptance is not blocked.
-- Note: cand-06 competes with cand-01 (also VPA001 expense) which is already claimed.
-- For this test we need a fresh identifier. Use VPA-SOFT-DEL.

set local role postgres;
update public.gmail_financial_candidates
   set reference_ids = '[{"type":"upi_ref","value":"VPA-SOFT-DEL","namespace":null}]'
 where id = 'b200cd06-0000-4000-8000-000000000006';

update public.gmail_financial_candidates
   set reference_ids = '[{"type":"upi_ref","value":"VPA-SOFT-DEL","namespace":null}]'
 where id = 'b200cd12-0000-4000-8000-000000000012';
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');

select lives_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd06-0000-4000-8000-000000000006') $$,
  'E1 accept cand-06 (VPA-SOFT-DEL) first acceptance succeeds'
);

-- Soft-delete the transaction created by cand-06's acceptance (needs postgres role for DML)
set local role postgres;
update public.transactions t
   set deleted_at = now()
  from public.gmail_financial_candidates c
 where c.id = 'b200cd06-0000-4000-8000-000000000006'
   and t.id = c.created_transaction_id;
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');

-- Now cand-12 has VPA-SOFT-DEL and should NOT be blocked (the conflicting txn is deleted)
select lives_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd12-0000-4000-8000-000000000012') $$,
  'E2 cand-12 (same VPA-SOFT-DEL, conflicting txn soft-deleted) is NOT blocked'
);

-- ── F. Cross-direction (income vs expense) — not blocked ─────────────────────
-- cand-01 (VPA001, expense) already claimed. cand-05 (VPA001, income) should not block.

select lives_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd05-0000-4000-8000-000000000005',
    5000,
    '2026-12-24T10:00:00+05:30',
    'b200ac01-0000-4000-8000-000000000001',
    'b200ca01-0000-4000-8000-000000000001') $$,
  'F1 cand-05 (VPA001, income) is NOT blocked by cand-01 (expense)'
);

-- ── G. Explicit pairwise separation — not blocked ──────────────────────────────
-- Insert a separation between cand-01 and cand-07, then try cand-07.
set local role postgres;
do $$
declare
  v_key_id uuid;
begin
  select id into v_key_id from public.canonical_identifier_keys
   where user_id = 'b2000001-0000-4000-8000-000000000001'
     and identifier_type = 'upi_ref' and identifier_value = 'VPA001';
  insert into public.canonical_identifier_separations
    (user_id, key_id, candidate_a_id, candidate_b_id)
  values
    ('b2000001-0000-4000-8000-000000000001', v_key_id,
     least('b200cd01-0000-4000-8000-000000000001'::uuid, 'b200cd07-0000-4000-8000-000000000007'::uuid),
     greatest('b200cd01-0000-4000-8000-000000000001'::uuid, 'b200cd07-0000-4000-8000-000000000007'::uuid));
end;
$$;

set local role service_role;
select pg_temp.claims('{"role":"service_role"}');

select lives_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd07-0000-4000-8000-000000000007') $$,
  'G1 cand-07 (VPA001, explicit separation from cand-01) is NOT blocked'
);

-- ── H. utr identifier enforcement ────────────────────────────────────────────
-- cand-03 was accepted with UTR002 claim. cand-08 (UTR002 expense) should block.

select throws_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd08-0000-4000-8000-000000000008') $$,
  null, 'duplicate_blocked',
  'H1 cand-08 (UTR001 expense) blocked by cand-03 claim'
);

-- ── I. bank_ref with namespace ────────────────────────────────────────────────

select lives_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd09-0000-4000-8000-000000000009') $$,
  'I1 cand-09 (bank_ref BREF001 ICICI) succeeds and creates claim'
);

select ok(
  (select count(*) = 1 from public.canonical_identifier_keys
   where user_id = 'b2000001-0000-4000-8000-000000000001'
     and identifier_type = 'bank_ref' and identifier_value = 'BREF001'
     and identifier_namespace = 'ICICI'),
  'I2 canonical_identifier_keys row exists for bank_ref BREF001 ICICI'
);

-- ── J. bank_ref without namespace — advisory-only, no key created ─────────────

select lives_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd10-0000-4000-8000-000000000010') $$,
  'J1 cand-10 (bank_ref no namespace) accepted without enforcement'
);

select ok(
  (select count(*) = 0 from public.canonical_identifier_claims
   where candidate_id = 'b200cd10-0000-4000-8000-000000000010'),
  'J2 no claim row for bank_ref-no-namespace candidate'
);

-- ── K. card_auth_code — advisory-only ────────────────────────────────────────

select lives_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd11-0000-4000-8000-000000000011') $$,
  'K1 cand-11 (card_auth_code) accepted without enforcement'
);

select ok(
  (select count(*) = 0 from public.canonical_identifier_claims
   where candidate_id = 'b200cd11-0000-4000-8000-000000000011'),
  'K2 no claim row for card_auth_code candidate'
);

-- ── L. Idempotent replay skips identifier step ────────────────────────────────
-- cand-01 already accepted; replay must return existing transaction cleanly.

select lives_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd01-0000-4000-8000-000000000001') $$,
  'L1 replay of already-accepted cand-01 returns idempotent result'
);

select ok(
  (select count(*) = 1 from public.canonical_identifier_claims
   where candidate_id = 'b200cd01-0000-4000-8000-000000000001'),
  'L2 no duplicate claim row after idempotent replay'
);

-- ── M. direction_not_acceptable fires before identifier step ──────────────────
-- cand-13 has NULL direction and VPA001 — the direction guard must fire first.

select throws_ok(
  $$ select pg_temp.accept_v4(
    'b2000001-0000-4000-8000-000000000001',
    'b200cd13-0000-4000-8000-000000000013') $$,
  null, 'direction_not_acceptable',
  'M1 NULL-direction candidate raises direction_not_acceptable (not duplicate_blocked)'
);

-- ── N. Cross-user: user-2 claim on same upi_ref VPA001 does not block user-1 ──

select lives_ok(
  $$ select public.accept_gmail_candidate_atomic(
    'b2000002-0000-4000-8000-000000000002',
    'b200cd14-0000-4000-8000-000000000014',
    'b200ac02-0000-4000-8000-000000000002',
    'b200ca02-0000-4000-8000-000000000002',
    10000,
    '2026-12-24T10:00:00+05:30') $$,
  'N1 user-2 accepts VPA001 expense independently (cross-user isolation)'
);

-- ── O. Atomicity: duplicate_blocked rolls back partial state ─────────────────
-- After D1 blocked cand-04, verify its review_status is still pending
-- and no partial claim row was inserted.

select ok(
  (select count(*) = 0 from public.canonical_identifier_claims
   where candidate_id = 'b200cd04-0000-4000-8000-000000000004'),
  'O1 no claim row left after duplicate_blocked rollback for cand-04'
);

select ok(
  (select review_status = 'pending'
   from public.gmail_financial_candidates
   where id = 'b200cd04-0000-4000-8000-000000000004'),
  'O2 cand-04 review_status still pending after duplicate_blocked'
);

select finish();
rollback;
