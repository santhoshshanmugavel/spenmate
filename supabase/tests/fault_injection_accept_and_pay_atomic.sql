-- pgTAP: fault-injection suite for accept_gmail_candidate_and_pay_occurrence_atomic
--
-- Run:  cat supabase/tests/fault_injection_accept_and_pay_atomic.sql |
--         docker exec -i supabase_db_spencare psql -U postgres -d postgres
--
-- Verifies that ALL writes from Step 6 (accept_gmail_candidate_atomic) are rolled
-- back atomically when a fault injected into the Step 7 UPDATE raises an exception.
-- After fault removal the same call succeeds, confirming no corrupted state remains.
--
-- Fault mechanism: a BEFORE UPDATE trigger on public.planned_commitment_occurrences
-- whose function (pg_temp.fault_blocker_occ) raises when GUC
-- pgtap.fault_inject_occ = 'on'. CREATE TRIGGER on a permanent table referencing
-- pg_temp.fault_blocker_occ was empirically verified to succeed in PostgreSQL 17.
--
-- Fixture UUIDs are distinct from accept_gmail_candidate_and_pay_occurrence_atomic.sql
-- to allow both suites to run safely in the same session if ever loaded together.
--
-- Coverage map
--   FI-1  throws_ok: RPC raises exception when fault is injected
--   FI-2  candidate review_status = 'pending' after rollback (not 'accepted')
--   FI-3  no transactions created for the test user after rollback (COUNT = 0)
--   FI-4  occurrence status = 'upcoming' after rollback (not 'paid')
--   FI-5  occurrence matched_transaction_id IS NULL after rollback
--   FI-6  candidate created_transaction_id IS NULL after rollback
--   FI-7  RPC succeeds after fault removed (lives_ok)
--   FI-8  candidate review_status = 'accepted' after recovery call
--   FI-9  occurrence status = 'paid' after recovery call
--   FI-10 transaction COUNT = 1 after recovery call
--   FI-11 genuine Step 7 lost-race (compare-and-set): the occurrence IS 'upcoming'
--         at Step 4, a session trigger flips it out of 'upcoming' during Step 6,
--         so Step 7 matches zero rows → occurrence_not_eligible; whole call rolls back
--   FI-12 that occurrence's status/matched_transaction_id are unchanged after rollback
--   FI-13 that candidate stays pending (no partial Step 6 write)
--   FI-14 genuine missing-row: the occurrence is DELETED during Step 6, so at Step 7
--         the row is gone (no non-upcoming row to find) → occurrence_update_failed
--   FI-15 that candidate stays pending (no partial Step 6 write)
--   FI-16 no transaction created for the missing-row user
--
-- Mechanism note: the flips/deletes are driven by a session-scoped BEFORE UPDATE
-- trigger on public.gmail_financial_candidates (a sibling table), not on
-- planned_commitment_occurrences. A statement-level BEFORE trigger on the
-- occurrence table that writes the very row Step 7 writes raises `tuple to be
-- updated was already modified by an operation triggered by the current command`,
-- and a row-level BEFORE trigger returning NULL skips the row WITHOUT changing its
-- status (so the lost-race EXISTS status<>'upcoming' check would be false and the
-- missing-row branch would fire instead). Mutating the occurrence from the
-- candidate-table trigger during Step 6 is conflict-free and deterministic.

begin;
create extension if not exists pgtap with schema extensions;
select plan(16);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
insert into auth.users(id, email) values
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'fi3@fault-inject.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor, institution, last4) values
  ('ac000003-0000-4000-8000-000000000003', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'bank', 'FI Bank', 'INR', 500000, 'FI Test Bank', '0003');

insert into public.categories(id, user_id, name) values
  ('ca000003-0000-4000-8000-000000000003', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'FI Category');

insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, sender, parser_version, candidate_type, direction, review_status, confidence_score)
values
  ('cd000005-0000-4000-8000-000000000005', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'msg-fi-1', 'bank@fi.invalid', 'fi@1', 'transaction', 'expense', 'pending', 0.9);

