-- pgTAP: gmail_financial_candidates — table privileges and candidate lifecycle
--
-- Run:  npx supabase test db supabase/tests/gmail_candidate_table_permissions.sql
--       (requires `npx supabase start` with migrations through 20261222000001)
--
-- Single session, fully rolled back, synthetic fixtures only. Real `SET LOCAL ROLE`
-- plus PostgREST-style JWT claims, so the privilege layer runs exactly as it does
-- behind PostgREST. Proves the Prompt 37 fix: the PostgREST client roles (anon,
-- authenticated) hold no write/DDL privilege on gmail_financial_candidates, so a
-- signed-in user CANNOT forge acceptance state or the transaction link directly;
-- the service-role server path (sync/update/reject/purge) and the SECURITY DEFINER
-- accept_gmail_candidate_atomic RPC keep working; reads stay RLS-scoped.
--
-- Coverage map
--   A  catalogue: authenticated has SELECT only; anon has nothing; service_role keeps
--      DML; no PUBLIC grants
--   B  authenticated attempts: INSERT / UPDATE (review_status, created_transaction_id,
--      accepted -> pending, direction/amount/currency/date, rejected -> pending) /
--      DELETE / TRUNCATE are all refused 42501 before touching a row
--   C  rows unchanged after the attempts; RLS read scoping (own rows only)
--   D  service_role legitimate operations: sync insert (idempotent), pending update,
--      rejection, purge of pending, acceptance via the atomic RPC (balance + audit)

begin;
create extension if not exists pgtap with schema extensions;
select plan(54);

