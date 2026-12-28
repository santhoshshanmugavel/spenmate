-- Regression + authorization assertions for shared credit facility ownership.
-- Run after migration 20261214010000_cc_shared_limit_ownership.sql.
-- Synthetic fixtures only; the whole run is rolled back.
--
-- Authorization tests execute under SET LOCAL ROLE authenticated with a
-- simulated Supabase JWT (request.jwt.claim.sub / request.jwt.claims), never
-- as superuser. The deferred ownership trigger is exercised explicitly with
-- SET CONSTRAINTS ... IMMEDIATE because the outer transaction is rolled back.

begin;

-- ── Fixture ────────────────────────────────────────────────────────────────
do $$
declare
  v_a uuid := '11111111-1111-1111-1111-111111111111';
  v_b uuid := '22222222-2222-2222-2222-222222222222';
begin
  -- Cleanup (order respects the ON DELETE RESTRICT on limit history).
  delete from public.cc_relationship_limit_history where user_id in (v_a, v_b);
  delete from public.cc_credit_relationship_members where user_id in (v_a, v_b);
  delete from public.cc_credit_relationships        where user_id in (v_a, v_b);
  delete from public.accounts                       where user_id in (v_a, v_b);
  delete from public.security_settings              where user_id in (v_a, v_b);
  delete from public.profiles                       where user_id in (v_a, v_b);
  delete from auth.users                            where id in (v_a, v_b);

  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_a, 'shared-a@spencare.test', '{"display_name":"Shared A"}'::jsonb, now(), now(), now()),
         (v_b, 'shared-b@spencare.test', '{"display_name":"Shared B"}'::jsonb, now(), now(), now());

  -- institution/last4 are supplied below only because
  -- enforce_account_identity_contract_on_account (20261226000001, applied
  -- after this file was written) now requires them on every bank/
  -- credit_card INSERT; this suite is about shared-limit ownership, not
  -- identity, so the values themselves are arbitrary placeholders.
  insert into public.accounts (id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor, institution, last4) values
    ('aaaa0000-0000-0000-0000-000000000001', v_a, 'credit_card', 'A Card 1', 'INR', 0, 500000,  20000, 'HDFC Bank', '0001'),
    ('aaaa0000-0000-0000-0000-000000000002', v_a, 'credit_card', 'A Card 2', 'INR', 0, 300000,  15000, 'HDFC Bank', '0002'),
    ('aaaa0000-0000-0000-0000-000000000003', v_a, 'credit_card', 'A Card 3', 'INR', 0, 200000,   5000, 'ICICI Bank', '0003'),
    ('aaaa0000-0000-0000-0000-000000000004', v_a, 'credit_card', 'A Card 4', 'INR', 0, 100000,      0, 'ICICI Bank', '0004'),
    ('aaaa0000-0000-0000-0000-000000000005', v_a, 'credit_card', 'A Card USD', 'USD', 0, 400000, 0, 'Axis Bank', '0005'),
    ('aaaa0000-0000-0000-0000-000000000006', v_b, 'credit_card', 'B Card 1', 'INR', 0, 400000,  10000, 'HDFC Bank', '0006'),
    ('aaaa0000-0000-0000-0000-000000000007', v_a, 'bank', 'A Bank', 'INR', 1000000, null, null, 'SBI', '0007'),
    ('aaaa0000-0000-0000-0000-000000000008', v_a, 'cash', 'A Cash', 'INR', 50000, null, null, null, null),
    ('aaaa0000-0000-0000-0000-000000000009', v_a, 'bank', 'A Bank USD', 'USD', 100000, null, null, 'SBI', '0009'),
    ('aaaa0000-0000-0000-0000-000000000010', v_b, 'bank', 'B Bank', 'INR', 100000, null, null, 'SBI', '0010');

  -- Historical payment destination for a member card (must not be rewritten
  -- when the relationship default payment source changes).
  insert into public.credit_card_payment_sources (user_id, credit_card_account_id, payment_account_id)
  values (v_a, 'aaaa0000-0000-0000-0000-000000000001', 'aaaa0000-0000-0000-0000-000000000007')
  on conflict (credit_card_account_id) do nothing;
end $$;

