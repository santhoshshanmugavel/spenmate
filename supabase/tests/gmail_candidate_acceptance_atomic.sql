-- pgTAP: public.accept_gmail_candidate_atomic
--
-- Run:  npx supabase test db supabase/tests/gmail_candidate_acceptance_atomic.sql
--       (requires `npx supabase start` with migrations through 20261221000006)
--
-- Single session, fully rolled back, synthetic fixtures only. Every assertion
-- calls the REAL function under a real `SET LOCAL ROLE` plus PostgREST-style JWT
-- claims, so the role checks run exactly as they do behind PostgREST.
-- Two-session concurrency and crash behaviour cannot be expressed in one session:
-- see gmail_candidate_acceptance_concurrency.sh. End-to-end HTTP behaviour (real
-- JWTs through PostgREST) is in gmail_candidate_acceptance_postgrest_auth.sh.
--
-- Coverage map
--   A  function metadata: SECURITY DEFINER, owner, pinned search_path, EXECUTE ACL
--   B  schema/object shadowing preconditions (no CREATE on public, pg_temp shadows)
--   C  service_role (intended server path): accept, balance, audit, occurred_at,
--      idempotent replay, rejection paths, cross-user, atomic rollback
--   D  authenticated: own candidate OK; other user / NULL sub / malformed sub denied
--   E  unsupported contexts: anon, PUBLIC-only role, claim/DB-role mismatch, owner
--   F  search_path / pg_temp shadowing of create_transaction and the three tables
--   G  identity hygiene (the call must not alter auth.uid()) and NULL handling

begin;
create extension if not exists pgtap with schema extensions;
select plan(70);

-- ── Fixtures (as the migration owner) ───────────────────────────────────────
insert into auth.users(id, email) values
  ('11111111-1111-4111-8111-111111111111', 'u1@acceptance-atomic.invalid'),
  ('22222222-2222-4222-8222-222222222222', 'u2@acceptance-atomic.invalid');

insert into public.accounts(id, user_id, type, name, currency, balance_minor) values
  ('a1111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', 'bank', 'U1 Bank', 'INR', 1000000),
  ('a2222222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222222', 'bank', 'U2 Bank', 'INR', 1000000);

insert into public.categories(id, user_id, name) values
  ('c1111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', 'U1 Category'),
  ('c2222222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222222', 'U2 Category');

-- 01 expense  02 income  03 transfer  04 unknown(NULL)  05 rejected
-- 06 authenticated-self  07 auth-matrix target (never accepted)  08/09/10 atomic-rollback
-- 11 soft-deleted replay  12 shadow test  13 other user's  14 unsupported-role target
-- 15 identity-hygiene probe (section G)
insert into public.gmail_financial_candidates
  (id, user_id, gmail_message_id, sender, parser_version, candidate_type, direction, review_status, confidence_score)
