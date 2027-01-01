-- pgTAP: public.accept_gmail_candidate_and_pay_occurrence_atomic
--
-- Run:  cat supabase/tests/accept_gmail_candidate_and_pay_occurrence_atomic.sql |
--         docker exec -i supabase_db_spencare psql -U postgres -d postgres
--
-- Single session, fully rolled back, synthetic fixtures only. The function is
-- SECURITY DEFINER so we drive it via SET LOCAL ROLE service_role with the
-- matching JWT claim GUC — identical to the production PostgREST code path.
--
-- Coverage map
--   A  happy path: accepts candidate, marks occurrence paid, returns correct JSON
--   B  already-reviewed candidate: candidate_already_reviewed; occurrence untouched
--   C  already-paid occurrence: occurrence_not_eligible; candidate untouched
--   D  wrong commitment_id: occurrence_not_found; candidate untouched
--   E  cross-tenant (wrong user_id): candidate_not_found; no writes for real user
--   F  candidate not found: candidate_not_found
--   G  occurrence not found: occurrence_not_found; candidate untouched
--   H  duplicate call idempotency: candidate_already_reviewed; original paid
--      occurrence retains its state and matched_transaction_id
--   I  genuine Step 7 lost-race (compare-and-set): the occurrence IS 'upcoming'
--      when Step 4 reads it (so Step 4 passes), but a session trigger flips it
--      out of 'upcoming' during Step 6, just before Step 7's UPDATE runs. Step 7
--      then matches zero rows → the new `IF NOT FOUND` lost-race branch raises
--      occurrence_not_eligible and the whole function (Step 6 transaction +
--      candidate writes) rolls back atomically. (Section C separately covers the
--      Step 4 pre-read eligibility guard for an occurrence already non-upcoming
--      at call time.)
--   J  caller authorization (JWT-role-aware, NULL-safe guard): anon has no
--      EXECUTE; JWT without sub rejected as not_authorized even for a
--      non-existent candidate (J2 discriminates the old fail-open guard); cross-
--      user p_user_id and cross-user candidate rejected; rejected calls leave no
--      state; authorized owner (sub = p_user_id) succeeds with one transaction.
--
-- Note on check order: the outer function validates occurrence BEFORE checking
-- candidate review status (Steps 4 then 5). An exact duplicate call (same
-- candidate + same now-paid occurrence) therefore raises occurrence_not_eligible,
-- not candidate_already_reviewed. Test H exercises the idempotency guard by
-- presenting an upcoming occurrence so the candidate status check is reached.

begin;
create extension if not exists pgtap with schema extensions;
select plan(43);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
insert into auth.users(id, email) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'u1@pay-occurrence-atomic.invalid'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'u2@pay-occurrence-atomic.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor, institution, last4) values
  ('ac000001-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bank', 'U1 Bank', 'INR', 500000, 'Test Bank', '0001');

