-- pgTAP: MCP confirmation source authorization bypass for
-- 'transfer' / 'updateProfile' / 'updatePrivacyMode'.
--
-- Fix under test: supabase/migrations/20261227000002_mcp_confirmation_source_authorization.sql
--
-- Run (requires `npx supabase start` with migration 20261227000002 applied):
--   npx supabase test db supabase/tests/mcp_confirmation_source_authorization.sql
--   -- or --
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/mcp_confirmation_source_authorization.sql
--
-- STATUS AT TIME OF WRITING: NOT YET RUN. Docker/local Supabase has been
-- unavailable every round of this engagement; this file (and the migration
-- it exercises) has not been applied or executed anywhere. Every splice this
-- migration performs was independently simulated against the exact live
-- function bodies (extracted from supabase/migrations/20261210130000 and
-- 20261226000001) outside Postgres before this file was written, but that is
-- static-text verification, not a substitute for actually running this
-- suite the moment Docker is healthy.
--
-- Conventions: synthetic fixtures only, fully rolled back (one outer
-- transaction, `rollback` at the end). Role switches use `set local role` +
-- `request.jwt.claims` via a pg_temp.as_user() helper, the same pattern as
-- supabase/tests/confirm_command_create_account_identity.sql,
-- supabase/tests/confirm_rpc_authenticated_attribution.sql, and
-- supabase/tests/accounts_institution_last4.sql, so the privilege/RLS layer
-- runs exactly as it does behind PostgREST. All calls go through the public,
-- user-facing confirm_command() RPC -- never confirm_command_pre_refund or
-- confirm_command_pre_settlement directly, since both have NO EXECUTE grants
-- to any role (20261210130000_lockdown_refund_cc_definer_routines.sql) and
-- are reachable only through confirm_command's own internal delegation --
-- exactly the one real production path (confirm_command is EXECUTE-granted
-- to `authenticated`; MCP's own server uses a service-role client and lost
-- EXECUTE on confirm_command in 20261215000007, so in production a stored
-- MCP-sourced proposal is always confirmed by the authenticated web user,
-- not by the MCP process itself -- which is exactly why `source`, not the
-- caller's `actor`, must be the authorization signal).
--
-- Sentinel UUIDs use the fa prefix (f0-f9 are already used by other test
-- files; verified via `grep -rhoE "'[0-9a-f]{8}-0000-4000-8000" *.sql` across
-- this directory before picking fa).
--
-- NOTE ON A PRE-EXISTING, UNRELATED SCHEMA MISMATCH FOUND WHILE BUILDING
-- THIS FILE'S FIXTURES: confirm_command_pre_refund's live 'createGoal' and
-- 'updateGoal' branches insert/update goals.target_minor, goals.currency,
-- goals.icon_emoji, and goals.notes -- none of which exist on the real
-- `goals` table (supabase/migrations/20260825043723_core_tables.sql defines
-- target_amount_minor not null, funding_account_id not null, saved_amount_minor,
-- status, term -- confirmed by grepping every migration for any `alter table
-- ... goals` that could have added those columns: only RLS enable
-- (20260825043725) and `term` (20260910000001) exist). This looks like it
-- would raise a "column does not exist" error for every real createGoal/
-- updateGoal confirmation today, entirely independent of the fix under test
-- here. It is OUT OF SCOPE for this migration and is not fixed by it --
-- flagged for separate follow-up. Section C below therefore uses
-- 'archiveGoal' (which only touches goals.status/updated_at, both
-- confirmed-real columns) as its goal-type non-regression case instead of
-- 'createGoal', so this suite's own correctness does not depend on that
-- separate, unverified bug.
--
-- Coverage:
--   A  (comment only) what the pre-fix behavior was and how it is evidenced
--   B  MCP-sourced 'transfer' / 'updateProfile' / 'updatePrivacyMode',
--      confirmed through the generic confirm_command RPC, now raise the new
--      exceptions, leave the proposal 'pending' (not burned), and make no
--      financial/profile change
--   C  Every other command type, MCP-sourced, confirmed through the same
--      generic RPC, is unaffected: createTransaction, createAccount,
--      archiveGoal all still succeed exactly as before
--   D  The same three restricted command types, sourced from 'spensa' or
--      'web' instead of 'mcp', still succeed through the generic RPC --
--      only source = 'mcp' is restricted
--   E  By inspection (not execution): approve_mcp_transfer and
--      confirm_approved_mcp_transfer, the dedicated MCP transfer approval
--      pair, are untouched by this migration

begin;
create extension if not exists pgtap with schema extensions;
select plan(34);

-- ── Fixtures ────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('fa000000-0000-4000-8000-000000000001', 'u1-mcp-source-authz@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

-- handle_new_user() already inserted a default profiles row via the
-- on_auth_user_created trigger fired by the auth.users insert above;
-- update it in place rather than inserting a second row.
update public.profiles
set display_name = 'Original Name', privacy_mode_enabled = true
where user_id = 'fa000000-0000-4000-8000-000000000001';

insert into public.accounts (id, user_id, type, name, currency, balance_minor)
values
  ('fa100000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000001', 'cash', 'B/C From Cash', 'INR', 100000),
  ('fa100000-0000-4000-8000-000000000002', 'fa000000-0000-4000-8000-000000000001', 'cash', 'B To Cash', 'INR', 50000),
  ('fa100000-0000-4000-8000-000000000003', 'fa000000-0000-4000-8000-000000000001', 'cash', 'D From Cash', 'INR', 70000),
  ('fa100000-0000-4000-8000-000000000004', 'fa000000-0000-4000-8000-000000000001', 'cash', 'D To Cash', 'INR', 30000);

insert into public.categories (id, user_id, name)
values ('fa200000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000001', 'MCP Authz Test Category');

insert into public.goals (id, user_id, name, target_amount_minor, funding_account_id)
values ('fa300000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000001', 'C Archive Goal', 100000, 'fa100000-0000-4000-8000-000000000001');

-- ── A. What the pre-fix behavior was (documented, not re-executed) ───────
-- Before 20261227000002, confirm_command's inline 'transfer' branch (added
-- by 20261210130000) called public.transfer(...) immediately after its own
-- status/expiry checks, with no read of proposal.source at all. An
-- MCP-sourced transfer proposal confirmed through confirm_command would have
-- proceeded exactly like Section D1 below (lives_ok, both legs posted) --
-- with NONE of approve_mcp_transfer/confirm_approved_mcp_transfer's session
-- binding, 5-minute approval window, payload-unchanged check, or Privacy
-- Mode block. Separately, confirm_command_pre_refund's 'updateProfile' and
-- 'updatePrivacyMode' branches never read v_confirmation.source either, so
-- an MCP-sourced proposal of either type confirmed through confirm_command
-- would also have proceeded exactly like Sections D2/D3. This is also
-- already reproduced at the TypeScript layer by the "BYPASS" tests in
-- packages/domain/application/src/commands/confirmation.test.ts (search for
-- "BYPASS:" in that file), which assert the one production caller,
-- apps/web/app/spensa/actions.ts's confirmCommandAction, hardcodes
-- actor: "spensa" regardless of a proposal's real stored source, skipping
-- every actor === "mcp" gate in confirmCommand(). Sections B vs D below are
-- this same before/after contrast enforced at the database layer: identical
-- payload shapes, differing only in `source`.

-- ── B. MCP-sourced restricted types are now rejected ──────────────────────

-- B1: transfer, source = 'mcp'
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fa400000-0000-4000-8000-000000000001',
  'fa000000-0000-4000-8000-000000000001',
  'mcp', 'transfer',
  jsonb_build_object(
    'fromAccountId', 'fa100000-0000-4000-8000-000000000001',
    'toAccountId', 'fa100000-0000-4000-8000-000000000002',
    'amountMinor', 10000, 'occurredAt', '2026-12-27T10:00:00+05:30'
  ),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fa000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fa000000-0000-4000-8000-000000000001'::uuid, 'fa400000-0000-4000-8000-000000000001'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'mcp_confirmation_requires_dedicated_approval', 'B1 MCP-sourced transfer via generic confirm_command raises mcp_confirmation_requires_dedicated_approval');
reset role;
select is((select status from public.pending_confirmations where id = 'fa400000-0000-4000-8000-000000000001'), 'pending'::confirmation_status, 'B1b the rejected transfer proposal stays pending, not burned -- the legitimate approve_mcp_transfer path remains usable');
select is((select balance_minor from public.accounts where id = 'fa100000-0000-4000-8000-000000000001'), 100000::bigint, 'B1c from-account balance is untouched by the blocked transfer');
select is((select balance_minor from public.accounts where id = 'fa100000-0000-4000-8000-000000000002'), 50000::bigint, 'B1d to-account balance is untouched by the blocked transfer');

-- B2: updateProfile, source = 'mcp'
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fa400000-0000-4000-8000-000000000002',
  'fa000000-0000-4000-8000-000000000001',
  'mcp', 'updateProfile',
  jsonb_build_object('displayName', 'Hacked By MCP'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fa000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fa000000-0000-4000-8000-000000000001'::uuid, 'fa400000-0000-4000-8000-000000000002'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'mcp_confirmation_not_allowed', 'B2 MCP-sourced updateProfile via generic confirm_command raises mcp_confirmation_not_allowed');
reset role;
select is((select status from public.pending_confirmations where id = 'fa400000-0000-4000-8000-000000000002'), 'pending'::confirmation_status, 'B2b the rejected updateProfile proposal stays pending');
select is((select display_name from public.profiles where user_id = 'fa000000-0000-4000-8000-000000000001'), 'Original Name', 'B2c display_name is untouched by the blocked updateProfile');

-- B3: updatePrivacyMode, source = 'mcp'
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fa400000-0000-4000-8000-000000000003',
  'fa000000-0000-4000-8000-000000000001',
  'mcp', 'updatePrivacyMode',
  jsonb_build_object('enabled', false),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fa000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fa000000-0000-4000-8000-000000000001'::uuid, 'fa400000-0000-4000-8000-000000000003'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'mcp_confirmation_not_allowed', 'B3 MCP-sourced updatePrivacyMode via generic confirm_command raises mcp_confirmation_not_allowed');
reset role;
select is((select status from public.pending_confirmations where id = 'fa400000-0000-4000-8000-000000000003'), 'pending'::confirmation_status, 'B3b the rejected updatePrivacyMode proposal stays pending');
select is((select privacy_mode_enabled from public.profiles where user_id = 'fa000000-0000-4000-8000-000000000001'), true, 'B3c privacy_mode_enabled is untouched (still true) by the blocked updatePrivacyMode attempt');

-- ── C. Every other command type, MCP-sourced, is unaffected ──────────────

-- C1: createTransaction, source = 'mcp' -- still succeeds
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fa400000-0000-4000-8000-000000000004',
  'fa000000-0000-4000-8000-000000000001',
  'mcp', 'createTransaction',
  jsonb_build_object(
    'accountId', 'fa100000-0000-4000-8000-000000000001', 'type', 'expense',
    'amountMinor', 5000, 'categoryId', 'fa200000-0000-4000-8000-000000000001',
    'occurredAt', '2026-12-27T11:00:00+05:30', 'merchant', 'C1 Test Merchant'
  ),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fa000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fa000000-0000-4000-8000-000000000001'::uuid, 'fa400000-0000-4000-8000-000000000004'::uuid, 'mcp'::audit_actor);
$$, 'C1 MCP-sourced createTransaction via generic confirm_command still succeeds (non-regression)');
reset role;
select is((select count(*)::int from public.transactions where account_id = 'fa100000-0000-4000-8000-000000000001' and merchant = 'C1 Test Merchant'), 1, 'C1b the expense transaction was created');
select is((select balance_minor from public.accounts where id = 'fa100000-0000-4000-8000-000000000001'), 95000::bigint, 'C1c the account balance was debited by the expense');
select is((select status from public.pending_confirmations where id = 'fa400000-0000-4000-8000-000000000004'), 'confirmed'::confirmation_status, 'C1d confirmation status is confirmed');

-- C2: createAccount, source = 'mcp' -- still succeeds
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fa400000-0000-4000-8000-000000000005',
  'fa000000-0000-4000-8000-000000000001',
  'mcp', 'createAccount',
  jsonb_build_object('name', 'C2 MCP New Cash', 'type', 'cash', 'currency', 'INR', 'balanceMinor', 20000),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fa000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fa000000-0000-4000-8000-000000000001'::uuid, 'fa400000-0000-4000-8000-000000000005'::uuid, 'mcp'::audit_actor);
$$, 'C2 MCP-sourced createAccount via generic confirm_command still succeeds (non-regression)');
reset role;
select is((select type::text from public.accounts where user_id = 'fa000000-0000-4000-8000-000000000001' and name = 'C2 MCP New Cash'), 'cash', 'C2b the cash account was created');
select is((select status from public.pending_confirmations where id = 'fa400000-0000-4000-8000-000000000005'), 'confirmed'::confirmation_status, 'C2c confirmation status is confirmed');

