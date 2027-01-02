-- pgTAP: metadata-only account UPDATE after repair migration 20270102000001.
--
-- Run ONLY against the explicitly handed-off isolated database:
--   supabase test db --db-url "$ISOLATED_DB_URL" supabase/tests/accounts_update_contract.sql
-- Never use the default/shared local stack or a production connection.
--
-- Transactional synthetic fixtures, fully rolled back; NOT a read-only test.
-- Only historical incomplete-identity fixtures bypass triggers while loading.
-- All authorization assertions run as authenticated/anon with local JWT claims.
-- accountsRepo.updateAccount writes only supplied fields; one missing column
-- grant rejects the entire UPDATE when that field is supplied.

BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path = public, extensions, pg_catalog;
SELECT plan(54);

INSERT INTO auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
VALUES
  ('ac000000-0000-4000-8000-000000000001', 'a@accounts-update-contract.test', '{}'::jsonb, now(), now(), now()),
  ('ac000000-0000-4000-8000-000000000002', 'b@accounts-update-contract.test', '{}'::jsonb, now(), now(), now());

-- These two rows deliberately model data predating the identity INSERT trigger.
SET LOCAL session_replication_role = replica;
INSERT INTO public.accounts
  (id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor,
   payment_due_day, institution, last4, card_network)
VALUES
  ('ac100000-0000-4000-8000-000000000001', 'ac000000-0000-4000-8000-000000000001',
   'credit_card', 'Legacy Card', 'INR', 0, 5000000, 120000, 5, NULL, NULL, NULL),
  ('ac100000-0000-4000-8000-000000000002', 'ac000000-0000-4000-8000-000000000001',
   'credit_card', 'Partial Card', 'INR', 0, 5000000, 0, NULL, 'Fixture Bank', NULL, NULL);
SET LOCAL session_replication_role = origin;

-- Contemporary fixtures use real INSERT triggers. Shared membership captures
-- the standalone limit and clears it through the existing ownership trigger.
INSERT INTO public.accounts
  (id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor,
   payment_due_day, institution, last4, card_network)
VALUES
  ('ac100000-0000-4000-8000-000000000003', 'ac000000-0000-4000-8000-000000000001',
   'credit_card', 'Complete Card', 'INR', 0, 5000000, 25000, 12, 'Fixture Bank', '2168', 'visa'),
  ('ac100000-0000-4000-8000-000000000004', 'ac000000-0000-4000-8000-000000000001',
   'credit_card', 'Shared Card', 'INR', 0, NULL, 40000, 20, 'Fixture Bank', '7777', NULL),
  ('ac100000-0000-4000-8000-000000000005', 'ac000000-0000-4000-8000-000000000002',
   'credit_card', 'Other User Card', 'INR', 0, 100000, 1000, 5, 'Fixture Bank', '0001', NULL),
  ('ac100000-0000-4000-8000-000000000006', 'ac000000-0000-4000-8000-000000000001',
   'bank', 'Bank', 'INR', 500000, NULL, NULL, NULL, 'Fixture Bank', '8584', NULL);

INSERT INTO public.accounts
  (id, user_id, type, name, currency, balance_minor, market_value_minor)
VALUES
  ('ac100000-0000-4000-8000-000000000007', 'ac000000-0000-4000-8000-000000000001',
   'investment', 'Investment', 'INR', 0, 250000);

INSERT INTO public.cc_credit_relationships (id, user_id, name, credit_limit_minor, currency)
VALUES ('ac200000-0000-4000-8000-000000000001', 'ac000000-0000-4000-8000-000000000001',
        'Fixture Facility', 9000000, 'INR');
INSERT INTO public.cc_credit_relationship_members (relationship_id, account_id, user_id)
VALUES ('ac200000-0000-4000-8000-000000000001', 'ac100000-0000-4000-8000-000000000004',
        'ac000000-0000-4000-8000-000000000001');
SET CONSTRAINTS ALL IMMEDIATE;