select ('d0000000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid,
       case when n = 13 then '22222222-2222-4222-8222-222222222222'::uuid
            else '11111111-1111-4111-8111-111111111111'::uuid end,
       'acc-atomic-' || n, 'bank@example.invalid', 'test@1', 'transaction',
       (case n when 2 then 'income' when 3 then 'transfer' when 4 then null else 'expense' end)::transaction_type,
       (case n when 5 then 'rejected' else 'pending' end)::staged_review_status,
       0.9
  from generate_series(1, 15) n;

create temp table results(label text primary key, j jsonb);
grant all on results to public;

create function pg_temp.claims(c text) returns void language sql as $$
  select set_config('request.jwt.claims', c, true);
$$;
grant execute on function pg_temp.claims(text) to public;

create function pg_temp.accept(
  p_user uuid, p_cand int, p_amt bigint default 1000,
  p_at timestamptz default '2026-12-11T00:00:00+05:30',
  p_acct uuid default 'a1111111-1111-4111-8111-111111111111',
  p_cat  uuid default 'c1111111-1111-4111-8111-111111111111'
) returns jsonb language sql as $$
  select public.accept_gmail_candidate_atomic(
    p_user, ('d0000000-0000-4000-8000-0000000000' || lpad(p_cand::text, 2, '0'))::uuid,
    p_acct, p_cat, p_amt, p_at)
$$;
grant execute on function pg_temp.accept(uuid, int, bigint, timestamptz, uuid, uuid) to public;

-- ── A. Function metadata ────────────────────────────────────────────────────
select has_function('public', 'accept_gmail_candidate_atomic',
  array['uuid','uuid','uuid','uuid','bigint','timestamp with time zone','text','text'],
  'A1 function exists with the expected signature');
select is_definer('public', 'accept_gmail_candidate_atomic',
  array['uuid','uuid','uuid','uuid','bigint','timestamp with time zone','text','text'],
  'A2 function is SECURITY DEFINER');
select function_owner_is('public', 'accept_gmail_candidate_atomic',
  array['uuid','uuid','uuid','uuid','bigint','timestamp with time zone','text','text'],
  'postgres', 'A3 function owner is postgres');
select is(
  (select proconfig from pg_proc where oid =
    'public.accept_gmail_candidate_atomic(uuid,uuid,uuid,uuid,bigint,timestamptz,text,text)'::regprocedure),
  array['search_path=public, pg_temp'],
  'A4 search_path is pinned to public, pg_temp');
select is(
  (select array_agg(g order by g) from (
     select coalesce(r.rolname::text, 'PUBLIC') as g
       from pg_proc p
      cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      left join pg_roles r on r.oid = a.grantee
      where p.oid = 'public.accept_gmail_candidate_atomic(uuid,uuid,uuid,uuid,bigint,timestamptz,text,text)'::regprocedure
        and a.privilege_type = 'EXECUTE') s),
  array['authenticated','postgres','service_role'],
  'A5 EXECUTE is held by exactly postgres, authenticated, service_role (no PUBLIC, no anon)');
select ok(not has_function_privilege('anon',
  'public.accept_gmail_candidate_atomic(uuid,uuid,uuid,uuid,bigint,timestamptz,text,text)', 'EXECUTE'),
  'A6 anon has no EXECUTE');
select ok(not has_function_privilege('authenticator',
  'public.accept_gmail_candidate_atomic(uuid,uuid,uuid,uuid,bigint,timestamptz,text,text)', 'EXECUTE'),
  'A7 the PostgREST login role authenticator has no direct EXECUTE');
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'accept_gmail_candidate_atomic'),
  1, 'A8 exactly one overload exists (no stale signature left behind)');

-- ── B. Shadowing preconditions ──────────────────────────────────────────────
select ok(not has_schema_privilege('anon', 'public', 'CREATE'), 'B1 anon cannot CREATE in schema public');
select ok(not has_schema_privilege('authenticated', 'public', 'CREATE'), 'B2 authenticated cannot CREATE in schema public');
select ok(not has_schema_privilege('service_role', 'public', 'CREATE'), 'B3 service_role cannot CREATE in schema public');
select is(
  (select count(*)::int from pg_namespace n
     cross join lateral aclexplode(n.nspacl) a
    where n.nspname = 'public' and a.grantee = 0 and a.privilege_type = 'CREATE'),
  0, 'B4 PUBLIC has no CREATE on schema public');
set local role authenticated;
select throws_ok($$create function public.create_transaction() returns int language sql as 'select 1'$$,
  '42501', null, 'B5 an authenticated session cannot plant a function in public');
reset role;

-- ── C. service_role: the intended server-side path ──────────────────────────
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');

select lives_ok($$insert into results select 'k1', pg_temp.accept('11111111-1111-4111-8111-111111111111', 1, 12345)$$,
  'C1 service_role accepts a pending expense candidate');
select lives_ok($$insert into results select 'k2', pg_temp.accept('11111111-1111-4111-8111-111111111111', 2, 50000, '2026-12-11T23:45:10-05:00')$$,
  'C2 service_role accepts a pending income candidate');
reset role;

select is((select j->'transaction'->>'type' from results where label='k1'), 'expense', 'C3 expense candidate produced an expense');
select is((select (j->'transaction'->>'amount_minor')::bigint from results where label='k1'), 12345::bigint, 'C4 amount is stored as integer minor units');
select is((select (j->'transaction'->>'occurred_at')::timestamptz from results where label='k1'),
  '2026-12-10 18:30:00+00'::timestamptz, 'C5 occurred_at keeps the exact instant (date-only input = IST midnight, not truncated)');
