-- pgTAP: guard_creation_source_insert_on_transactions trigger (AppSec NEW-1, Prompt 22)
--
-- Run: cat supabase/tests/transactions_creation_source_insert_guard.sql | \
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres
--
-- Coverage:
--   A  postgres can INSERT with any creation_source (exempt)
--   B  service_role can INSERT with any creation_source (exempt)
--   C  authenticated CANNOT INSERT with forged creation_source (gmail/import/mcp/spensa)
--   D  authenticated CAN INSERT with creation_source = 'manual' (default path)
--   E  authenticated CAN INSERT without specifying creation_source (column default = 'manual')
--   F  trigger function metadata — SECURITY INVOKER

begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
insert into auth.users(id, email) values
  ('cc010001-cc00-4cc0-8cc0-cc0000000001', 'u-insert-guard@creation-source.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor, institution, last4) values
  ('cc010001-cc00-4cc0-8cc0-cc0000000011', 'cc010001-cc00-4cc0-8cc0-cc0000000001',
   'bank', 'IG Test Bank', 'INR', 500000, 'Test Bank', '0099');

-- ── A. postgres can INSERT with forged creation_source ───────────────────────
insert into public.transactions(
  id, user_id, account_id, type, amount_minor, currency, occurred_at, creation_source
) values (
  'cc010001-cc00-4cc0-8cc0-cc0000000021',
  'cc010001-cc00-4cc0-8cc0-cc0000000001',
  'cc010001-cc00-4cc0-8cc0-cc0000000011',
  'expense', 50000, 'INR', '2026-12-28T00:00:00+05:30', 'gmail'
);

select is(
  (select creation_source from public.transactions
    where id = 'cc010001-cc00-4cc0-8cc0-cc0000000021'::uuid),
  'gmail',
  'A1 postgres can INSERT with creation_source = ''gmail'''
);

-- ── B. service_role can INSERT with forged creation_source ───────────────────
set local role service_role;

insert into public.transactions(
  id, user_id, account_id, type, amount_minor, currency, occurred_at, creation_source
) values (
  'cc010001-cc00-4cc0-8cc0-cc0000000022',
  'cc010001-cc00-4cc0-8cc0-cc0000000001',
  'cc010001-cc00-4cc0-8cc0-cc0000000011',
  'expense', 30000, 'INR', '2026-12-28T00:00:00+05:30', 'import'
);

select is(
  (select creation_source from public.transactions
    where id = 'cc010001-cc00-4cc0-8cc0-cc0000000022'::uuid),
  'import',
  'B1 service_role can INSERT with creation_source = ''import'''
);

reset role;

-- ── C. authenticated CANNOT INSERT with forged creation_source ───────────────
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"cc010001-cc00-4cc0-8cc0-cc0000000001","role":"authenticated"}', true);

select throws_ok(
  $$ insert into public.transactions(
       id, user_id, account_id, type, amount_minor, currency, occurred_at, creation_source
     ) values (
       'cc010001-cc00-4cc0-8cc0-cc0000000023'::uuid,
       'cc010001-cc00-4cc0-8cc0-cc0000000001'::uuid,
       'cc010001-cc00-4cc0-8cc0-cc0000000011'::uuid,
       'expense', 10000, 'INR', '2026-12-28T00:00:00+05:30', 'gmail'
     ) $$,
  'creation_source_immutable',
  'C1 authenticated cannot INSERT with creation_source = ''gmail'''
);

select throws_ok(
  $$ insert into public.transactions(
       id, user_id, account_id, type, amount_minor, currency, occurred_at, creation_source
     ) values (
       'cc010001-cc00-4cc0-8cc0-cc0000000024'::uuid,
       'cc010001-cc00-4cc0-8cc0-cc0000000001'::uuid,
       'cc010001-cc00-4cc0-8cc0-cc0000000011'::uuid,
       'expense', 10000, 'INR', '2026-12-28T00:00:00+05:30', 'mcp'
     ) $$,
  'creation_source_immutable',
  'C2 authenticated cannot INSERT with creation_source = ''mcp'''
);

select throws_ok(
  $$ insert into public.transactions(
       id, user_id, account_id, type, amount_minor, currency, occurred_at, creation_source
     ) values (
       'cc010001-cc00-4cc0-8cc0-cc0000000025'::uuid,
       'cc010001-cc00-4cc0-8cc0-cc0000000001'::uuid,
       'cc010001-cc00-4cc0-8cc0-cc0000000011'::uuid,
       'expense', 10000, 'INR', '2026-12-28T00:00:00+05:30', 'spensa'
     ) $$,
  'creation_source_immutable',
  'C3 authenticated cannot INSERT with creation_source = ''spensa'''
);

reset role;

-- Confirm none of the forged rows were inserted
select is(
  (select count(*) from public.transactions
    where id IN (
      'cc010001-cc00-4cc0-8cc0-cc0000000023'::uuid,
      'cc010001-cc00-4cc0-8cc0-cc0000000024'::uuid,
      'cc010001-cc00-4cc0-8cc0-cc0000000025'::uuid
    )),
  0::bigint,
  'C4 no forged rows inserted — all three attempts rolled back'
);

-- ── D. authenticated CAN INSERT with creation_source = 'manual' ─────────────
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"cc010001-cc00-4cc0-8cc0-cc0000000001","role":"authenticated"}', true);

insert into public.transactions(
  id, user_id, account_id, type, amount_minor, currency, occurred_at, creation_source
) values (
  'cc010001-cc00-4cc0-8cc0-cc0000000026'::uuid,
  'cc010001-cc00-4cc0-8cc0-cc0000000001'::uuid,
  'cc010001-cc00-4cc0-8cc0-cc0000000011'::uuid,
  'expense', 20000, 'INR', '2026-12-28T00:00:00+05:30', 'manual'
);

reset role;
select is(
  (select creation_source from public.transactions
    where id = 'cc010001-cc00-4cc0-8cc0-cc0000000026'::uuid),
  'manual',
  'D1 authenticated can INSERT with creation_source = ''manual'''
);

-- ── E. authenticated CAN INSERT without specifying creation_source ────────────
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"cc010001-cc00-4cc0-8cc0-cc0000000001","role":"authenticated"}', true);

insert into public.transactions(
  id, user_id, account_id, type, amount_minor, currency, occurred_at
) values (
  'cc010001-cc00-4cc0-8cc0-cc0000000027'::uuid,
  'cc010001-cc00-4cc0-8cc0-cc0000000001'::uuid,
  'cc010001-cc00-4cc0-8cc0-cc0000000011'::uuid,
  'expense', 15000, 'INR', '2026-12-28T00:00:00+05:30'
);

reset role;
select is(
  (select creation_source from public.transactions
    where id = 'cc010001-cc00-4cc0-8cc0-cc0000000027'::uuid),
  'manual',
  'E1 authenticated INSERT without creation_source gets column default ''manual'' — WHEN skips'
);

-- ── F. trigger function metadata ─────────────────────────────────────────────
select ok(
  NOT (SELECT prosecdef FROM pg_proc
        WHERE proname = 'guard_creation_source_on_insert'
          AND pronamespace = 'public'::regnamespace),
  'F1 guard_creation_source_on_insert is SECURITY INVOKER (prosecdef = false)'
);

select finish();
rollback;
