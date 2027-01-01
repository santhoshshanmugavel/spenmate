-- pgTAP: MCP creation_source provenance on confirm_command_pre_refund
--
-- Coverage (migration 20261229000002):
--   T1  MCP-sourced confirmation → transaction.creation_source = 'mcp'
--   T1b Confirmation row transitions to 'confirmed' after confirm
--   T2  Web-sourced confirmation → transaction.creation_source = 'manual'
--   T3  Direct create_transaction (no source arg) → creation_source = 'manual'
--   T4  Authenticated client cannot INSERT creation_source='mcp' directly (VUL-019)
--   T5  Duplicate confirm_command_pre_refund call raises confirmation_not_pending
--
-- Auth pattern mirrors gmail_candidate_acceptance_atomic.sql:
--   set_config('request.jwt.claims', …) + SET LOCAL ROLE authenticated.
--
-- Run:  cat supabase/tests/mcp_provenance_confirm_command.sql | \
--         docker exec -i supabase_db_spencare psql -U postgres -d postgres

begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

-- ── Fixtures (as postgres) ───────────────────────────────────────────────────
insert into auth.users(id, email) values
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'mcp-prov@provenance.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor, institution, last4) values
  ('ffffffff-ffff-4fff-8fff-ffffffffffff',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
   'bank', 'Prov Bank', 'INR', 2000000, 'Test Bank', '0001');

insert into public.categories(id, user_id, name) values
  ('f1111111-f111-4f11-8f11-f11111111111',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
   'Prov Category');

-- Three confirmations: mcp-sourced, web-sourced, duplicate-test
insert into public.pending_confirmations
  (id, user_id, source, command_type, payload, preview, status, expires_at)
values
  ('e1000001-0000-4000-8000-000000000001',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
   'mcp', 'createTransaction',
   jsonb_build_object(
     'accountId',   'ffffffff-ffff-4fff-8fff-ffffffffffff',
     'type',        'expense',
     'amountMinor', 50000,
     'categoryId',  'f1111111-f111-4f11-8f11-f11111111111',
     'occurredAt',  '2026-12-28T00:00:00+00:00',
     'merchant',    'MCP Merchant'
   ),
   '{}'::jsonb, 'pending', now() + interval '10 minutes'),

  ('e2000002-0000-4000-8000-000000000002',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
   'web', 'createTransaction',
   jsonb_build_object(
     'accountId',   'ffffffff-ffff-4fff-8fff-ffffffffffff',
     'type',        'expense',
     'amountMinor', 75000,
     'categoryId',  'f1111111-f111-4f11-8f11-f11111111111',
     'occurredAt',  '2026-12-28T00:00:00+00:00',
     'merchant',    'Web Merchant'
   ),
   '{}'::jsonb, 'pending', now() + interval '10 minutes'),

  ('e3000003-0000-4000-8000-000000000003',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
   'web', 'createTransaction',
   jsonb_build_object(
     'accountId',   'ffffffff-ffff-4fff-8fff-ffffffffffff',
     'type',        'expense',
     'amountMinor', 25000,
     'categoryId',  'f1111111-f111-4f11-8f11-f11111111111',
     'occurredAt',  '2026-12-28T00:00:00+00:00',
     'merchant',    'Dup Merchant'
   ),
   '{}'::jsonb, 'pending', now() + interval '10 minutes');

-- Temp table holds transaction IDs returned by confirm calls
create temp table prov_results(label text primary key, txn_id uuid);
grant all on prov_results to public;

-- ── A1: function exists ──────────────────────────────────────────────────────
select ok(
  (select count(*)::int from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'confirm_command_pre_refund') > 0,
  'A1 confirm_command_pre_refund exists in public schema'
);

-- Set JWT claims to simulate authenticated user; keep DB role as postgres so
-- confirm_command_pre_refund (EXECUTE restricted to postgres/service_role) is callable.
-- auth.uid() reads request.jwt.claims regardless of DB role, satisfying the
-- function's own auth guard: auth.uid() IS NOT NULL AND p_user_id = auth.uid().
select set_config('request.jwt.claims',
  '{"sub":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","role":"authenticated"}',
  true);