select is((select (j->'transaction'->>'occurred_at')::timestamptz from results where label='k2'),
  '2026-12-12 04:45:10+00'::timestamptz, 'C6 occurred_at keeps time-of-day and offset for a full timestamp (no ::date truncation)');
select is((select j->'transaction'->>'type' from results where label='k2'), 'income', 'C7 income candidate produced an income');
select is((select balance_minor from public.accounts where id = 'a1111111-1111-4111-8111-111111111111'),
  1037655::bigint, 'C8 balance moved by exactly -12345 (expense) and +50000 (income): 1000000 -> 1037655');
select is((select count(*)::int from public.audit_log
            where entity_id = (select (j->'transaction'->>'id')::uuid from results where label='k1')
              and action = 'create_transaction' and actor = 'web'),
  1, 'C9 create_transaction wrote its audit record');
select ok(exists(select 1 from public.gmail_financial_candidates c
                  where c.id = 'd0000000-0000-4000-8000-000000000001'
                    and c.review_status = 'accepted'
                    and c.created_transaction_id = (select (j->'transaction'->>'id')::uuid from results where label='k1')),
  'C10 candidate is accepted and linked to exactly the transaction that was created');
select is((select count(*)::int from public.transactions where user_id = '11111111-1111-4111-8111-111111111111'),
  2, 'C11 exactly two transactions exist (one per accepted candidate, no orphans)');

-- idempotent replay returns the same transaction and moves no money
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select lives_ok($$insert into results select 'k1_replay', pg_temp.accept('11111111-1111-4111-8111-111111111111', 1, 12345)$$,
  'C12 replaying an accepted candidate succeeds');
reset role;
select is((select j->'transaction'->>'id' from results where label='k1_replay'),
          (select j->'transaction'->>'id' from results where label='k1'),
  'C13 the replay returns the SAME transaction');
select is((select count(*)::int from public.transactions where user_id = '11111111-1111-4111-8111-111111111111'),
  2, 'C14 the replay created no second transaction');
select is((select balance_minor from public.accounts where id = 'a1111111-1111-4111-8111-111111111111'),
  1037655::bigint, 'C15 the replay moved no money');

-- rejection paths (each rolls back; state asserted afterwards)
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 3)$$, 'P0001', 'direction_not_acceptable',
  'C16 a transfer candidate is rejected (transfers never become income/expense)');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 4)$$, 'P0001', 'direction_not_acceptable',
  'C17 an unknown (NULL) direction is rejected');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 5)$$, 'P0001', 'already_reviewed',
  'C18 an already-rejected candidate is rejected');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 13)$$, 'P0001', 'not_found',
  'C19 service_role cannot accept another user''s candidate by passing the wrong user id');
select throws_ok($$select pg_temp.accept('22222222-2222-4222-8222-222222222222', 13, 1000, '2026-12-11T00:00:00+05:30', 'a1111111-1111-4111-8111-111111111111', 'c2222222-2222-4222-8222-222222222222')$$,
  'P0001', 'account_not_eligible', 'C20 an account that belongs to a different user is refused by create_transaction');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 8, 1000, '2026-12-11T00:00:00+05:30', 'a2222222-2222-4222-8222-222222222222')$$,
  'P0001', 'account_not_eligible', 'C21 candidate owner + foreign account: refused, candidate stays pending');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 9, 1000, '2026-12-11T00:00:00+05:30', 'a1111111-1111-4111-8111-111111111111', 'c2222222-2222-4222-8222-222222222222')$$,
  'P0001', 'category_not_found', 'C22 a category owned by another user is refused');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 10, 0)$$,
  'P0001', 'invalid_amount', 'C23 a non-positive amount is refused');
reset role;

select is((select count(*)::int from public.gmail_financial_candidates
            where id in ('d0000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-000000000004',
                         'd0000000-0000-4000-8000-000000000008','d0000000-0000-4000-8000-000000000009',
                         'd0000000-0000-4000-8000-000000000010','d0000000-0000-4000-8000-000000000013')
              and review_status = 'pending' and created_transaction_id is null),
  6, 'C24 every refused candidate is still pending with no link (atomic rollback)');
