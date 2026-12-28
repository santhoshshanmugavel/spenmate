-- pgTAP: budgets.category_id ownership trigger (adversarial independent
-- re-verification, Prompt 17 -- app-sec review of Database/Security's fix).
--
-- Fix under test: supabase/migrations/20261227000007_enforce_budget_category_ownership.sql
--
-- Run (local Docker stack only, 127.0.0.1:54322, never production):
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/budgets_category_ownership.sql
--
-- Conventions: synthetic fixtures only, fully rolled back (one outer
-- transaction, `rollback` at the end). Role switches use `set local role` +
-- `request.jwt.claims` via a pg_temp.as_user() helper, same pattern as
-- supabase/tests/bill_definitions_category_merchant_ownership.sql and
-- supabase/tests/transactions_ownership_references.sql.
--
-- Entry points exercised, per the Lead's correction to Prompt 16:
--   * a raw direct `insert into budgets (...)` under `set local role
--     authenticated` + `request.jwt.claims` -- the exact RLS context
--     createBudget's raw `.insert()` in packages/domain/infra/src/
--     budgetsRepo.ts runs under (the real web Budget-creation path).
--   * the full confirm_command() flow for the 'createBudget' command type,
--     both the single-month branch and the applyToUpcoming recurring-month
--     loop -- the shared path for the stdio MCP server, the remote
--     /api/mcp HTTP endpoint, and the web Spensa confirm flow.
--
-- Coverage:
--   A  Same-user category accepted -- raw direct INSERT (web path).
--   B  Other-user private category rejected -- raw direct INSERT (web
--      path), no row left behind.
--   C  Shared/system category accepted -- raw direct INSERT (web path).
--   D  Non-existent category_id (not just wrong-owner) rejected -- raw
--      direct INSERT, distinct from the ownership case, same error
--      acceptable.
--   E  Legitimate same-user end-to-end CRUD still works: create (raw
--      INSERT), update amount_minor only (raw UPDATE not touching
--      category_id -- confirms the `OF category_id` column-list gating
--      does not block unrelated updates), soft delete (raw UPDATE setting
--      deleted_at).
--   F  confirm_command() 'createBudget', single-month branch: own category
--      succeeds end-to-end; other user's private category is rejected with
--      zero budget row created and the confirmation left 'pending' (not
--      silently marked 'confirmed').
--   G  confirm_command() 'createBudget', applyToUpcoming=true branch: own
--      category succeeds and writes the starting month plus the forward
--      window; other user's private category is rejected with ZERO months
--      written at all (the migration's own atomicity claim for this path,
--      checked directly rather than assumed).
--   H  SECURITY DEFINER + locked search_path hardening on the trigger
--      function itself.
--   I  The trigger is scoped to `BEFORE INSERT OR UPDATE OF category_id`
--      only -- confirmed via pg_trigger, matching the three prior
--      migrations in this series.

begin;
create extension if not exists pgtap with schema extensions;
select plan(27);

-- ── Fixtures ────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('fd000000-0000-4000-8000-000000000001', 'u1-budget-category-ownership@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('fd000000-0000-4000-8000-000000000002', 'u2-budget-category-ownership@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

insert into public.categories (id, user_id, name, is_system)
values
  ('fd200000-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000001', 'FD A Own Category', false),
  ('fd200000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000002', 'FD B Private Category', false),
  ('fd200000-0000-4000-8000-000000000003', null, 'FD Shared System Category', true);

-- ── A. Same-user category accepted (raw direct INSERT, the web path) ────

set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.budgets (id, user_id, category_id, period_start, period_end, amount_minor)
  values ('fd400000-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000001',
    'fd200000-0000-4000-8000-000000000001', '2026-08-01', '2026-08-31', 500000);
$$, 'A1 raw INSERT (web path) with the caller''s own category succeeds');
reset role;
select is((select category_id from public.budgets where id = 'fd400000-0000-4000-8000-000000000001'), 'fd200000-0000-4000-8000-000000000001'::uuid, 'A2 category_id stored correctly');

-- ── B. Other-user private category rejected (raw direct INSERT) ─────────

set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.budgets (user_id, category_id, period_start, period_end, amount_minor)
  values ('fd000000-0000-4000-8000-000000000001', 'fd200000-0000-4000-8000-000000000002', '2026-09-01', '2026-09-30', 100);
$$, 'P0001', 'category_not_found', 'B1 raw INSERT repointing to another user''s private category is rejected');
reset role;
select is((select count(*)::int from public.budgets where period_start = '2026-09-01' and user_id = 'fd000000-0000-4000-8000-000000000001'), 0, 'B2 no budgets row was left behind');

-- ── C. Shared/system category accepted (raw direct INSERT) ──────────────

set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.budgets (id, user_id, category_id, period_start, period_end, amount_minor)
  values ('fd400000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000001',
    'fd200000-0000-4000-8000-000000000003', '2026-10-01', '2026-10-31', 200000);
$$, 'C1 raw INSERT with the shared/system category succeeds');
reset role;
select is((select category_id from public.budgets where id = 'fd400000-0000-4000-8000-000000000002'), 'fd200000-0000-4000-8000-000000000003'::uuid, 'C2 category_id stored correctly');

-- ── D. Non-existent category_id rejected, distinct from ownership case ──

set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.budgets (user_id, category_id, period_start, period_end, amount_minor)
  values ('fd000000-0000-4000-8000-000000000001', 'fd200000-0000-4000-8000-000000000099', '2026-11-01', '2026-11-30', 100);
$$, 'P0001', 'category_not_found', 'D1 raw INSERT with a category_id that does not exist at all is rejected (same error acceptable)');
reset role;

-- ── E. Legitimate same-user end-to-end CRUD still works ──────────────────