-- ── Original assertions: required objects exist ─────────────────────────────
do $$
begin
  if to_regclass('public.cc_relationship_limit_history') is null then
    raise exception 'shared-limit audit history table missing';
  end if;
  if to_regprocedure('public.remove_cc_relationship_member(uuid,uuid,uuid,bigint)') is null then
    raise exception 'atomic member-removal RPC missing';
  end if;
  if to_regprocedure('public.create_cc_relationship_with_cards(uuid,text,bigint,text,uuid[])') is null then
    raise exception 'atomic relationship creation RPC missing';
  end if;
  if to_regprocedure('public.get_cc_relationship_accounting(uuid,uuid)') is null then
    raise exception 'relationship accounting RPC missing';
  end if;
  if to_regprocedure('public.get_credit_card_accounting(uuid,uuid)') is null then
    raise exception 'card accounting RPC missing';
  end if;
end $$;

-- ── Authenticated context ──────────────────────────────────────────────────
set local role authenticated;
set local "request.jwt.claim.sub" = '11111111-1111-1111-1111-111111111111';
set local "request.jwt.claims"  = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';

-- S1: create a shared facility from two standalone cards (happy path).
do $$
declare
  v_a   uuid := '11111111-1111-1111-1111-111111111111';
  v_rel uuid;
  r     record;
begin
  perform create_cc_relationship_with_cards(
    v_a, 'Facility A', 75000, 'INR',
    array['aaaa0000-0000-0000-0000-000000000001','aaaa0000-0000-0000-0000-000000000002']::uuid[]);
  select id into v_rel from public.cc_credit_relationships where user_id = v_a and name = 'Facility A';
  if v_rel is null then raise exception 'S1 FAIL: relationship not created'; end if;

  -- T11: shared aggregate accounting (used 20000+15000 = 35000; avail 40000; util ~46.67).
  select * into r from public.get_cc_relationship_accounting(v_a, v_rel);
  if r.group_used_minor <> 35000 then raise exception 'T11 FAIL: group_used % <> 35000', r.group_used_minor; end if;
  if r.group_available_minor <> 40000 then raise exception 'T11 FAIL: available % <> 40000', r.group_available_minor; end if;
  if round(r.group_utilization_percent, 2) <> 46.67 then raise exception 'T11 FAIL: util % <> 46.67', r.group_utilization_percent; end if;
  if r.member_count <> 2 then raise exception 'T11 FAIL: member_count % <> 2', r.member_count; end if;
  raise notice 'S1/T11 PASS: facility created, aggregate used=35000 avail=40000 util=46.67 members=2';
end $$;

-- NEW: brand-new physical cards created atomically inside a facility.
do $$
declare
  v_a uuid := '11111111-1111-1111-1111-111111111111';
  v_rel uuid;
  v_members int;
  v_null_limit int;
  v_used bigint;
  v_acc_before int;
  v_acc_after int;
  v_bad int;
  r jsonb;
begin
  -- institution/last4 required per card since 20261227000001 (applied after
  -- this file was written); arbitrary placeholders, this suite doesn't test identity.
  r := create_cc_relationship_with_new_cards(v_a, 'New Facility', 50000, 'INR',
    jsonb_build_array(
      jsonb_build_object('name','New A','institution','HDFC Bank','last4','1111','outstandingMinor',10000,'statementCloseDay',20,'paymentDueDay',5,'dueDateRelationship','following_month'),
      jsonb_build_object('name','New B','institution','ICICI Bank','last4','2222','outstandingMinor',5000)));
  v_rel := (r->>'id')::uuid;
  select count(*) into v_members from public.cc_credit_relationship_members where relationship_id = v_rel and user_id = v_a;
  select count(*) into v_null_limit
    from public.accounts a join public.cc_credit_relationship_members m on m.account_id = a.id
   where m.relationship_id = v_rel and a.credit_limit_minor is null;
  select group_used_minor into v_used from public.get_cc_relationship_accounting(v_a, v_rel);
  if v_members = 2 and v_null_limit = 2 and v_used = 15000 then
    raise notice 'NEW1/NEW2 PASS: 2 new member accounts, no active limits, aggregate=15000';
  else
    raise notice 'NEW1/NEW2 FAIL: members=% null_limit=% used=%', v_members, v_null_limit, v_used;
  end if;

  -- Atomic failure: invalid second card must leave no relationship or orphan account.
  select count(*) into v_acc_before from public.accounts where user_id = v_a;
  begin
    perform create_cc_relationship_with_new_cards(v_a, 'Bad Facility', 50000, 'INR',
      jsonb_build_array(
        jsonb_build_object('name','ok','outstandingMinor',0),
        jsonb_build_object('name','','outstandingMinor',0)));
    raise notice 'NEW3 FAIL: invalid card accepted';
  exception when others then null; end;
  select count(*) into v_acc_after from public.accounts where user_id = v_a;
  select count(*) into v_bad from public.cc_credit_relationships where name = 'Bad Facility';
  if v_acc_after = v_acc_before and v_bad = 0 then
    raise notice 'NEW3 PASS: failed creation left no relationship or orphan account';
  else
    raise notice 'NEW3 FAIL: accounts % -> %, bad relationship=%', v_acc_before, v_acc_after, v_bad;
  end if;

  -- Cross-user creation rejected.
  begin
    perform create_cc_relationship_with_new_cards(
      '22222222-2222-2222-2222-222222222222', 'Spoof', 50000, 'INR',
      jsonb_build_array(jsonb_build_object('name','a'), jsonb_build_object('name','b')));
    raise notice 'NEW4 FAIL: cross-user creation accepted';
  exception when others then raise notice 'NEW4 PASS: cross-user creation rejected: %', sqlerrm; end;
