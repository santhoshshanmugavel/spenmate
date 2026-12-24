-- Run only in the rollback-only local test runner.
DO $test$
DECLARE
  u uuid := gen_random_uuid();
  other_user uuid := gen_random_uuid();
  v_account_id uuid := gen_random_uuid();
  other_account uuid := gen_random_uuid();
  v_category_id uuid := gen_random_uuid();
  other_category uuid := gen_random_uuid();
  canonical uuid;
  result jsonb;
  i integer;
BEGIN
  INSERT INTO auth.users(id, email) VALUES
    (u, u::text || '@merchant-backfill-test.invalid'),
    (other_user, other_user::text || '@merchant-backfill-test.invalid');
  INSERT INTO public.accounts(id, user_id, type, name, currency, balance_minor)
    VALUES (v_account_id, u, 'bank', 'Backfill test', 'INR', 1000000),
      (other_account, other_user, 'bank', 'Other backfill test', 'INR', 1000000);
  INSERT INTO public.categories(id, user_id, name) VALUES
    (v_category_id, u, 'Backfill test'), (other_category, other_user, 'Other backfill test');
  SELECT id INTO STRICT canonical FROM public.merchants
    WHERE user_id IS NULL AND normalized_name = 'instamart';

  -- Deterministic low IDs bound this test's checkpoint without touching other
  -- local data. The first 1,000 unresolved rows must not starve later matches.
  INSERT INTO public.transactions
    (id, user_id, account_id, type, amount_minor, currency, category_id, merchant, description, occurred_at)
  SELECT ('00000000-0000-0000-0000-' || lpad(to_hex(n), 12, '0'))::uuid,
    CASE WHEN n <= 1000 THEN u ELSE other_user END,
    CASE WHEN n <= 1000 THEN v_account_id ELSE other_account END,
    'expense', 12345, 'INR', CASE WHEN n <= 1000 THEN v_category_id ELSE other_category END,
    CASE WHEN n <= 1000 THEN 'Unknown store ' || n
         WHEN n = 1001 THEN 'instamart.fake.in' ELSE 'Instamart' END,
    'preserve this description', '2025-01-01T12:00:00Z'::timestamptz
  FROM generate_series(1, 1100) n;

  -- Simulate historical rows that predate the write trigger.
  UPDATE public.transactions SET merchant_identity_id = NULL WHERE user_id IN (u, other_user);
  CREATE TEMP TABLE merchant_backfill_test_before ON COMMIT DROP AS
    SELECT id, to_jsonb(t) - 'merchant_identity_id' - 'updated_at' AS original
    FROM public.transactions t WHERE user_id IN (u, other_user);
  UPDATE public.merchant_backfill_checkpoint SET cursor_id = NULL,
    upper_id = '00000000-0000-0000-0000-00000000044c'::uuid, cycle = 1
    WHERE singleton;

  FOR i IN 1..11 LOOP
    result := public.run_merchant_backfill_batch(100);
    ASSERT (result->>'scanned')::int = 100, 'batch did not scan 100 rows';
  END LOOP;
  result := public.run_merchant_backfill_batch(100);
  ASSERT (result->>'cycle_finished')::boolean, 'checkpoint did not finish';
  ASSERT (SELECT count(*) = 99 FROM public.transactions
    WHERE user_id = other_user AND merchant_identity_id = canonical), 'later matches starved';
  ASSERT (SELECT merchant_identity_id IS NULL FROM public.transactions
    WHERE id = '00000000-0000-0000-0000-0000000003e9'::uuid),
    'unrelated domain incorrectly linked';
  ASSERT (SELECT count(*) = 1100 FROM public.merchant_backfill_audit WHERE user_id IN (u, other_user)),
    'missing audit records';
  ASSERT NOT EXISTS (SELECT 1 FROM public.transactions t
    JOIN merchant_backfill_test_before b USING (id)
    WHERE to_jsonb(t) - 'merchant_identity_id' - 'updated_at' IS DISTINCT FROM b.original),
    'transaction data changed';
  -- A user-selected identity must not be replaced during a later cycle.
  UPDATE public.transactions SET merchant_identity_id = canonical
    WHERE id = '00000000-0000-0000-0000-000000000001'::uuid;
  UPDATE public.merchant_backfill_checkpoint SET cursor_id = NULL,
    upper_id = '00000000-0000-0000-0000-00000000044c'::uuid WHERE singleton;
  result := public.run_merchant_backfill_batch(100);
  ASSERT (SELECT attempts = 1 FROM public.merchant_backfill_audit
    WHERE transaction_id = '00000000-0000-0000-0000-000000000001'::uuid),
    'a user-selected identity was reprocessed';
  ASSERT (SELECT attempts = 2 FROM public.merchant_backfill_audit
    WHERE transaction_id = '00000000-0000-0000-0000-000000000002'::uuid),
    'unresolved transaction was not retried';
  ASSERT (SELECT count(*) = 99 FROM public.transactions
    WHERE user_id = other_user AND merchant_identity_id = canonical),
    'retry changed previously linked identities';
  ASSERT NOT has_table_privilege('authenticated', 'public.merchant_backfill_audit', 'select'),
    'authenticated role can read global audit data';
  ASSERT NOT has_function_privilege('authenticated', 'public.run_merchant_backfill_batch(integer)', 'execute'),
    'authenticated role can execute global backfill';
  ASSERT has_function_privilege('service_role', 'public.run_merchant_backfill_batch(integer)', 'execute'),
    'service role cannot execute backfill';
  RAISE NOTICE 'PASS: 1100 transactions, progress beyond unresolved rows, audit, domain safety and permissions';
END;
$test$;