insert into public.categories(id, user_id, name) values
  ('ca000001-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'U1 Category');

-- Four pending expense candidates for u1 (unchanged original fixtures):
--   cand1: happy path (accepted by test A)
--   cand2: already-paid occurrence test (C)
--   cand3: wrong commitment test (D)
--   cand4: cross-tenant test (E) and occurrence-not-found test (G)
insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, sender, parser_version, candidate_type, direction, review_status, confidence_score)
values
  ('cd000001-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'msg-poa-1', 'bank@example.invalid', 'test@1', 'transaction', 'expense', 'pending', 0.9),
  ('cd000002-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'msg-poa-2', 'bank@example.invalid', 'test@1', 'transaction', 'expense', 'pending', 0.9),
  ('cd000003-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'msg-poa-3', 'bank@example.invalid', 'test@1', 'transaction', 'expense', 'pending', 0.9),
  ('cd000004-0000-4000-8000-000000000004', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'msg-poa-4', 'bank@example.invalid', 'test@1', 'transaction', 'expense', 'pending', 0.9);

-- Two commitments for u1 (cf000002 used only as a wrong-commitment target)
insert into public.planned_commitments
  (id, user_id, name, amount_minor, payment_frequency, next_payment_date)
values
  ('cf000001-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Test Commitment 1', 10000, 'monthly', '2027-01-01'),
  ('cf000002-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Test Commitment 2', 20000, 'monthly', '2027-02-01');

-- Four occurrences all belonging to commit1 (cf000001):
--   ec000001: upcoming → happy path (becomes paid after test A)
--   ec000002: upcoming → already-reviewed-candidate test (B); stays upcoming after B fails
--   ec000003: paid    → already-paid-occurrence test (C); inserted as paid to simulate prior payment
--   ec000004: upcoming → wrong-commitment (D) and idempotency (H); stays upcoming after D fails
insert into public.planned_commitment_occurrences
  (id, commitment_id, user_id, due_date, amount_minor, status)
values
  ('ec000001-0000-4000-8000-000000000001', 'cf000001-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2027-01-01', 10000, 'upcoming'),
  ('ec000002-0000-4000-8000-000000000002', 'cf000001-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2027-02-01', 10000, 'upcoming'),
  ('ec000003-0000-4000-8000-000000000003', 'cf000001-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2027-03-01', 10000, 'paid'),
  ('ec000004-0000-4000-8000-000000000004', 'cf000001-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2027-04-01', 10000, 'upcoming');

-- Genuine Step 7 lost-race fixture (test I) — isolated under a dedicated user u3
-- so the u1 transaction-count assertions (A9/B3/E2/H4) remain exactly 1.
--   u3 has its own account, category, commitment, candidate (cand9), and an
--   occurrence (ec9) that IS 'upcoming' (no matched_transaction_id) at call time.
--   A session-scoped BEFORE UPDATE trigger on the candidate table (armed only for
--   this test) flips ec9 out of 'upcoming' during Step 6's candidate UPDATE — i.e.
--   after Step 4 has already read it as 'upcoming' and before Step 7's UPDATE runs.
--   Step 7 therefore matches zero rows and raises the lost-race branch
--   (occurrence_not_eligible), rolling back the Step 6 transaction/candidate writes.
insert into auth.users(id, email) values
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'u3@pay-occurrence-atomic.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor, institution, last4) values
  ('ac000009-0000-4000-8000-000000000009', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'bank', 'U3 Bank', 'INR', 500000, 'Test Bank', '0003');

insert into public.categories(id, user_id, name) values
  ('ca000009-0000-4000-8000-000000000009', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'U3 Category');

insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, sender, parser_version, candidate_type, direction, review_status, confidence_score)
values
  ('cd000009-0000-4000-8000-000000000009', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'msg-poa-5', 'bank@example.invalid', 'test@1', 'transaction', 'expense', 'pending', 0.9);

insert into public.planned_commitments
  (id, user_id, name, amount_minor, payment_frequency, next_payment_date)
values
  ('cf000009-0000-4000-8000-000000000009', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'U3 Commitment', 10000, 'monthly', '2027-05-01');

-- ec9 starts 'upcoming' with no linked transaction (a normal unpaid occurrence).
insert into public.planned_commitment_occurrences
  (id, commitment_id, user_id, due_date, amount_minor, status)
values
  ('ec000009-0000-4000-8000-000000000009', 'cf000009-0000-4000-8000-000000000009', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', '2027-05-01', 10000, 'upcoming');

-- Capture function results for state assertions
create temp table results(label text primary key, j jsonb);
grant all on results to public;

-- JWT claims helper
create function pg_temp.claims(c text) returns void language sql as $$
  select set_config('request.jwt.claims', c, true);
$$;
grant execute on function pg_temp.claims(text) to public;

-- Call the outer function with default account / category / amount
create function pg_temp.call_outer(
  p_user   uuid,
  p_cand   uuid,
  p_occ    uuid,
  p_commit uuid,
  p_amt    bigint      default 10000,
  p_at     timestamptz default '2027-01-01T00:00:00+05:30',
  p_acct   uuid        default 'ac000001-0000-4000-8000-000000000001',
  p_cat    uuid        default 'ca000001-0000-4000-8000-000000000001'
) returns jsonb language sql as $$
  select public.accept_gmail_candidate_and_pay_occurrence_atomic(
    p_user, p_cand, p_acct, p_cat, p_amt, p_at, p_occ, p_commit)
$$;
grant execute on function pg_temp.call_outer(uuid, uuid, uuid, uuid, bigint, timestamptz, uuid, uuid) to public;

-- ── A. Happy path ─────────────────────────────────────────────────────────────
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select lives_ok($$
  insert into results
  select 'happy', pg_temp.call_outer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'cd000001-0000-4000-8000-000000000001',
    'ec000001-0000-4000-8000-000000000001',
    'cf000001-0000-4000-8000-000000000001')
$$, 'A1 happy path: function completes without error');
reset role;

select is(
  (select j ?& array['transaction_id','candidate_id','occurrence_id'] from results where label = 'happy'),
  true,
  'A2 returned JSON contains all three required keys: transaction_id, candidate_id, occurrence_id');

select is(
  (select j->>'candidate_id' from results where label = 'happy'),
  'cd000001-0000-4000-8000-000000000001',
  'A3 returned candidate_id matches cand1');

select is(
  (select j->>'occurrence_id' from results where label = 'happy'),
  'ec000001-0000-4000-8000-000000000001',
  'A4 returned occurrence_id matches occ1');

select is(
  (select review_status::text from public.gmail_financial_candidates
    where id = 'cd000001-0000-4000-8000-000000000001'),
  'accepted',
  'A5 candidate cand1 review_status = accepted');

select is(
  (select created_transaction_id::text from public.gmail_financial_candidates
    where id = 'cd000001-0000-4000-8000-000000000001'),
  (select j->>'transaction_id' from results where label = 'happy'),
  'A6 candidate created_transaction_id matches returned transaction_id');

select is(
  (select status::text from public.planned_commitment_occurrences
    where id = 'ec000001-0000-4000-8000-000000000001'),
  'paid',
  'A7 occurrence occ1 status = paid');

select is(
  (select matched_transaction_id::text from public.planned_commitment_occurrences
    where id = 'ec000001-0000-4000-8000-000000000001'),
  (select j->>'transaction_id' from results where label = 'happy'),
  'A8 occurrence matched_transaction_id = returned transaction_id');

select is(
  (select count(*)::int from public.transactions
    where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  1,
  'A9 exactly one transaction exists for u1 after happy path');

-- ── B. Already-reviewed candidate ────────────────────────────────────────────
-- cand1 is now accepted; occ2 is still upcoming.
-- Occurrence is validated before candidate status (Steps 4 then 5), so occ2
-- passes the upcoming check and the candidate status guard fires.
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$
  select pg_temp.call_outer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'cd000001-0000-4000-8000-000000000001',
    'ec000002-0000-4000-8000-000000000002',
    'cf000001-0000-4000-8000-000000000001')
$$, 'P0001', 'candidate_already_reviewed',
  'B1 already-reviewed candidate raises candidate_already_reviewed');
reset role;

select is(
  (select status::text from public.planned_commitment_occurrences
    where id = 'ec000002-0000-4000-8000-000000000002'),
  'upcoming',
  'B2 occ2 status stays upcoming after candidate_already_reviewed error');

select is(
  (select count(*)::int from public.transactions
    where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  1,
  'B3 no extra transaction created by failed already-reviewed call');

-- ── C. Already-paid occurrence ────────────────────────────────────────────────
-- occ3 was inserted as paid; cand2 is pending.
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$
  select pg_temp.call_outer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'cd000002-0000-4000-8000-000000000002',
    'ec000003-0000-4000-8000-000000000003',
    'cf000001-0000-4000-8000-000000000001')
$$, 'P0001', 'occurrence_not_eligible',
  'C1 paid occurrence raises occurrence_not_eligible');
