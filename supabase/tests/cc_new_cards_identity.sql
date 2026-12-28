-- Regression assertions for per-card institution/last4 identity on
-- create_cc_relationship_with_new_cards(). Run after migration
-- 20261227000001_cc_new_cards_identity.sql.
-- Synthetic fixtures only; the whole run is rolled back.
--
-- Authorization tests execute under SET LOCAL ROLE authenticated with a
-- simulated Supabase JWT (request.jwt.claim.sub / request.jwt.claims),
-- never as superuser -- same convention as
-- supabase/tests/cc_shared_limit_ownership.sql, which this file
-- complements (that file does not exercise institution/last4 at all).

begin;

-- ── Fixture ────────────────────────────────────────────────────────────────
do $$
declare
  v_c uuid := '33333333-3333-3333-3333-333333333333';
  v_d uuid := '44444444-4444-4444-4444-444444444444';
begin
  delete from public.cc_relationship_limit_history where user_id in (v_c, v_d);
  delete from public.cc_credit_relationship_members where user_id in (v_c, v_d);
  delete from public.cc_credit_relationships        where user_id in (v_c, v_d);
  delete from public.accounts                       where user_id in (v_c, v_d);
  delete from public.security_settings              where user_id in (v_c, v_d);
  delete from public.profiles                       where user_id in (v_c, v_d);
  delete from auth.users                            where id in (v_c, v_d);

  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_c, 'identity-c@spencare.test', '{"display_name":"Identity C"}'::jsonb, now(), now(), now()),
         (v_d, 'identity-d@spencare.test', '{"display_name":"Identity D"}'::jsonb, now(), now(), now());
end $$;

-- ── Authenticated context (user C) ──────────────────────────────────────────
set local role authenticated;
set local "request.jwt.claim.sub" = '33333333-3333-3333-3333-333333333333';
set local "request.jwt.claims"  = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';

-- I1: valid institution+last4 per card accepted; distinct values stored
-- correctly per card (not swapped); a leading-zero last4 is stored as the
-- exact text '0012', never coerced to a number.
do $$
declare
  v_c uuid := '33333333-3333-3333-3333-333333333333';
  v_rel uuid;
  r jsonb;
  v_inst1 text; v_last1 text; v_inst2 text; v_last2 text;
begin
  r := create_cc_relationship_with_new_cards(v_c, 'Identity Facility', 50000, 'INR',
    jsonb_build_array(
      jsonb_build_object('name', 'Card One', 'institution', 'HDFC Bank', 'last4', '0012'),
      jsonb_build_object('name', 'Card Two', 'institution', 'ICICI Bank', 'last4', '4321')));
  v_rel := (r->>'id')::uuid;

  select a.institution, a.last4 into v_inst1, v_last1
    from public.accounts a join public.cc_credit_relationship_members m on m.account_id = a.id
   where m.relationship_id = v_rel and a.name = 'Card One';
  select a.institution, a.last4 into v_inst2, v_last2
    from public.accounts a join public.cc_credit_relationship_members m on m.account_id = a.id
   where m.relationship_id = v_rel and a.name = 'Card Two';

  if v_inst1 = 'HDFC Bank' and v_last1 = '0012' and v_inst2 = 'ICICI Bank' and v_last2 = '4321' then
    raise notice 'I1 PASS: distinct institution/last4 stored per card (card1=%/%, card2=%/%)', v_inst1, v_last1, v_inst2, v_last2;
  else
    raise notice 'I1 FAIL: card1=(%,%) card2=(%,%)', v_inst1, v_last1, v_inst2, v_last2;
  end if;

  if v_last1 = '0012' and length(v_last1) = 4 then
    raise notice 'I1b PASS: last4 ''0012'' stored as exact 4-character text, not coerced to a number';
  else
    raise notice 'I1b FAIL: last4 stored as %', v_last1;
  end if;
end $$;

-- I2: missing institution rejected.
do $$
declare v_c uuid := '33333333-3333-3333-3333-333333333333';
begin
  begin
    perform create_cc_relationship_with_new_cards(v_c, 'Missing Institution', 50000, 'INR',
      jsonb_build_array(
        jsonb_build_object('name', 'Ok Card', 'institution', 'HDFC Bank', 'last4', '1234'),
        jsonb_build_object('name', 'Bad Card', 'last4', '1234')));
    raise notice 'I2 FAIL: missing institution accepted';
  exception when others then
    if sqlerrm = 'invalid_card_institution' then
      raise notice 'I2 PASS: missing institution rejected: %', sqlerrm;
    else
      raise notice 'I2 FAIL: wrong error for missing institution: %', sqlerrm;
    end if;
  end;
end $$;

-- I3: missing last4 rejected.
do $$
declare v_c uuid := '33333333-3333-3333-3333-333333333333';
begin
  begin
    perform create_cc_relationship_with_new_cards(v_c, 'Missing Last4', 50000, 'INR',
      jsonb_build_array(
        jsonb_build_object('name', 'Ok Card', 'institution', 'HDFC Bank', 'last4', '1234'),
        jsonb_build_object('name', 'Bad Card', 'institution', 'ICICI Bank')));
    raise notice 'I3 FAIL: missing last4 accepted';
  exception when others then
    if sqlerrm = 'invalid_card_last4' then
      raise notice 'I3 PASS: missing last4 rejected: %', sqlerrm;
    else
      raise notice 'I3 FAIL: wrong error for missing last4: %', sqlerrm;
    end if;
  end;
end $$;

-- I4: malformed last4 rejected -- letters, 3 digits, 5 digits, and embedded
-- / leading / trailing whitespace are all rejected by the same check.
do $$
declare
  v_c uuid := '33333333-3333-3333-3333-333333333333';
  v_bad text[] := array['12ab', '123', '12345', ' 1234', '1234 ', '12 34'];
  v_val text;
