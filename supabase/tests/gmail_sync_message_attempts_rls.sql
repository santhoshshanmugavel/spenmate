-- pgTAP: gmail_sync_message_attempts — schema shape, RLS, cascade, duplicates, quarantine
--
-- Run (requires `npx supabase start` with migration 20261226000002 applied):
--   npx supabase test db supabase/tests/gmail_sync_message_attempts_rls.sql
--   -- or --
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/gmail_sync_message_attempts_rls.sql
--
-- Expected: all tests pass (ok 1..N; not ok lines: none).
--
-- Conventions: synthetic fixtures only, fully rolled back, real role-switch +
-- JWT claims so the privilege/RLS layer runs exactly as it does behind
-- PostgREST (mirrors gmail_candidate_table_permissions.sql for the
-- privilege-wall sections and confirm_command_create_account_identity.sql for
-- the SECURITY DEFINER RPC call). Uses sentinel UUIDs in the fb-prefix to
-- avoid colliding with other test files (which use f0…fa).
--
-- Coverage:
--   A  Schema shape: table, all 15 columns (incl. consecutive_rate_limit_aborts),
--      types, nullability, defaults, PK, unique constraint, FK, CHECK, index
--   B  Table privilege wall: authenticated/anon have no privileges at all;
--      service_role keeps full DML (this is a service-role-only ledger)
--   C  RLS: zero policies means default-deny for EVERY authenticated caller,
--      including the owner — not just cross-user isolation
--   D  delete_own_account() cascade: attempts row is removed cleanly, no FK
--      violation, correct ordering relative to gmail_connections/auth.users
--   E  Duplicate (user_id, gmail_message_id) is rejected, not silently stored
--   F  Quarantine terminal state is representable and the documented query
--      shape (listQuarantinedGmailSyncMessageAttempts) uses the composite
--      index with no extra sort step; the CHECK constraint rejects bad status