reset role;

select is(
  (select review_status::text from public.gmail_financial_candidates
    where id = 'cd000002-0000-4000-8000-000000000002'),
  'pending',
  'C2 cand2 review_status stays pending after occurrence_not_eligible error');

select is(
  (select status::text from public.planned_commitment_occurrences
    where id = 'ec000003-0000-4000-8000-000000000003'),
  'paid',
  'C3 occ3 status stays paid (atomic rollback left it unchanged)');

-- ── D. Wrong commitment_id ────────────────────────────────────────────────────
-- occ4 belongs to commit1 but we pass commit2 as p_commitment_id.
-- The WHERE clause on the occurrence lookup requires commitment_id = commit2 → NOT FOUND.
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$
  select pg_temp.call_outer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'cd000003-0000-4000-8000-000000000003',
    'ec000004-0000-4000-8000-000000000004',
    'cf000002-0000-4000-8000-000000000002')
$$, 'P0001', 'occurrence_not_found',
  'D1 occurrence belonging to wrong commitment raises occurrence_not_found');
reset role;

select is(
  (select review_status::text from public.gmail_financial_candidates
    where id = 'cd000003-0000-4000-8000-000000000003'),
  'pending',
  'D2 cand3 stays pending after occurrence_not_found (wrong commitment) error');

