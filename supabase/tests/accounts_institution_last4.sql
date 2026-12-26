-- pgTAP: accounts — institution and last4 identity columns
--
-- Run (requires `npx supabase start` with migration 20261225000002 applied):
--   npx supabase test db supabase/tests/accounts_institution_last4.sql
--   -- or --
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres \
--     < supabase/tests/accounts_institution_last4.sql
--
-- Expected: all tests pass (ok 1..N; not ok lines: none).
--
-- Conventions: synthetic fixtures only, fully rolled back, real role-switch +
-- JWT claims so the privilege layer runs exactly as it does behind PostgREST.
-- Uses sentinel UUIDs in the f8xxxxxx prefix to avoid colliding with other test
-- files (which use f0…f7).
--
-- Coverage:
--   A  Column existence and nullability (schema contract)
--   B  CHECK constraint enforcement (last4 valid/invalid values)
--   C  Permissions: authenticated receives column-level UPDATE on institution + last4
--   D  Permissions: anon has no UPDATE on these columns
--   E  Permissions: table-level UPDATE is NOT granted to authenticated by this migration
--   F  RLS: authenticated user can update own account identity; cannot update another's
--   G  NULL semantics: explicit NULL clears a previously set value

begin;
create extension if not exists pgtap with schema extensions;
select plan(37);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
values
  ('f8000000-0000-4000-8000-000000000001', 'a1-inst-last4@accounts-identity.test', '{}'::jsonb, now(), now(), now()),
  ('f8000000-0000-4000-8000-000000000002', 'a2-inst-last4@accounts-identity.test', '{}'::jsonb, now(), now(), now());

-- Bank account for user A — institution + last4 set
insert into public.accounts (id, user_id, type, name, currency, balance_minor, institution, last4)
values
  ('f8100000-0000-4000-8000-000000000001', 'f8000000-0000-4000-8000-000000000001',
   'bank', 'A1 Bank', 'INR', 500000, 'HDFC Bank', '8584');

-- Bank account for user A — legacy row: both columns NULL
insert into public.accounts (id, user_id, type, name, currency, balance_minor)
values
  ('f8100000-0000-4000-8000-000000000002', 'f8000000-0000-4000-8000-000000000001',
   'bank', 'A1 Legacy Bank', 'INR', 100000);

-- Credit card for user A — institution + last4 set
insert into public.accounts (id, user_id, type, name, currency, balance_minor,
                              credit_limit_minor, credit_used_minor, institution, last4)
values
  ('f8100000-0000-4000-8000-000000000003', 'f8000000-0000-4000-8000-000000000001',
   'credit_card', 'A1 Card', 'INR', 0,
   100000, 25000, 'HDFC', '2168');

-- Bank account for user B — to test cross-user RLS
insert into public.accounts (id, user_id, type, name, currency, balance_minor, institution, last4)
values
  ('f8100000-0000-4000-8000-000000000004', 'f8000000-0000-4000-8000-000000000002',
   'bank', 'B1 Bank', 'INR', 200000, 'SBI', '0001');

create function pg_temp.claims(c text) returns void language sql as $$
  select set_config('request.jwt.claims', c, true);
$$;
grant execute on function pg_temp.claims(text) to public;

-- ── A. Column existence and nullability ───────────────────────────────────────

select col_exists('public', 'accounts', 'institution',
  'A1 institution column exists on public.accounts');

select col_exists('public', 'accounts', 'last4',
  'A2 last4 column exists on public.accounts');

select col_is_null('public', 'accounts', 'institution',
  'A3 institution column is nullable (NULLs allowed for legacy accounts)');

select col_is_null('public', 'accounts', 'last4',
  'A4 last4 column is nullable (NULLs allowed for legacy accounts)');

-- Existing legacy row has NULL institution and last4
select is(
  (select institution from public.accounts where id = 'f8100000-0000-4000-8000-000000000002'),
  null::text,
  'A5 legacy account row has NULL institution after migration');

select is(
  (select last4 from public.accounts where id = 'f8100000-0000-4000-8000-000000000002'),
  null::text,
  'A6 legacy account row has NULL last4 after migration');

-- ── B. CHECK constraint enforcement (accounts_last4_format) ──────────────────

-- Valid values must be accepted by the constraint

select lives_ok($$
  update public.accounts
     set last4 = '0001'
   where id = 'f8100000-0000-4000-8000-000000000002';
$$, 'B1 last4 = ''0001'' (leading zeros) accepted by constraint');

select lives_ok($$
  update public.accounts
     set last4 = '0854'
   where id = 'f8100000-0000-4000-8000-000000000002';
$$, 'B2 last4 = ''0854'' accepted by constraint');

select lives_ok($$
  update public.accounts
     set last4 = '1234'
   where id = 'f8100000-0000-4000-8000-000000000002';
$$, 'B3 last4 = ''1234'' accepted by constraint');

select lives_ok($$
  update public.accounts
     set last4 = null
   where id = 'f8100000-0000-4000-8000-000000000002';
$$, 'B4 last4 = NULL accepted (nullable column, IS NULL short-circuits check)');

-- Invalid values must be rejected

select throws_ok($$
  update public.accounts
     set last4 = '123'
   where id = 'f8100000-0000-4000-8000-000000000002';
$$, '23514', null,
  'B5 last4 = ''123'' (3 digits) rejected by accounts_last4_format');

select throws_ok($$
  update public.accounts
     set last4 = '12345'
   where id = 'f8100000-0000-4000-8000-000000000002';
$$, '23514', null,
  'B6 last4 = ''12345'' (5 digits) rejected by accounts_last4_format');