-- C3: archiveGoal, source = 'mcp' -- still succeeds (goal-type command; see
-- the fixtures note above on why archiveGoal rather than createGoal)
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fa400000-0000-4000-8000-000000000006',
  'fa000000-0000-4000-8000-000000000001',
  'mcp', 'archiveGoal',
  jsonb_build_object('goalId', 'fa300000-0000-4000-8000-000000000001'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fa000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fa000000-0000-4000-8000-000000000001'::uuid, 'fa400000-0000-4000-8000-000000000006'::uuid, 'mcp'::audit_actor);
$$, 'C3 MCP-sourced archiveGoal via generic confirm_command still succeeds (non-regression)');
reset role;
select is((select status::text from public.goals where id = 'fa300000-0000-4000-8000-000000000001'), 'archived', 'C3b the goal was archived');
select is((select status from public.pending_confirmations where id = 'fa400000-0000-4000-8000-000000000006'), 'confirmed'::confirmation_status, 'C3c confirmation status is confirmed');

-- ── D. The same three restricted types, from 'spensa'/'web', still succeed ─

-- D1: transfer, source = 'spensa' -- only source = 'mcp' is restricted
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fa400000-0000-4000-8000-000000000007',
  'fa000000-0000-4000-8000-000000000001',
  'spensa', 'transfer',
  jsonb_build_object(
    'fromAccountId', 'fa100000-0000-4000-8000-000000000003',
    'toAccountId', 'fa100000-0000-4000-8000-000000000004',
    'amountMinor', 8000, 'occurredAt', '2026-12-27T12:00:00+05:30'
  ),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fa000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fa000000-0000-4000-8000-000000000001'::uuid, 'fa400000-0000-4000-8000-000000000007'::uuid, 'spensa'::audit_actor);