-- ── E. Cross-tenant (wrong user_id) ──────────────────────────────────────────
-- service_role path: auth.uid() is NULL so the outer auth check passes, then the
-- candidate SELECT with WHERE user_id = u2 finds nothing (cand4 belongs to u1).
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$
  select pg_temp.call_outer(
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'cd000004-0000-4000-8000-000000000004',
    'ec000001-0000-4000-8000-000000000001',
    'cf000001-0000-4000-8000-000000000001')
$$, 'P0001', 'candidate_not_found',
  'E1 wrong user_id (service_role, cross-tenant) raises candidate_not_found');
reset role;

select is(
  (select count(*)::int from public.transactions
    where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  1,
  'E2 no extra transaction written for real user u1 by cross-tenant attempt');

-- ── F. Candidate not found ────────────────────────────────────────────────────
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$
  select pg_temp.call_outer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'ffffffff-ffff-4fff-8fff-ffffffffffff',
    'ec000001-0000-4000-8000-000000000001',
    'cf000001-0000-4000-8000-000000000001')
$$, 'P0001', 'candidate_not_found',
  'F1 non-existent p_candidate_id raises candidate_not_found');
reset role;

-- ── G. Occurrence not found ────────────────────────────────────────────────────
-- cand4 is pending and commit1 is valid; only the occurrence UUID is fabricated.
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$
  select pg_temp.call_outer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'cd000004-0000-4000-8000-000000000004',
    'ffffffff-ffff-4fff-8fff-ffffffffffff',
    'cf000001-0000-4000-8000-000000000001')
$$, 'P0001', 'occurrence_not_found',
  'G1 non-existent p_occurrence_id raises occurrence_not_found');
reset role;

select is(
  (select review_status::text from public.gmail_financial_candidates
    where id = 'cd000004-0000-4000-8000-000000000004'),
  'pending',
  'G2 cand4 stays pending after occurrence_not_found error');

-- ── H. Duplicate call idempotency ─────────────────────────────────────────────
-- cand1 is already accepted. We present occ4 (still upcoming after test D failed)
-- so the occurrence eligibility check passes and the candidate guard fires.
-- Verifies: candidate_already_reviewed is raised, and occ1 (from test A) retains
-- its paid state with its original matched_transaction_id.
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$
  select pg_temp.call_outer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'cd000001-0000-4000-8000-000000000001',
    'ec000004-0000-4000-8000-000000000004',
    'cf000001-0000-4000-8000-000000000001')
$$, 'P0001', 'candidate_already_reviewed',
  'H1 duplicate call (accepted candidate, fresh upcoming occurrence) raises candidate_already_reviewed');
reset role;

select is(
  (select status::text from public.planned_commitment_occurrences
    where id = 'ec000001-0000-4000-8000-000000000001'),
  'paid',
  'H2 occ1 status is still paid after duplicate call attempt');

select is(
  (select matched_transaction_id::text from public.planned_commitment_occurrences
    where id = 'ec000001-0000-4000-8000-000000000001'),
  (select j->>'transaction_id' from results where label = 'happy'),
  'H3 occ1 matched_transaction_id is unchanged (original from test A)');