end $$;

-- NEW5: payment source is validated and created atomically with the facility.
do $$
declare
  v_a uuid := '11111111-1111-1111-1111-111111111111';
  v_acc_before int; v_acc_after int; v_bad int; r jsonb;
  -- institution/last4 required per card since 20261227000001 (applied after
  -- this file was written); arbitrary placeholders, this suite doesn't test identity.
  cards jsonb := jsonb_build_array(
    jsonb_build_object('name','p1','institution','HDFC Bank','last4','7001'),
    jsonb_build_object('name','p2','institution','ICICI Bank','last4','7002'));
begin
  r := create_cc_relationship_with_new_cards(v_a, 'PS Facility', 40000, 'INR', cards, 'aaaa0000-0000-0000-0000-000000000007');
  if (r->>'payment_source_account_id')::uuid = 'aaaa0000-0000-0000-0000-000000000007' then
    raise notice 'NEW5a PASS: valid payment source set atomically';
  else raise notice 'NEW5a FAIL: %', r->>'payment_source_account_id'; end if;

  r := create_cc_relationship_with_new_cards(v_a, 'PS Null', 40000, 'INR', cards, null);
  if r->>'payment_source_account_id' is null then
    raise notice 'NEW5b PASS: null payment source allowed';
  else raise notice 'NEW5b FAIL: %', r->>'payment_source_account_id'; end if;

  begin
    perform create_cc_relationship_with_new_cards(v_a, 'PS X', 40000, 'INR', cards, 'aaaa0000-0000-0000-0000-000000000010');
    raise notice 'NEW5c FAIL: cross-user source accepted';
  exception when others then raise notice 'NEW5c PASS: cross-user source rejected: %', sqlerrm; end;

  begin
    perform create_cc_relationship_with_new_cards(v_a, 'PS Type', 40000, 'INR', cards, 'aaaa0000-0000-0000-0000-000000000003');
    raise notice 'NEW5d FAIL: ineligible account type accepted';
  exception when others then raise notice 'NEW5d PASS: ineligible type rejected: %', sqlerrm; end;

  begin
    perform create_cc_relationship_with_new_cards(v_a, 'PS Cur', 40000, 'INR', cards, 'aaaa0000-0000-0000-0000-000000000009');
    raise notice 'NEW5e FAIL: currency mismatch accepted';
  exception when others then raise notice 'NEW5e PASS: currency mismatch rejected: %', sqlerrm; end;

  select count(*) into v_acc_before from public.accounts where user_id = v_a;
  begin
    perform create_cc_relationship_with_new_cards(v_a, 'PS Rollback', 40000, 'INR', cards, 'aaaa0000-0000-0000-0000-000000000010');
    raise notice 'NEW5f FAIL: rollback creation accepted';
  exception when others then null; end;
  select count(*) into v_acc_after from public.accounts where user_id = v_a;
  select count(*) into v_bad from public.cc_credit_relationships where name = 'PS Rollback';
  if v_acc_after = v_acc_before and v_bad = 0 then
    raise notice 'NEW5f PASS: failed payment source rolled back entire creation';
  else
    raise notice 'NEW5f FAIL: accounts % -> %, relationship=%', v_acc_before, v_acc_after, v_bad;
  end if;