$$, 'D1 spensa-sourced transfer via generic confirm_command still succeeds');
reset role;
select is((select balance_minor from public.accounts where id = 'fa100000-0000-4000-8000-000000000003'), 62000::bigint, 'D1b from-account was debited by the spensa-sourced transfer');
select is((select balance_minor from public.accounts where id = 'fa100000-0000-4000-8000-000000000004'), 38000::bigint, 'D1c to-account was credited by the spensa-sourced transfer');
select is((select status from public.pending_confirmations where id = 'fa400000-0000-4000-8000-000000000007'), 'confirmed'::confirmation_status, 'D1d confirmation status is confirmed');

-- D2: updateProfile, source = 'web'
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fa400000-0000-4000-8000-000000000008',
  'fa000000-0000-4000-8000-000000000001',
  'web', 'updateProfile',
  jsonb_build_object('displayName', 'Updated By Web'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fa000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fa000000-0000-4000-8000-000000000001'::uuid, 'fa400000-0000-4000-8000-000000000008'::uuid, 'web'::audit_actor);
$$, 'D2 web-sourced updateProfile via generic confirm_command still succeeds');
reset role;
select is((select display_name from public.profiles where user_id = 'fa000000-0000-4000-8000-000000000001'), 'Updated By Web', 'D2b display_name was updated by the web-sourced proposal');
select is((select status from public.pending_confirmations where id = 'fa400000-0000-4000-8000-000000000008'), 'confirmed'::confirmation_status, 'D2c confirmation status is confirmed');