CREATE FUNCTION pg_temp.claims(j text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', j, true);
$$;
GRANT EXECUTE ON FUNCTION pg_temp.claims(text) TO authenticated, anon;

-- Invoker-security helper: every network iteration must update exactly one
-- visible row AND read the requested value back. No SECURITY DEFINER bypass.
CREATE FUNCTION pg_temp.set_and_read_network(v text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_count integer;
  v_actual text;
BEGIN
  UPDATE public.accounts SET card_network = v
  WHERE id = 'ac100000-0000-4000-8000-000000000003';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'expected exactly one owner network update';
  END IF;
  SELECT card_network INTO STRICT v_actual FROM public.accounts
  WHERE id = 'ac100000-0000-4000-8000-000000000003';
  RETURN v_actual;
END;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.set_and_read_network(text) TO authenticated;

-- A: effective ACL and schema contract.
SELECT set_eq(
  $$ SELECT attname::text FROM pg_attribute
     WHERE attrelid = 'public.accounts'::regclass AND attnum > 0 AND NOT attisdropped
       AND has_column_privilege('authenticated', 'public.accounts', attname, 'UPDATE') $$,
  ARRAY['name', 'statement_close_day', 'payment_due_day', 'due_date_relationship',
        'institution', 'last4', 'card_network'],
  'A1 authenticated has exactly the seven editable metadata UPDATE columns');
SELECT ok(NOT has_table_privilege('authenticated', 'public.accounts', 'UPDATE'),
  'A2 authenticated has no table-wide UPDATE');
SELECT is_empty(
  $$ SELECT attname FROM pg_attribute
     WHERE attrelid = 'public.accounts'::regclass AND attnum > 0 AND NOT attisdropped
       AND has_column_privilege('anon', 'public.accounts', attname, 'UPDATE') $$,
  'A3 anon has no effective column UPDATE');
SELECT ok(
  (SELECT atttypid = 'pg_catalog.text'::regtype AND atttypmod = -1 AND NOT attnotnull
          AND NOT atthasdef AND attgenerated = '' AND attidentity = ''
   FROM pg_attribute WHERE attrelid = 'public.accounts'::regclass
     AND attname = 'card_network' AND NOT attisdropped),
  'A4 card_network is ordinary nullable text with no default');
SELECT is(
  (SELECT col_description(attrelid, attnum) FROM pg_attribute
   WHERE attrelid = 'public.accounts'::regclass AND attname = 'card_network' AND NOT attisdropped),
  'Card payment network for credit_card accounts. NULL for all other account '
  'types. Set by the user at card creation; updateable during identity completion. '
  'Values: visa | mastercard | amex | discover | diners | jcb | unionpay | '
  'rupay | interac | eftpos | cartes_bancaires | elo | nets | other.',
  'A5 original card_network comment is restored exactly');
SELECT ok(EXISTS (
  SELECT 1 FROM pg_constraint WHERE conrelid = 'public.accounts'::regclass
    AND conname = 'accounts_card_network_values' AND contype = 'c' AND convalidated
), 'A6 network value CHECK is validated');
SELECT ok(EXISTS (
  SELECT 1 FROM pg_constraint WHERE conrelid = 'public.accounts'::regclass
    AND conname = 'accounts_card_network_type_check' AND contype = 'c' AND convalidated
), 'A7 credit-card-only network CHECK is validated');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.accounts'::regclass),
  'A8 account RLS remains enabled');
SELECT results_eq(
  $$ SELECT institution, last4, card_network FROM public.accounts
     WHERE id = 'ac100000-0000-4000-8000-000000000001' $$,
  $$ VALUES (NULL::text, NULL::text, NULL::text) $$,
  'A9 legacy identity remains NULL without backfill');

-- B: new and existing card edits as the owner.
SET LOCAL ROLE authenticated;
SELECT pg_temp.claims('{"sub":"ac000000-0000-4000-8000-000000000001","role":"authenticated"}');

SELECT results_eq(
  $$ INSERT INTO public.accounts
       (id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor,
        institution, last4, card_network)
     VALUES ('ac100000-0000-4000-8000-000000000008', auth.uid(), 'credit_card',
             'New Card', 'INR', 0, 200000, 0, 'Fixture Bank', '0088', 'visa')
     RETURNING id $$,
  $$ VALUES ('ac100000-0000-4000-8000-000000000008'::uuid) $$,
  'B1 authenticated new card INSERT runs with triggers enabled');
SELECT results_eq(
  $$ UPDATE public.accounts SET name = 'New Card Edited', card_network = 'rupay'
     WHERE id = 'ac100000-0000-4000-8000-000000000008' RETURNING id $$,
  $$ VALUES ('ac100000-0000-4000-8000-000000000008'::uuid) $$,
  'B2 new card metadata UPDATE affects exactly one row');
SELECT results_eq(
  $$ SELECT name, last4, card_network, credit_limit_minor, credit_used_minor FROM public.accounts
     WHERE id = 'ac100000-0000-4000-8000-000000000008' $$,
  $$ VALUES ('New Card Edited'::text, '0088'::text, 'rupay'::text, 200000::bigint, 0::bigint) $$,
  'B3 new card edit persists without changing its financial fields');

SELECT results_eq(
  $$ UPDATE public.accounts
     SET name = 'Legacy Card Edited', statement_close_day = NULL, payment_due_day = 5,
         due_date_relationship = NULL, institution = 'Fixture Bank', last4 = '4321', card_network = 'visa'
     WHERE id = 'ac100000-0000-4000-8000-000000000001' RETURNING id $$,
  $$ VALUES ('ac100000-0000-4000-8000-000000000001'::uuid) $$,
  'B4 legacy card accepts all seven metadata columns in one UPDATE');
SELECT results_eq(
  $$ SELECT name, statement_close_day, payment_due_day, due_date_relationship, institution, last4, card_network
     FROM public.accounts WHERE id = 'ac100000-0000-4000-8000-000000000001' $$,
  $$ VALUES ('Legacy Card Edited'::text, NULL::smallint, 5::smallint, NULL::text,
             'Fixture Bank'::text, '4321'::text, 'visa'::text) $$,
  'B5 all legacy metadata changes persisted');
SELECT results_eq(
  $$ UPDATE public.accounts SET card_network = 'rupay'
     WHERE id = 'ac100000-0000-4000-8000-000000000002' RETURNING id $$,
  $$ VALUES ('ac100000-0000-4000-8000-000000000002'::uuid) $$,
  'B6 partial card accepts network-only edit');
SELECT results_eq(
  $$ SELECT card_network, last4, statement_close_day, payment_due_day FROM public.accounts
     WHERE id = 'ac100000-0000-4000-8000-000000000002' $$,
  $$ VALUES ('rupay'::text, NULL::text, NULL::smallint, NULL::smallint) $$,
  'B7 omitted partial identity and billing fields stay NULL');
SELECT results_eq(
  $$ UPDATE public.accounts
     SET statement_close_day = 10, payment_due_day = 28, due_date_relationship = 'same_month'
     WHERE id = 'ac100000-0000-4000-8000-000000000002' RETURNING id $$,
  $$ VALUES ('ac100000-0000-4000-8000-000000000002'::uuid) $$,
  'B8 partial card accepts later billing schedule');
SELECT results_eq(
  $$ SELECT statement_close_day, payment_due_day, due_date_relationship, card_network FROM public.accounts
     WHERE id = 'ac100000-0000-4000-8000-000000000002' $$,
  $$ VALUES (10::smallint, 28::smallint, 'same_month'::text, 'rupay'::text) $$,
  'B9 billing schedule persists without erasing network');
SELECT results_eq(
  $$ UPDATE public.accounts SET card_network = 'mastercard', last4 = '9999'
     WHERE id = 'ac100000-0000-4000-8000-000000000003' RETURNING id $$,
  $$ VALUES ('ac100000-0000-4000-8000-000000000003'::uuid) $$,
  'B10 complete card accepts valid-to-valid identity edit');
SELECT results_eq(
  $$ SELECT card_network, last4 FROM public.accounts
     WHERE id = 'ac100000-0000-4000-8000-000000000003' $$,
  $$ VALUES ('mastercard'::text, '9999'::text) $$,
  'B11 complete card edit persisted');
SELECT results_eq(
  $$ UPDATE public.accounts SET name = 'Shared Card Edited', card_network = 'amex', payment_due_day = 22
     WHERE id = 'ac100000-0000-4000-8000-000000000004' RETURNING id $$,
  $$ VALUES ('ac100000-0000-4000-8000-000000000004'::uuid) $$,
  'B12 shared card accepts metadata edit');
SELECT results_eq(
  $$ SELECT name, card_network, payment_due_day, credit_limit_minor, credit_used_minor FROM public.accounts
     WHERE id = 'ac100000-0000-4000-8000-000000000004' $$,
  $$ VALUES ('Shared Card Edited'::text, 'amex'::text, 22::smallint, NULL::bigint, 40000::bigint) $$,
  'B13 shared metadata persists while limit remains relationship-owned and debt unchanged');

SELECT lives_ok($$
  DO $loop$
  DECLARE v text;
  BEGIN
    FOREACH v IN ARRAY ARRAY[
      'visa', 'mastercard', 'amex', 'discover', 'diners', 'jcb', 'unionpay',
      'rupay', 'interac', 'eftpos', 'cartes_bancaires', 'elo', 'nets', 'other', NULL
    ] LOOP
      IF pg_temp.set_and_read_network(v) IS DISTINCT FROM v THEN
        RAISE EXCEPTION 'network round-trip did not persist';
      END IF;
    END LOOP;
  END;
  $loop$;
$$, 'B14 every allowed network and NULL updates one row and persists exactly');
SELECT results_eq(
  $$ SELECT card_network, institution, last4 FROM public.accounts
     WHERE id = 'ac100000-0000-4000-8000-000000000003' $$,
  $$ VALUES (NULL::text, 'Fixture Bank'::text, '9999'::text) $$,
  'B15 explicit network NULL persists without clearing institution/last4');

-- Separate metadata-only invariant checks from the intentionally mutating RPC.
SELECT results_eq(
  $$ SELECT balance_minor, credit_limit_minor, credit_used_minor, market_value_minor
     FROM public.accounts WHERE id = 'ac100000-0000-4000-8000-000000000001' $$,
  $$ VALUES (0::bigint, 5000000::bigint, 120000::bigint, NULL::bigint) $$,
  'B16 legacy metadata edits do not change financial fields');
SELECT lives_ok($$
  SELECT public.update_credit_used(
    'ac000000-0000-4000-8000-000000000001', 'ac100000-0000-4000-8000-000000000004', 55000)
$$, 'B17 legitimate financial RPC remains usable');
SELECT results_eq(
  $$ SELECT credit_limit_minor, credit_used_minor, card_network FROM public.accounts
     WHERE id = 'ac100000-0000-4000-8000-000000000004' $$,
  $$ VALUES (NULL::bigint, 55000::bigint, 'amex'::text) $$,
  'B18 financial RPC changes debt only, not relationship-owned limit or metadata');

-- C: invalid values still fail; accepted NULL above is intentional legacy compatibility.
SELECT throws_ok($$
  UPDATE public.accounts SET card_network = 'maestro'
  WHERE id = 'ac100000-0000-4000-8000-000000000003'
$$, '23514', NULL, 'C1 unknown network is rejected');
SELECT throws_ok($$
  UPDATE public.accounts SET card_network = '<script>'
  WHERE id = 'ac100000-0000-4000-8000-000000000003'
$$, '23514', NULL, 'C2 arbitrary text is rejected');
SELECT throws_ok($$
  UPDATE public.accounts SET card_network = ''
  WHERE id = 'ac100000-0000-4000-8000-000000000003'
$$, '23514', NULL, 'C3 empty network is rejected');
SELECT throws_ok($$
  UPDATE public.accounts SET card_network = 'Visa'
  WHERE id = 'ac100000-0000-4000-8000-000000000003'
$$, '23514', NULL, 'C4 network values are case-sensitive');
SELECT throws_ok($$
  UPDATE public.accounts SET card_network = ' visa '
  WHERE id = 'ac100000-0000-4000-8000-000000000003'
$$, '23514', NULL, 'C5 whitespace-wrapped network is rejected');
SELECT throws_ok($$
  UPDATE public.accounts SET card_network = 'visa'
  WHERE id = 'ac100000-0000-4000-8000-000000000006'
$$, '23514', NULL, 'C6 a bank cannot have a card network');
SELECT throws_ok($$
  UPDATE public.accounts SET card_network = 'visa'
  WHERE id = 'ac100000-0000-4000-8000-000000000007'
$$, '23514', NULL, 'C7 an investment cannot have a card network');
SELECT throws_ok($$
  UPDATE public.accounts SET last4 = NULL
  WHERE id = 'ac100000-0000-4000-8000-000000000003'
$$, 'P0001', 'invalid_account_identity', 'C8 a complete saved identity cannot be cleared');
SELECT throws_ok($$
  UPDATE public.accounts
  SET statement_close_day = 28, payment_due_day = 32, due_date_relationship = 'same_month'
  WHERE id = 'ac100000-0000-4000-8000-000000000003'
$$, '23514', NULL, 'C9 invalid billing schedule is rejected');
SELECT results_eq(
  $$ SELECT card_network, last4, statement_close_day, payment_due_day FROM public.accounts
     WHERE id = 'ac100000-0000-4000-8000-000000000003' $$,
  $$ VALUES (NULL::text, '9999'::text, NULL::smallint, 12::smallint) $$,
  'C10 rejected edits leave the complete card unchanged');

-- D: grants remain metadata-only and RLS continues to enforce ownership.
SELECT throws_ok($$
  UPDATE public.accounts SET credit_used_minor = 0
  WHERE id = 'ac100000-0000-4000-8000-000000000001'
$$, '42501', NULL, 'D1 direct debt UPDATE is denied');
SELECT throws_ok($$
  UPDATE public.accounts SET credit_limit_minor = 1
  WHERE id = 'ac100000-0000-4000-8000-000000000001'
$$, '42501', NULL, 'D2 direct credit limit UPDATE is denied');
SELECT throws_ok($$
  UPDATE public.accounts SET balance_minor = 1
  WHERE id = 'ac100000-0000-4000-8000-000000000006'
$$, '42501', NULL, 'D3 direct bank balance UPDATE is denied');
SELECT throws_ok($$
  UPDATE public.accounts SET market_value_minor = 1
  WHERE id = 'ac100000-0000-4000-8000-000000000007'
$$, '42501', NULL, 'D4 direct investment market value UPDATE is denied');
-- This name appears in an old security-baseline comment but is absent from
-- current repository table definitions/types. Never invent the column to test
-- it. A schema that does contain it must deny UPDATE, not just hide it via RLS.
SELECT CASE WHEN EXISTS (
  SELECT 1 FROM pg_attribute WHERE attrelid = 'public.accounts'::regclass
    AND attname = 'market_value_as_of' AND attnum > 0 AND NOT attisdropped
) THEN throws_ok($$
  UPDATE public.accounts SET market_value_as_of = now()
  WHERE id = 'ac100000-0000-4000-8000-000000000007'
$$, '42501', NULL, 'D5 direct market valuation timestamp UPDATE is denied')
ELSE pass('D5 market_value_as_of is absent; no valuation timestamp column is exposed')
END;
SELECT throws_ok($$
  UPDATE public.accounts SET user_id = 'ac000000-0000-4000-8000-000000000002'
  WHERE id = 'ac100000-0000-4000-8000-000000000001'
$$, '42501', NULL, 'D6 account ownership cannot be reassigned');
SELECT throws_ok($$
  UPDATE public.accounts SET type = 'bank'
  WHERE id = 'ac100000-0000-4000-8000-000000000001'
$$, '42501', NULL, 'D7 account type UPDATE is denied');
SELECT throws_ok($$
  UPDATE public.accounts SET name = 'Must Not Persist', card_network = 'visa', credit_used_minor = 0
  WHERE id = 'ac100000-0000-4000-8000-000000000001'
$$, '42501', NULL, 'D8 mixing metadata with financial columns rejects the whole UPDATE');
SELECT is_empty($$
  UPDATE public.accounts SET name = 'taken', card_network = 'visa'
  WHERE id = 'ac100000-0000-4000-8000-000000000005' RETURNING id
$$, 'D9 another user card UPDATE affects zero rows');
SELECT throws_ok($$
  SELECT public.update_credit_used(
    'ac000000-0000-4000-8000-000000000002', 'ac100000-0000-4000-8000-000000000005', 0)
$$, 'P0001', 'not_authorized', 'D10 spoofing the victim subject in the financial RPC is denied');
-- Unlike D10, p_user_id here matches the authenticated attacker. The account
-- lookup must still reject the victim ID rather than trusting the subject alone.
SELECT throws_ok($$
  SELECT public.update_credit_used(
    'ac000000-0000-4000-8000-000000000001', 'ac100000-0000-4000-8000-000000000005', 0)
$$, 'P0001', 'account_not_found', 'D11 attacker subject cannot mutate a victim account ID');
RESET ROLE;
SELECT results_eq(
  $$ SELECT user_id, name, card_network, credit_used_minor FROM public.accounts
     WHERE id = 'ac100000-0000-4000-8000-000000000005' $$,
  $$ VALUES ('ac000000-0000-4000-8000-000000000002'::uuid, 'Other User Card'::text, NULL::text, 1000::bigint) $$,
  'D12 privileged read confirms the victim row is unchanged after both RPC attacks');
-- Read above RLS so an audit row attributed to either attacker or victim cannot
-- be hidden by the caller's audit-log visibility. B17 targets a different card.
SELECT is_empty(
  $$ SELECT id FROM public.audit_log
     WHERE action = 'update_credit_used' AND entity_type = 'account'
       AND entity_id = 'ac100000-0000-4000-8000-000000000005' $$,
  'D13 neither unauthorized RPC attempt created a victim-account financial audit record');
SELECT results_eq(
  $$ SELECT name, balance_minor, credit_limit_minor, credit_used_minor, card_network FROM public.accounts
     WHERE id = 'ac100000-0000-4000-8000-000000000001' $$,
  $$ VALUES ('Legacy Card Edited'::text, 0::bigint, 5000000::bigint, 120000::bigint, 'visa'::text) $$,
  'D14 denied mixed UPDATE changed neither metadata nor finances');
SELECT results_eq(
  $$ SELECT balance_minor FROM public.accounts WHERE id = 'ac100000-0000-4000-8000-000000000006' $$,
  $$ VALUES (500000::bigint) $$,
  'D15 denied bank balance UPDATE left its value unchanged');
SELECT results_eq(
  $$ SELECT market_value_minor FROM public.accounts WHERE id = 'ac100000-0000-4000-8000-000000000007' $$,
  $$ VALUES (250000::bigint) $$,
  'D16 denied investment UPDATE left its value unchanged');
SET LOCAL ROLE anon;
SELECT pg_temp.claims('{"role":"anon"}');
SELECT throws_ok($$
  UPDATE public.accounts SET card_network = 'visa'
  WHERE id = 'ac100000-0000-4000-8000-000000000001'
$$, '42501', NULL, 'D17 anon network UPDATE is denied');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