-- ── Fixtures (as the migration owner) ───────────────────────────────────────
insert into auth.users(id, email) values
  ('f0000000-0000-4000-8000-000000000001', 'p37-perm-u1@table-permissions.invalid'),
  ('f0000000-0000-4000-8000-000000000002', 'p37-perm-u2@table-permissions.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor) values
  ('f1000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'bank', 'P37 A1', 'INR', 1000000),
  ('f1000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000002', 'bank', 'P37 A2', 'INR', 1000000);

insert into public.categories(id, user_id, name) values
  ('f3000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'P37 C1'),
  ('f3000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000002', 'P37 C2');

insert into public.transactions(id, user_id, account_id, type, amount_minor, currency, occurred_at) values
  ('f5000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001',
   'f1000000-0000-4000-8000-000000000001', 'expense', 5000, 'INR', now());

insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, parser_version, candidate_type, direction, review_status, confidence_score,
   account_id, suggested_category_id, normalized_amount_minor, currency, normalized_date, normalized_merchant, created_transaction_id)
values
  -- 1 pending  2 accepted (linked)  3 victim's pending  4 rejected (u1)
  ('f7000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'p37p-m1', 'test@1', 'transaction', 'expense', 'pending', 0.9, 'f1000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000001', 10000, 'INR', '2026-12-01', 'Shop', null),
  ('f7000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', 'p37p-m2', 'test@1', 'transaction', 'expense', 'accepted', 0.9, 'f1000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000001', 10000, 'INR', '2026-12-01', 'Shop', 'f5000000-0000-4000-8000-000000000001'),
  ('f7000000-0000-4000-8000-000000000003', 'f0000000-0000-4000-8000-000000000002', 'p37p-m3', 'test@1', 'transaction', 'expense', 'pending', 0.9, 'f1000000-0000-4000-8000-000000000002', 'f3000000-0000-4000-8000-000000000002', 10000, 'INR', '2026-12-01', 'Shop', null),
  ('f7000000-0000-4000-8000-000000000004', 'f0000000-0000-4000-8000-000000000001', 'p37p-m4', 'test@1', 'transaction', 'expense', 'rejected', 0.9, 'f1000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000001', 10000, 'INR', '2026-12-01', 'Shop', null),
  -- 5 reject target  6 update target  7 accept-RPC target  8 purge target
  ('f7000000-0000-4000-8000-000000000005', 'f0000000-0000-4000-8000-000000000001', 'p37p-m5', 'test@1', 'transaction', 'expense', 'pending', 0.9, 'f1000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000001', 10000, 'INR', '2026-12-01', 'Shop', null),
  ('f7000000-0000-4000-8000-000000000006', 'f0000000-0000-4000-8000-000000000001', 'p37p-m6', 'test@1', 'transaction', 'expense', 'pending', 0.9, 'f1000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000001', 10000, 'INR', '2026-12-01', 'Shop', null),
  ('f7000000-0000-4000-8000-000000000007', 'f0000000-0000-4000-8000-000000000001', 'p37p-m7', 'test@1', 'transaction', 'expense', 'pending', 0.9, 'f1000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000001', 10000, 'INR', '2026-12-01', 'Shop', null),
  ('f7000000-0000-4000-8000-000000000008', 'f0000000-0000-4000-8000-000000000001', 'p37p-m8', 'test@1', 'transaction', 'expense', 'pending', 0.9, 'f1000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000001', 10000, 'INR', '2026-12-01', 'Shop', null);

create function pg_temp.claims(c text) returns void language sql as $$
  select set_config('request.jwt.claims', c, true);
$$;
grant execute on function pg_temp.claims(text) to public;

-- ── A. Catalogue: the PostgREST client roles hold no write privileges ───────
select ok(has_table_privilege('authenticated', 'public.gmail_financial_candidates', 'SELECT'),
  'A1 authenticated keeps SELECT (RLS-scoped reads)');
select ok(not has_table_privilege('authenticated', 'public.gmail_financial_candidates', 'INSERT'),
  'A2 authenticated has no INSERT');
select ok(not has_table_privilege('authenticated', 'public.gmail_financial_candidates', 'UPDATE'),
  'A3 authenticated has no UPDATE');
select ok(not has_table_privilege('authenticated', 'public.gmail_financial_candidates', 'DELETE'),
  'A4 authenticated has no DELETE');
select ok(not has_table_privilege('authenticated', 'public.gmail_financial_candidates', 'TRUNCATE'),
  'A5 authenticated has no TRUNCATE');
select ok(not has_table_privilege('authenticated', 'public.gmail_financial_candidates', 'REFERENCES'),
  'A6 authenticated has no REFERENCES');
select ok(not has_table_privilege('authenticated', 'public.gmail_financial_candidates', 'TRIGGER'),
  'A7 authenticated has no TRIGGER');
select ok(not has_table_privilege('anon', 'public.gmail_financial_candidates', 'SELECT'),
  'A8 anon has no SELECT on the candidate table');
select ok(not has_table_privilege('anon', 'public.gmail_financial_candidates', 'INSERT'),
  'A9 anon has no INSERT');
select ok(not has_table_privilege('anon', 'public.gmail_financial_candidates', 'UPDATE'),
  'A10 anon has no UPDATE');
select ok(not has_table_privilege('anon', 'public.gmail_financial_candidates', 'DELETE'),
  'A11 anon has no DELETE');
select ok(not has_table_privilege('anon', 'public.gmail_financial_candidates', 'TRUNCATE'),
  'A12 anon has no TRUNCATE');
select ok(has_table_privilege('service_role', 'public.gmail_financial_candidates', 'SELECT')
      and has_table_privilege('service_role', 'public.gmail_financial_candidates', 'INSERT')
      and has_table_privilege('service_role', 'public.gmail_financial_candidates', 'UPDATE')
      and has_table_privilege('service_role', 'public.gmail_financial_candidates', 'DELETE')
      and has_table_privilege('service_role', 'public.gmail_financial_candidates', 'TRUNCATE'),
  'A13 service_role keeps full table privileges (server-only client)');
select is(
  (select count(*)::int from pg_class c, lateral aclexplode(coalesce(c.relacl, '{}'::aclitem[])) a
    where c.oid = 'public.gmail_financial_candidates'::regclass and a.grantee = 0),
  0, 'A14 no PUBLIC privileges remain on gmail_financial_candidates');
select is(
  (select count(*)::int from pg_attribute
    where attrelid = 'public.gmail_financial_candidates'::regclass and attacl is not null),
  0, 'A15 no column-level privilege grants exist (table ACL is the whole story)');
select ok(not has_table_privilege('authenticated', 'public.gmail_financial_candidates', 'MAINTAIN'),
  'A16 authenticated has no MAINTAIN (REVOKE ALL also removes PostgreSQL 17 MAINTAIN)');

-- ── B. PostgREST client roles: every write is refused before any row ────────
set local role anon;
select pg_temp.claims('{"role":"anon"}');
select throws_ok($$
  update public.gmail_financial_candidates set review_status = 'accepted'
   where id = 'f7000000-0000-4000-8000-000000000001'
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B0 anon cannot UPDATE a candidate (no table privilege)');
reset role;

set local role authenticated;
select pg_temp.claims('{"sub":"f0000000-0000-4000-8000-000000000001","role":"authenticated"}');

select throws_ok($$
  insert into public.gmail_financial_candidates
    (user_id, gmail_message_id, parser_version, candidate_type, direction, review_status, confidence_score)
  values ('f0000000-0000-4000-8000-000000000001','p37p-forged','test@1','transaction','income','accepted',0.5)
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B1 authenticated cannot INSERT a fabricated candidate');

select throws_ok($$
  update public.gmail_financial_candidates set review_status = 'accepted'
   where id = 'f7000000-0000-4000-8000-000000000001'
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B2 authenticated cannot set review_status accepted directly (pending -> accepted)');

select throws_ok($$
  update public.gmail_financial_candidates set created_transaction_id = 'f5000000-0000-4000-8000-000000000001'
   where id = 'f7000000-0000-4000-8000-000000000001'
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B3 authenticated cannot forge created_transaction_id');

select throws_ok($$
  update public.gmail_financial_candidates set review_status = 'pending', created_transaction_id = null
   where id = 'f7000000-0000-4000-8000-000000000002'
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B4 authenticated cannot reset an accepted candidate to pending');

select throws_ok($$
  update public.gmail_financial_candidates
     set direction = 'income', normalized_amount_minor = 999999, currency = 'USD',
         normalized_date = '2020-01-01', normalized_merchant = 'forged',
         account_id = 'f1000000-0000-4000-8000-000000000002',
         suggested_category_id = 'f3000000-0000-4000-8000-000000000002', confidence_score = 0.01
   where id = 'f7000000-0000-4000-8000-000000000005'
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B5 authenticated cannot edit financial fields (direction, amount, currency, date, merchant, account, category)');

select throws_ok($$
  update public.gmail_financial_candidates set direction = 'transfer'
   where id = 'f7000000-0000-4000-8000-000000000001'
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B6 authenticated cannot change direction to transfer after extraction');

select throws_ok($$
  update public.gmail_financial_candidates set review_status = 'pending'
   where id = 'f7000000-0000-4000-8000-000000000004'
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B7 authenticated cannot reopen a rejected candidate');

select throws_ok($$
  delete from public.gmail_financial_candidates where id = 'f7000000-0000-4000-8000-000000000005'
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B8 authenticated cannot DELETE a candidate directly');

select throws_ok($$
  truncate table public.gmail_financial_candidates
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B9 authenticated cannot TRUNCATE the candidate table');

select is((select count(*)::int from public.gmail_financial_candidates
            where user_id = 'f0000000-0000-4000-8000-000000000001'),
  7, 'B10 authenticated SELECT returns own 7 candidates only');
select is((select count(*)::int from public.gmail_financial_candidates
            where user_id = 'f0000000-0000-4000-8000-000000000002'),
  0, 'B11 authenticated cannot read another user''s candidate (RLS)');
select is((select count(*)::int from public.gmail_financial_candidates),
  7, 'B12 authenticated sees no row that is not their own');

select throws_ok($$
  update public.gmail_financial_candidates set review_status = 'rejected'
   where id = 'f7000000-0000-4000-8000-000000000003'
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B13 authenticated cannot UPDATE another user''s candidate (refused at the table privilege, before RLS)');

select throws_ok($$
  delete from public.gmail_financial_candidates
   where id = 'f7000000-0000-4000-8000-000000000003'
$$, '42501', 'permission denied for table gmail_financial_candidates',
  'B14 authenticated cannot DELETE another user''s candidate');

reset role;

-- ── C. The refused attempts changed nothing ─────────────────────────────────
select is((select review_status::text from public.gmail_financial_candidates
            where id = 'f7000000-0000-4000-8000-000000000001'), 'pending',
  'C1 candidate 1 is still pending (no forged acceptance)');
select is((select review_status::text from public.gmail_financial_candidates
            where id = 'f7000000-0000-4000-8000-000000000002'), 'accepted',
  'C2 candidate 2 is still accepted');
select is((select created_transaction_id::text from public.gmail_financial_candidates
            where id = 'f7000000-0000-4000-8000-000000000002'),
  'f5000000-0000-4000-8000-000000000001',
  'C3 candidate 2 keeps its original transaction link');
select is((select review_status::text from public.gmail_financial_candidates
            where id = 'f7000000-0000-4000-8000-000000000003'), 'pending',
  'C4 the other user''s candidate is untouched');
select is((select review_status::text from public.gmail_financial_candidates
            where id = 'f7000000-0000-4000-8000-000000000004'), 'rejected',
  'C5 the rejected candidate is still rejected');
select is((select direction::text || '|' || normalized_amount_minor::text || '|' || currency::text || '|' || normalized_date::text || '|' || normalized_merchant
            from public.gmail_financial_candidates where id = 'f7000000-0000-4000-8000-000000000005'),
  'expense|10000|INR|2026-12-01|Shop',
  'C6 protected financial fields are unchanged');
select is((select count(*)::int from public.gmail_financial_candidates
            where user_id = 'f0000000-0000-4000-8000-000000000001' and review_status = 'accepted'),
  1, 'C7 exactly one accepted candidate (the pre-existing one)');
select is((select count(*)::int from public.gmail_financial_candidates
            where user_id = 'f0000000-0000-4000-8000-000000000001' and created_transaction_id is not null),
  1, 'C8 exactly one of this user''s candidates is linked to a transaction (the pre-existing one)');

-- ── D. service_role: legitimate server-side operations still work ───────────
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');

select lives_ok($$
  insert into public.gmail_financial_candidates
    (user_id, gmail_message_id, parser_version, candidate_type, direction, review_status, confidence_score, normalized_amount_minor, currency)
  values ('f0000000-0000-4000-8000-000000000001','p37p-sync','test@1','transaction','expense','pending',0.9, 5000, 'INR')
  on conflict (user_id, gmail_message_id, gmail_attachment_id) do nothing
$$, 'D1 service_role can persist a new candidate from Gmail sync (upsert)');
select is((select count(*)::int from public.gmail_financial_candidates where gmail_message_id = 'p37p-sync'),
  1, 'D2 the sync-inserted candidate exists once');
select lives_ok($$
  insert into public.gmail_financial_candidates
    (user_id, gmail_message_id, parser_version, candidate_type, direction, review_status, confidence_score)
  values ('f0000000-0000-4000-8000-000000000001','p37p-sync','test@1','transaction','expense','pending',0.9)
  on conflict (user_id, gmail_message_id, gmail_attachment_id) do nothing
$$, 'D3 a repeated sync upsert is idempotent (on conflict do nothing)');
select is((select count(*)::int from public.gmail_financial_candidates where gmail_message_id = 'p37p-sync'),
  1, 'D4 the repeat upsert did not create a duplicate');
with u as (
  update public.gmail_financial_candidates
     set normalized_amount_minor = 77777, normalized_merchant = 'Updated'
   where id = 'f7000000-0000-4000-8000-000000000006'
     and user_id = 'f0000000-0000-4000-8000-000000000001' and review_status = 'pending'
  returning 1
) select is(count(*)::int, 1, 'D5 service_role can update a pending candidate (extraction/enrichment path)') from u;
select is((select normalized_amount_minor::text || '|' || normalized_merchant
            from public.gmail_financial_candidates where id = 'f7000000-0000-4000-8000-000000000006'),
  '77777|Updated', 'D6 the pending update persisted');
with u as (
  update public.gmail_financial_candidates set review_status = 'rejected'
   where id = 'f7000000-0000-4000-8000-000000000005'
     and user_id = 'f0000000-0000-4000-8000-000000000001' and review_status = 'pending'
  returning 1
) select is(count(*)::int, 1, 'D7 service_role can reject (dismiss) a pending candidate') from u;
select is((select review_status::text from public.gmail_financial_candidates
            where id = 'f7000000-0000-4000-8000-000000000005'), 'rejected',
  'D8 the candidate is rejected');
with d as (
  delete from public.gmail_financial_candidates
   where id = 'f7000000-0000-4000-8000-000000000008'
     and user_id = 'f0000000-0000-4000-8000-000000000001' and review_status = 'pending'
  returning 1
) select is(count(*)::int, 1, 'D9 service_role can purge a pending candidate (disconnect path)') from d;
select is((select count(*)::int from public.gmail_financial_candidates
            where id = 'f7000000-0000-4000-8000-000000000008'), 0,
  'D10 the purged pending candidate is gone');

create temp table p37_accept as
select public.accept_gmail_candidate_atomic(
  'f0000000-0000-4000-8000-000000000001', 'f7000000-0000-4000-8000-000000000007',
  'f1000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000001',
  12345, now()) as j;
select ok(((select j->'transaction'->>'id' from p37_accept) is not null),
  'D11 service_role acceptance via accept_gmail_candidate_atomic still succeeds');
select is((select review_status::text from public.gmail_financial_candidates
            where id = 'f7000000-0000-4000-8000-000000000007'), 'accepted',
  'D12 the accepted candidate is marked accepted');
select is((select created_transaction_id::text from public.gmail_financial_candidates
            where id = 'f7000000-0000-4000-8000-000000000007'),
  (select j->'transaction'->>'id' from p37_accept),
  'D13 the accepted candidate is linked to the transaction it created');
select is((select balance_minor::text from public.accounts
            where id = 'f1000000-0000-4000-8000-000000000001'),
  (1000000 - 12345)::text, 'D14 the account balance moved by the accepted amount (integer minor units)');
select is((select count(*)::int from public.audit_log
            where entity_id = (select (j->'transaction'->>'id')::uuid from p37_accept)
              and action = 'create_transaction'),
  1, 'D15 acceptance wrote exactly one audit_log row');

reset role;

select * from finish();
rollback;