select is((select count(*)::int from public.transactions where user_id in
            ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222')),
  2, 'C25 refusals left no orphan transaction behind');
select is((select balance_minor from public.accounts where id = 'a1111111-1111-4111-8111-111111111111'), 1037655::bigint,
  'C26 refusals moved no money on the owner account');
select is((select balance_minor from public.accounts where id = 'a2222222-2222-4222-8222-222222222222'), 1000000::bigint,
  'C27 refusals moved no money on the other user''s account');

-- soft-deleted transaction: replay must not hand back a deleted row
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select lives_ok($$insert into results select 'k11', pg_temp.accept('11111111-1111-4111-8111-111111111111', 11, 2000)$$,
  'C28 candidate 11 accepted');
reset role;
update public.transactions set deleted_at = now()
 where id = (select (j->'transaction'->>'id')::uuid from results where label='k11');
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 11, 2000)$$,
  'P0001', 'already_accepted_no_transaction', 'C29 replay after the transaction was soft-deleted is refused, not served');
reset role;

-- ── D. authenticated callers ────────────────────────────────────────────────
set local role authenticated;
select pg_temp.claims('{"role":"authenticated","sub":"11111111-1111-4111-8111-111111111111"}');
select lives_ok($$insert into results select 'k6', pg_temp.accept('11111111-1111-4111-8111-111111111111', 6, 1000)$$,
  'D1 an authenticated user accepts their OWN candidate');
select lives_ok($$insert into results select 'k6_replay', pg_temp.accept('11111111-1111-4111-8111-111111111111', 6, 1000)$$,
  'D2 the authenticated owner can replay (idempotent)');
reset role;
select is((select j->'transaction'->>'id' from results where label='k6_replay'),
          (select j->'transaction'->>'id' from results where label='k6'),
  'D3 authenticated replay returns the same transaction');

set local role authenticated;
select pg_temp.claims('{"role":"authenticated","sub":"22222222-2222-4222-8222-222222222222"}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'D4 authenticated user 2 cannot act as user 1 (mismatched subject)');
select pg_temp.claims('{"role":"authenticated"}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'D5 authenticated context with NO subject is rejected (the null-uid gap)');
select pg_temp.claims('{"role":"authenticated","sub":null}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'D6 authenticated context with a JSON-null subject is rejected');
select pg_temp.claims('{"role":"authenticated","sub":""}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'D7 authenticated context with a malformed (empty) subject is rejected');
select pg_temp.claims('');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'D8 authenticated DB role with no claims at all is rejected');
select pg_temp.claims('{"role":"authenticated","sub":"22222222-2222-4222-8222-222222222222"}');
select throws_ok($$select pg_temp.accept(NULL, 7)$$,
  '42501', 'not_authorized', 'D9 a NULL p_user_id never authorizes');
reset role;

-- ── E. unsupported contexts ─────────────────────────────────────────────────
set local role anon;
select pg_temp.claims('{"role":"anon"}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'permission denied for function accept_gmail_candidate_atomic', 'E1 anon is denied at the grant level');
reset role;

set local role authenticated;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'E2 DB role authenticated + SPOOFED service_role claim is rejected');
reset role;

set local role service_role;
select pg_temp.claims('{"role":"authenticated","sub":"11111111-1111-4111-8111-111111111111"}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'E3 DB role service_role with an authenticated claim (mismatch) is rejected');
select pg_temp.claims('');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'E4 DB role service_role with NO claim is rejected (a NULL uid alone is not service_role)');
reset role;

select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'E5 the owner role (postgres) with a service_role claim string is rejected');
select pg_temp.claims('');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'E6 the owner role with no claims is rejected (direct DB sessions fail closed)');

create role probe_no_grants nologin;
create role probe_granted nologin;
grant probe_no_grants, probe_granted to postgres with inherit false, set true;
-- Harness only: let the probe roles call pgTAP's assertion functions. This does not
-- touch the function under test; anon/authenticated/service_role already hold this.
grant usage on schema extensions to probe_no_grants, probe_granted;
grant execute on function public.accept_gmail_candidate_atomic(uuid,uuid,uuid,uuid,bigint,timestamptz,text,text) to probe_granted;

set local role probe_no_grants;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'permission denied for function accept_gmail_candidate_atomic',
  'E7 a role holding only PUBLIC privileges is denied (PUBLIC has no EXECUTE)');