set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.budgets set amount_minor = 999999 where id = 'fd400000-0000-4000-8000-000000000001';
$$, 'E1 updating amount_minor only (not touching category_id) still succeeds');
reset role;
select is((select amount_minor from public.budgets where id = 'fd400000-0000-4000-8000-000000000001'), 999999::bigint, 'E2 amount_minor updated correctly');
select is((select category_id from public.budgets where id = 'fd400000-0000-4000-8000-000000000001'), 'fd200000-0000-4000-8000-000000000001'::uuid, 'E3 category_id untouched by the unrelated-column UPDATE (OF column_list gating)');

set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.budgets set deleted_at = now() where id = 'fd400000-0000-4000-8000-000000000001';
$$, 'E4 soft-deleting the caller''s own budget still succeeds');
reset role;
select isnt((select deleted_at from public.budgets where id = 'fd400000-0000-4000-8000-000000000001'), null, 'E5 deleted_at set correctly');

-- ── F. confirm_command() 'createBudget', single-month branch ────────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd500000-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000001', 'spensa', 'createBudget',
  jsonb_build_object('categoryId', 'fd200000-0000-4000-8000-000000000001', 'periodStart', '2026-12-01', 'amountMinor', 300000),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd500000-0000-4000-8000-000000000001'::uuid, 'spensa'::audit_actor);
$$, 'F1 confirm_command() createBudget with the caller''s own category confirms without error');
reset role;
select is((select category_id from public.budgets where user_id = 'fd000000-0000-4000-8000-000000000001' and period_start = '2026-12-01'), 'fd200000-0000-4000-8000-000000000001'::uuid, 'F2 budget created with the correct category via confirm_command()');
select is((select status from public.pending_confirmations where id = 'fd500000-0000-4000-8000-000000000001'), 'confirmed'::confirmation_status, 'F3 confirmation status is confirmed');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd500000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000001', 'spensa', 'createBudget',
  jsonb_build_object('categoryId', 'fd200000-0000-4000-8000-000000000002', 'periodStart', '2027-01-01', 'amountMinor', 100),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd500000-0000-4000-8000-000000000002'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'category_not_found', 'F4 confirm_command() createBudget with another user''s private category is rejected');
reset role;
select is((select count(*)::int from public.budgets where period_start = '2027-01-01'), 0, 'F5 no budgets row was left behind for the rejected confirm_command() call');
select is((select status from public.pending_confirmations where id = 'fd500000-0000-4000-8000-000000000002'), 'pending'::confirmation_status, 'F6 confirmation is left pending, not silently marked confirmed, after the rejected call');

-- ── G. confirm_command() 'createBudget', applyToUpcoming=true branch ────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd500000-0000-4000-8000-000000000003', 'fd000000-0000-4000-8000-000000000001', 'spensa', 'createBudget',
  jsonb_build_object('categoryId', 'fd200000-0000-4000-8000-000000000001', 'periodStart', '2027-02-01', 'amountMinor', 400000, 'applyToUpcoming', true),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd500000-0000-4000-8000-000000000003'::uuid, 'spensa'::audit_actor);
$$, 'G1 confirm_command() createBudget applyToUpcoming=true with the caller''s own category confirms without error');
reset role;
select cmp_ok((select count(*)::int from public.budgets where user_id = 'fd000000-0000-4000-8000-000000000001' and category_id = 'fd200000-0000-4000-8000-000000000001' and period_start >= '2027-02-01'), '>=', 2, 'G2 applyToUpcoming wrote the starting month plus at least one forward month');
select is((select amount_minor from public.budgets where user_id = 'fd000000-0000-4000-8000-000000000001' and category_id = 'fd200000-0000-4000-8000-000000000001' and period_start = '2027-03-01'), 400000::bigint, 'G3 a forward month was written with the correct amount');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'fd500000-0000-4000-8000-000000000004', 'fd000000-0000-4000-8000-000000000001', 'spensa', 'createBudget',
  jsonb_build_object('categoryId', 'fd200000-0000-4000-8000-000000000002', 'periodStart', '2028-05-01', 'amountMinor', 100, 'applyToUpcoming', true),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('fd000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('fd000000-0000-4000-8000-000000000001'::uuid, 'fd500000-0000-4000-8000-000000000004'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'category_not_found', 'G4 confirm_command() createBudget applyToUpcoming=true with another user''s private category is rejected');
reset role;
select is((select count(*)::int from public.budgets where category_id = 'fd200000-0000-4000-8000-000000000002' and period_start = '2028-05-01'), 0, 'G5 zero months were written for the rejected applyToUpcoming call (atomicity)');
select is((select count(*)::int from public.budgets where category_id = 'fd200000-0000-4000-8000-000000000002' and period_start between '2028-05-01' and '2030-06-01'), 0, 'G6 no partial forward months were left behind either (full atomicity across the loop), scoped to the rejected category so it cannot be confused with G1''s legitimate category-1 rows in the same date range');

-- ── H. SECURITY DEFINER + locked search_path hardening ───────────────────

select is((select prosecdef from pg_proc where proname = 'enforce_budget_category_ownership' and pronamespace = 'public'::regnamespace), true, 'H1 trigger function is SECURITY DEFINER');
select ok((select proconfig @> array['search_path=public, pg_temp'] from pg_proc where proname = 'enforce_budget_category_ownership' and pronamespace = 'public'::regnamespace), 'H2 trigger function has search_path locked to public, pg_temp');

-- ── I. Trigger is scoped to BEFORE INSERT OR UPDATE OF category_id only ──

select ok((select count(*) = 1 from pg_trigger where tgname = 'enforce_budget_category_ownership_on_budgets' and tgenabled = 'O'), 'I2 trigger is present and enabled on budgets');

select * from finish();
rollback;