end $$;

-- T5: duplicate membership rejected when grouping an already-membered card.
do $$
begin
  begin
    perform create_cc_relationship_with_cards(
      '11111111-1111-1111-1111-111111111111', 'Facility Dup', 100000, 'INR',
      array['aaaa0000-0000-0000-0000-000000000001','aaaa0000-0000-0000-0000-000000000003']::uuid[]);
    raise notice 'T5 FAIL: duplicate membership accepted';
  exception when others then
    raise notice 'T5 PASS: duplicate membership rejected: %', sqlerrm;
  end;
end $$;

-- T6: a card cannot belong to two relationships (add existing member elsewhere).
do $$
declare v_rel2 uuid;
begin
  perform create_cc_relationship_with_cards(
    '11111111-1111-1111-1111-111111111111', 'Facility B', 100000, 'INR',
    array['aaaa0000-0000-0000-0000-000000000003','aaaa0000-0000-0000-0000-000000000004']::uuid[]);
  select id into v_rel2 from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility B';
  begin
    perform add_cc_relationship_member(
      v_rel2, 'aaaa0000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111');
    raise notice 'T6 FAIL: card joined a second relationship';
  exception when others then
    raise notice 'T6 PASS: second membership rejected: %', sqlerrm;
  end;
end $$;

-- T7: currency mismatch rejected (USD card into INR facility).
do $$
declare v_rel uuid;
begin
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility A';
  begin
    perform add_cc_relationship_member(
      v_rel, 'aaaa0000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111');
    raise notice 'T7 FAIL: currency mismatch accepted';
  exception when others then
    raise notice 'T7 PASS: currency mismatch rejected: %', sqlerrm;
  end;
end $$;

-- T1: cross-user relationship creation rejected.
do $$
begin
  begin
    perform create_cc_relationship_with_cards(
      '22222222-2222-2222-2222-222222222222', 'Spoof', 100000, 'INR',
      array['aaaa0000-0000-0000-0000-000000000006','aaaa0000-0000-0000-0000-000000000003']::uuid[]);
    raise notice 'T1 FAIL: cross-user creation accepted';
  exception when others then
    raise notice 'T1 PASS: cross-user creation rejected: %', sqlerrm;
  end;
end $$;

-- T3: cross-user membership addition rejected (both spoofed user and foreign card).
do $$
declare v_rel uuid;
begin
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility A';
  begin
    perform add_cc_relationship_member(v_rel, 'aaaa0000-0000-0000-0000-000000000006', '22222222-2222-2222-2222-222222222222');
    raise notice 'T3a FAIL: cross-user add accepted';
  exception when others then raise notice 'T3a PASS: cross-user add rejected: %', sqlerrm; end;
  begin
    perform add_cc_relationship_member(v_rel, 'aaaa0000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111');
    raise notice 'T3b FAIL: foreign card add accepted';
  exception when others then raise notice 'T3b PASS: foreign card add rejected: %', sqlerrm; end;
end $$;