reset role;

set local role probe_granted;
select pg_temp.claims('{"role":"service_role"}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'E8 even if EXECUTE were mistakenly granted to another role, the function still fails closed');
select pg_temp.claims('{"role":"authenticated","sub":"11111111-1111-4111-8111-111111111111"}');
select throws_ok($$select pg_temp.accept('11111111-1111-4111-8111-111111111111', 7)$$,
  '42501', 'not_authorized', 'E9 ...and a matching authenticated claim does not help an unsupported DB role');
reset role;

-- state after every denial above
select is((select count(*)::int from public.gmail_financial_candidates
            where id = 'd0000000-0000-4000-8000-000000000007'
              and review_status = 'pending' and created_transaction_id is null),
  1, 'E10 the target candidate of every denied call is untouched');
select is((select count(*)::int from public.transactions where user_id = '11111111-1111-4111-8111-111111111111'
            and deleted_at is null),
  3, 'E11 only the three legitimately accepted transactions exist (01, 02, 06)');

-- ── F. search_path / object shadowing ───────────────────────────────────────
create function pg_temp.create_transaction(
  p_user_id uuid, p_account_id uuid, p_type transaction_type, p_amount_minor bigint, p_category_id uuid,
  p_occurred_at timestamptz, p_item_name text default null, p_merchant text default null,
  p_description text default null, p_actor audit_actor default 'web')
returns transactions language plpgsql as $$ begin raise exception 'SHADOW_FUNCTION_EXECUTED'; end $$;
create temp table gmail_financial_candidates (like public.gmail_financial_candidates);
create temp table transactions (like public.transactions);
create temp table accounts (like public.accounts);

set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select lives_ok($$insert into results select 'k12', pg_temp.accept('11111111-1111-4111-8111-111111111111', 12, 3000)$$,
  'F1 a pg_temp function/table shadowing create_transaction, candidates, transactions and accounts is ignored');
reset role;
select is((select count(*)::int from public.transactions where id = (select (j->'transaction'->>'id')::uuid from results where label='k12')),
  1, 'F2 the real public.transactions table received the row');
select is((select count(*)::int from pg_temp.transactions) + (select count(*)::int from pg_temp.gmail_financial_candidates),
  0, 'F3 the shadow tables received nothing');

-- ── G. identity hygiene and NULL handling ───────────────────────────────────
-- The function must leave the caller's identity context alone. An earlier revision
-- ran set_config('request.jwt.claim.sub', p_user_id, true). auth.uid() prefers that
-- individual setting over the request.jwt.claims JSON, so the call turned a
-- service_role context (uid NULL) into one that looked like the user for every
-- later statement of the same transaction.
set local role service_role;
select pg_temp.claims('{"role":"service_role"}');
select lives_ok($$insert into results select 'k15', pg_temp.accept('11111111-1111-4111-8111-111111111111', 15, 700)$$,
  'G1 service_role accepts a candidate (identity-hygiene probe)');
select is(auth.uid(), null::uuid,
  'G2 auth.uid() is still NULL after the call: the function does not impersonate the user');
select is(coalesce(current_setting('request.jwt.claim.sub', true), ''), '',
  'G3 the function did not write request.jwt.claim.sub');
select throws_ok($$select pg_temp.accept(NULL, 7)$$, 'P0001', 'not_found',
  'G4 service_role with a NULL user id finds no candidate and never reaches create_transaction');
reset role;

set local role authenticated;
select pg_temp.claims('{"role":"authenticated"}');
select throws_ok($$select pg_temp.accept(NULL, 7)$$, '42501', 'not_authorized',
  'G5 authenticated with no subject and a NULL user id: NULL never matches NULL');
reset role;

select * from finish();
rollback;
