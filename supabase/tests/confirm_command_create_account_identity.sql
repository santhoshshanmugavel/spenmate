-- pgTAP: confirm_command's createAccount branch — institution/last4 identity
-- enforcement (the MCP/Spensa createAccount identity-bypass fix).
--
-- Fix under test: supabase/migrations/20261226000001_fix_mcp_createaccount_identity_bypass.sql
--
-- Run (requires `npx supabase start` with migration 20261226000001 applied):
--   npx supabase test db supabase/tests/confirm_command_create_account_identity.sql
--   -- or --
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/confirm_command_create_account_identity.sql
--
-- STATUS AT TIME OF WRITING (round 3): NOT YET RUN. Local Docker/Supabase
-- was unresponsive (`docker info` produced no output) on all three attempts
-- to run this suite, so it remains BLOCKED, not verified — run it for real
-- as soon as Docker is healthy, before treating this fix as covered.
-- Identity is enforced through a BEFORE INSERT OR UPDATE OF type,
-- institution, last4 trigger (public.enforce_account_identity_contract()),
-- not a plain CHECK constraint -- re-read the migration's own header
-- comment for why that change was made (a CHECK would have made every
-- legacy row permanently un-editable the moment anyone touched an unrelated
-- field). Round 3 added G6d-G6j: the trigger's grandfather-exemption branch
-- was independently tightened (by a parallel DB/Security session, same
-- migration file) to reject a malformed non-NULL institution/last4 even on
-- an already-incomplete row, while still never forcing completion.
--
-- Conventions: synthetic fixtures only, fully rolled back (one outer
-- transaction, `rollback` at the end). Role switches use `set local role` +
-- `request.jwt.claims`, the same pattern as
-- supabase/tests/confirm_rpc_authenticated_attribution.sql and
-- supabase/tests/accounts_institution_last4.sql, so the privilege/RLS layer
-- runs exactly as it does behind PostgREST.
--
-- All calls go through the public, user-facing `confirm_command()` RPC —
-- never `confirm_command_pre_refund` directly — because
-- confirm_command_pre_refund has NO EXECUTE grants to any role (see
-- 20261210130000_lockdown_refund_cc_definer_routines.sql: "revoke all on
-- function ... confirm_command_pre_refund ... from public, anon,
-- authenticated, service_role"). It is reachable only through the
-- confirm_command -> confirm_command_pre_settlement -> confirm_command_pre_refund
-- delegation chain, which is also the only real production path: per
-- AGENTS.md §11, MCP cannot call confirm_command at all (service_role lost
-- EXECUTE on it in 20261215000007_confirm_command_authenticated_only.sql,
-- which this file's Section E independently re-verifies against the patched
-- branch) — a createAccount proposal from MCP/Spensa is always confirmed by
-- the authenticated web user. This file exercises exactly that path.
--
-- Sentinel UUIDs use the f9xxxxxx prefix to avoid colliding with other test
-- files (which use f0…f8).
--
-- Coverage:
--   A  Valid bank account — leading-zero last4 ('0042') preserved as text
--   B  Valid credit_card account
--   C  Missing/malformed institution or last4 for bank/credit_card (11 cases):
--      each raises invalid_account_identity, leaves no partial account row,
--      and rolls the confirmation back to 'pending' (not stuck 'confirmed'
--      with nothing created)
--   D  cash/investment/epfo: no identity required, columns stored NULL
--   E  A different authenticated user cannot confirm another user's
--      proposal (not_authorized) — existing invariant, re-verified against
--      the patched branch
--   F  Replay: confirming the same confirmation id twice does not create a
--      duplicate account
--   G  The enforce_account_identity_contract() trigger — both its INSERT
--      branch (bank/credit_card must be valid; cash/investment/epfo
--      unaffected; the btrim boundary on the 100-char institution limit)
--      and its UPDATE branch's "never force completion of an already-
--      grandfathered row, but never let it accept a malformed value either,
--      and never let a previously-valid row be corrupted" rule, including a
--      direct comparison of a valid-identity row vs. a genuine pre-migration
--      legacy row under the same unrelated-field-only edit, and a
--      defensive-only type-change-into-bank probe (no real code path can
--      change accounts.type today).

begin;
create extension if not exists pgtap with schema extensions;
select plan(93);

-- ── Fixtures ────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('f9000000-0000-4000-8000-000000000001', 'a-createaccount-identity@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('f9000000-0000-4000-8000-000000000002', 'b-createaccount-identity@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

-- ── A. Valid bank account — leading-zero last4 preserved as text ─────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'f9100000-0000-4000-8000-000000000001',
  'f9000000-0000-4000-8000-000000000001',
  'mcp', 'createAccount',
  jsonb_build_object(
    'name', 'A1 Valid Bank', 'type', 'bank', 'currency', 'INR',
    'balanceMinor', 500000, 'institution', 'HDFC Bank', 'last4', '0042'
  ),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);

set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');

select lives_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000001'::uuid, 'mcp'::audit_actor);
$$, 'A1 valid bank proposal with institution + last4 confirms without error');

