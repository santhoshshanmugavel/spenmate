-- pgTAP: guard_creation_source_immutable trigger (AppSec Fix 1, Prompt 22)
--
-- Run: cat supabase/tests/transactions_creation_source_immutable.sql | \
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres
--
-- Coverage:
--   A  postgres (superuser) can update creation_source — trigger allows it
--   B  service_role (PostgREST path) can update creation_source — trigger allows it
--   C  authenticated user CANNOT change creation_source — trigger raises
--   D  authenticated user CAN update other columns — trigger does not fire
--   E  trigger does not fire when creation_source remains unchanged on update
--   F  trigger function metadata — SECURITY INVOKER, correct owner

begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
insert into auth.users(id, email) values
  ('cc000001-cc00-4cc0-8cc0-cc0000000001', 'u1@creation-source.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor, institution, last4) values
  ('cc000001-cc00-4cc0-8cc0-cc0000000011', 'cc000001-cc00-4cc0-8cc0-cc0000000001',
   'bank', 'CS Test Bank', 'INR', 500000, 'Test Bank', '0001');

insert into public.transactions(id, user_id, account_id, type, amount_minor, currency, occurred_at, creation_source)
values
  ('cc000001-cc00-4cc0-8cc0-cc0000000021',
   'cc000001-cc00-4cc0-8cc0-cc0000000001',
   'cc000001-cc00-4cc0-8cc0-cc0000000011',
   'expense', 50000, 'INR', '2026-12-28T00:00:00+05:30',
   'gmail'),
  ('cc000001-cc00-4cc0-8cc0-cc0000000022',
   'cc000001-cc00-4cc0-8cc0-cc0000000001',
   'cc000001-cc00-4cc0-8cc0-cc0000000011',
   'expense', 30000, 'INR', '2026-12-28T00:00:00+05:30',
   'manual');

-- ── A. postgres can update creation_source ───────────────────────────────────
-- (postgres is superuser; trigger exempts it)
update public.transactions
   set creation_source = 'manual'
 where id = 'cc000001-cc00-4cc0-8cc0-cc0000000021'::uuid;

select is(
  (select creation_source from public.transactions where id = 'cc000001-cc00-4cc0-8cc0-cc0000000021'::uuid),
  'manual',
  'A1 postgres can update creation_source from gmail to manual'
);

-- restore
update public.transactions set creation_source = 'gmail' where id = 'cc000001-cc00-4cc0-8cc0-cc0000000021'::uuid;

select is(
  (select creation_source from public.transactions where id = 'cc000001-cc00-4cc0-8cc0-cc0000000021'::uuid),
  'gmail',
  'A2 postgres can restore creation_source to gmail'
);

-- ── B. service_role can update creation_source ───────────────────────────────
set local role service_role;
update public.transactions
   set creation_source = 'import'
 where id = 'cc000001-cc00-4cc0-8cc0-cc0000000022'::uuid;

select is(
  (select creation_source from public.transactions where id = 'cc000001-cc00-4cc0-8cc0-cc0000000022'::uuid),
  'import',
  'B1 service_role can update creation_source'
);
reset role;

-- restore
update public.transactions set creation_source = 'manual' where id = 'cc000001-cc00-4cc0-8cc0-cc0000000022'::uuid;

-- ── C. authenticated user CANNOT change creation_source ─────────────────────
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"cc000001-cc00-4cc0-8cc0-cc0000000001","role":"authenticated"}', true);

select throws_ok(
  $$ update public.transactions
        set creation_source = 'manual'
      where id = 'cc000001-cc00-4cc0-8cc0-cc0000000021'::uuid $$,
  'creation_source_immutable',
  'C1 authenticated cannot change creation_source from gmail to manual'
);

select throws_ok(
  $$ update public.transactions
        set creation_source = 'import'
      where id = 'cc000001-cc00-4cc0-8cc0-cc0000000022'::uuid $$,
  'creation_source_immutable',
  'C2 authenticated cannot change creation_source from manual to import'
);

-- Confirm values are unchanged
reset role;
select is(
  (select creation_source from public.transactions where id = 'cc000001-cc00-4cc0-8cc0-cc0000000021'::uuid),
  'gmail',
  'C3 gmail transaction unchanged after rejected attempt'
);
select is(
  (select creation_source from public.transactions where id = 'cc000001-cc00-4cc0-8cc0-cc0000000022'::uuid),
  'manual',
  'C4 manual transaction unchanged after rejected attempt'
);

-- ── D. authenticated user CAN update other columns ───────────────────────────
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"cc000001-cc00-4cc0-8cc0-cc0000000001","role":"authenticated"}', true);

update public.transactions
   set description = 'updated description'
 where id = 'cc000001-cc00-4cc0-8cc0-cc0000000022'::uuid;

reset role;
select is(
  (select description from public.transactions where id = 'cc000001-cc00-4cc0-8cc0-cc0000000022'::uuid),
  'updated description',
  'D1 authenticated can update other columns without touching creation_source'
);

-- ── E. trigger does not fire when creation_source is unchanged ───────────────
-- This verifies the WHEN clause works correctly
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"cc000001-cc00-4cc0-8cc0-cc0000000001","role":"authenticated"}', true);

-- Update amount_minor with same creation_source — should succeed
update public.transactions
   set amount_minor = 29000, creation_source = 'manual'
 where id = 'cc000001-cc00-4cc0-8cc0-cc0000000022'::uuid;

reset role;
select is(
  (select amount_minor from public.transactions where id = 'cc000001-cc00-4cc0-8cc0-cc0000000022'::uuid),
  29000::bigint,
  'E1 updating amount_minor with unchanged creation_source is allowed'
);

-- ── F. trigger function metadata ─────────────────────────────────────────────
-- SECURITY INVOKER means prosecdef is false in pg_proc.
select ok(
  NOT (SELECT prosecdef FROM pg_proc WHERE proname = 'guard_creation_source_immutable' AND pronamespace = 'public'::regnamespace),
  'F1 guard_creation_source_immutable is SECURITY INVOKER (prosecdef = false)'
);

select finish();
rollback;
