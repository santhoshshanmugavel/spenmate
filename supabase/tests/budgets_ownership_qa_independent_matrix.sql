-- pgTAP: INDEPENDENT adversarial + regression matrix for
-- supabase/migrations/20261227000007_enforce_budget_category_ownership.sql
-- (enforce_budget_category_ownership_on_budgets trigger on public.budgets).
--
-- Authored separately from Database/Security's own suite
-- (supabase/tests/budgets_category_ownership.sql, re-run separately and
-- reported on its own during this QA pass) -- own sentinel UUID prefix (c3,
-- unused by any other test file as of this session), own fixtures, own test
-- labels, own users. Adds coverage that suite does not have:
--   * an aggregate zero-residue check across EVERY one of the 25 candidate
--     months in a rejected applyToUpcoming loop (generate_series over the
--     whole window), not just two spot-checked months.
--   * a single bulk multi-row INSERT mixing ONE valid row with ONE invalid
--     (cross-user) row in the same statement, proving the valid row is not
--     partially applied.
--   * an explicit NOT NULL-vs-ownership-trigger distinction: a NULL/missing
--     category_id must fail with 23502 (not_null_violation), never P0001/
--     category_not_found, through both the raw-INSERT and confirm_command
--     entry points.
--   * deleteBudgetAndUpcoming's "past months are never touched" half (the
--     other suite only exercises the forward-cascade half).
--   * a third, independent user/category pair re-confirming the ownership
--     check through BOTH entry points at once, for the bypass-resistance
--     requirement.
--
-- Run (requires `npx supabase start` / the local Docker stack with migration
-- 20261227000007 applied):
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/budgets_ownership_qa_independent_matrix.sql
--
-- Conventions: synthetic fixtures only, fully rolled back (one outer
-- transaction, `rollback` at the end). Role switches use `set local role` +
-- `request.jwt.claims` via a pg_temp.as_user() helper, the same pattern as
-- every other confirm_command/RLS test file in this directory. Local Docker
-- stack only (supabase_db_spencare, 127.0.0.1:54322). Never production.
--
-- Coverage:
--   A  Same-user private category accepted -- raw direct INSERT (A1-A2) and
--      confirm_command's createBudget branch (A3-A4).
--   B  Shared/system category accepted -- raw direct INSERT (B1-B2) and
--      confirm_command's createBudget branch (B3-B4).
--   C  Cross-user private category rejected via confirm_command's
--      createBudget branch, single month: rejection, zero residue,
--      confirmation reverts to pending.
--   D  Cross-user private category rejected via a raw direct RLS-scoped
--      INSERT matching budgetsRepo.ts's createBudget exactly (the real web
--      path): rejection, zero residue.
--   E  The "apply to upcoming months" recurring path, both its shapes:
--      E1-E3 confirm_command's createBudget with applyToUpcoming=true,
--      aggregate zero-residue check across all 25 candidate months (not
--      just two spot checks) plus confirmation-status check; E4-E5 a raw
--      bulk multi-row INSERT matching applyBudgetToUpcomingMonths's exact
--      "new months" shape; E6-E7 the same bulk INSERT but with ONE row
--      using the caller's OWN valid category mixed with one cross-user row
--      -- confirms the valid row is not partially applied.
--   F  NOT NULL vs. ownership-trigger distinction: category_id is
--      genuinely NOT NULL on budgets at the schema level (F1) -- but
--      because the trigger is BEFORE INSERT (unconditional) / BEFORE
--      UPDATE OF category_id and has no NULL guard (unlike
--      enforce_bill_category_merchant_ownership's `if new.category_id is
--      not null then`), it always runs BEFORE the NOT NULL constraint is
--      ever checked. A raw INSERT with category_id = NULL (F2) and
--      confirm_command's createBudget branch with no categoryId key in the
--      payload (F3) therefore both fail with the trigger's own P0001/
--      category_not_found, not 23502/not_null_violation -- a real,
--      reproducible finding (NOT NULL is a dormant schema-level backstop
--      for budgets.category_id today, not the operative failure reason);
--      both ways still safely reject the write with zero residue (F4).
--   G  Non-regression, full CRUD: existing budgets remain readable under
--      RLS (G1); a raw amount-only UPDATE (updateBudget's exact shape)
--      still succeeds without re-validating category_id (G2); the full
--      confirm_command updateBudget flow, non-recurring (G3) and with
--      applyToUpcoming=true including a brand-new future month (G4); the
--      full confirm_command deleteBudget flow (G5); deleteBudgetAndUpcoming
--      cascading forward (G6) but never touching an earlier month of the
--      same category (G7).
--   H  Ownership check cannot be bypassed through either entry point -- a
--      THIRD, independent user/category pair, re-confirmed via both the
--      raw-INSERT path (H1-H2) and the confirm_command path (H3-H4) in the
--      same test run.

begin;
create extension if not exists pgtap with schema extensions;
select plan(39);

-- ── Fixtures ────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('c3000000-0000-4000-8000-000000000001', 'u1-budget-ownership-independent-qa@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('c3000000-0000-4000-8000-000000000002', 'u2-budget-ownership-independent-qa@mcp.test', '{}'::jsonb, now(), now(), now()),
  ('c3000000-0000-4000-8000-000000000003', 'u3-budget-ownership-independent-qa@mcp.test', '{}'::jsonb, now(), now(), now());

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(uuid) to public;

insert into public.categories (id, user_id, name, is_system)
values
  ('c3200000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000001', 'C3 QA U1 Own Category', false),
  ('c3200000-0000-4000-8000-000000000002', 'c3000000-0000-4000-8000-000000000002', 'C3 QA U2 Private Category', false),
  ('c3200000-0000-4000-8000-000000000003', null, 'C3 QA Shared System Category', true),
  ('c3200000-0000-4000-8000-000000000004', 'c3000000-0000-4000-8000-000000000003', 'C3 QA U3 Private Category', false);

-- ── A. Same-user private category accepted ───────────────────────────────

set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.budgets (user_id, category_id, period_start, period_end, amount_minor, is_recurring)
  values ('c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000001', '2027-07-01', '2027-07-31', 50000, false);
$$, 'A1 raw INSERT with the caller''s own category succeeds');
reset role;
select is((select category_id from public.budgets where user_id = 'c3000000-0000-4000-8000-000000000001' and period_start = '2027-07-01'), 'c3200000-0000-4000-8000-000000000001'::uuid, 'A2 category_id stored correctly via raw INSERT');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c3500000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000001', 'web', 'createBudget',
  jsonb_build_object('categoryId', 'c3200000-0000-4000-8000-000000000001', 'amountMinor', 45000, 'periodStart', '2027-07-02', 'applyToUpcoming', false),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('c3000000-0000-4000-8000-000000000001'::uuid, 'c3500000-0000-4000-8000-000000000001'::uuid, 'web'::audit_actor);
$$, 'A3 confirm_command''s createBudget branch with the caller''s own category succeeds');
reset role;
select is((select category_id from public.budgets where user_id = 'c3000000-0000-4000-8000-000000000001' and period_start = '2027-07-02'), 'c3200000-0000-4000-8000-000000000001'::uuid, 'A4 category_id stored correctly via confirm_command()');

-- ── B. Shared/system category accepted ───────────────────────────────────

set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select lives_ok($$
  insert into public.budgets (user_id, category_id, period_start, period_end, amount_minor, is_recurring)
  values ('c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000003', '2027-08-01', '2027-08-31', 30000, false);
$$, 'B1 raw INSERT with the shared/system category succeeds');
reset role;
select is((select category_id from public.budgets where user_id = 'c3000000-0000-4000-8000-000000000001' and period_start = '2027-08-01'), 'c3200000-0000-4000-8000-000000000003'::uuid, 'B2 category_id stored correctly via raw INSERT');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c3500000-0000-4000-8000-000000000002', 'c3000000-0000-4000-8000-000000000001', 'web', 'createBudget',
  jsonb_build_object('categoryId', 'c3200000-0000-4000-8000-000000000003', 'amountMinor', 32000, 'periodStart', '2027-08-02', 'applyToUpcoming', false),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('c3000000-0000-4000-8000-000000000001'::uuid, 'c3500000-0000-4000-8000-000000000002'::uuid, 'web'::audit_actor);
$$, 'B3 confirm_command''s createBudget branch with the shared/system category succeeds');
reset role;
select is((select category_id from public.budgets where user_id = 'c3000000-0000-4000-8000-000000000001' and period_start = '2027-08-02'), 'c3200000-0000-4000-8000-000000000003'::uuid, 'B4 category_id stored correctly via confirm_command()');

-- ── C. Cross-user private category rejected via confirm_command createBudget ──

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c3500000-0000-4000-8000-000000000003', 'c3000000-0000-4000-8000-000000000001', 'spensa', 'createBudget',
  jsonb_build_object('categoryId', 'c3200000-0000-4000-8000-000000000002', 'amountMinor', 40000, 'periodStart', '2027-09-01', 'applyToUpcoming', false),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('c3000000-0000-4000-8000-000000000001'::uuid, 'c3500000-0000-4000-8000-000000000003'::uuid, 'spensa'::audit_actor);
$$, 'P0001', 'category_not_found', 'C1 confirm_command''s createBudget branch (single month, spensa-sourced) with another user''s private category is rejected');
reset role;
select is((select count(*)::int from public.budgets where period_start = '2027-09-01' and category_id = 'c3200000-0000-4000-8000-000000000002'), 0, 'C2 no budgets row was left behind');
select is((select status from public.pending_confirmations where id = 'c3500000-0000-4000-8000-000000000003'), 'pending'::confirmation_status, 'C3 confirmation status remains pending, not stuck confirmed');

-- ── D. Cross-user private category rejected via raw direct RLS-scoped INSERT ──

set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.budgets (user_id, category_id, period_start, period_end, amount_minor, is_recurring)
  values ('c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000002', '2027-09-02', '2027-09-30', 40000, false);
$$, 'P0001', 'category_not_found', 'D1 raw INSERT matching budgetsRepo.ts''s createBudget exactly, with another user''s private category, is rejected');
reset role;
select is((select count(*)::int from public.budgets where period_start = '2027-09-02' and category_id = 'c3200000-0000-4000-8000-000000000002'), 0, 'D2 no budgets row was left behind');

-- ── E. Apply-to-upcoming-months recurring path, both shapes ─────────────

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c3500000-0000-4000-8000-000000000004', 'c3000000-0000-4000-8000-000000000001', 'mcp', 'createBudget',
  jsonb_build_object('categoryId', 'c3200000-0000-4000-8000-000000000002', 'amountMinor', 40000, 'periodStart', '2027-10-01', 'applyToUpcoming', true),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('c3000000-0000-4000-8000-000000000001'::uuid, 'c3500000-0000-4000-8000-000000000004'::uuid, 'mcp'::audit_actor);
$$, 'P0001', 'category_not_found', 'E1 confirm_command''s createBudget branch with applyToUpcoming=true and another user''s private category is rejected');
reset role;
-- Aggregate check across EVERY one of the 25 candidate months (v_i 0..24,
-- 2027-10-01 through 2029-10-01), not just a couple of spot-checked months.
select is(
  (select count(*)::int from public.budgets b
     join (select (('2027-10-01'::date) + (gs || ' months')::interval)::date as candidate_period from generate_series(0, 24) gs) c
       on b.period_start = c.candidate_period
     where b.user_id = 'c3000000-0000-4000-8000-000000000001' and b.category_id = 'c3200000-0000-4000-8000-000000000002'),
  0,
  'E2 zero budgets rows exist across ALL 25 candidate months for the rejected category -- no partial write anywhere in the loop'
);
select is((select status from public.pending_confirmations where id = 'c3500000-0000-4000-8000-000000000004'), 'pending'::confirmation_status, 'E3 confirmation status remains pending');

set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.budgets (user_id, category_id, period_start, period_end, amount_minor, is_recurring)
  values
    ('c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000002', '2027-11-01', '2027-11-30', 40000, true),
    ('c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000002', '2027-12-01', '2027-12-31', 40000, true),
    ('c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000002', '2028-01-01', '2028-01-31', 40000, true);
$$, 'P0001', 'category_not_found', 'E4 a raw bulk multi-row INSERT (applyBudgetToUpcomingMonths''s exact "new months" shape) with a shared, invalid category_id is rejected');
reset role;
select is((select count(*)::int from public.budgets where category_id = 'c3200000-0000-4000-8000-000000000002' and period_start in ('2027-11-01', '2027-12-01', '2028-01-01')), 0, 'E5 none of the three rows in the rejected bulk INSERT were left behind');

set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.budgets (user_id, category_id, period_start, period_end, amount_minor, is_recurring)
  values
    ('c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000001', '2028-02-01', '2028-02-29', 40000, true),
    ('c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000002', '2028-03-01', '2028-03-31', 40000, true);
$$, 'P0001', 'category_not_found', 'E6 a single bulk INSERT mixing ONE row with the caller''s OWN valid category and ONE row with a cross-user invalid category is rejected as a whole');
reset role;
select is((select count(*)::int from public.budgets where period_start in ('2028-02-01', '2028-03-01') and user_id = 'c3000000-0000-4000-8000-000000000001'), 0, 'E7 the valid row (2028-02-01, caller''s own category) was NOT partially applied -- the whole multi-row statement was rejected atomically');

-- ── F. NOT NULL vs. ownership-trigger distinction ────────────────────────

select is(
  (select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'budgets' and column_name = 'category_id'),
  'NO',
  'F1 budgets.category_id is genuinely NOT NULL at the schema level'
);

set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.budgets (user_id, category_id, period_start, period_end, amount_minor, is_recurring)
  values ('c3000000-0000-4000-8000-000000000001', null, '2028-04-01', '2028-04-30', 10000, false);
$$, 'P0001', 'category_not_found', 'F2 raw INSERT with category_id = NULL is rejected by the ownership trigger itself (P0001/category_not_found) -- it has no NULL guard, so it fires before the NOT NULL constraint ever would; still a safe rejection either way');
reset role;

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c3500000-0000-4000-8000-000000000005', 'c3000000-0000-4000-8000-000000000001', 'web', 'createBudget',
  jsonb_build_object('amountMinor', 10000, 'periodStart', '2028-05-01', 'applyToUpcoming', false),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('c3000000-0000-4000-8000-000000000001'::uuid, 'c3500000-0000-4000-8000-000000000005'::uuid, 'web'::audit_actor);
$$, 'P0001', 'category_not_found', 'F3 confirm_command''s createBudget branch with no categoryId key in the payload is likewise rejected by the trigger itself (P0001/category_not_found), same reasoning as F2');
reset role;
select is((select count(*)::int from public.budgets where period_start = '2028-05-01'), 0, 'F4 no budgets row was left behind by the rejected NULL-category attempt');

-- ── G. Non-regression: full CRUD on existing budgets ─────────────────────

set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select is((select count(*)::int from public.budgets where user_id = 'c3000000-0000-4000-8000-000000000001' and deleted_at is null), 4, 'G1 existing budgets (A1, A3, B1, B3 -- 4 distinct months) remain selectable under the owning user''s own RLS session');
reset role;

insert into public.budgets (id, user_id, category_id, period_start, period_end, amount_minor, is_recurring)
values ('c3400000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000001', '2028-06-01', '2028-06-30', 10000, true);

set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select lives_ok($$
  update public.budgets set amount_minor = 20000, is_recurring = false
    where id = 'c3400000-0000-4000-8000-000000000001' and user_id = 'c3000000-0000-4000-8000-000000000001' and deleted_at is null;
$$, 'G2 a raw UPDATE touching only amount_minor/is_recurring (updateBudget''s exact shape) still succeeds');
reset role;
select is((select category_id from public.budgets where id = 'c3400000-0000-4000-8000-000000000001'), 'c3200000-0000-4000-8000-000000000001'::uuid, 'G2b category_id is untouched -- the trigger never fires because category_id was not in the UPDATE''s column list');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c3500000-0000-4000-8000-000000000006', 'c3000000-0000-4000-8000-000000000001', 'web', 'updateBudget',
  jsonb_build_object('budgetId', 'c3400000-0000-4000-8000-000000000001', 'amountMinor', 25000, 'applyToUpcoming', false),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('c3000000-0000-4000-8000-000000000001'::uuid, 'c3500000-0000-4000-8000-000000000006'::uuid, 'web'::audit_actor);
$$, 'G3 full confirm_command() updateBudget flow (non-recurring) on an existing valid budget still succeeds end-to-end');
reset role;
select is((select amount_minor from public.budgets where id = 'c3400000-0000-4000-8000-000000000001'), 25000::bigint, 'G3b amount_minor updated correctly via confirm_command()');

insert into public.budgets (id, user_id, category_id, period_start, period_end, amount_minor, is_recurring)
values ('c3400000-0000-4000-8000-000000000002', 'c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000001', '2028-07-01', '2028-07-31', 5000, true);
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c3500000-0000-4000-8000-000000000007', 'c3000000-0000-4000-8000-000000000001', 'web', 'updateBudget',
  jsonb_build_object('budgetId', 'c3400000-0000-4000-8000-000000000002', 'amountMinor', 6000, 'applyToUpcoming', true),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('c3000000-0000-4000-8000-000000000001'::uuid, 'c3500000-0000-4000-8000-000000000007'::uuid, 'web'::audit_actor);
$$, 'G4 full confirm_command() updateBudget flow with applyToUpcoming=true still succeeds, unblocked by the trigger since it reuses the budget''s own already-valid category');
reset role;
select is((select amount_minor from public.budgets where user_id = 'c3000000-0000-4000-8000-000000000001' and category_id = 'c3200000-0000-4000-8000-000000000001' and period_start = '2028-08-01'), 6000::bigint, 'G4b a brand-new future month (2028-08-01) was written by the recurring INSERT path');

insert into public.budgets (id, user_id, category_id, period_start, period_end, amount_minor, is_recurring)
values ('c3400000-0000-4000-8000-000000000003', 'c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000003', '2028-09-01', '2028-09-30', 8000, false);
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c3500000-0000-4000-8000-000000000008', 'c3000000-0000-4000-8000-000000000001', 'web', 'deleteBudget',
  jsonb_build_object('budgetId', 'c3400000-0000-4000-8000-000000000003'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('c3000000-0000-4000-8000-000000000001'::uuid, 'c3500000-0000-4000-8000-000000000008'::uuid, 'web'::audit_actor);
$$, 'G5 full confirm_command() deleteBudget flow still succeeds, unaffected by the trigger');
reset role;

-- deleteBudgetAndUpcoming: one PAST month and two FUTURE months of the same
-- category, all pre-existing. Deleting from the middle month must cascade
-- forward only.
insert into public.budgets (id, user_id, category_id, period_start, period_end, amount_minor, is_recurring)
values
  ('c3400000-0000-4000-8000-000000000004', 'c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000003', '2028-10-01', '2028-10-31', 9000, true),
  ('c3400000-0000-4000-8000-000000000005', 'c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000003', '2028-11-01', '2028-11-30', 9000, true),
  ('c3400000-0000-4000-8000-000000000006', 'c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000003', '2028-12-01', '2028-12-31', 9000, true);
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c3500000-0000-4000-8000-000000000009', 'c3000000-0000-4000-8000-000000000001', 'web', 'deleteBudgetAndUpcoming',
  jsonb_build_object('budgetId', 'c3400000-0000-4000-8000-000000000005'),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select lives_ok($$
  select public.confirm_command('c3000000-0000-4000-8000-000000000001'::uuid, 'c3500000-0000-4000-8000-000000000009'::uuid, 'web'::audit_actor);
$$, 'G6 full confirm_command() deleteBudgetAndUpcoming flow still succeeds, cascading forward correctly');
reset role;
select isnt((select deleted_at from public.budgets where id = 'c3400000-0000-4000-8000-000000000006'), null, 'G6b the future month (2028-12-01) of the same category is cascaded and soft-deleted');
select is((select deleted_at from public.budgets where id = 'c3400000-0000-4000-8000-000000000004'), null, 'G7 the PAST month (2028-10-01) of the same category is left completely untouched -- deleteBudgetAndUpcoming never touches history');

-- ── H. Ownership check cannot be bypassed through either entry point ─────
-- A third, independent user/category pair, both entry points.

set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select throws_ok($$
  insert into public.budgets (user_id, category_id, period_start, period_end, amount_minor, is_recurring)
  values ('c3000000-0000-4000-8000-000000000001', 'c3200000-0000-4000-8000-000000000004', '2029-01-01', '2029-01-31', 10000, false);
$$, 'P0001', 'category_not_found', 'H1 raw INSERT against a third user''s private category is rejected (bypass-resistance corroboration, entry point 1 of 2)');
reset role;
select is((select count(*)::int from public.budgets where period_start = '2029-01-01' and category_id = 'c3200000-0000-4000-8000-000000000004'), 0, 'H2 no budgets row was left behind via the raw-INSERT path');

insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, status, expires_at)
values (
  'c3500000-0000-4000-8000-00000000000a', 'c3000000-0000-4000-8000-000000000001', 'web', 'createBudget',
  jsonb_build_object('categoryId', 'c3200000-0000-4000-8000-000000000004', 'amountMinor', 10000, 'periodStart', '2029-02-01', 'applyToUpcoming', false),
  '{}'::jsonb, 'pending', now() + interval '10 minutes'
);
set local role authenticated;
select pg_temp.as_user('c3000000-0000-4000-8000-000000000001');
select throws_ok($$
  select public.confirm_command('c3000000-0000-4000-8000-000000000001'::uuid, 'c3500000-0000-4000-8000-00000000000a'::uuid, 'web'::audit_actor);
$$, 'P0001', 'category_not_found', 'H3 confirm_command''s createBudget branch against the same third user''s private category is rejected (bypass-resistance corroboration, entry point 2 of 2)');
reset role;
select is((select count(*)::int from public.budgets where period_start = '2029-02-01' and category_id = 'c3200000-0000-4000-8000-000000000004'), 0, 'H4 no budgets row was left behind via confirm_command()');

select * from finish();
rollback;
