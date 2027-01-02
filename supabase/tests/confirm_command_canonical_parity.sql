-- pgTAP: the reservation balance guard and the confirm_command branches repaired
-- by 20270102100003_confirm_command_canonical_parity.sql
--
-- Run: supabase test db supabase/tests/confirm_command_canonical_parity.sql
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(13);

\set uid '''c3000000-0000-4000-8000-000000000001'''

insert into auth.users (id, email) values (:uid, 'parity@example.test');
insert into public.accounts (id, user_id, type, name, currency, balance_minor, institution, last4) values
  ('c3000000-0000-4000-8000-0000000000a1', :uid, 'bank', 'Low', 'INR', 1000, 'Test Bank', '0001'),
  ('c3000000-0000-4000-8000-0000000000a2', :uid, 'bank', 'Funded', 'INR', 50000, 'Test Bank', '0002');
insert into public.categories (id, user_id, name) values
  ('c3000000-0000-4000-8000-0000000000c1', :uid, 'Old'),
  ('c3000000-0000-4000-8000-0000000000c2', :uid, 'New');
insert into public.planned_commitments
  (id, user_id, name, category_id, amount_minor, payment_frequency, next_payment_date, reserve_account_id) values
  ('c3000000-0000-4000-8000-0000000000d1', :uid, 'Over-reserved', 'c3000000-0000-4000-8000-0000000000c2', 100000, 'monthly', current_date + 30, 'c3000000-0000-4000-8000-0000000000a1'),
  ('c3000000-0000-4000-8000-0000000000d2', :uid, 'Within balance', 'c3000000-0000-4000-8000-0000000000c2', 100000, 'monthly', current_date + 30, 'c3000000-0000-4000-8000-0000000000a2');
insert into public.planned_commitment_occurrences
  (id, user_id, commitment_id, due_date, amount_minor, reserved_minor) values
  ('c3000000-0000-4000-8000-0000000000e1', :uid, 'c3000000-0000-4000-8000-0000000000d1', current_date + 30, 100000, 5000),
  ('c3000000-0000-4000-8000-0000000000e2', :uid, 'c3000000-0000-4000-8000-0000000000d2', current_date + 30, 100000, 0);

set local role authenticated;
set local request.jwt.claim.sub = 'c3000000-0000-4000-8000-000000000001';

-- No Smart Save pool row exists for this user.
select lives_ok(
  $$ select public.reserve_commitment_occurrence('c3000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-0000000000e1', 0) $$,
  'an unchanged reservation is accepted on an over-reserved account');
select throws_ok(
  $$ select public.reserve_commitment_occurrence('c3000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-0000000000e1', 1) $$,
  'P0007', null, 'an over-reserved account rejects any increase');
select lives_ok(
  $$ select public.reserve_commitment_occurrence('c3000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-0000000000e2', 40000) $$,
  'a reservation within the balance is accepted');
select throws_ok(
  $$ select public.reserve_commitment_occurrence('c3000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-0000000000e2', 20000) $$,
  'P0007', null, 'a reservation above the balance is rejected without a Smart Save pool');
select is(
  (select reserved_minor from public.planned_commitment_occurrences where id = 'c3000000-0000-4000-8000-0000000000e2'),
  40000::bigint, 'the rejected increase changed nothing');

-- confirm_command branches
create function pg_temp.run(p_type text, p_payload jsonb) returns jsonb language plpgsql as $f$
declare v_id uuid;
begin
  insert into public.pending_confirmations (user_id, source, command_type, payload, preview, expires_at)
  values (auth.uid(), 'spensa', p_type, p_payload, '{}'::jsonb, now() + interval '5 minutes')
  returning id into v_id;
  return public.confirm_command(auth.uid(), v_id, 'spensa');
end $f$;

select lives_ok(
  $$ select pg_temp.run('reserveOccurrence', '{"occurrenceId":"c3000000-0000-4000-8000-0000000000e2","reserveAmountMinor":5000}') $$,
  'reserveOccurrence reads reserveAmountMinor');
select lives_ok(
  $$ select pg_temp.run('createAccount', '{"type":"credit_card","name":"Card","currency":"INR","creditLimitMinor":100000,"institution":"Test Bank","last4":"0003","cardNetwork":"visa"}') $$,
  'createAccount accepts a card with no used amount');
select results_eq(
  $$ select credit_used_minor, card_network from public.accounts where user_id = auth.uid() and name = 'Card' $$,
  $$ values (0::bigint, 'visa'::text) $$,
  'the card starts unused and keeps its network');
select lives_ok(
  $$ select pg_temp.run('updateCategory', '{"categoryId":"c3000000-0000-4000-8000-0000000000c2","name":"Renamed"}') $$,
  'updateCategory runs');
select lives_ok(
  $$ select pg_temp.run('deleteCategory', '{"categoryId":"c3000000-0000-4000-8000-0000000000c1","reassignToCategoryId":"c3000000-0000-4000-8000-0000000000c2"}') $$,
  'deleteCategory runs');
select isnt(
  (select archived_at from public.categories where id = 'c3000000-0000-4000-8000-0000000000c1'),
  null, 'deleteCategory archives instead of removing the row');
select throws_ok(
  $$ select pg_temp.run('createGoal', jsonb_build_object('name', 'G', 'targetAmountMinor', 1000,
       'fundingAccountId', (select id from public.accounts where user_id = auth.uid() and name = 'Card'))) $$,
  'account_not_eligible', 'a credit card cannot fund a goal');
select lives_ok(
  $$ select pg_temp.run('createGoal', '{"name":"Trip","targetAmountMinor":1000,"fundingAccountId":"c3000000-0000-4000-8000-0000000000a2","term":"long","initialSavedAmountMinor":400}') $$,
  'createGoal accepts term and an already-saved amount');

select * from finish();
rollback;