-- T4: cross-user membership removal rejected.
do $$
declare v_rel uuid;
begin
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility A';
  begin
    perform remove_cc_relationship_member(v_rel, 'aaaa0000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 500000);
    raise notice 'T4 FAIL: cross-user removal accepted';
  exception when others then raise notice 'T4 PASS: cross-user removal rejected: %', sqlerrm; end;
end $$;

-- T2: cross-user relationship reads rejected (RLS returns nothing).
do $$
declare n int;
begin
  select count(*) into n from public.cc_credit_relationships
   where user_id = '22222222-2222-2222-2222-222222222222';
  if n = 0 then raise notice 'T2 PASS: cross-user relationship read blocked (0 rows)';
  else raise notice 'T2 FAIL: saw % foreign relationship rows', n; end if;
end $$;

-- T9a: a shared member cannot receive an active individual limit via the RPC.
do $$
begin
  begin
    perform update_standalone_credit_limit(
      '11111111-1111-1111-1111-111111111111', 'aaaa0000-0000-0000-0000-000000000001', 99999, 'web');
    raise notice 'T12 FAIL: standalone-limit RPC accepted a shared member';
  exception when others then raise notice 'T12 PASS: standalone-limit RPC rejects shared member: %', sqlerrm; end;
end $$;

-- T9b: a shared member cannot receive an active limit via direct UPDATE (column grant).
do $$
begin
  begin
    update public.accounts set credit_limit_minor = 999
     where id = 'aaaa0000-0000-0000-0000-000000000001';
    raise notice 'T9b FAIL: direct limit update on shared member succeeded';
  exception when others then raise notice 'T9b PASS: direct limit update blocked: %', sqlerrm; end;
end $$;

-- T8a: owner updates the relationship limit via the audited RPC.
do $$
declare v_rel uuid; v_before int; v_after int; r jsonb;
begin
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility A';
  select count(*) into v_before from public.audit_log
   where action = 'update_cc_relationship_limit' and entity_id = v_rel;
  r := update_cc_relationship_limit(
    '11111111-1111-1111-1111-111111111111', v_rel, 80000, 'web');
  select count(*) into v_after from public.audit_log
   where action = 'update_cc_relationship_limit' and entity_id = v_rel;
  if (r->>'credit_limit_minor')::bigint = 80000 and v_after = v_before + 1 then
    raise notice 'T8a PASS: owner RPC set limit=80000 and wrote audit (% -> %)', v_before, v_after;
  else
    raise notice 'T8a FAIL: limit=% audit % -> %', r->>'credit_limit_minor', v_before, v_after;
  end if;
end $$;

-- T8b: invalid limit rejected by the RPC (validated before constraints).
do $$
declare v_rel uuid;
begin
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility A';
  begin
    perform update_cc_relationship_limit('11111111-1111-1111-1111-111111111111', v_rel, 0, 'web');
    raise notice 'T8b FAIL: zero limit accepted';
  exception when others then raise notice 'T8b PASS: invalid limit rejected: %', sqlerrm; end;
end $$;

-- T8e: spoofed owner rejected by the RPC.
do $$
declare v_rel uuid;
begin
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility A';
  begin
    perform update_cc_relationship_limit('22222222-2222-2222-2222-222222222222', v_rel, 5000, 'web');
    raise notice 'T8e FAIL: spoofed owner accepted';
  exception when others then raise notice 'T8e PASS: spoofed owner rejected: %', sqlerrm; end;
end $$;

-- T8f: direct limit mutation by the owner is blocked by column grants.
do $$
declare v_rel uuid;
begin
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility A';
  begin
    update public.cc_credit_relationships set credit_limit_minor = 1 where id = v_rel;
    raise notice 'T8f FAIL: direct limit update allowed';
  exception when others then raise notice 'T8f PASS: direct limit update blocked: %', sqlerrm; end;
end $$;

-- T8c: cross-user metadata update affects no rows (RLS still enforced).
set local "request.jwt.claim.sub" = '22222222-2222-2222-2222-222222222222';
set local "request.jwt.claims"  = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
do $$
declare n int;
begin
  update public.cc_credit_relationships set name = 'hijack'
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility A';
  get diagnostics n = row_count;
  if n = 0 then raise notice 'T8c PASS: cross-user metadata update blocked (0 rows)';
  else raise notice 'T8c FAIL: cross-user update touched % rows', n; end if;
end $$;

-- T8d: cross-user limit RPC blocked for a non-owned relationship id.
do $$
begin
  begin
    perform update_cc_relationship_limit(
      '22222222-2222-2222-2222-222222222222',
      'ffffffff-ffff-ffff-ffff-ffffffffffff', 5000, 'web');
    raise notice 'T8d FAIL: cross-user RPC accepted unknown relationship';
  exception when others then raise notice 'T8d PASS: cross-user RPC rejected: %', sqlerrm; end;
end $$;

-- T2b: cross-user read of a specific relationship id.
do $$
declare n int;
begin
  select count(*) into n from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111';
  if n = 0 then raise notice 'T2b PASS: cross-user read sees 0 rows';
  else raise notice 'T2b FAIL: saw % rows', n; end if;
end $$;

-- Back to owner A.
set local "request.jwt.claim.sub" = '11111111-1111-1111-1111-111111111111';
set local "request.jwt.claims"  = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';

-- T13/T14: atomic creation failure leaves no partial relationship or members.
do $$
declare before_n int; after_n int; before_m int; after_m int;
begin
  select count(*) into before_n from public.cc_credit_relationships where user_id = '11111111-1111-1111-1111-111111111111';
  select count(*) into before_m from public.cc_credit_relationship_members where user_id = '11111111-1111-1111-1111-111111111111';
  begin
    perform create_cc_relationship_with_cards(
      '11111111-1111-1111-1111-111111111111', 'Broken', 100000, 'INR',
      array['aaaa0000-0000-0000-0000-000000000005','aaaa0000-0000-0000-0000-000000000003']::uuid[]); -- USD + INR mismatch
    raise notice 'T13 FAIL: mismatched creation accepted';
  exception when others then null; end;
  select count(*) into after_n from public.cc_credit_relationships where user_id = '11111111-1111-1111-1111-111111111111';
  select count(*) into after_m from public.cc_credit_relationship_members where user_id = '11111111-1111-1111-1111-111111111111';
  if after_n = before_n and after_m = before_m then
    raise notice 'T13/T14 PASS: failed creation left no partial relationship or members (rel % -> %, members % -> %)', before_n, after_n, before_m, after_m;
  else
    raise notice 'T13/T14 FAIL: partial state rel % -> %, members % -> %', before_n, after_n, before_m, after_m;
  end if;
end $$;

-- A. Payment source (relationship default) ─────────────────────────────────
-- Owner sets, changes and clears the default; currency/type/ownership are
-- validated; historical card payment destination is never rewritten.
do $$
declare
  v_rel uuid; v_before uuid; v_after uuid; r jsonb;
  v_a uuid := '11111111-1111-1111-1111-111111111111';
begin
  select id into v_rel from public.cc_credit_relationships where user_id = v_a and name = 'Facility A';
  select payment_account_id into v_before from public.credit_card_payment_sources
   where credit_card_account_id = 'aaaa0000-0000-0000-0000-000000000001';

  r := set_cc_relationship_payment_source(v_a, v_rel, 'aaaa0000-0000-0000-0000-000000000007', 'web');
  if (r->>'payment_source_account_id')::uuid = 'aaaa0000-0000-0000-0000-000000000007' then
    raise notice 'PS1 PASS: owner selected a valid payment source';
  else raise notice 'PS1 FAIL: %', r->>'payment_source_account_id'; end if;

  r := set_cc_relationship_payment_source(v_a, v_rel, 'aaaa0000-0000-0000-0000-000000000008', 'web');
  if (r->>'payment_source_account_id')::uuid = 'aaaa0000-0000-0000-0000-000000000008' then
    raise notice 'PS4 PASS: default payment source changed';
  else raise notice 'PS4 FAIL: %', r->>'payment_source_account_id'; end if;

  r := set_cc_relationship_payment_source(v_a, v_rel, null, 'web');
  if r->>'payment_source_account_id' is null then
    raise notice 'PS5 PASS: default payment source cleared';
  else raise notice 'PS5 FAIL: not cleared'; end if;

  select payment_account_id into v_after from public.credit_card_payment_sources
   where credit_card_account_id = 'aaaa0000-0000-0000-0000-000000000001';
  if v_before = v_after then
    raise notice 'PS6 PASS: historical payment destination unchanged (%)', v_after;
  else raise notice 'PS6 FAIL: destination rewritten % -> %', v_before, v_after; end if;

  begin
    perform set_cc_relationship_payment_source(v_a, v_rel, 'aaaa0000-0000-0000-0000-000000000009', 'web');
    raise notice 'PS3 FAIL: currency mismatch accepted';
  exception when others then raise notice 'PS3 PASS: currency mismatch rejected: %', sqlerrm; end;

  begin
    perform set_cc_relationship_payment_source(v_a, v_rel, 'aaaa0000-0000-0000-0000-000000000003', 'web');
    raise notice 'PS-type FAIL: credit-card source accepted';
  exception when others then raise notice 'PS-type PASS: ineligible type rejected: %', sqlerrm; end;

  begin
    perform set_cc_relationship_payment_source(v_a, v_rel, 'aaaa0000-0000-0000-0000-000000000010', 'web');
    raise notice 'PS2 FAIL: cross-user source accepted';
  exception when others then raise notice 'PS2 PASS: cross-user source rejected: %', sqlerrm; end;
end $$;

-- T10: removing members restores limits; relationship is kept (not deleted);
-- explicit close preserves accounts + history.
do $$
declare v_rel uuid; v_acc int; v_hist int; v_rel_after int; v_closed timestamptz;
begin
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility A';
  perform remove_cc_relationship_member(v_rel, 'aaaa0000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 450000);
  perform remove_cc_relationship_member(v_rel, 'aaaa0000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 250000);
  select count(*) into v_rel_after from public.cc_credit_relationships where id = v_rel;
  select count(*) into v_acc from public.accounts where id = 'aaaa0000-0000-0000-0000-000000000001';
  select count(*) into v_hist from public.cc_relationship_limit_history
   where account_id in ('aaaa0000-0000-0000-0000-000000000001','aaaa0000-0000-0000-0000-000000000002');
  if v_rel_after = 1 and v_acc = 1 and v_hist >= 4 then
    raise notice 'T10a PASS: empty relationship kept, member accounts preserved, history rows=%', v_hist;
  else
    raise notice 'T10a FAIL: rel_after=% account_exists=% history=%', v_rel_after, v_acc, v_hist;
  end if;

  perform close_cc_relationship('11111111-1111-1111-1111-111111111111', v_rel, 'web');
  select closed_at into v_closed from public.cc_credit_relationships where id = v_rel;
  if v_closed is not null then
    raise notice 'T10b/L1 PASS: empty relationship explicitly closed, accounts + history preserved';
  else raise notice 'T10b/L1 FAIL: relationship not closed'; end if;
end $$;

-- L3: a closed relationship rejects new members.
do $$
declare v_rel uuid;
begin
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility A';
  begin
    perform add_cc_relationship_member(v_rel, 'aaaa0000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111');
    raise notice 'L3 FAIL: closed relationship accepted a member';
  exception when others then raise notice 'L3 PASS: closed relationship rejected member: %', sqlerrm; end;
end $$;

-- L4: a closed relationship rejects limit changes.
do $$
declare v_rel uuid;
begin
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility A';
  begin
    perform update_cc_relationship_limit('11111111-1111-1111-1111-111111111111', v_rel, 5000, 'web');
    raise notice 'L4 FAIL: closed relationship limit changed';
  exception when others then raise notice 'L4 PASS: closed relationship rejected limit change: %', sqlerrm; end;
end $$;

-- ── Back to superuser for deferred-trigger and post-state checks ───────────
reset role;

-- T9c: deferred ownership trigger rejects an active limit on a member.
-- (Rebuild a facility first, then force the deferred constraint to fire.)
do $$
declare v_rel uuid;
begin
  perform create_cc_relationship_with_cards(
    '11111111-1111-1111-1111-111111111111', 'Facility C', 100000, 'INR',
    array['aaaa0000-0000-0000-0000-000000000001','aaaa0000-0000-0000-0000-000000000002']::uuid[]);
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility C';
  begin
    update public.accounts set credit_limit_minor = 999
     where id = 'aaaa0000-0000-0000-0000-000000000001';
    execute 'set constraints require_credit_limit_owner_after_account_write_trigger immediate';
    raise notice 'T9c FAIL: deferred trigger allowed member limit';
  exception when others then
    raise notice 'T9c PASS: deferred trigger rejected member limit: %', sqlerrm;
  end;
end $$;

-- L2: a relationship that still has members cannot be closed.
do $$
declare v_rel uuid;
begin
  select id into v_rel from public.cc_credit_relationships
   where user_id = '11111111-1111-1111-1111-111111111111' and name = 'Facility C';
  begin
    perform close_cc_relationship('11111111-1111-1111-1111-111111111111', v_rel, 'web');
    raise notice 'L2 FAIL: relationship with members was closed';
  exception when others then raise notice 'L2 PASS: close with members rejected: %', sqlerrm; end;
end $$;

-- L7: history FK protects accounts from hard deletion, but archiving works.
do $$
begin
  begin
    delete from public.accounts where id = 'aaaa0000-0000-0000-0000-000000000001';
    raise notice 'L7a FAIL: hard delete of account with history succeeded';
  exception when others then raise notice 'L7a PASS: hard delete blocked by history FK: %', sqlerrm; end;
  begin
    update public.accounts set is_archived = true where id = 'aaaa0000-0000-0000-0000-000000000001';
    raise notice 'L7b PASS: archiving an account with history works';
  exception when others then raise notice 'L7b FAIL: archiving blocked: %', sqlerrm; end;
end $$;

rollback;