begin;
create extension if not exists pgtap with schema extensions;
select plan(88);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('fb000000-0000-4000-8000-000000000001', 'a-gsma-rls@gmail-sync.test', '{}'::jsonb, now(), now(), now()),
  ('fb000000-0000-4000-8000-000000000002', 'b-gsma-rls@gmail-sync.test', '{}'::jsonb, now(), now(), now()),
  ('fb000000-0000-4000-8000-000000000003', 'c-gsma-cascade@gmail-sync.test', '{}'::jsonb, now(), now(), now()),
  ('fb000000-0000-4000-8000-000000000004', 'd-gsma-dup-quarantine@gmail-sync.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.claims(c text) returns void language sql as $$
  select set_config('request.jwt.claims', c, true);
$$;
grant execute on function pg_temp.claims(text) to public;

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

create function pg_temp.plan_json(q text) returns jsonb language plpgsql as $$
declare
  result jsonb;
begin
  execute 'explain (format json) ' || q into result;
  return result;
end;
$$;
grant execute on function pg_temp.plan_json(text) to public;

-- ── A. Schema shape ──────────────────────────────────────────────────────────

select has_table('public', 'gmail_sync_message_attempts',
  'A1 gmail_sync_message_attempts table exists');

select has_column('public', 'gmail_sync_message_attempts', 'id', 'A2 column id exists');
select has_column('public', 'gmail_sync_message_attempts', 'user_id', 'A3 column user_id exists');
select has_column('public', 'gmail_sync_message_attempts', 'gmail_message_id', 'A4 column gmail_message_id exists');
select has_column('public', 'gmail_sync_message_attempts', 'gmail_thread_id', 'A5 column gmail_thread_id exists');
select has_column('public', 'gmail_sync_message_attempts', 'sender_domain', 'A6 column sender_domain exists');
select has_column('public', 'gmail_sync_message_attempts', 'attempts', 'A7 column attempts exists');
select has_column('public', 'gmail_sync_message_attempts', 'consecutive_rate_limit_aborts', 'A8 column consecutive_rate_limit_aborts exists');
select has_column('public', 'gmail_sync_message_attempts', 'status', 'A9 column status exists');
select has_column('public', 'gmail_sync_message_attempts', 'last_error_category', 'A10 column last_error_category exists');
select has_column('public', 'gmail_sync_message_attempts', 'last_error_detail', 'A11 column last_error_detail exists');
select has_column('public', 'gmail_sync_message_attempts', 'first_attempt_at', 'A12 column first_attempt_at exists');
select has_column('public', 'gmail_sync_message_attempts', 'last_attempt_at', 'A13 column last_attempt_at exists');
select has_column('public', 'gmail_sync_message_attempts', 'quarantined_at', 'A14 column quarantined_at exists');
select has_column('public', 'gmail_sync_message_attempts', 'created_at', 'A15 column created_at exists');
select has_column('public', 'gmail_sync_message_attempts', 'updated_at', 'A16 column updated_at exists');

select col_type_is('public', 'gmail_sync_message_attempts', 'id', 'uuid', 'A17 id is uuid');
select col_type_is('public', 'gmail_sync_message_attempts', 'user_id', 'uuid', 'A18 user_id is uuid');
select col_type_is('public', 'gmail_sync_message_attempts', 'gmail_message_id', 'text', 'A19 gmail_message_id is text');
select col_type_is('public', 'gmail_sync_message_attempts', 'gmail_thread_id', 'text', 'A20 gmail_thread_id is text');
select col_type_is('public', 'gmail_sync_message_attempts', 'sender_domain', 'text', 'A21 sender_domain is text');
select col_type_is('public', 'gmail_sync_message_attempts', 'attempts', 'integer', 'A22 attempts is integer');
select col_type_is('public', 'gmail_sync_message_attempts', 'consecutive_rate_limit_aborts', 'integer', 'A23 consecutive_rate_limit_aborts is integer');
select col_type_is('public', 'gmail_sync_message_attempts', 'status', 'text', 'A24 status is text');
select col_type_is('public', 'gmail_sync_message_attempts', 'last_error_category', 'text', 'A25 last_error_category is text');
select col_type_is('public', 'gmail_sync_message_attempts', 'last_error_detail', 'text', 'A26 last_error_detail is text');
select col_type_is('public', 'gmail_sync_message_attempts', 'first_attempt_at', 'timestamp with time zone', 'A27 first_attempt_at is timestamptz');
select col_type_is('public', 'gmail_sync_message_attempts', 'last_attempt_at', 'timestamp with time zone', 'A28 last_attempt_at is timestamptz');
select col_type_is('public', 'gmail_sync_message_attempts', 'quarantined_at', 'timestamp with time zone', 'A29 quarantined_at is timestamptz');
select col_type_is('public', 'gmail_sync_message_attempts', 'created_at', 'timestamp with time zone', 'A30 created_at is timestamptz');
select col_type_is('public', 'gmail_sync_message_attempts', 'updated_at', 'timestamp with time zone', 'A31 updated_at is timestamptz');

select col_not_null('public', 'gmail_sync_message_attempts', 'id', 'A32 id is not null');
select col_not_null('public', 'gmail_sync_message_attempts', 'user_id', 'A33 user_id is not null');
select col_not_null('public', 'gmail_sync_message_attempts', 'gmail_message_id', 'A34 gmail_message_id is not null');
select col_not_null('public', 'gmail_sync_message_attempts', 'attempts', 'A35 attempts is not null');
select col_not_null('public', 'gmail_sync_message_attempts', 'consecutive_rate_limit_aborts', 'A36 consecutive_rate_limit_aborts is not null');
select col_not_null('public', 'gmail_sync_message_attempts', 'status', 'A37 status is not null');
select col_not_null('public', 'gmail_sync_message_attempts', 'first_attempt_at', 'A38 first_attempt_at is not null');
select col_not_null('public', 'gmail_sync_message_attempts', 'last_attempt_at', 'A39 last_attempt_at is not null');
select col_not_null('public', 'gmail_sync_message_attempts', 'created_at', 'A40 created_at is not null');
select col_not_null('public', 'gmail_sync_message_attempts', 'updated_at', 'A41 updated_at is not null');

select col_is_null('public', 'gmail_sync_message_attempts', 'gmail_thread_id', 'A42 gmail_thread_id is nullable (provenance-only, not always known)');
select col_is_null('public', 'gmail_sync_message_attempts', 'sender_domain', 'A43 sender_domain is nullable');
select col_is_null('public', 'gmail_sync_message_attempts', 'last_error_category', 'A44 last_error_category is nullable (no error yet on first begin)');
select col_is_null('public', 'gmail_sync_message_attempts', 'last_error_detail', 'A45 last_error_detail is nullable');
select col_is_null('public', 'gmail_sync_message_attempts', 'quarantined_at', 'A46 quarantined_at is nullable (set only when status=quarantined)');

select col_default_is('public', 'gmail_sync_message_attempts', 'attempts', '0', 'A47 attempts defaults to 0');
select col_default_is('public', 'gmail_sync_message_attempts', 'consecutive_rate_limit_aborts', '0', 'A48 consecutive_rate_limit_aborts defaults to 0');
select col_default_is('public', 'gmail_sync_message_attempts', 'status', 'in_progress', 'A49 status defaults to in_progress');

select has_pk('public', 'gmail_sync_message_attempts', 'A50 has a primary key');
select col_is_pk('public', 'gmail_sync_message_attempts', 'id', 'A51 id is the primary key column');
select index_is_unique('public', 'gmail_sync_message_attempts', 'gmail_sync_message_attempts_user_message_key',
  'A52 (user_id, gmail_message_id) unique constraint is enforced by a unique index');
select fk_ok('public', 'gmail_sync_message_attempts', 'user_id', 'auth', 'users', 'id',
  'A53 user_id references auth.users(id)');
select has_check('public', 'gmail_sync_message_attempts', 'A54 a CHECK constraint exists');
select has_index('public', 'gmail_sync_message_attempts', 'gmail_sync_message_attempts_user_status_idx',
  'A55 composite (user_id, status, quarantined_at desc) index exists');
select is(
  (select pg_get_constraintdef(oid) from pg_constraint where conname = 'gmail_sync_message_attempts_status_check'),
  'CHECK ((status = ANY (ARRAY[''in_progress''::text, ''failed''::text, ''quarantined''::text])))',
  'A56 status CHECK constraint allows exactly in_progress/failed/quarantined');

-- ── B. Table privilege wall: no client role gets anything ──────────────────

select is(
  (select relrowsecurity from pg_class where oid = 'public.gmail_sync_message_attempts'::regclass),
  true, 'B1 row level security is enabled on the table');
select is(
  (select count(*)::int from pg_policies where tablename = 'gmail_sync_message_attempts'),
  0, 'B2 zero policies exist (default-deny for every role, by design)');

select ok(not has_table_privilege('authenticated', 'public.gmail_sync_message_attempts', 'SELECT'),
  'B3 authenticated has no SELECT');
select ok(not has_table_privilege('authenticated', 'public.gmail_sync_message_attempts', 'INSERT'),
  'B4 authenticated has no INSERT');
select ok(not has_table_privilege('authenticated', 'public.gmail_sync_message_attempts', 'UPDATE'),
  'B5 authenticated has no UPDATE');
select ok(not has_table_privilege('authenticated', 'public.gmail_sync_message_attempts', 'DELETE'),
  'B6 authenticated has no DELETE');
select ok(not has_table_privilege('anon', 'public.gmail_sync_message_attempts', 'SELECT'),
  'B7 anon has no SELECT');
select ok(not has_table_privilege('anon', 'public.gmail_sync_message_attempts', 'INSERT'),
  'B8 anon has no INSERT');
select ok(not has_table_privilege('anon', 'public.gmail_sync_message_attempts', 'UPDATE'),
  'B9 anon has no UPDATE');
select ok(not has_table_privilege('anon', 'public.gmail_sync_message_attempts', 'DELETE'),
  'B10 anon has no DELETE');
select ok(has_table_privilege('service_role', 'public.gmail_sync_message_attempts', 'SELECT')
      and has_table_privilege('service_role', 'public.gmail_sync_message_attempts', 'INSERT')
      and has_table_privilege('service_role', 'public.gmail_sync_message_attempts', 'UPDATE')
      and has_table_privilege('service_role', 'public.gmail_sync_message_attempts', 'DELETE'),
  'B11 service_role keeps full DML (server-only sync executor)');

-- ── C. RLS: default-deny for every authenticated caller, owner included ────
-- Grant table privileges ad hoc (this transaction only, rolled back at the
-- end) purely to exercise RLS itself rather than re-proving the grant wall
-- from section B. Zero policies means even the owner is denied.

insert into public.gmail_sync_message_attempts (user_id, gmail_message_id, gmail_thread_id, sender_domain, status)
values ('fb000000-0000-4000-8000-000000000001', 'rls-msg-1', 'thread-1', 'example.com', 'failed');

select lives_ok($$
  grant select, insert, update, delete on public.gmail_sync_message_attempts to authenticated
$$, 'C1 ad hoc grant to authenticated succeeds (test setup only)');

set local role authenticated;
select pg_temp.claims('{"sub":"fb000000-0000-4000-8000-000000000001","role":"authenticated"}');
select is((select count(*)::int from public.gmail_sync_message_attempts where gmail_message_id = 'rls-msg-1'),
  0, 'C2 the owner cannot see their own row (zero policies = default-deny for everyone)');
reset role;

set local role authenticated;
select pg_temp.claims('{"sub":"fb000000-0000-4000-8000-000000000002","role":"authenticated"}');
select is((select count(*)::int from public.gmail_sync_message_attempts where gmail_message_id = 'rls-msg-1'),
  0, 'C3 a non-owner cannot see the row either');
with d as (
  delete from public.gmail_sync_message_attempts where gmail_message_id = 'rls-msg-1' returning 1
) select is((select count(*)::int from d), 0, 'C4 a non-owner DELETE affects zero rows');
reset role;

set local role authenticated;
select pg_temp.claims('{"sub":"fb000000-0000-4000-8000-000000000001","role":"authenticated"}');
with d as (
  delete from public.gmail_sync_message_attempts where gmail_message_id = 'rls-msg-1' returning 1
) select is((select count(*)::int from d), 0, 'C5 even the owner''s own DELETE affects zero rows');
reset role;

select is((select count(*)::int from public.gmail_sync_message_attempts where gmail_message_id = 'rls-msg-1'),
  1, 'C6 the row still exists as postgres after both denied delete attempts');

-- ── D. delete_own_account() cascade ─────────────────────────────────────────

insert into public.gmail_connections (user_id, google_email, scopes)
values ('fb000000-0000-4000-8000-000000000003', 'c-gsma-cascade@gmail.test',
        array['https://www.googleapis.com/auth/gmail.readonly']);

insert into public.gmail_sync_message_attempts (user_id, gmail_message_id, status)
values ('fb000000-0000-4000-8000-000000000003', 'cascade-msg-1', 'failed');

select is((select count(*)::int from auth.users where id = 'fb000000-0000-4000-8000-000000000003'),
  1, 'D1 pre-deletion: the test user exists');
select is((select count(*)::int from public.gmail_connections where user_id = 'fb000000-0000-4000-8000-000000000003'),
  1, 'D2 pre-deletion: the gmail_connections row exists');
select is((select count(*)::int from public.gmail_sync_message_attempts where user_id = 'fb000000-0000-4000-8000-000000000003'),
  1, 'D3 pre-deletion: the gmail_sync_message_attempts row exists');

select pg_temp.as_user('fb000000-0000-4000-8000-000000000003');
select lives_ok($$
  select public.delete_own_account('fb000000-0000-4000-8000-000000000003'::uuid)
$$, 'D4 delete_own_account() runs to completion with no FK violation');

select is((select count(*)::int from auth.users where id = 'fb000000-0000-4000-8000-000000000003'),
  0, 'D5 post-deletion: auth.users row is gone');
select is((select count(*)::int from public.gmail_connections where user_id = 'fb000000-0000-4000-8000-000000000003'),
  0, 'D6 post-deletion: gmail_connections row is gone');
select is((select count(*)::int from public.gmail_sync_message_attempts where user_id = 'fb000000-0000-4000-8000-000000000003'),
  0, 'D7 post-deletion: gmail_sync_message_attempts row is gone (no orphan)');

-- ── E. Duplicate (user_id, gmail_message_id) is rejected ───────────────────

select lives_ok($$
  insert into public.gmail_sync_message_attempts (user_id, gmail_message_id, status)
  values ('fb000000-0000-4000-8000-000000000004', 'dup-msg-1', 'failed')
$$, 'E1 first insert for (user, message) succeeds');

select throws_ok($$
  insert into public.gmail_sync_message_attempts (user_id, gmail_message_id, status)
  values ('fb000000-0000-4000-8000-000000000004', 'dup-msg-1', 'in_progress')
$$, '23505', 'duplicate key value violates unique constraint "gmail_sync_message_attempts_user_message_key"',
  'E2 an exact (user_id, gmail_message_id) duplicate is rejected, not silently stored');

select is(
  (select count(*)::int from public.gmail_sync_message_attempts
    where user_id = 'fb000000-0000-4000-8000-000000000004' and gmail_message_id = 'dup-msg-1'),
  1, 'E3 exactly one row exists for that (user, message) pair after the rejected duplicate');

-- ── F. Quarantine terminal state: representable, queryable, index-backed ───

select lives_ok($$
  insert into public.gmail_sync_message_attempts
    (user_id, gmail_message_id, attempts, consecutive_rate_limit_aborts, status, last_error_category, last_error_detail, quarantined_at)
  values
    ('fb000000-0000-4000-8000-000000000004', 'quarantine-msg-1', 3, 0, 'quarantined',
     'attempt_budget_exhausted_without_result', 'TypeError', now())
$$, 'F1 a row can reach attempts=3 (GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS) with status=quarantined and quarantined_at set');

select is(
  (select count(*)::int from public.gmail_sync_message_attempts
    where user_id = 'fb000000-0000-4000-8000-000000000004' and status = 'quarantined'),
  1, 'F2 the documented quarantine-listing query shape (user_id + status=quarantined) finds the row');

select ok(
  pg_temp.plan_json($$
    select gmail_message_id from public.gmail_sync_message_attempts
    where user_id = 'fb000000-0000-4000-8000-000000000004' and status = 'quarantined'
    order by quarantined_at desc limit 10
  $$)::text ilike '%gmail_sync_message_attempts_user_status_idx%',
  'F3 the planner uses the composite (user_id, status, quarantined_at desc) index for that query shape');

select ok(
  pg_temp.plan_json($$
    select gmail_message_id from public.gmail_sync_message_attempts
    where user_id = 'fb000000-0000-4000-8000-000000000004' and status = 'quarantined'
    order by quarantined_at desc limit 10
  $$)::text not ilike '%"Sort"%',
  'F4 no separate Sort step is needed (the index already returns quarantined_at desc order)');

select throws_ok($$
  update public.gmail_sync_message_attempts set status = 'bogus_status'
   where gmail_message_id = 'quarantine-msg-1'
$$, '23514', 'new row for relation "gmail_sync_message_attempts" violates check constraint "gmail_sync_message_attempts_status_check"',
  'F5 an out-of-set status value is rejected by the CHECK constraint, not silently stored');

select * from finish();
rollback;