-- Genuine Step 7 lost-race fixture (FI-11..FI-13) — user u4:
--   a pending candidate (cd6) and an occurrence (ec6) that IS 'upcoming' (no link)
--   at call time. A session trigger (armed only for this test) flips ec6 out of
--   'upcoming' during Step 6's candidate UPDATE, so Step 7's UPDATE matches zero
--   rows and raises the lost-race occurrence_not_eligible. Kept under a distinct
--   user (u4) so the FI recovery counts (u3) stay 1.
insert into auth.users(id, email) values
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'fi4@fault-inject.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor, institution, last4) values
  ('ac000004-0000-4000-8000-000000000004', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'bank', 'FI4 Bank', 'INR', 500000, 'FI Test Bank', '0004');

insert into public.categories(id, user_id, name) values
  ('ca000004-0000-4000-8000-000000000004', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'FI4 Category');

insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, sender, parser_version, candidate_type, direction, review_status, confidence_score)
values
  ('cd000006-0000-4000-8000-000000000006', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'msg-fi-2', 'bank@fi.invalid', 'fi@1', 'transaction', 'expense', 'pending', 0.9);

insert into public.planned_commitments
  (id, user_id, name, amount_minor, payment_frequency, next_payment_date)
values
  ('cf000004-0000-4000-8000-000000000004', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'FI4 Commitment', 10000, 'monthly', '2027-05-01');

-- ec6 is a normal unpaid 'upcoming' occurrence (no matched_transaction_id).
insert into public.planned_commitment_occurrences
  (id, commitment_id, user_id, due_date, amount_minor, status)