select is(
  (select count(*)::int from public.transactions
    where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  1,
  'H4 no extra transaction created by duplicate call');

-- ── I. Genuine Step 7 lost-race guard (compare-and-set) ──────────────────────
-- ec9 (u3) IS 'upcoming' when Step 4 reads it, so Step 4 passes. A session-scoped
-- BEFORE UPDATE trigger on the candidate table — armed only for this test via GUCs
-- and firing only for ec9's flip — runs during Step 6's candidate UPDATE and flips
-- ec9 out of 'upcoming' just before Step 7. Step 7's UPDATE therefore matches zero
-- rows, its `IF NOT FOUND` branch finds a row that is no longer 'upcoming', and it
-- raises the lost-race `occurrence_not_eligible`. This is the ONLY test that reaches
-- Step 7's lost-race branch; Section C only reaches the earlier Step 4 guard.
--
-- Mechanism note: the flip trigger lives on public.gmail_financial_candidates (a
-- different table) rather than on planned_commitment_occurrences. A statement-level
-- BEFORE trigger on the occurrence table that writes the same row Step 7 will write
-- raises `tuple to be updated was already modified by an operation triggered by the
-- current command`; and a row-level BEFORE trigger returning NULL skips the row
-- without changing its status, so the lost-race EXISTS(status <> 'upcoming') check
-- would be false and the missing-row branch would fire instead. Flipping the row
-- from a sibling table during Step 6 is the deterministic, conflict-free mechanism.
--
-- Assert: (I1) occurrence_not_eligible raised (lost-race branch); (I2) ec9 status
-- is still 'upcoming' with matched_transaction_id NULL — the failed Step 7 write
-- left no trace; (I3) cand9 stays 'pending' (Step 6 candidate write rolled back);
-- (I4) no transaction created for u3 (Step 6 transaction insert rolled back).
create function pg_temp.u3_flip_target_occ()
returns trigger language plpgsql as $$
begin
  if current_setting('pgtap.u3_flip_arm', true) = 'on' then
    update public.planned_commitment_occurrences
       set status = 'paid'
     where id = current_setting('pgtap.u3_flip_occ', true)::uuid;
  end if;
  return new;
end;
$$;

create trigger test_u3_flip_occ
  before update on public.gmail_financial_candidates
  for each row execute function pg_temp.u3_flip_target_occ();

set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
-- Arm the flip for ec9 only; the trigger is inert outside this window.
set local pgtap.u3_flip_arm to 'on';
set local pgtap.u3_flip_occ to 'ec000009-0000-4000-8000-000000000009';
select throws_ok($$
  select public.accept_gmail_candidate_and_pay_occurrence_atomic(
    'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    'cd000009-0000-4000-8000-000000000009',
    'ac000009-0000-4000-8000-000000000009',
    'ca000009-0000-4000-8000-000000000009',
    10000,
    '2027-05-01T00:00:00+05:30'::timestamptz,
    'ec000009-0000-4000-8000-000000000009',
    'cf000009-0000-4000-8000-000000000009')
$$, 'P0001', 'occurrence_not_eligible',
  'I1 occurrence flipped out of upcoming during Step 6 raises occurrence_not_eligible (Step 7 lost-race branch)');
-- Disarm so later statements (and any residual work) never re-flip.
set local pgtap.u3_flip_arm to 'off';
reset role;

select is(
  (select status::text from public.planned_commitment_occurrences
    where id = 'ec000009-0000-4000-8000-000000000009'),
  'upcoming',
  'I2 ec9 status is still upcoming after rollback (Step 7 write left no trace)');

select is(
  (select matched_transaction_id from public.planned_commitment_occurrences
    where id = 'ec000009-0000-4000-8000-000000000009'),
  null::uuid,
  'I3 ec9 matched_transaction_id is still NULL (Step 7 did not partially link)');

select is(
  (select review_status::text from public.gmail_financial_candidates
    where id = 'cd000009-0000-4000-8000-000000000009'),
  'pending',
  'I4 cand9 review_status stays pending after occurrence_not_eligible (Step 6 rolled back)');

select is(
  (select count(*)::int from public.transactions
    where user_id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'),
  0,
  'I5 no transaction created for u3 by the lost-race call (Step 6 write rolled back)');

-- The flip trigger has served its purpose; drop it so it cannot affect anything
-- below. (Outer ROLLBACK would also remove it.)
drop trigger test_u3_flip_occ on public.gmail_financial_candidates;

-- ── J. Caller authorization (JWT-role-aware, NULL-safe) ──────────────────────
-- Note: the state assertions in J6 confirm nothing about the guard on their own
-- (throws_ok runs in a subtransaction, so the RPC's writes roll back either way).
-- J2 is the assertion that discriminates the old fail-open guard.
-- The RPC is granted to authenticated and service_role only. These cases run
-- against the authenticated path, which the sections above do not exercise.
--   J1  anon has no EXECUTE privilege (catalog check).
--   J2  authenticated JWT WITHOUT `sub` (auth.uid() NULL) and a NON-EXISTENT
--       candidate must raise not_authorized. The fail-open guard instead reached
--       Step 2 and raised candidate_not_found, which is an existence oracle.
--   J3  same NULL-sub caller against an existing candidate: not_authorized.
--   J4  authenticated u2 naming u1 as p_user_id: not_authorized (cross-user).
--   J5  authenticated u2 with own p_user_id but u1's candidate: candidate_not_found
--       (row-level tenant isolation).
--   J6  rejected calls left no trace (candidate pending, occurrence upcoming,
--       u1 still has exactly one transaction).
--   J7  authorized owner (sub = p_user_id = u1) succeeds on cand2/occ2.
--   J8  owner call marks the candidate accepted and the occurrence paid.
--   J9  owner call created exactly one transaction for u1 (two in total).

select ok(
  not has_function_privilege('anon',
    'public.accept_gmail_candidate_and_pay_occurrence_atomic(uuid,uuid,uuid,uuid,bigint,timestamptz,uuid,uuid,text,text)',
    'EXECUTE'),
  'J1 anon has no EXECUTE privilege on the RPC');

set local role authenticated;
select pg_temp.claims('{"role":"authenticated"}');
select throws_ok($$
  select public.accept_gmail_candidate_and_pay_occurrence_atomic(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'ffffffff-ffff-4fff-8fff-ffffffffffff',
    'ac000001-0000-4000-8000-000000000001',
    'ca000001-0000-4000-8000-000000000001',
    10000, '2027-01-01T00:00:00+05:30'::timestamptz,
    'ec000002-0000-4000-8000-000000000002',
    'cf000001-0000-4000-8000-000000000001')
$$, '42501', 'not_authorized',
  'J2 JWT without sub + non-existent candidate raises not_authorized (no existence oracle)');
reset role;

set local role authenticated;
select pg_temp.claims('{"role":"authenticated"}');
select throws_ok($$
  select public.accept_gmail_candidate_and_pay_occurrence_atomic(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'cd000003-0000-4000-8000-000000000003',
    'ac000001-0000-4000-8000-000000000001',
    'ca000001-0000-4000-8000-000000000001',
    10000, '2027-01-01T00:00:00+05:30'::timestamptz,
    'ec000004-0000-4000-8000-000000000004',
    'cf000001-0000-4000-8000-000000000001')
$$, '42501', 'not_authorized',
  'J3 JWT without sub + existing candidate raises not_authorized');
reset role;

set local role authenticated;
select pg_temp.claims('{"role":"authenticated","sub":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}');
select throws_ok($$
  select public.accept_gmail_candidate_and_pay_occurrence_atomic(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'cd000003-0000-4000-8000-000000000003',
    'ac000001-0000-4000-8000-000000000001',
    'ca000001-0000-4000-8000-000000000001',
    10000, '2027-01-01T00:00:00+05:30'::timestamptz,
    'ec000004-0000-4000-8000-000000000004',
    'cf000001-0000-4000-8000-000000000001')
$$, '42501', 'not_authorized',
  'J4 u2 caller naming u1 as p_user_id raises not_authorized (cross-user)');
reset role;

set local role authenticated;
select pg_temp.claims('{"role":"authenticated","sub":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}');
select throws_ok($$
  select public.accept_gmail_candidate_and_pay_occurrence_atomic(
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'cd000004-0000-4000-8000-000000000004',
    'ac000001-0000-4000-8000-000000000001',
    'ca000001-0000-4000-8000-000000000001',
    10000, '2027-01-01T00:00:00+05:30'::timestamptz,
    'ec000004-0000-4000-8000-000000000004',
    'cf000001-0000-4000-8000-000000000001')
$$, 'P0001', 'candidate_not_found',
  'J5 u2 with own p_user_id but u1 candidate raises candidate_not_found (row isolation)');
reset role;

select is(
  (select review_status::text from public.gmail_financial_candidates
    where id = 'cd000003-0000-4000-8000-000000000003'),
  'pending',
  'J6a rejected calls leave u1 candidate cand3 pending');
select is(
  (select status::text from public.planned_commitment_occurrences
    where id = 'ec000004-0000-4000-8000-000000000004'),
  'upcoming',
  'J6b rejected calls leave u1 occurrence occ4 upcoming (the occurrence J3-J5 targeted)');
select is(
  (select count(*)::int from public.transactions
    where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  1,
  'J6c rejected calls create no transaction for u1');

set local role authenticated;
select pg_temp.claims('{"role":"authenticated","sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}');
select lives_ok($$
  insert into results
  select 'owner', pg_temp.call_outer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'cd000002-0000-4000-8000-000000000002',
    'ec000002-0000-4000-8000-000000000002',
    'cf000001-0000-4000-8000-000000000001')
$$, 'J7 authorized owner (sub = p_user_id = u1) completes without error');
reset role;

select is(
  (select review_status::text from public.gmail_financial_candidates
    where id = 'cd000002-0000-4000-8000-000000000002'),
  'accepted',
  'J8a owner call marks cand2 accepted');
select is(
  (select status::text from public.planned_commitment_occurrences
    where id = 'ec000002-0000-4000-8000-000000000002'),
  'paid',
  'J8b owner call marks occ2 paid');
select is(
  (select count(*)::int from public.transactions
    where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  2,
  'J9 owner call created exactly one transaction for u1 (two in total)');


select * from finish();
rollback;