reset role;

select is(
  (select institution from public.accounts where user_id = 'f9000000-0000-4000-8000-000000000001' and name = 'A1 Valid Bank'),
  'HDFC Bank',
  'A2 created bank account has institution = ''HDFC Bank''');

select is(
  (select last4 from public.accounts where user_id = 'f9000000-0000-4000-8000-000000000001' and name = 'A1 Valid Bank'),
  '0042',
  'A3 created bank account last4 = ''0042'' -- leading zero preserved as text, not integer-cast');

select is(
  (select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000001'),
  'confirmed'::confirmation_status,
  'A4 confirmation status is ''confirmed'' after a successful create');

select is(
  (select type::text from public.accounts where user_id = 'f9000000-0000-4000-8000-000000000001' and name = 'A1 Valid Bank'),
  'bank',
  'A5 created account has type = ''bank''');

-- ── B. Valid credit_card account ──────────────────────────────────────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'f9100000-0000-4000-8000-000000000002',
  'f9000000-0000-4000-8000-000000000001',
  'mcp', 'createAccount',
  jsonb_build_object(
    'name', 'B1 Valid Card', 'type', 'credit_card', 'currency', 'INR',
    'creditLimitMinor', 100000, 'creditUsedMinor', 25000,
    'institution', 'ICICI Bank', 'last4', '7777'
  ),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);

set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');

select lives_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000002'::uuid, 'mcp'::audit_actor);
$$, 'B1 valid credit_card proposal with institution + last4 confirms without error');

reset role;

select is(
  (select institution from public.accounts where user_id = 'f9000000-0000-4000-8000-000000000001' and name = 'B1 Valid Card'),
  'ICICI Bank',
  'B2 created credit_card account has institution = ''ICICI Bank''');

select is(
  (select last4 from public.accounts where user_id = 'f9000000-0000-4000-8000-000000000001' and name = 'B1 Valid Card'),
  '7777',
  'B3 created credit_card account last4 = ''7777''');

select is(
  (select type::text from public.accounts where user_id = 'f9000000-0000-4000-8000-000000000001' and name = 'B1 Valid Card'),
  'credit_card',
  'B4 created account has type = ''credit_card''');

-- ── C. Missing/malformed institution or last4 (11 cases) ─────────────────
-- Each case: throws invalid_account_identity, inserts nothing, and leaves
-- the confirmation 'pending' (proving the whole statement -- including the
-- earlier `update pending_confirmations set status='confirmed'` -- rolled
-- back together, not just the account insert).

-- C1: bank, institution key entirely absent
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000003', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'C1 Bad Bank', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'last4', '1234'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000003'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'invalid_account_identity', 'C1 bank with institution key absent raises invalid_account_identity');
reset role;
select is((select count(*)::int from public.accounts where name = 'C1 Bad Bank'), 0, 'C1 no account row inserted');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000003'), 'pending'::confirmation_status, 'C1 confirmation rolled back to pending');

-- C2: bank, last4 key entirely absent
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000004', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'C2 Bad Bank', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'institution', 'HDFC Bank'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000004'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'invalid_account_identity', 'C2 bank with last4 key absent raises invalid_account_identity');
reset role;
select is((select count(*)::int from public.accounts where name = 'C2 Bad Bank'), 0, 'C2 no account row inserted');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000004'), 'pending'::confirmation_status, 'C2 confirmation rolled back to pending');