begin
  foreach v_val in array v_bad loop
    begin
      perform create_cc_relationship_with_new_cards(v_c, 'Malformed Last4', 50000, 'INR',
        jsonb_build_array(
          jsonb_build_object('name', 'Ok Card', 'institution', 'HDFC Bank', 'last4', '1234'),
          jsonb_build_object('name', 'Bad Card', 'institution', 'ICICI Bank', 'last4', v_val)));
      raise notice 'I4 FAIL: malformed last4 % accepted', v_val;
    exception when others then
      if sqlerrm = 'invalid_card_last4' then
        raise notice 'I4 PASS: malformed last4 % rejected: %', v_val, sqlerrm;
      else
        raise notice 'I4 FAIL: wrong error for malformed last4 %: %', v_val, sqlerrm;
      end if;
    end;
  end loop;
end $$;

-- I5: different institutions across cards in the same facility are both
-- accepted and stored correctly -- three cards, to rule out any off-by-one
-- assignment across loop iterations (not just a two-card swap).
do $$
declare
  v_c uuid := '33333333-3333-3333-3333-333333333333';
  v_rel uuid;
  r jsonb;
  v_count int;
begin
  r := create_cc_relationship_with_new_cards(v_c, 'Three Card Facility', 90000, 'INR',
    jsonb_build_array(
      jsonb_build_object('name', 'Card Alpha', 'institution', 'HDFC Bank', 'last4', '1111'),
      jsonb_build_object('name', 'Card Beta', 'institution', 'ICICI Bank', 'last4', '2222'),
      jsonb_build_object('name', 'Card Gamma', 'institution', 'Axis Bank', 'last4', '3333')));
  v_rel := (r->>'id')::uuid;

  select count(*) into v_count
    from public.accounts a join public.cc_credit_relationship_members m on m.account_id = a.id
   where m.relationship_id = v_rel
     and (
       (a.name = 'Card Alpha' and a.institution = 'HDFC Bank' and a.last4 = '1111') or
       (a.name = 'Card Beta'  and a.institution = 'ICICI Bank' and a.last4 = '2222') or
       (a.name = 'Card Gamma' and a.institution = 'Axis Bank'  and a.last4 = '3333')
     );
  if v_count = 3 then
    raise notice 'I5 PASS: three distinct institution/last4 pairs stored correctly, no cross-card contamination';
  else
    raise notice 'I5 FAIL: only % of 3 cards had correctly-matched identity', v_count;
  end if;
end $$;

-- I6: one invalid card among otherwise-valid cards leaves no partial
-- relationship, account or membership (mirrors NEW3/T13-T14 in
-- cc_shared_limit_ownership.sql).
do $$
declare
  v_c uuid := '33333333-3333-3333-3333-333333333333';
  v_acc_before int; v_acc_after int;
  v_mem_before int; v_mem_after int;
  v_bad int;
begin
  select count(*) into v_acc_before from public.accounts where user_id = v_c;
  select count(*) into v_mem_before from public.cc_credit_relationship_members where user_id = v_c;

  begin
    perform create_cc_relationship_with_new_cards(v_c, 'Partial Identity Failure', 50000, 'INR',
      jsonb_build_array(
        jsonb_build_object('name', 'Good Card', 'institution', 'HDFC Bank', 'last4', '1234'),
        jsonb_build_object('name', 'Bad Card', 'institution', 'ICICI Bank', 'last4', 'abcd')));
    raise notice 'I6 FAIL: invalid card accepted';
  exception when others then null;
  end;

  select count(*) into v_acc_after from public.accounts where user_id = v_c;
  select count(*) into v_mem_after from public.cc_credit_relationship_members where user_id = v_c;
  select count(*) into v_bad from public.cc_credit_relationships where name = 'Partial Identity Failure';

  if v_acc_after = v_acc_before and v_mem_after = v_mem_before and v_bad = 0 then
    raise notice 'I6 PASS: failed creation left no relationship, account or membership (accounts % -> %, members % -> %)',
      v_acc_before, v_acc_after, v_mem_before, v_mem_after;
  else
    raise notice 'I6 FAIL: partial state accounts % -> %, members % -> %, bad relationship=%',
      v_acc_before, v_acc_after, v_mem_before, v_mem_after, v_bad;
  end if;
end $$;

-- I7: direct RPC invocation as a different user is still rejected even
-- though both cards carry fully valid institution/last4 (mirrors NEW4 in
-- cc_shared_limit_ownership.sql) -- confirms the ownership check (which
-- runs before the per-card loop) is not bypassed or skipped by satisfying
-- the new field validation, and that valid identity data cannot be used to
-- smuggle a spoofed creation through.
do $$
declare v_d uuid := '44444444-4444-4444-4444-444444444444';
begin
  begin
    perform create_cc_relationship_with_new_cards(v_d, 'Spoofed Identity Facility', 50000, 'INR',
      jsonb_build_array(
        jsonb_build_object('name', 'Card One', 'institution', 'HDFC Bank', 'last4', '1234'),
        jsonb_build_object('name', 'Card Two', 'institution', 'ICICI Bank', 'last4', '4321')));
    raise notice 'I7 FAIL: cross-user creation with valid identity accepted';
  exception when others then
    if sqlerrm = 'not_authorized' then
      raise notice 'I7 PASS: cross-user creation rejected before field validation ran: %', sqlerrm;
    else
      raise notice 'I7 FAIL: unexpected error for cross-user creation: %', sqlerrm;
    end if;
  end;
end $$;

rollback;
