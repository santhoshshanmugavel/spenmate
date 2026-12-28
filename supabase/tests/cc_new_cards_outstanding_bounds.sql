-- Regression assertions for C4: the opening outstanding on new physical cards
-- is a bounded user assertion stored in accounts.credit_used_minor.
--
-- Run after migration 20261220000004_cc_new_cards_outstanding_bounds.sql.
-- Synthetic fixtures only; the whole run is rolled back.
--
-- Valid values: integer minor units 0 .. 9007199254740991 (2^53-1).
-- Over-limit outstanding is NOT clamped: the full debt is stored and reported.

begin;

do $$
declare
  v_a   uuid := '66666666-6666-4666-8666-666666666661';
  v_max bigint := 9007199254740991;
  v_rel uuid;
  v_acc uuid;
  v_cnt bigint;
  r     record;
begin
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_a, 'c4-a@spencare.test', '{}'::jsonb, now(), now(), now());

  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);

  -- ── T1: negative rejected ──────────────────────────────────────────────
  -- institution/last4 required by create_cc_relationship_with_new_cards
  -- since 20261227000001 (applied after this file was written); placeholders
  -- only, this suite tests outstandingMinor bounds, not identity.
  begin
    perform public.create_cc_relationship_with_new_cards(v_a, 'Neg', 100000, 'INR',
      jsonb_build_array(jsonb_build_object('name', 'A', 'institution', 'HDFC Bank', 'last4', '0001', 'outstandingMinor', -1),
                        jsonb_build_object('name', 'B', 'institution', 'HDFC Bank', 'last4', '0002', 'outstandingMinor', 0)), null);
    raise exception 'T1 FAIL: negative accepted';
  exception when others then
    if sqlerrm <> 'invalid_outstanding' then raise; end if;
    raise notice 'T1 PASS: negative rejected';
  end;

  -- ── T2: fractional minor units rejected ────────────────────────────────
  begin
    perform public.create_cc_relationship_with_new_cards(v_a, 'Frac', 100000, 'INR',
      jsonb_build_array(jsonb_build_object('name', 'A', 'institution', 'HDFC Bank', 'last4', '0003', 'outstandingMinor', 1.5),
                        jsonb_build_object('name', 'B', 'institution', 'HDFC Bank', 'last4', '0004', 'outstandingMinor', 0)), null);
    raise exception 'T2 FAIL: fraction accepted';
  exception when others then
    if sqlerrm <> 'invalid_outstanding' then raise; end if;
    raise notice 'T2 PASS: fractional minor units rejected';
  end;

  -- ── T3: above 2^53-1 rejected ───────────────────────────────────────────
  begin
    perform public.create_cc_relationship_with_new_cards(v_a, 'Huge', 100000, 'INR',
      jsonb_build_array(jsonb_build_object('name', 'A', 'institution', 'HDFC Bank', 'last4', '0005', 'outstandingMinor', v_max + 1),
                        jsonb_build_object('name', 'B', 'institution', 'HDFC Bank', 'last4', '0006', 'outstandingMinor', 0)), null);
    raise exception 'T3 FAIL: value above 2^53-1 accepted';
  exception when others then
    if sqlerrm <> 'invalid_outstanding' then raise; end if;
    raise notice 'T3 PASS: value above 2^53-1 rejected';
  end;

  -- ── T4: the maximum safe integer is accepted and stored exactly ────────
  perform public.create_cc_relationship_with_new_cards(v_a, 'Max', 100000, 'INR',
    jsonb_build_array(jsonb_build_object('name', 'Max A', 'institution', 'HDFC Bank', 'last4', '0007', 'outstandingMinor', v_max),
                      jsonb_build_object('name', 'Max B', 'institution', 'HDFC Bank', 'last4', '0008', 'outstandingMinor', 0)), null);
  select id, credit_used_minor into v_acc, v_cnt from public.accounts where user_id = v_a and name = 'Max A';
  if v_cnt <> v_max then raise exception 'T4 FAIL: max stored as % (expected %)', v_cnt, v_max; end if;
  raise notice 'T4 PASS: 2^53-1 accepted and stored exactly';

  -- ── T5: over-limit outstanding is preserved, never clamped ─────────────
  perform public.create_cc_relationship_with_new_cards(v_a, 'Over', 100000, 'INR',
    jsonb_build_array(jsonb_build_object('name', 'Over A', 'institution', 'HDFC Bank', 'last4', '0009', 'outstandingMinor', 150000),
                      jsonb_build_object('name', 'Over B', 'institution', 'HDFC Bank', 'last4', '0010', 'outstandingMinor', 0)), null);

  select id, credit_used_minor into v_acc, v_cnt from public.accounts where user_id = v_a and name = 'Over A';
  if v_cnt <> 150000 then raise exception 'T5 FAIL: over-limit outstanding clamped to %', v_cnt; end if;

  select * into r from public.get_credit_card_accounting(v_a, v_acc);
  if r.card_debt_minor <> 150000 then raise exception 'T5 FAIL: card debt % (expected full 150000)', r.card_debt_minor; end if;
  if r.available_credit_minor <> 0 then raise exception 'T5 FAIL: available credit % (expected 0)', r.available_credit_minor; end if;

  select * into r from public.get_cc_relationship_accounting(v_a,
    (select relationship_id from public.cc_credit_relationship_members where account_id = v_acc limit 1));
  if r.group_used_minor <> 150000 then raise exception 'T5 FAIL: group used %', r.group_used_minor; end if;
  if r.group_available_minor <> 0 then raise exception 'T5 FAIL: group available %', r.group_available_minor; end if;
  if r.group_utilization_percent <> 100 then raise exception 'T5 FAIL: group utilization % (expected capped 100)', r.group_utilization_percent; end if;
  raise notice 'T5 PASS: over-limit debt preserved; available 0; utilization capped at 100';

  -- ── T6: missing outstanding is treated as 0 ────────────────────────────
  perform public.create_cc_relationship_with_new_cards(v_a, 'Null', 100000, 'INR',
    jsonb_build_array(jsonb_build_object('name', 'Null A', 'institution', 'HDFC Bank', 'last4', '0011'),
                      jsonb_build_object('name', 'Null B', 'institution', 'HDFC Bank', 'last4', '0012', 'outstandingMinor', 0)), null);
  select credit_used_minor into v_cnt from public.accounts where user_id = v_a and name = 'Null A';
  if v_cnt <> 0 then raise exception 'T6 FAIL: missing outstanding stored as %', v_cnt; end if;
  raise notice 'T6 PASS: missing outstanding treated as 0';

  -- ── T7: empty-string outstanding is rejected (not silently zeroed) ──────
  begin
    perform public.create_cc_relationship_with_new_cards(v_a, 'Empty', 100000, 'INR',
      jsonb_build_array(jsonb_build_object('name', 'Empty A', 'institution', 'HDFC Bank', 'last4', '0013', 'outstandingMinor', ''),
                        jsonb_build_object('name', 'Empty B', 'institution', 'HDFC Bank', 'last4', '0014', 'outstandingMinor', 0)), null);
    raise exception 'T7 FAIL: empty string accepted';
  exception when others then
    if sqlerrm <> 'invalid_outstanding' then raise; end if;
    raise notice 'T7 PASS: empty-string outstanding rejected';
  end;

  reset role;
end $$;

rollback;
