-- pgTAP: API callers cannot act as another user through SECURITY DEFINER
-- functions. Migration under test: 20270102100002_definer_identity_guards.sql
--
-- Run: supabase test db supabase/tests/definer_identity_guards.sql
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(13);

insert into auth.users (id, email) values
  ('a1000000-0000-4000-8000-000000000001', 'guard-victim@example.test'),
  ('a1000000-0000-4000-8000-000000000002', 'guard-attacker@example.test');

set local role authenticated;
set local request.jwt.claim.sub = 'a1000000-0000-4000-8000-000000000002';

select throws_ok(
  $$ select public.create_epfo_account('a1000000-0000-4000-8000-000000000001', 'x', 'INR', 100, now(), 'spensa') $$,
  'auth_mismatch', 'create_epfo_account rejects a foreign user with actor spensa');
select throws_ok(
  $$ select public.create_epfo_account('a1000000-0000-4000-8000-000000000001', 'x', 'INR', 100, now(), 'mcp') $$,
  'auth_mismatch', 'create_epfo_account rejects a foreign user with actor mcp');
select throws_ok(
  $$ select public.add_epfo_employment('a1000000-0000-4000-8000-000000000001', gen_random_uuid(), 'x', current_date, null, null, null, 'system') $$,
  'auth_mismatch', 'add_epfo_employment rejects a foreign user');
select throws_ok(
  $$ select public.end_epfo_employment('a1000000-0000-4000-8000-000000000001', gen_random_uuid(), current_date, 'system') $$,
  'auth_mismatch', 'end_epfo_employment rejects a foreign user');
select throws_ok(
  $$ select public.record_epfo_contribution('a1000000-0000-4000-8000-000000000001', gen_random_uuid(), gen_random_uuid(), null, 1, now(), null, null, 'mcp') $$,
  'auth_mismatch', 'record_epfo_contribution rejects a foreign user');
select throws_ok(
  $$ select public.correct_epfo_balance('a1000000-0000-4000-8000-000000000001', gen_random_uuid(), 1, 'x', now(), 'mcp') $$,
  'auth_mismatch', 'correct_epfo_balance rejects a foreign user');
select throws_ok(
  $$ select public.upsert_epfo_contribution_profile('a1000000-0000-4000-8000-000000000001', gen_random_uuid(), gen_random_uuid(), null, null, 1, null, null, null, current_date, 'spensa') $$,
  'auth_mismatch', 'upsert_epfo_contribution_profile rejects a foreign user');

select lives_ok(
  $$ select public.create_epfo_account('a1000000-0000-4000-8000-000000000002', 'own', 'INR', 100, now(), 'web') $$,
  'a user can still create their own EPFO account');

reset role;
set local role anon;
set local request.jwt.claim.sub = '';
select throws_ok(
  $$ select public.reserve_commitment_occurrence('a1000000-0000-4000-8000-000000000001', gen_random_uuid(), 1) $$,
  '42501', null, 'anon has no execute on reserve_commitment_occurrence');
select throws_ok(
  $$ select public.reserve_commitment_occurrence(null, gen_random_uuid(), 1) $$,
  '42501', null, 'anon cannot pass a null user id either');

-- A signed-in caller with a null or foreign user id.
reset role;
set local role authenticated;
set local request.jwt.claim.sub = 'a1000000-0000-4000-8000-000000000002';
select throws_ok(
  $$ select public.reserve_commitment_occurrence(null, gen_random_uuid(), 1) $$,
  'P0000', 'not_authorized', 'a null user id is rejected');
select throws_ok(
  $$ select public.reserve_commitment_occurrence('a1000000-0000-4000-8000-000000000001', gen_random_uuid(), 1) $$,
  'P0000', 'not_authorized', 'a foreign user id is rejected');

reset role;
select ok(
  (select prosrc ~* 'for update' from pg_proc where proname = 'pay_commitment_occurrence_atomic'),
  'commitment payment locks the occurrence row');

select * from finish();
rollback;
