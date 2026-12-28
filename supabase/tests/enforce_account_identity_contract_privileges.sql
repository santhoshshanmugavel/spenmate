-- pgTAP: public.enforce_account_identity_contract() EXECUTE privilege
-- lockdown and no-regression proof for the trigger it backs.
--
-- Fix under test: supabase/migrations/20261227000009_revoke_enforce_account_identity_contract_execute.sql
--
-- Run (requires `npx supabase start` with migration 20261227000009 applied):
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/enforce_account_identity_contract_privileges.sql
--
-- Context: enforce_account_identity_contract() (added in
-- 20261226000001_fix_mcp_createaccount_identity_bypass.sql) previously kept
-- PostgreSQL's default PUBLIC/anon/authenticated/service_role EXECUTE
-- grants, unlike its sibling trigger functions on accounts-related tables
-- (protect_obligation_card_type, prevent_obligation_card_type_change),
-- which both explicitly revoke those grants right after creation. The
-- gap was proven non-exploitable before this fix (a `returns trigger`
-- function can never be invoked directly, with or without EXECUTE --
-- see the migration header for the live proof) -- this test exists to
-- lock the corrected, consistent privilege state in place and to prove
-- the revoke changes no trigger behavior whatsoever.
--
-- Conventions: synthetic fixtures only, fully rolled back (one outer
-- transaction, `rollback` at the end). Role switches use `set local role` +
-- `request.jwt.claims`, the same pattern as
-- supabase/tests/confirm_command_create_account_identity.sql.
--
-- Coverage:
--   P  proacl lockdown -- PUBLIC/anon/authenticated/service_role have no
--      EXECUTE on enforce_account_identity_contract(); postgres (owner)
--      still does.
--   D  Direct invocation is rejected for every role (including postgres),
--      proving the fix did not newly break anything that previously
--      worked -- direct invocation was never possible before this fix
--      either, it only fails one layer earlier now (permission denied,
--      sqlstate 42501, instead of the trigger-context barrier, sqlstate
--      0A000) for the three roles whose grant was just revoked.
--   T  No regression: the trigger still correctly rejects/accepts
--      INSERT/UPDATE, reusing the shape of A1-A3/G10 from
--      confirm_command_create_account_identity.sql, now run against the
--      locked-down function.

begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

-- ── P. proacl lockdown ────────────────────────────────────────────────────

select is(
  has_function_privilege('anon', 'public.enforce_account_identity_contract()', 'EXECUTE'),
  false,
  'P1 anon has no EXECUTE on enforce_account_identity_contract()');

select is(
  has_function_privilege('authenticated', 'public.enforce_account_identity_contract()', 'EXECUTE'),
  false,
  'P2 authenticated has no EXECUTE on enforce_account_identity_contract()');

select is(
  has_function_privilege('service_role', 'public.enforce_account_identity_contract()', 'EXECUTE'),
  false,
  'P3 service_role has no EXECUTE on enforce_account_identity_contract()');

select is(
  has_function_privilege('postgres', 'public.enforce_account_identity_contract()', 'EXECUTE'),
  true,
  'P4 postgres (owner) retains EXECUTE on enforce_account_identity_contract()');

-- ── D. Direct invocation is rejected for every role ──────────────────────
-- (it always was, even before this fix -- the "returns trigger" barrier
-- fires independently of EXECUTE grants; see the migration header. This
-- just re-confirms the behavior is unchanged post-fix, modulo which layer
-- rejects it.)

select throws_ok($$
  select public.enforce_account_identity_contract();
$$, '0A000', 'trigger functions can only be called as triggers',
  'D1 direct call as postgres (owner, still has EXECUTE) is rejected by the trigger-context barrier');

set local role anon;
select throws_ok($$
  select public.enforce_account_identity_contract();
$$, '42501', 'permission denied for function enforce_account_identity_contract',
  'D2 direct call as anon is rejected by permission denied (EXECUTE now revoked)');
reset role;

set local role authenticated;
select throws_ok($$
  select public.enforce_account_identity_contract();
$$, '42501', 'permission denied for function enforce_account_identity_contract',
  'D3 direct call as authenticated is rejected by permission denied (EXECUTE now revoked)');
reset role;

set local role service_role;
select throws_ok($$
  select public.enforce_account_identity_contract();
$$, '42501', 'permission denied for function enforce_account_identity_contract',
  'D4 direct call as service_role is rejected by permission denied (EXECUTE now revoked)');
reset role;

-- ── T. No regression: the trigger itself still fires correctly ──────────

insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values ('fa100000-0000-4000-8000-000000000001', 'enforce-identity-privs@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

-- T1 (mirrors G10): a raw service_role INSERT of a bank account with NULL
-- institution/last4 is still rejected by the trigger's INSERT branch.
set local role service_role;
select throws_ok($$
  insert into public.accounts (user_id, type, name, currency, balance_minor)
  values ('fa100000-0000-4000-8000-000000000001', 'bank', 'T1 Raw Insert Bad Bank', 'INR', 100000);
$$, 'P0001', 'invalid_account_identity', 'T1 a raw service_role INSERT of a bank account with NULL institution/last4 is still rejected post-revoke (no regression from G10)');
reset role;
select is((select count(*)::int from public.accounts where name = 'T1 Raw Insert Bad Bank'), 0, 'T1b no account row was inserted by the rejected raw INSERT');

-- T2 (mirrors A1/A2/A3): a valid bank account proposal, confirmed through
-- the real confirm_command() RPC as an authenticated user, still succeeds
-- end-to-end and stores institution/last4 correctly post-revoke.
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fa200000-0000-4000-8000-000000000001',
  'fa100000-0000-4000-8000-000000000001',
  'mcp', 'createAccount',
  jsonb_build_object(
    'name', 'T2 Valid Bank', 'type', 'bank', 'currency', 'INR',
    'balanceMinor', 500000, 'institution', 'HDFC Bank', 'last4', '0099'
  ),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fa100000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fa100000-0000-4000-8000-000000000001'::uuid, 'fa200000-0000-4000-8000-000000000001'::uuid, 'mcp'::audit_actor);
$$, 'T2 a valid bank createAccount proposal still confirms without error post-revoke (no regression from A1)');
reset role;
select is(
  (select institution from public.accounts where name = 'T2 Valid Bank'),
  'HDFC Bank',
  'T2b institution still stored correctly post-revoke (no regression from A2)');

select * from finish();
rollback;