select throws_ok($$
  update public.accounts
     set last4 = '12a4'
   where id = 'f8100000-0000-4000-8000-000000000002';
$$, '23514', null,
  'B7 last4 = ''12a4'' (letter) rejected by accounts_last4_format');

select throws_ok($$
  update public.accounts
     set last4 = '12 4'
   where id = 'f8100000-0000-4000-8000-000000000002';
$$, '23514', null,
  'B8 last4 = ''12 4'' (space) rejected by accounts_last4_format');

select throws_ok($$
  update public.accounts
     set last4 = '12-4'
   where id = 'f8100000-0000-4000-8000-000000000002';
$$, '23514', null,
  'B9 last4 = ''12-4'' (hyphen) rejected by accounts_last4_format');

-- Unicode Arabic-Indic digits: PostgreSQL [0-9] is ASCII-only
select throws_ok($$
  update public.accounts
     set last4 = '١٢٣٤'
   where id = 'f8100000-0000-4000-8000-000000000002';
$$, '23514', null,
  'B10 last4 Unicode numerals (١٢٣٤) rejected — PostgreSQL [0-9] matches ASCII only');

-- ── C. Permissions: authenticated has column-level UPDATE on institution + last4 ──

select ok(
  has_column_privilege('authenticated', 'public.accounts', 'institution', 'UPDATE'),
  'C1 authenticated has UPDATE privilege on accounts.institution');

select ok(
  has_column_privilege('authenticated', 'public.accounts', 'last4', 'UPDATE'),
  'C2 authenticated has UPDATE privilege on accounts.last4');

-- ── D. Permissions: anon has no UPDATE on these columns ───────────────────────

select ok(
  not has_column_privilege('anon', 'public.accounts', 'institution', 'UPDATE'),
  'D1 anon has no UPDATE privilege on accounts.institution');

select ok(
  not has_column_privilege('anon', 'public.accounts', 'last4', 'UPDATE'),
  'D2 anon has no UPDATE privilege on accounts.last4');

-- ── E. Permissions: table-wide UPDATE is NOT granted to authenticated ─────────
-- The migration grants only column-level UPDATE, not table-level UPDATE.
-- This preserves the existing column-level-only security model.

select ok(
  not has_table_privilege('authenticated', 'public.accounts', 'UPDATE'),
  'E1 authenticated does not receive table-wide UPDATE from this migration');

-- ── F. RLS: authenticated user updates own identity; blocked on another's ─────

set local role authenticated;
select pg_temp.claims('{"sub":"f8000000-0000-4000-8000-000000000001","role":"authenticated"}');

-- User A updating own bank account institution: must succeed (own row + column grant + RLS)
select lives_ok($$
  update public.accounts
     set institution = 'SBI Bank'
   where id = 'f8100000-0000-4000-8000-000000000001';
$$, 'F1 authenticated can update own account institution (column grant + RLS own-row)');

select is(
  (select institution from public.accounts where id = 'f8100000-0000-4000-8000-000000000001'),
  'SBI Bank',
  'F2 own-account institution update persisted');

-- User A updating own bank account last4: must succeed
select lives_ok($$
  update public.accounts
     set last4 = '9999'
   where id = 'f8100000-0000-4000-8000-000000000001';
$$, 'F3 authenticated can update own account last4 (column grant + RLS own-row)');

select is(
  (select last4 from public.accounts where id = 'f8100000-0000-4000-8000-000000000001'),
  '9999',
  'F4 own-account last4 update persisted');

-- User A attempting to update user B's account: RLS must block (0 rows, no error)
with upd as (
  update public.accounts
     set institution = 'Forged Bank'
   where id = 'f8100000-0000-4000-8000-000000000004'
  returning 1
)
select is(count(*)::int, 0, 'F5 cross-user institution update affects 0 rows (RLS blocks silently)')
  from upd;

select is(
  (select institution from public.accounts where id = 'f8100000-0000-4000-8000-000000000004'),
  'SBI',
  'F6 user B institution is unchanged after cross-user update attempt');

with upd as (
  update public.accounts
     set last4 = '0000'
   where id = 'f8100000-0000-4000-8000-000000000004'
  returning 1
)
select is(count(*)::int, 0, 'F7 cross-user last4 update affects 0 rows (RLS blocks silently)')
  from upd;

select is(
  (select last4 from public.accounts where id = 'f8100000-0000-4000-8000-000000000004'),
  '0001',
  'F8 user B last4 is unchanged after cross-user update attempt');

reset role;

-- ── G. NULL semantics: explicit NULL clears a previously set value ─────────────
-- As postgres (migration owner), verify that NULL can be written to clear identity.

select lives_ok($$
  update public.accounts
     set institution = null, last4 = null
   where id = 'f8100000-0000-4000-8000-000000000001';
$$, 'G1 explicit NULL update clears institution and last4 (intentional clear path)');

select is(
  (select institution from public.accounts where id = 'f8100000-0000-4000-8000-000000000001'),
  null::text,
  'G2 institution is NULL after explicit clear');

select is(
  (select last4 from public.accounts where id = 'f8100000-0000-4000-8000-000000000001'),
  null::text,
  'G3 last4 is NULL after explicit clear');

-- Leading-zero preservation round-trip: insert with leading zeros and read back
select lives_ok($$
  update public.accounts
     set last4 = '0001'
   where id = 'f8100000-0000-4000-8000-000000000001';
$$, 'G4 leading-zero last4 ''0001'' is accepted after the NULL clear');

select is(
  (select last4 from public.accounts where id = 'f8100000-0000-4000-8000-000000000001'),
  '0001',
  'G5 leading zeros are preserved in storage — last4 is text, never integer');

select * from finish();
rollback;
