-- pgTAP regression tests for release_managed_ai_quota.
-- Run with: supabase test db

begin;
select plan(9);

-- =========================================================
-- Setup: clean state for all tests.
-- =========================================================
delete from managed_ai_daily_quota;

-- =========================================================
-- Test 1: release on a row with used_count = 1 decrements to 0
-- =========================================================
insert into managed_ai_daily_quota (user_id, period_date, used_count)
values ('00000000-0000-0000-0000-000000000001'::uuid, '2026-12-25', 1);

select lives_ok(
  $$ select release_managed_ai_quota('00000000-0000-0000-0000-000000000001'::uuid, '2026-12-25') $$,
  'release with used_count=1 completes without error'
);

select is(
  (select used_count from managed_ai_daily_quota
   where user_id = '00000000-0000-0000-0000-000000000001'::uuid and period_date = '2026-12-25'),
  0,
  'used_count is 0 after releasing from 1'
);

-- =========================================================
-- Test 2: release on a row with used_count = 0 is a no-op (floor at 0)
-- =========================================================
-- Row from test 1 now has used_count = 0
select lives_ok(
  $$ select release_managed_ai_quota('00000000-0000-0000-0000-000000000001'::uuid, '2026-12-25') $$,
  'double-release does not error'
);

select is(
  (select used_count from managed_ai_daily_quota
   where user_id = '00000000-0000-0000-0000-000000000001'::uuid and period_date = '2026-12-25'),
  0,
  'used_count stays 0 after double-release (floor)'
);

-- =========================================================
-- Test 3: release on a non-existent row is a silent no-op
-- =========================================================
select lives_ok(
  $$ select release_managed_ai_quota('00000000-0000-0000-0000-000000000002'::uuid, '2026-12-25') $$,
  'release on non-existent row is a no-op'
);

select is(
  (select count(*)::int from managed_ai_daily_quota
   where user_id = '00000000-0000-0000-0000-000000000002'::uuid),
  0,
  'no row is created by a release call'
);

-- =========================================================
-- Test 4: release decrements from N, not from 0
-- =========================================================
insert into managed_ai_daily_quota (user_id, period_date, used_count)
values ('00000000-0000-0000-0000-000000000003'::uuid, '2026-12-25', 5);

select lives_ok(
  $$ select release_managed_ai_quota('00000000-0000-0000-0000-000000000003'::uuid, '2026-12-25') $$,
  'release from used_count=5 completes'
);

select is(
  (select used_count from managed_ai_daily_quota
   where user_id = '00000000-0000-0000-0000-000000000003'::uuid and period_date = '2026-12-25'),
  4,
  'used_count becomes 4 after releasing from 5'
);

-- =========================================================
-- Test 5: release is restricted — anon and authenticated cannot call it
-- =========================================================
select throws_ok(
  $$ set role anon; select release_managed_ai_quota('00000000-0000-0000-0000-000000000001'::uuid, '2026-12-25'); reset role; $$,
  'permission denied for function release_managed_ai_quota',
  'anon role cannot call release_managed_ai_quota'
);

select * from finish();
rollback;