-- ── T1: MCP-sourced confirmation → creation_source = 'mcp' ──────────────────
do $$
declare v_result jsonb;
begin
  v_result := public.confirm_command_pre_refund(
    'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
    'e1000001-0000-4000-8000-000000000001'::uuid,
    'web'::public.audit_actor
  );
  insert into prov_results values ('mcp_txn', (v_result->>'id')::uuid);
end;
$$;

select is(
  (select t.creation_source
     from public.transactions t
     join prov_results r on r.txn_id = t.id
    where r.label = 'mcp_txn'),
  'mcp',
  'T1 confirmation source=mcp → transaction.creation_source=mcp'
);

-- ── T1b: Confirmation row becomes 'confirmed' ────────────────────────────────
select is(
  (select status::text
     from public.pending_confirmations
    where id = 'e1000001-0000-4000-8000-000000000001'),
  'confirmed',
  'T1b pending_confirmations.status is confirmed after confirm'
);

-- ── T2: Web-sourced confirmation → creation_source = 'manual' ───────────────
do $$
declare v_result jsonb;
begin
  v_result := public.confirm_command_pre_refund(
    'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
    'e2000002-0000-4000-8000-000000000002'::uuid,
    'web'::public.audit_actor
  );
  insert into prov_results values ('web_txn', (v_result->>'id')::uuid);
end;
$$;

select is(
  (select t.creation_source
     from public.transactions t
     join prov_results r on r.txn_id = t.id
    where r.label = 'web_txn'),
  'manual',
  'T2 confirmation source=web → transaction.creation_source=manual'
);

-- ── T5: Duplicate confirmation raises confirmation_not_pending ───────────────
-- First confirm e3000003 (must succeed to set status=confirmed), then repeat.
do $$
declare v_result jsonb;
begin
  v_result := public.confirm_command_pre_refund(
    'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
    'e3000003-0000-4000-8000-000000000003'::uuid,
    'web'::public.audit_actor
  );
end;
$$;

select throws_ok(
  $q$ select public.confirm_command_pre_refund(
        'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
        'e3000003-0000-4000-8000-000000000003'::uuid,
        'web'::public.audit_actor) $q$,
  NULL,
  'confirmation_not_pending',
  'T5 duplicate confirm raises confirmation_not_pending'
);

-- ── T4: Authenticated INSERT with creation_source=mcp is blocked (VUL-019) ───
-- Switch to authenticated role so the BEFORE INSERT trigger sees current_user =
-- 'authenticated' (not in the postgres/service_role allowlist) and raises
-- creation_source_immutable (SQLSTATE 23514).
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","role":"authenticated"}',
  true);

select throws_ok(
  $q$ insert into public.transactions
         (user_id, account_id, type, amount_minor, occurred_at, creation_source)
       values (
         'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
         'ffffffff-ffff-4fff-8fff-ffffffffffff'::uuid,
         'expense'::public.transaction_type,
         1000,
         '2026-12-28T00:00:00+00:00'::timestamptz,
         'mcp'
       ) $q$,
  NULL,
  NULL,
  'T4 authenticated cannot INSERT creation_source=mcp directly (VUL-019 regression)'
);

-- ── T3: Direct create_transaction with no source → creation_source = 'manual' ─
set local role postgres;
select set_config('request.jwt.claims', '{}', true);

do $$
declare v_txn public.transactions;
begin
  v_txn := public.create_transaction(
    p_user_id      => 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
    p_account_id   => 'ffffffff-ffff-4fff-8fff-ffffffffffff'::uuid,
    p_type         => 'expense'::public.transaction_type,
    p_amount_minor => 10000,
    p_category_id  => 'f1111111-f111-4f11-8f11-f11111111111'::uuid,
    p_occurred_at  => '2026-12-28T00:00:00+00:00'::timestamptz
  );
  insert into prov_results values ('direct_txn', v_txn.id);
end;
$$;

select is(
  (select t.creation_source
     from public.transactions t
     join prov_results r on r.txn_id = t.id
    where r.label = 'direct_txn'),
  'manual',
  'T3 create_transaction with no source arg → creation_source=manual'
);

select * from finish();
rollback;