-- C3: bank, institution = '' (empty string)
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000005', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'C3 Bad Bank', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'institution', '', 'last4', '1234'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000005'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'invalid_account_identity', 'C3 bank with institution = '''' raises invalid_account_identity');
reset role;
select is((select count(*)::int from public.accounts where name = 'C3 Bad Bank'), 0, 'C3 no account row inserted');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000005'), 'pending'::confirmation_status, 'C3 confirmation rolled back to pending');

-- C4: bank, institution = '   ' (whitespace-only)
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000006', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'C4 Bad Bank', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'institution', '   ', 'last4', '1234'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000006'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'invalid_account_identity', 'C4 bank with whitespace-only institution raises invalid_account_identity');
reset role;
select is((select count(*)::int from public.accounts where name = 'C4 Bad Bank'), 0, 'C4 no account row inserted');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000006'), 'pending'::confirmation_status, 'C4 confirmation rolled back to pending');

-- C5: bank, institution > 100 chars
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000007', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'C5 Bad Bank', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'institution', repeat('A', 101), 'last4', '1234'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000007'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'invalid_account_identity', 'C5 bank with 101-char institution raises invalid_account_identity');
reset role;
select is((select count(*)::int from public.accounts where name = 'C5 Bad Bank'), 0, 'C5 no account row inserted');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000007'), 'pending'::confirmation_status, 'C5 confirmation rolled back to pending');

-- C6: bank, last4 contains a letter
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000008', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'C6 Bad Bank', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'institution', 'HDFC Bank', 'last4', '12ab'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000008'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'invalid_account_identity', 'C6 bank with last4 = ''12ab'' (letters) raises invalid_account_identity');
reset role;
select is((select count(*)::int from public.accounts where name = 'C6 Bad Bank'), 0, 'C6 no account row inserted');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000008'), 'pending'::confirmation_status, 'C6 confirmation rolled back to pending');

-- C7: bank, last4 = 3 digits
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000009', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'C7 Bad Bank', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'institution', 'HDFC Bank', 'last4', '123'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000009'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'invalid_account_identity', 'C7 bank with last4 = ''123'' (3 digits) raises invalid_account_identity');
reset role;
select is((select count(*)::int from public.accounts where name = 'C7 Bad Bank'), 0, 'C7 no account row inserted');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000009'), 'pending'::confirmation_status, 'C7 confirmation rolled back to pending');

-- C8: bank, last4 = 5 digits
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000010', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'C8 Bad Bank', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'institution', 'HDFC Bank', 'last4', '12345'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000010'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'invalid_account_identity', 'C8 bank with last4 = ''12345'' (5 digits) raises invalid_account_identity');
reset role;
select is((select count(*)::int from public.accounts where name = 'C8 Bad Bank'), 0, 'C8 no account row inserted');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000010'), 'pending'::confirmation_status, 'C8 confirmation rolled back to pending');

-- C9: bank, last4 with leading whitespace
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000011', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'C9 Bad Bank', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'institution', 'HDFC Bank', 'last4', ' 1234'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000011'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'invalid_account_identity', 'C9 bank with whitespace-padded last4 (''<space>1234'') raises invalid_account_identity');
reset role;
select is((select count(*)::int from public.accounts where name = 'C9 Bad Bank'), 0, 'C9 no account row inserted');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000011'), 'pending'::confirmation_status, 'C9 confirmation rolled back to pending');

-- C10: bank, last4 = Unicode full-width digit lookalikes (not ASCII 0-9)
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000012', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'C10 Bad Bank', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'institution', 'HDFC Bank', 'last4', '１２３４'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000012'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'invalid_account_identity', 'C10 bank with Unicode full-width digits (１２３４) raises invalid_account_identity -- SQL [0-9] is ASCII-only');
reset role;
select is((select count(*)::int from public.accounts where name = 'C10 Bad Bank'), 0, 'C10 no account row inserted');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000012'), 'pending'::confirmation_status, 'C10 confirmation rolled back to pending');

-- C11: credit_card, last4 key entirely absent (institution + credit fields all valid,
-- isolating the identity check from the pre-existing credit-fields check)
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000013', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'C11 Bad Card', 'type', 'credit_card', 'currency', 'INR',
    'creditLimitMinor', 100000, 'creditUsedMinor', 0, 'institution', 'ICICI Bank'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000013'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'invalid_account_identity', 'C11 credit_card with last4 key absent raises invalid_account_identity');
reset role;
select is((select count(*)::int from public.accounts where name = 'C11 Bad Card'), 0, 'C11 no account row inserted');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000013'), 'pending'::confirmation_status, 'C11 confirmation rolled back to pending');

-- ── D. cash/investment/epfo — no identity required, stored NULL ──────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000014', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'D1 Valid Cash', 'type', 'cash', 'currency', 'INR', 'balanceMinor', 1000),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000014'::uuid, 'mcp'::audit_actor);
$$, 'D1 cash account with no institution/last4 confirms without error');
reset role;
select is((select institution from public.accounts where name = 'D1 Valid Cash'), null::text, 'D1 cash account institution is NULL');
select is((select last4 from public.accounts where name = 'D1 Valid Cash'), null::text, 'D1 cash account last4 is NULL');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000015', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'D2 Valid Investment', 'type', 'investment', 'currency', 'INR', 'marketValueMinor', 1000000),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000015'::uuid, 'mcp'::audit_actor);
$$, 'D2 investment account with no institution/last4 confirms without error');
reset role;
select is((select institution from public.accounts where name = 'D2 Valid Investment'), null::text, 'D2 investment account institution is NULL');
select is((select last4 from public.accounts where name = 'D2 Valid Investment'), null::text, 'D2 investment account last4 is NULL');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000016', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'D3 Valid EPFO', 'type', 'epfo', 'currency', 'INR', 'balanceMinor', 0),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000016'::uuid, 'mcp'::audit_actor);
$$, 'D3 epfo account with no institution/last4 confirms without error');
reset role;
select is((select institution from public.accounts where name = 'D3 Valid EPFO'), null::text, 'D3 epfo account institution is NULL');
select is((select last4 from public.accounts where name = 'D3 Valid EPFO'), null::text, 'D3 epfo account last4 is NULL');

-- ── E. A different authenticated user cannot confirm another user's proposal ──

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000017', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'E1 Unauthorized Target', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'institution', 'HDFC Bank', 'last4', '1234'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');

set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000002'); -- user B, not the owner

select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000017'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'not_authorized', 'E1 a different authenticated user (B) confirming user A''s proposal raises not_authorized');

reset role;
select is((select count(*)::int from public.accounts where name = 'E1 Unauthorized Target'), 0, 'E2 no account created by the unauthorized attempt');
select is((select status from public.pending_confirmations where id = 'f9100000-0000-4000-8000-000000000017'), 'pending'::confirmation_status, 'E3 confirmation remains pending after the unauthorized attempt');

-- ── F. Replay: confirming the same confirmation id twice ─────────────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000018', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'createAccount',
  jsonb_build_object('name', 'F1 Replay Target', 'type', 'bank', 'currency', 'INR', 'balanceMinor', 1000, 'institution', 'HDFC Bank', 'last4', '5555'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');

set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');

select lives_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000018'::uuid, 'mcp'::audit_actor);
$$, 'F1 first confirm of the replay target succeeds');

reset role;
select is((select count(*)::int from public.accounts where name = 'F1 Replay Target'), 1, 'F2 exactly one account exists after the first confirm');

set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');

select throws_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000018'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'confirmation_not_pending', 'F3 confirming the same id a second time fails (already confirmed), not a silent no-op');

reset role;
select is((select count(*)::int from public.accounts where name = 'F1 Replay Target'), 1, 'F4 still exactly one account after the replay attempt -- no duplicate created');

-- ── G. enforce_account_identity_contract() trigger ───────────────────────
--
-- The migration replaced a plain CHECK constraint with a
-- `BEFORE INSERT OR UPDATE OF type, institution, last4` trigger. Two
-- consequences drive this whole section:
--
--   1. Postgres's "UPDATE OF <column list>" trigger semantics mean the
--      trigger simply does not fire for an UPDATE whose SET clause never
--      mentions type/institution/last4 -- regardless of what those columns
--      currently hold. An UPDATE that only touches e.g. `name` is invisible
--      to this trigger, full stop (G3, G5).
--   2. When the trigger DOES fire on an UPDATE, it distinguishes OLD state:
--      a row that was already an incomplete bank/credit_card (grandfathered
--      legacy data) is never forced to complete its identity -- leaving
--      institution/last4 NULL, or supplying only one of the two, still
--      succeeds (G6, G6h-G6j) -- but any value it DOES actively supply for
--      institution or last4 must still be well-formed: a malformed non-NULL
--      value is rejected even on a grandfathered row (G6d-G6g), so the
--      exemption cannot be used to write garbage into an already-incomplete
--      row. A row that had a VALID identity is held to the INSERT bar -- it
--      can be completed/left alone, but never corrupted (G4, G8).
--
-- To synthesize a genuine pre-migration-style legacy row (NULL
-- institution/last4 on a bank account), the local test database has no such
-- history to draw on, and a normal INSERT today would itself be rejected by
-- the trigger's own INSERT branch. This file disables the trigger for one
-- fixture INSERT, then re-enables it -- the simplest of the options the
-- task offered (vs. inserting as 'cash' then flipping `type`, or a
-- superuser bypass), and it maps directly onto "this row predates the
-- trigger's existence" without inventing any new mechanism. All of this DDL
-- is local to this file's own transaction and rolled back at the end.

-- Flush the deferred require_credit_limit_owner_after_account_write_trigger
-- (DEFERRABLE INITIALLY DEFERRED on public.accounts) queued by this file's
-- earlier account inserts/updates -- ALTER TABLE rejects a table with
-- pending trigger events. None of the accounts touched so far are
-- credit_card, so firing it now is a no-op.
set constraints all immediate;

alter table public.accounts disable trigger enforce_account_identity_contract_on_account;

insert into public.accounts (id, user_id, type, name, currency, balance_minor)
values ('f9200000-0000-4000-8000-000000000001', 'f9000000-0000-4000-8000-000000000001',
  'bank', 'G Legacy Bank (pre-migration)', 'INR', 300000);

alter table public.accounts enable trigger enforce_account_identity_contract_on_account;

-- G1: fixture sanity -- the synthesized legacy row really has NULL identity
select is((select institution from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'), null::text, 'G1 legacy fixture has NULL institution');
select is((select last4 from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'), null::text, 'G1 legacy fixture has NULL last4');

-- G2: the legacy row is still readable by its owner (SELECT never fires this trigger)
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select lives_ok($$
  select name from public.accounts where id = 'f9200000-0000-4000-8000-000000000001';
$$, 'G2a owner can still SELECT the legacy row');
select is(
  (select name from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'),
  'G Legacy Bank (pre-migration)',
  'G2b legacy row name reads back correctly');
reset role;

-- A dedicated, separate account with a genuinely VALID identity, used only
-- by G3/G4 so corrupting it can't be confused with the legacy-row fixture.
insert into public.accounts (id, user_id, type, name, currency, balance_minor, institution, last4)
values ('f9200000-0000-4000-8000-000000000002', 'f9000000-0000-4000-8000-000000000001',
  'bank', 'G3 Valid Bank For Corruption Test', 'INR', 100000, 'HDFC Bank', '1234');

-- G3: Postgres "UPDATE OF type, institution, last4" semantics -- an UPDATE
-- whose SET clause never references any of those three columns does not
-- fire the trigger at all, so it succeeds exactly like an ordinary metadata
-- edit, independent of the row's identity state.
select lives_ok($$
  update public.accounts set name = 'G3 Renamed, Identity Untouched' where id = 'f9200000-0000-4000-8000-000000000002';
$$, 'G3 a name-only UPDATE on a valid-identity row succeeds -- the trigger does not fire (institution/last4/type not in the SET clause)');
select is(
  (select name from public.accounts where id = 'f9200000-0000-4000-8000-000000000002'),
  'G3 Renamed, Identity Untouched',
  'G3b the name-only update persisted');

-- G4: explicitly SET institution = NULL on that same valid-identity row --
-- this DOES reference institution, so the trigger fires; OLD identity was
-- valid, so the previously-valid row may not be corrupted.
select throws_ok($$
  update public.accounts set institution = null where id = 'f9200000-0000-4000-8000-000000000002';
$$, 'P0001', 'invalid_account_identity', 'G4 explicitly nulling institution on a previously-valid row raises invalid_account_identity (cannot corrupt a valid identity)');
select is(
  (select institution from public.accounts where id = 'f9200000-0000-4000-8000-000000000002'),
  'HDFC Bank',
  'G4b institution is unchanged after the rejected corruption attempt');

-- G5: back to the legacy row (NULL institution/last4). A name-only UPDATE
-- via confirm_command's updateAccount branch -- that branch's SET clause
-- never references institution/last4/type either, so the trigger does not
-- fire, confirming ordinary edits to a legacy row work end-to-end through
-- the real RPC, not just via a raw SQL UPDATE.
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values ('f9100000-0000-4000-8000-000000000019', 'f9000000-0000-4000-8000-000000000001', 'mcp', 'updateAccount',
  jsonb_build_object('accountId', 'f9200000-0000-4000-8000-000000000001', 'name', 'G5 Renamed Via RPC'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes');
set local role authenticated;
select pg_temp.as_user('f9000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('f9000000-0000-4000-8000-000000000001'::uuid, 'f9100000-0000-4000-8000-000000000019'::uuid, 'mcp'::audit_actor);
$$, 'G5 renaming the legacy row via confirm_command''s updateAccount branch succeeds -- the trigger never fires for this branch');
reset role;
select is(
  (select name from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'),
  'G5 Renamed Via RPC',
  'G5b the legacy row''s new name persisted');

-- G6: an explicit, value-wise no-op `SET institution = NULL, last4 = NULL`
-- on the same legacy row -- this DOES reference those columns, so the
-- trigger fires; OLD identity was already incomplete (grandfathered), so it
-- is let through unconditionally even though NEW is still invalid.
select lives_ok($$
  update public.accounts set institution = null, last4 = null where id = 'f9200000-0000-4000-8000-000000000001';
$$, 'G6 an explicit no-op SET institution=NULL, last4=NULL on the legacy row succeeds -- grandfather exemption (OLD was already incomplete)');
select is((select institution from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'), null::text, 'G6b institution is still NULL (unchanged)');
select is((select last4 from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'), null::text, 'G6c last4 is still NULL (unchanged)');

-- G6d-G6g: the grandfather exemption is permissive about INCOMPLETENESS,
-- not about WELL-FORMEDNESS. The row is still grandfathered here (NULL/NULL
-- from G6), so a malformed non-NULL value actively supplied for institution
-- or last4 must still be rejected -- this is the tightened rule the DB/
-- Security implementer landed in the trigger body alongside this test round
-- (re-read fresh from the migration file, not assumed): "reject if
-- new.institution is non-null and malformed (empty after trim, or over 100
-- chars after trim), or if new.last4 is non-null and doesn't match
-- ^[0-9]{4}$" -- evaluated even inside the grandfather branch.
select throws_ok($$
  update public.accounts set institution = repeat('A', 150) where id = 'f9200000-0000-4000-8000-000000000001';
$$, 'P0001', 'invalid_account_identity', 'G6d a 150-char institution on an otherwise-grandfathered (NULL/NULL) legacy row is rejected -- malformed values are never let through, even when incomplete is fine');
select is((select institution from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'), null::text, 'G6e institution is still NULL after the rejected malformed-institution attempt');

select throws_ok($$
  update public.accounts set last4 = 'abcd' where id = 'f9200000-0000-4000-8000-000000000001';
$$, 'P0001', 'invalid_account_identity', 'G6f a malformed last4 (''abcd'') on the same grandfathered legacy row is rejected the same way');
select is((select last4 from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'), null::text, 'G6g last4 is still NULL after the rejected malformed-last4 attempt');

select lives_ok($$
  update public.accounts set institution = 'Valid Bank' where id = 'f9200000-0000-4000-8000-000000000001';
$$, 'G6h setting only institution (well-formed) on the grandfathered legacy row succeeds -- partial completion remains allowed, only malformed values are newly rejected');
select is((select institution from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'), 'Valid Bank', 'G6i institution persisted after the well-formed partial-completion update');
select is((select last4 from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'), null::text, 'G6j last4 is still NULL -- completion is not forced, institution/last4 remain independently optional while grandfathered');

-- G7: completing the legacy row's identity -- NEW is valid, so it succeeds
-- regardless of the grandfather rule (a valid NEW identity is always fine).
select lives_ok($$
  update public.accounts set institution = 'HDFC Bank', last4 = '1234' where id = 'f9200000-0000-4000-8000-000000000001';
$$, 'G7 completing the legacy row''s identity (institution + last4) succeeds');
select is((select institution from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'), 'HDFC Bank', 'G7b institution persisted after completion');
select is((select last4 from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'), '1234', 'G7c last4 persisted after completion');

-- G8: the row is no longer grandfathered -- OLD is now valid (per G7), so
-- trying to null institution again is treated like G4: rejected.
select throws_ok($$
  update public.accounts set institution = null where id = 'f9200000-0000-4000-8000-000000000001';
$$, 'P0001', 'invalid_account_identity', 'G8 once completed, the former legacy row can no longer be corrupted either -- OLD is now valid');
select is(
  (select institution from public.accounts where id = 'f9200000-0000-4000-8000-000000000001'),
  'HDFC Bank',
  'G8b institution is unchanged after the rejected post-completion corruption attempt');

-- G9 (defensive-only -- flagged as such per the task: no code path in this
-- codebase changes accounts.type today; neither confirm_command_pre_refund's
-- updateAccount branch nor accountsRepo.updateAccount submit a type column).
-- A type change INTO bank/credit_card from a type that never required
-- identity is treated like a fresh creation: OLD did not require identity
-- (v_old_requires_identity = false), so the grandfather branch does not
-- apply, and the row is held to the INSERT bar.
insert into public.accounts (id, user_id, type, name, currency, balance_minor)
values ('f9200000-0000-4000-8000-000000000003', 'f9000000-0000-4000-8000-000000000001',
  'cash', 'G9 Cash Becoming Bank (defensive probe)', 'INR', 100000);
select throws_ok($$
  update public.accounts set type = 'bank' where id = 'f9200000-0000-4000-8000-000000000003';
$$, 'P0001', 'invalid_account_identity', 'G9 (defensive-only, no real code path) changing type from cash to bank without a valid identity is rejected like a fresh creation');
select is(
  (select type::text from public.accounts where id = 'f9200000-0000-4000-8000-000000000003'),
  'cash',
  'G9b type is unchanged after the rejected defensive-probe type change');

-- ── G10-G13: the trigger's INSERT branch (replaces the old plain-CHECK ───
--      defense-in-depth coverage; same assertions, now against the trigger).

set local role service_role;
select throws_ok($$
  insert into public.accounts (user_id, type, name, currency, balance_minor)
  values ('f9000000-0000-4000-8000-000000000001', 'bank', 'G10 Raw Insert Bad Bank', 'INR', 100000);
$$, 'P0001', 'invalid_account_identity', 'G10 a raw service_role INSERT of a bank account with NULL institution/last4 is rejected by the trigger''s INSERT branch');
reset role;
select is((select count(*)::int from public.accounts where name = 'G10 Raw Insert Bad Bank'), 0, 'G10b no account row was inserted by the rejected raw INSERT');

set local role service_role;
select lives_ok($$
  insert into public.accounts (user_id, type, name, currency, balance_minor)
  values ('f9000000-0000-4000-8000-000000000001', 'cash', 'G11 Raw Insert Cash', 'INR', 100000);
$$, 'G11 a raw service_role INSERT of a cash account with NULL institution/last4 is unaffected by the trigger (type not in (''bank'',''credit_card''))');
reset role;
select is(
  (select institution from public.accounts where name = 'G11 Raw Insert Cash'),
  null::text,
  'G11b the cash account was inserted with institution = NULL as expected');

-- G12/G13: the btrim fix on the institution length check. An institution
-- padded with leading/trailing whitespace to a RAW length over 100 but a
-- TRIMMED length of exactly 100 must pass; one more trimmed character must
-- fail. Confirms length(btrim(new.institution)) <= 100, not length(new.institution).
set local role service_role;
select lives_ok($$
  insert into public.accounts (user_id, type, name, currency, balance_minor, institution, last4)
  values ('f9000000-0000-4000-8000-000000000001', 'bank', 'G12 Btrim Boundary Pass', 'INR', 100000,
    ' ' || repeat('A', 100) || ' ', '2468');
$$, 'G12 an institution with raw length 102 but btrim length exactly 100 passes -- confirms the length check trims before measuring');
reset role;
select is(
  (select institution from public.accounts where name = 'G12 Btrim Boundary Pass'),
  ' ' || repeat('A', 100) || ' ',
  'G12b the institution is stored with its raw whitespace padding intact -- the trigger trims only for the length check, never for storage');

set local role service_role;
select throws_ok($$
  insert into public.accounts (user_id, type, name, currency, balance_minor, institution, last4)
  values ('f9000000-0000-4000-8000-000000000001', 'bank', 'G13 Btrim Boundary Fail', 'INR', 100000,
    ' ' || repeat('A', 101) || ' ', '2469');
$$, 'P0001', 'invalid_account_identity', 'G13 one more trimmed character (btrim length 101) still fails -- the 100-char limit is enforced on the trimmed value, not relaxed by the fix');
reset role;
select is((select count(*)::int from public.accounts where name = 'G13 Btrim Boundary Fail'), 0, 'G13b no account row was inserted by the rejected raw INSERT');

select * from finish();
rollback;