values
  ('ec000006-0000-4000-8000-000000000006', 'cf000004-0000-4000-8000-000000000004', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', '2027-05-01', 10000, 'upcoming');

-- Genuine missing-row fixture (FI-14..FI-16) — user u5:
--   a pending candidate (cd7) and an 'upcoming' occurrence (ec7). A session trigger
--   armed only for this test DELETES ec7 during Step 6, so at Step 7 the row is
--   gone: no non-upcoming row exists, so the branch raises occurrence_update_failed
--   (the genuinely-missing-row path), not occurrence_not_eligible.
insert into auth.users(id, email) values
  ('ffffffff-0000-4f00-8f00-fffffffff000', 'fi5@fault-inject.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor, institution, last4) values
  ('ac000007-0000-4000-8000-000000000007', 'ffffffff-0000-4f00-8f00-fffffffff000', 'bank', 'FI5 Bank', 'INR', 500000, 'FI Test Bank', '0007');

insert into public.categories(id, user_id, name) values
  ('ca000007-0000-4000-8000-000000000007', 'ffffffff-0000-4f00-8f00-fffffffff000', 'FI5 Category');

insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, sender, parser_version, candidate_type, direction, review_status, confidence_score)
values
  ('cd000007-0000-4000-8000-000000000007', 'ffffffff-0000-4f00-8f00-fffffffff000', 'msg-fi-3', 'bank@fi.invalid', 'fi@1', 'transaction', 'expense', 'pending', 0.9);

insert into public.planned_commitments
  (id, user_id, name, amount_minor, payment_frequency, next_payment_date)
values
  ('cf000007-0000-4000-8000-000000000007', 'ffffffff-0000-4f00-8f00-fffffffff000', 'FI5 Commitment', 10000, 'monthly', '2027-05-01');

insert into public.planned_commitment_occurrences
  (id, commitment_id, user_id, due_date, amount_minor, status)
values
  ('ec000007-0000-4000-8000-000000000007', 'cf000007-0000-4000-8000-000000000007', 'ffffffff-0000-4f00-8f00-fffffffff000', '2027-05-01', 10000, 'upcoming');

-- Capture function result for the recovery call

insert into public.planned_commitments
  (id, user_id, name, amount_minor, payment_frequency, next_payment_date)
values
  ('cf000003-0000-4000-8000-000000000003', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'FI Commitment', 10000, 'monthly', '2027-01-01');

insert into public.planned_commitment_occurrences
  (id, commitment_id, user_id, due_date, amount_minor, status)
values
  ('ec000005-0000-4000-8000-000000000005', 'cf000003-0000-4000-8000-000000000003', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', '2027-01-01', 10000, 'upcoming');

-- Capture function result for the recovery call
create temp table fi_results(label text primary key, j jsonb);
grant all on fi_results to public;

-- JWT claims helper (defined locally; not shared with other test files)
create function pg_temp.fi_claims(c text) returns void language sql as $$
  select set_config('request.jwt.claims', c, true);
$$;
grant execute on function pg_temp.fi_claims(text) to public;

-- Outer-function call helper with defaults pointing at FI fixtures
create function pg_temp.fi_call_outer(
  p_user   uuid,
  p_cand   uuid,
  p_occ    uuid,
  p_commit uuid,
  p_amt    bigint      default 10000,
  p_at     timestamptz default '2027-01-01T00:00:00+05:30',
  p_acct   uuid        default 'ac000003-0000-4000-8000-000000000003',
  p_cat    uuid        default 'ca000003-0000-4000-8000-000000000003'
) returns jsonb language sql as $$
  select public.accept_gmail_candidate_and_pay_occurrence_atomic(
    p_user, p_cand, p_acct, p_cat, p_amt, p_at, p_occ, p_commit)
$$;
grant execute on function pg_temp.fi_call_outer(uuid, uuid, uuid, uuid, bigint, timestamptz, uuid, uuid) to public;

-- ── Fault injection setup ─────────────────────────────────────────────────────
-- Trigger function: raises when session GUC pgtap.fault_inject_occ = 'on'.
-- The missing_ok parameter (true) means an unset GUC returns NULL, not an error,
-- so the trigger is a no-op unless explicitly armed.
create or replace function pg_temp.fault_blocker_occ()
returns trigger language plpgsql as $$
begin
  if current_setting('pgtap.fault_inject_occ', true) = 'on' then
    raise exception 'fault_injected';
  end if;
  return new;
end;
$$;

-- Attach BEFORE UPDATE trigger to the permanent table.
-- Verified: CREATE TRIGGER referencing pg_temp function on a permanent table
-- succeeds in PostgreSQL 17 (tgtype will be 19 = ROW | BEFORE | UPDATE).
-- The trigger is DDL-transactional; the outer ROLLBACK removes it cleanly.
create trigger test_fi_occ_update
  before update on public.planned_commitment_occurrences
  for each row execute function pg_temp.fault_blocker_occ();

-- ── Fault-ON phase ─────────────────────────────────────────────────────────────
-- SET LOCAL scopes the GUC to the current transaction.
-- throws_ok uses an implicit PL/pgSQL SAVEPOINT; GUCs set before the savepoint
-- are visible inside it and restored to 'on' after ROLLBACK TO SAVEPOINT.
set local pgtap.fault_inject_occ to 'on';

set local role service_role;
select pg_temp.fi_claims('{"role":"service_role"}');

-- FI-1: outer RPC raises when Step 7 UPDATE is blocked
select throws_ok($$
  select pg_temp.fi_call_outer(
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'cd000005-0000-4000-8000-000000000005',
    'ec000005-0000-4000-8000-000000000005',
    'cf000003-0000-4000-8000-000000000003')
$$, 'P0001', 'fault_injected',
  'FI-1 RPC raises fault_injected when occurrence UPDATE is blocked by trigger');
reset role;

-- FI-2: candidate review_status still 'pending' — accept_gmail_candidate_atomic
--        writes were rolled back with the savepoint
select is(
  (select review_status::text from public.gmail_financial_candidates
    where id = 'cd000005-0000-4000-8000-000000000005'),
  'pending',
  'FI-2 candidate review_status = pending after fault-rollback');

-- FI-3: no transactions created for the FI user
select is(
  (select count(*)::int from public.transactions
    where user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
  0,
  'FI-3 zero transactions for FI user after fault-rollback');

-- FI-4: occurrence status unchanged ('upcoming', not 'paid')
select is(
  (select status::text from public.planned_commitment_occurrences
    where id = 'ec000005-0000-4000-8000-000000000005'),
  'upcoming',
  'FI-4 occurrence status = upcoming after fault-rollback');

-- FI-5: occurrence matched_transaction_id still NULL
select is(
  (select matched_transaction_id from public.planned_commitment_occurrences
    where id = 'ec000005-0000-4000-8000-000000000005'),
  null::uuid,
  'FI-5 occurrence matched_transaction_id IS NULL after fault-rollback');

-- FI-6: candidate created_transaction_id still NULL
select is(
  (select created_transaction_id from public.gmail_financial_candidates
    where id = 'cd000005-0000-4000-8000-000000000005'),
  null::uuid,
  'FI-6 candidate created_transaction_id IS NULL after fault-rollback');

-- ── Fault-OFF phase ────────────────────────────────────────────────────────────
-- Disarm the trigger: GUC is now 'off' so the trigger returns NEW without raising.
-- The trigger DDL itself persists (it was created before throws_ok's savepoint).
set local pgtap.fault_inject_occ to 'off';

set local role service_role;
select pg_temp.fi_claims('{"role":"service_role"}');

-- FI-7: same call now completes without error; lives_ok releases its implicit
--        savepoint so all DML is preserved in the outer transaction
select lives_ok($$
  insert into fi_results
  select 'recovery', pg_temp.fi_call_outer(
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'cd000005-0000-4000-8000-000000000005',
    'ec000005-0000-4000-8000-000000000005',
    'cf000003-0000-4000-8000-000000000003')
$$, 'FI-7 RPC succeeds after fault disabled');
reset role;

-- FI-8: candidate review_status = 'accepted' after successful recovery call
select is(
  (select review_status::text from public.gmail_financial_candidates
    where id = 'cd000005-0000-4000-8000-000000000005'),
  'accepted',
  'FI-8 candidate review_status = accepted after recovery call');

-- FI-9: occurrence status = 'paid' after successful recovery call
select is(
  (select status::text from public.planned_commitment_occurrences
    where id = 'ec000005-0000-4000-8000-000000000005'),
  'paid',
  'FI-9 occurrence status = paid after recovery call');

-- FI-10: exactly one transaction created for the FI user
select is(
  (select count(*)::int from public.transactions
    where user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
  1,
  'FI-10 exactly one transaction for FI user after recovery call');

-- ── Genuine Step 7 lost-race (compare-and-set) ────────────────────────────────
-- ec6 (u4) IS 'upcoming' when Step 4 reads it, so Step 4 passes. The candidate-
-- table trigger below (armed only for this test) flips ec6 out of 'upcoming'
-- during Step 6's candidate UPDATE — after Step 4 and before Step 7. Step 7's
-- UPDATE therefore matches zero rows, its IF NOT FOUND branch finds a row that is
-- no longer 'upcoming', and raises the lost-race occurrence_not_eligible.
create function pg_temp.fi4_flip_target_occ()
returns trigger language plpgsql as $$
begin
  if current_setting('pgtap.fi4_flip_arm', true) = 'on' then
    update public.planned_commitment_occurrences
       set status = 'paid'
     where id = current_setting('pgtap.fi4_flip_occ', true)::uuid;
  end if;
  return new;
end;
$$;

create trigger test_fi4_flip_occ
  before update on public.gmail_financial_candidates
  for each row execute function pg_temp.fi4_flip_target_occ();

set local role service_role;
select pg_temp.fi_claims('{"role":"service_role"}');
set local pgtap.fi4_flip_arm to 'on';
set local pgtap.fi4_flip_occ to 'ec000006-0000-4000-8000-000000000006';
select throws_ok($$
  select public.accept_gmail_candidate_and_pay_occurrence_atomic(
    'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    'cd000006-0000-4000-8000-000000000006',
    'ac000004-0000-4000-8000-000000000004',
    'ca000004-0000-4000-8000-000000000004',
    10000,
    '2027-05-01T00:00:00+05:30'::timestamptz,
    'ec000006-0000-4000-8000-000000000006',
    'cf000004-0000-4000-8000-000000000004')
$$, 'P0001', 'occurrence_not_eligible',
  'FI-11 occurrence flipped out of upcoming during Step 6 raises occurrence_not_eligible (Step 7 lost-race branch)');
set local pgtap.fi4_flip_arm to 'off';
reset role;

select is(
  (select status::text from public.planned_commitment_occurrences
    where id = 'ec000006-0000-4000-8000-000000000006'),
  'upcoming',
  'FI-12 ec6 status is still upcoming after rollback (Step 7 write left no trace)');

select is(
  (select review_status::text from public.gmail_financial_candidates
    where id = 'cd000006-0000-4000-8000-000000000006'),
  'pending',
  'FI-13 cd6 review_status stays pending (no partial Step 6 write)');

-- ── Genuine missing-row (occurrence deleted during Step 6) ────────────────────
-- ec7 (u5) IS 'upcoming' at Step 4. The candidate-table trigger below (armed only
-- for this test) DELETES ec7 during Step 6, so at Step 7 the row is gone: the
-- compare-and-set UPDATE matches zero rows AND no non-upcoming row exists, so the
-- branch raises occurrence_update_failed (the genuinely-missing-row path) — proving
-- the two IF NOT FOUND sub-cases are distinct and independently reachable.
create function pg_temp.fi5_delete_target_occ()
returns trigger language plpgsql as $$
begin
  if current_setting('pgtap.fi5_del_arm', true) = 'on' then
    delete from public.planned_commitment_occurrences
     where id = current_setting('pgtap.fi5_del_occ', true)::uuid;
  end if;
  return new;
end;
$$;

create trigger test_fi5_delete_occ
  before update on public.gmail_financial_candidates
  for each row execute function pg_temp.fi5_delete_target_occ();

set local role service_role;
select pg_temp.fi_claims('{"role":"service_role"}');
set local pgtap.fi5_del_arm to 'on';
set local pgtap.fi5_del_occ to 'ec000007-0000-4000-8000-000000000007';
select throws_ok($$
  select public.accept_gmail_candidate_and_pay_occurrence_atomic(
    'ffffffff-0000-4f00-8f00-fffffffff000',
    'cd000007-0000-4000-8000-000000000007',
    'ac000007-0000-4000-8000-000000000007',
    'ca000007-0000-4000-8000-000000000007',
    10000,
    '2027-05-01T00:00:00+05:30'::timestamptz,
    'ec000007-0000-4000-8000-000000000007',
    'cf000007-0000-4000-8000-000000000007')
$$, 'P0001', 'occurrence_update_failed',
  'FI-14 occurrence deleted during Step 6 raises occurrence_update_failed (missing-row branch)');
set local pgtap.fi5_del_arm to 'off';
reset role;

select is(
  (select review_status::text from public.gmail_financial_candidates
    where id = 'cd000007-0000-4000-8000-000000000007'),
  'pending',
  'FI-15 cd7 review_status stays pending after occurrence_update_failed (no partial Step 6 write)');

select is(
  (select count(*)::int from public.transactions
    where user_id = 'ffffffff-0000-4f00-8f00-fffffffff000'),
  0,
  'FI-16 no transaction created for the missing-row user (Step 6 rolled back)');

-- Triggers served their purpose; drop them. (Outer ROLLBACK would also remove them.)
drop trigger test_fi4_flip_occ on public.gmail_financial_candidates;
drop trigger test_fi5_delete_occ on public.gmail_financial_candidates;

select * from finish();
rollback;
