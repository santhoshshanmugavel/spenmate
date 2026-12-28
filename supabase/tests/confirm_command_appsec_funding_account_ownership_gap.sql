-- pgTAP: independent corroboration of AppSec's cross-user ownership gap in
-- createGoal / updateGoal's `fundingAccountId` handling, and of the fix.
--
-- STATUS: this file was originally written as a RED test (reproducing the
-- gap live via direct psql, outside pgTAP, before any fix migration
-- existed on disk -- see the session report for that repro). Midway through
-- this QA pass, supabase/migrations/20261227000004_fix_confirm_command_goal_funding_account_ownership.sql
-- appeared and was applied live (confirmed via pg_get_functiondef diff).
-- This file now independently re-verifies that fix using its own,
-- separately-authored fixtures (fe-prefixed UUIDs, distinct from the
-- primary suite's fc-prefixed H1-H10 cases in
-- supabase/tests/confirm_command_pre_refund_stale_columns.sql) -- a genuine
-- second, independent check of the same fix, not a copy of it.
--
-- THE GAP: confirm_command_pre_refund's createGoal branch does
--   insert into goals (user_id, name, target_amount_minor, target_date, funding_account_id)
--     values (p_user_id, ..., (v_payload->>'fundingAccountId')::uuid)
-- and updateGoal's branch does
--   funding_account_id = coalesce((v_payload->>'fundingAccountId')::uuid, funding_account_id)
-- Neither checks that the supplied fundingAccountId actually belongs to
-- p_user_id -- only that the account ROW EXISTS (the FK constraint
-- goals_funding_account_id_fkey references accounts(id), with no
-- ownership predicate). A user can create or repoint their own goal to
-- point at another user's private account, which they do not own and
-- cannot see through RLS, purely by supplying that account's uuid as
-- fundingAccountId in a createGoal/updateGoal proposal payload.
--
-- Run:
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/confirm_command_appsec_funding_account_ownership_gap.sql
--
-- Sentinel UUIDs use the fe prefix (fa-fd already used by other test files
-- as of this session).

begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('fe000000-0000-4000-8000-000000000001', 'gap-u1@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('fe000000-0000-4000-8000-000000000002', 'gap-u2@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

insert into public.accounts (id, user_id, type, name, currency, balance_minor)
values
  ('fe100000-0000-4000-8000-000000000001', 'fe000000-0000-4000-8000-000000000001', 'cash', 'U1 Cash', 'INR', 500000),
  ('fe100000-0000-4000-8000-000000000002', 'fe000000-0000-4000-8000-000000000002', 'cash', 'U2 Private Cash', 'INR', 200000);

-- ── Q. createGoal with another user's fundingAccountId -- SHOULD be rejected ──

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fe300000-0000-4000-8000-000000000001', 'fe000000-0000-4000-8000-000000000001', 'spensa', 'createGoal',
  jsonb_build_object('name', 'Q1 Cross-User Funding Goal', 'targetAmountMinor', 1000000, 'targetDate', '2027-06-01',
    'fundingAccountId', 'fe100000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fe000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fe000000-0000-4000-8000-000000000001'::uuid, 'fe300000-0000-4000-8000-000000000001'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'account_not_eligible', 'Q1 createGoal with another user''s fundingAccountId is rejected (independent re-check of the 20261227000004 fix)');
reset role;
select is((select count(*)::int from public.goals where name = 'Q1 Cross-User Funding Goal' and funding_account_id = 'fe100000-0000-4000-8000-000000000002'), 0, 'Q2 no goal was left pointing at another user''s account');

-- ── R. updateGoal re-pointing an OWN goal at another user's fundingAccountId -- SHOULD be rejected ──

insert into public.goals (id, user_id, name, target_amount_minor, target_date, funding_account_id)
values ('fe400000-0000-4000-8000-000000000001', 'fe000000-0000-4000-8000-000000000001', 'R0 Own Goal', 1000000, '2027-06-01', 'fe100000-0000-4000-8000-000000000001');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fe300000-0000-4000-8000-000000000002', 'fe000000-0000-4000-8000-000000000001', 'spensa', 'updateGoal',
  jsonb_build_object('goalId', 'fe400000-0000-4000-8000-000000000001', 'fundingAccountId', 'fe100000-0000-4000-8000-000000000002'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fe000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fe000000-0000-4000-8000-000000000001'::uuid, 'fe300000-0000-4000-8000-000000000002'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'account_not_eligible', 'R1 updateGoal re-pointing an own goal at another user''s fundingAccountId is rejected (independent re-check of the 20261227000004 fix)');
reset role;
select is((select funding_account_id from public.goals where id = 'fe400000-0000-4000-8000-000000000001'), 'fe100000-0000-4000-8000-000000000001'::uuid, 'R2 the goal''s funding_account_id remains the user''s own account, unchanged');

-- ── S. Legitimate same-user case is NOT broken by the fix ────────────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fe300000-0000-4000-8000-000000000003', 'fe000000-0000-4000-8000-000000000001', 'spensa', 'createGoal',
  jsonb_build_object('name', 'S1 Legitimate Own-Account Goal', 'targetAmountMinor', 500000, 'targetDate', '2027-06-01',
    'fundingAccountId', 'fe100000-0000-4000-8000-000000000001'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fe000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fe000000-0000-4000-8000-000000000001'::uuid, 'fe300000-0000-4000-8000-000000000003'::uuid, 'spensa'::audit_actor);
$$, 'S1 createGoal with the user''s OWN account as fundingAccountId still succeeds after the ownership fix (non-regression)');
reset role;
select is((select funding_account_id from public.goals where name = 'S1 Legitimate Own-Account Goal'), 'fe100000-0000-4000-8000-000000000001'::uuid, 'S2 funding_account_id stored correctly for the legitimate same-user case');

select * from finish();
rollback;