-- D3: updatePrivacyMode, source = 'spensa'
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fa400000-0000-4000-8000-000000000009',
  'fa000000-0000-4000-8000-000000000001',
  'spensa', 'updatePrivacyMode',
  jsonb_build_object('enabled', false),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fa000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fa000000-0000-4000-8000-000000000001'::uuid, 'fa400000-0000-4000-8000-000000000009'::uuid, 'spensa'::audit_actor);
$$, 'D3 spensa-sourced updatePrivacyMode via generic confirm_command still succeeds');
reset role;
select is((select privacy_mode_enabled from public.profiles where user_id = 'fa000000-0000-4000-8000-000000000001'), false, 'D3b privacy_mode_enabled was updated to false by the spensa-sourced proposal');
select is((select status from public.pending_confirmations where id = 'fa400000-0000-4000-8000-000000000009'), 'confirmed'::confirmation_status, 'D3c confirmation status is confirmed');

-- ── E. The dedicated MCP transfer approval pair is untouched (by inspection) ─
-- approve_mcp_transfer and confirm_approved_mcp_transfer (both added by
-- 20261210130000_lockdown_refund_cc_definer_routines.sql) are a completely
-- separate pair of functions that confirm_command never calls and that
-- never call confirm_command or confirm_command_pre_refund. The migration
-- under test does not reference either function name anywhere -- confirmed
-- both by static inspection of the migration file and, executably, here: if
-- either function's body were ever touched by a future change that
-- introduced this fix's exception identifiers into it by mistake, these two
-- checks per function would fail.
select unalike(
  pg_get_functiondef('public.approve_mcp_transfer(uuid,uuid,jsonb)'::regprocedure),
  '%mcp_confirmation_requires_dedicated_approval%',
  'E1 approve_mcp_transfer body does not contain this fix''s transfer exception identifier'
);
select unalike(
  pg_get_functiondef('public.approve_mcp_transfer(uuid,uuid,jsonb)'::regprocedure),
  '%mcp_confirmation_not_allowed%',
  'E2 approve_mcp_transfer body does not contain this fix''s updateProfile/updatePrivacyMode exception identifier'
);
select unalike(
  pg_get_functiondef('public.confirm_approved_mcp_transfer(uuid,uuid)'::regprocedure),
  '%mcp_confirmation_requires_dedicated_approval%',
  'E3 confirm_approved_mcp_transfer body does not contain this fix''s transfer exception identifier'
);
select unalike(
  pg_get_functiondef('public.confirm_approved_mcp_transfer(uuid,uuid)'::regprocedure),
  '%mcp_confirmation_not_allowed%',
  'E4 confirm_approved_mcp_transfer body does not contain this fix''s updateProfile/updatePrivacyMode exception identifier'
);

select * from finish();
rollback;
