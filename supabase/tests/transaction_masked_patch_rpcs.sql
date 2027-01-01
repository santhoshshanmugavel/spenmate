-- pgTAP coverage for the version-aware masked-edit transaction RPCs.
-- Run on a disposable local database after migration 20261229000009.
-- All data uses synthetic users/transactions and the test transaction rolls back.

BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(100);

-- ── Helpers ──────────────────────────────────────────────────────────────────
CREATE FUNCTION pg_temp.claims(c text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', c, true)
$$;
GRANT EXECUTE ON FUNCTION pg_temp.claims(text) TO PUBLIC;

CREATE FUNCTION pg_temp.single_patch(
  p_user uuid, p_transaction uuid, p_expected timestamptz, p_patch jsonb,
  p_actor public.audit_actor DEFAULT 'web'
) RETURNS TABLE(transaction_id uuid, updated_at timestamptz) LANGUAGE sql AS $$
  SELECT * FROM public.update_transaction_patch(p_user, p_transaction, p_expected, p_patch, p_actor)
$$;
GRANT EXECUTE ON FUNCTION pg_temp.single_patch(
  uuid, uuid, timestamptz, jsonb, public.audit_actor
) TO PUBLIC;

CREATE FUNCTION pg_temp.itemized_patch(
  p_user uuid, p_transaction uuid, p_mode text, p_expected timestamptz,
  p_patch jsonb, p_item_patches jsonb, p_actor public.audit_actor DEFAULT 'web'
) RETURNS TABLE(transaction_id uuid, updated_at timestamptz) LANGUAGE sql AS $$
  SELECT * FROM public.update_itemized_transaction_patch(
    p_user, p_transaction, p_mode, p_expected, p_patch, p_item_patches, p_actor
  )
$$;
GRANT EXECUTE ON FUNCTION pg_temp.itemized_patch(
  uuid, uuid, text, timestamptz, jsonb, jsonb, public.audit_actor
) TO PUBLIC;

CREATE FUNCTION pg_temp.execute_grantees(p_proc regprocedure)
RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT array_agg(coalesce(r.rolname::text, 'PUBLIC') ORDER BY coalesce(r.rolname::text, 'PUBLIC'))
    FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    LEFT JOIN pg_roles r ON r.oid = a.grantee
   WHERE p.oid = p_proc AND a.privilege_type = 'EXECUTE'
$$;
GRANT EXECUTE ON FUNCTION pg_temp.execute_grantees(regprocedure) TO PUBLIC;

-- ── Function metadata and least-privilege grants ─────────────────────────────
SELECT has_function(
  'public', 'update_transaction_patch',
  ARRAY['uuid','uuid','timestamp with time zone','jsonb','audit_actor'],
  'single patch RPC has the exact approved signature'
);
SELECT has_function(
  'public', 'update_itemized_transaction_patch',
  ARRAY['uuid','uuid','text','timestamp with time zone','jsonb','jsonb','audit_actor'],
  'itemized patch RPC has the exact approved signature'
);
SELECT is_definer(
  'public', 'update_transaction_patch',
  ARRAY['uuid','uuid','timestamp with time zone','jsonb','audit_actor'],
  'single patch RPC is SECURITY DEFINER'
);
SELECT is_definer(
  'public', 'update_itemized_transaction_patch',
  ARRAY['uuid','uuid','text','timestamp with time zone','jsonb','jsonb','audit_actor'],
  'itemized patch RPC is SECURITY DEFINER'
);
SELECT function_owner_is(
  'public', 'update_transaction_patch',
  ARRAY['uuid','uuid','timestamp with time zone','jsonb','audit_actor'],
  'postgres', 'single patch RPC owner is postgres'
);
SELECT function_owner_is(
  'public', 'update_itemized_transaction_patch',
  ARRAY['uuid','uuid','text','timestamp with time zone','jsonb','jsonb','audit_actor'],
  'postgres', 'itemized patch RPC owner is postgres'
);
SELECT is(
  (SELECT proconfig FROM pg_proc
    WHERE oid = 'public.update_transaction_patch(uuid,uuid,timestamptz,jsonb,audit_actor)'::regprocedure),
  ARRAY['search_path=public, pg_temp'],
  'single patch RPC pins search_path'
);
SELECT is(
  (SELECT proconfig FROM pg_proc
    WHERE oid = 'public.update_itemized_transaction_patch(uuid,uuid,text,timestamptz,jsonb,jsonb,audit_actor)'::regprocedure),
  ARRAY['search_path=public, pg_temp'],
  'itemized patch RPC pins search_path'
);
SELECT is(
  pg_get_function_result('public.update_transaction_patch(uuid,uuid,timestamptz,jsonb,audit_actor)'::regprocedure),
  'TABLE(transaction_id uuid, updated_at timestamp with time zone)',
  'single patch RPC returns only its safe acknowledgement columns'
);
SELECT is(
  pg_get_function_result('public.update_itemized_transaction_patch(uuid,uuid,text,timestamptz,jsonb,jsonb,audit_actor)'::regprocedure),
  'TABLE(transaction_id uuid, updated_at timestamp with time zone)',
  'itemized patch RPC returns only its safe acknowledgement columns'
);
SELECT ok(
  to_regclass('public.idx_transactions_active_refund_of_item') IS NOT NULL
  AND (SELECT indisvalid AND indisready
         FROM pg_index
        WHERE indexrelid = 'public.idx_transactions_active_refund_of_item'::regclass),
  'active item-refund lookup has a valid supporting index'
);
SELECT is(
  pg_temp.execute_grantees(
    'public.update_transaction_patch(uuid,uuid,timestamptz,jsonb,audit_actor)'::regprocedure
  ),
  ARRAY['authenticated','postgres','service_role']::text[],
  'single patch RPC has the exact least-privilege EXECUTE ACL'
);
SELECT is(
  pg_temp.execute_grantees(
    'public.update_itemized_transaction_patch(uuid,uuid,text,timestamptz,jsonb,jsonb,audit_actor)'::regprocedure
  ),
  ARRAY['authenticated','postgres','service_role']::text[],
  'itemized patch RPC has the exact least-privilege EXECUTE ACL'
);
SELECT ok(
  NOT has_function_privilege('authenticated',
    'public.update_transaction_patch_internal(uuid,uuid,timestamptz,jsonb,audit_actor)', 'EXECUTE')
  AND NOT has_function_privilege('service_role',
    'public.update_transaction_patch_internal(uuid,uuid,timestamptz,jsonb,audit_actor)', 'EXECUTE')
  AND NOT has_function_privilege('anon',
    'public.update_transaction_patch_internal(uuid,uuid,timestamptz,jsonb,audit_actor)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated',
    'public.update_itemized_transaction_patch_internal(uuid,uuid,text,timestamptz,jsonb,jsonb,audit_actor)', 'EXECUTE')
  AND NOT has_function_privilege('service_role',
    'public.update_itemized_transaction_patch_internal(uuid,uuid,text,timestamptz,jsonb,jsonb,audit_actor)', 'EXECUTE')
  AND NOT has_function_privilege('anon',
    'public.update_itemized_transaction_patch_internal(uuid,uuid,text,timestamptz,jsonb,jsonb,audit_actor)', 'EXECUTE'),
  'full-row implementation helpers are not directly executable by API roles'
);
SELECT ok(
  NOT has_function_privilege(
    'service_role',
    'public.update_itemized_transaction(uuid,uuid,uuid,bigint,text,text,text,timestamptz,jsonb,audit_actor)',
    'EXECUTE'
  ),
  'service_role cannot directly execute the broad itemized replacement writer'
);

-- ── Synthetic fixtures ───────────────────────────────────────────────────────
INSERT INTO auth.users(id, email) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'patch-owner@masked-edit.invalid'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'patch-other@masked-edit.invalid');

INSERT INTO public.accounts
  (id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor, institution, last4)
VALUES
  ('ac000001-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'bank', 'Owner Bank A', 'INR', 973000, NULL, NULL, 'Patch Test Bank', '0001'),
  ('ac000002-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'bank', 'Owner Bank B', 'INR', 500000, NULL, NULL, 'Patch Test Bank', '0002'),
  ('ac000003-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'credit_card', 'Owner Card', 'INR', 0, 1000000, 0, 'Patch Test Bank', '0003'),
  ('ac000004-0000-4000-8000-000000000004', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'bank', 'Other Bank', 'INR', 247500, NULL, NULL, 'Patch Test Bank', '0004'),
  ('ac000005-0000-4000-8000-000000000005', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'bank', 'Other Itemized Bank', 'INR', 0, NULL, NULL, 'Patch Test Bank', '0005');

INSERT INTO public.categories(id, user_id, name) VALUES
  ('ca000001-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Owner Category A'),
  ('ca000002-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Owner Category B'),
  ('ca000003-0000-4000-8000-000000000003', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Other Private Category');

INSERT INTO public.transactions
  (id, user_id, account_id, type, amount_minor, currency, category_id, item_name,
   merchant, description, occurred_at, updated_at)
VALUES
  ('0d100001-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'ac000001-0000-4000-8000-000000000001', 'expense', 10000, 'INR',
    'ca000001-0000-4000-8000-000000000001', 'Original title', 'Original merchant',
    'Original description', '2026-12-20T10:00:00Z', '2026-12-28T12:00:00Z'),
  ('0d100002-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'ac000001-0000-4000-8000-000000000001', 'expense', 4000, 'INR',
    'ca000001-0000-4000-8000-000000000001', 'Refunded original', 'Refund merchant',
    'Refund locked', '2026-12-21T10:00:00Z', '2026-12-28T12:00:00Z'),
  ('0d100003-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'ac000001-0000-4000-8000-000000000001', 'expense', 9000, 'INR',
    NULL, 'Itemized title', 'Itemized merchant', 'Itemized description',
    '2026-12-22T10:00:00Z', '2026-12-28T12:00:00Z'),
  ('0d100004-0000-4000-8000-000000000004', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'ac000001-0000-4000-8000-000000000001', 'expense', 5000, 'INR',
    NULL, 'Refunded itemized title', 'Refunded itemized merchant',
    'Refunded itemized description', '2026-12-23T10:00:00Z', '2026-12-28T12:00:00Z'),
  ('0d100005-0000-4000-8000-000000000005', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'ac000004-0000-4000-8000-000000000004', 'expense', 2500, 'INR',
    'ca000003-0000-4000-8000-000000000003', 'Foreign transaction', 'Foreign merchant',
    'Foreign description', '2026-12-24T10:00:00Z', '2026-12-28T12:00:00Z'),
  ('0d100006-0000-4000-8000-000000000006', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'ac000001-0000-4000-8000-000000000001', 'expense', 1000, 'INR',
    'ca000001-0000-4000-8000-000000000001', 'Soft deleted', 'Deleted merchant',
    'Deleted description', '2026-12-24T10:00:00Z', '2026-12-28T12:00:00Z'),
  ('0d100007-0000-4000-8000-000000000007', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'ac000001-0000-4000-8000-000000000001', 'expense', 4000, 'INR',
    'ca000001-0000-4000-8000-000000000001', 'Refund status row', 'Refund status merchant',
    'Refund status description', '2026-12-24T10:00:00Z', '2026-12-28T12:00:00Z'),
  ('0d100009-0000-4000-8000-000000000009', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'ac000005-0000-4000-8000-000000000005', 'expense', 7000, 'INR',
    NULL, 'Other itemized transaction', 'Other merchant', 'Other description',
    '2026-12-25T10:00:00Z', '2026-12-28T12:00:00Z');

UPDATE public.transactions
   SET deleted_at = '2026-12-28T12:00:00Z'
 WHERE id = '0d100006-0000-4000-8000-000000000006';
UPDATE public.transactions
   SET refund_status = 'refund_partial'
 WHERE id = '0d100007-0000-4000-8000-000000000007';
UPDATE public.transactions
   SET is_itemized = true
  WHERE id IN (
    '0d100003-0000-4000-8000-000000000003',
    '0d100004-0000-4000-8000-000000000004',
    '0d100009-0000-4000-8000-000000000009'
  );

INSERT INTO public.transaction_items
  (id, transaction_id, user_id, item_name, brand, amount_minor, category_id, updated_at)
VALUES
  ('0e100001-0000-4000-8000-000000000001', '0d100003-0000-4000-8000-000000000003',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Pantry item', 'House Brand', 4000,
    'ca000001-0000-4000-8000-000000000001', '2026-12-28T12:00:00Z'),
  ('0e100002-0000-4000-8000-000000000002', '0d100003-0000-4000-8000-000000000003',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Snack item', 'Snack Brand', 5000,
    'ca000002-0000-4000-8000-000000000002', '2026-12-28T12:00:00Z'),
  ('0e100003-0000-4000-8000-000000000003', '0d100004-0000-4000-8000-000000000004',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Refunded item', 'Refund Brand', 5000,
    'ca000001-0000-4000-8000-000000000001', '2026-12-28T12:00:00Z'),
  ('0e100004-0000-4000-8000-000000000004', '0d100009-0000-4000-8000-000000000009',
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Other user item', 'Other Brand', 7000,
    'ca000003-0000-4000-8000-000000000003', '2026-12-28T12:00:00Z');

SET LOCAL ROLE service_role;
SELECT pg_temp.claims('{"role":"service_role"}');
INSERT INTO public.transactions
  (id, user_id, account_id, type, amount_minor, currency, category_id,
   item_name, merchant, description, occurred_at, refund_of_item_id, updated_at)
VALUES
  ('0d100008-0000-4000-8000-000000000008', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'ac000001-0000-4000-8000-000000000001', 'income', 1000, 'INR',
    'ca000001-0000-4000-8000-000000000001', 'Item refund', 'Refund merchant',
    'Synthetic active item refund', '2026-12-25T10:00:00Z',
    '0e100003-0000-4000-8000-000000000003', '2026-12-28T12:00:00Z');
RESET ROLE;

SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

-- ── Single transaction patch semantics ───────────────────────────────────────
SET LOCAL ROLE service_role;
SELECT pg_temp.claims('{"role":"service_role"}');

SELECT is(
  (SELECT to_jsonb(r) - ARRAY['transaction_id', 'updated_at']
     FROM public.update_transaction_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      '2026-12-28T12:00:00Z',
      '{"merchant":"  Masked edit merchant  "}'::jsonb,
      'mcp'::public.audit_actor
    ) AS r),
  '{}'::jsonb,
  'single metadata response exposes only the safe acknowledgement'
);
SELECT is(
  (SELECT jsonb_build_object(
     'amount', amount_minor, 'account', account_id, 'category', category_id,
     'itemName', item_name, 'merchant', merchant, 'description', description,
     'occurredAt', occurred_at
   )
   FROM public.transactions
   WHERE id = '0d100001-0000-4000-8000-000000000001'),
  jsonb_build_object(
    'amount', 10000, 'account', 'ac000001-0000-4000-8000-000000000001',
    'category', 'ca000001-0000-4000-8000-000000000001',
   'itemName', 'Original title', 'merchant', 'Masked edit merchant',
    'description', 'Original description', 'occurredAt', '2026-12-20T10:00:00Z'::timestamptz
  ),
  'single sparse patch preserves omitted amount and metadata'
);
SELECT is(
  (SELECT count(*)::integer FROM public.audit_log
    WHERE entity_id = '0d100001-0000-4000-8000-000000000001'
      AND action = 'update_transaction'),
  1,
  'successful single patch emits one legacy-compatible audit entry'
);
SELECT is(
  (SELECT actor::text FROM public.audit_log
    WHERE entity_id = '0d100001-0000-4000-8000-000000000001'
      AND action = 'update_transaction'),
  'mcp',
  'service-role audit actor is preserved when explicitly allowlisted'
);

SELECT lives_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      now(),
      '{"accountId":"ac000002-0000-4000-8000-000000000002"}'::jsonb
    )$$,
  'single account reassignment succeeds with amount omitted'
);
SELECT is(
  (SELECT balance_minor FROM public.accounts
    WHERE id = 'ac000001-0000-4000-8000-000000000001'),
  983000::bigint,
  'single account reassignment restores exactly the locked old expense amount'
);
SELECT is(
  (SELECT balance_minor FROM public.accounts
    WHERE id = 'ac000002-0000-4000-8000-000000000002'),
  490000::bigint,
  'single account reassignment debits the destination by the locked old amount'
);
SELECT is(
  (SELECT amount_minor FROM public.transactions
    WHERE id = '0d100001-0000-4000-8000-000000000001'),
  10000::bigint,
  'account-only reassignment preserves the canonical transaction amount'
);

SELECT lives_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      now(),
      '{"amountMinor":12000}'::jsonb
    )$$,
  'explicit positive integer amount change succeeds'
);
SELECT is(
  (SELECT balance_minor FROM public.accounts
    WHERE id = 'ac000002-0000-4000-8000-000000000002'),
  488000::bigint,
  'explicit amount change applies the exact minor-unit balance delta'
);
SELECT is(
  (SELECT count(*)::integer FROM public.audit_log
    WHERE entity_id = '0d100001-0000-4000-8000-000000000001'
      AND action = 'update_transaction'),
  3,
  'each successful single patch is audited once'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      now(),
      '{"amountMinor":0}'::jsonb
    )$$,
  'P0001', 'invalid_amount',
  'zero amount is rejected'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      now(),
      '{"amountMinor":-1}'::jsonb
    )$$,
  'P0001', 'invalid_amount',
  'negative amount is rejected'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      now(),
      '{"amountMinor":1.5}'::jsonb
    )$$,
  'P0001', 'invalid_amount',
  'fractional minor-unit amount is rejected'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      now(),
      '{"amountMinor":1000000000001}'::jsonb
    )$$,
  'P0001', 'invalid_amount',
  'amount above the configured maximum is rejected'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      now(),
      '{"description":"should not write"}'::jsonb,
      NULL::public.audit_actor
    )$$,
  'P0001', 'invalid_actor',
  'service-role call rejects a null audit actor'
);

SELECT lives_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100002-0000-4000-8000-000000000002',
      '2026-12-28T12:00:00Z',
      jsonb_build_object(
        'itemName', '  ' || repeat('i', 200) || '  ',
        'merchant', '  ' || repeat('m', 120) || '  ',
        'description', '  ' || repeat('d', 500) || '  '
      )
    )$$,
  'direct RPC accepts trimmed parent strings exactly at each Zod maximum'
);
SELECT is(
  (SELECT jsonb_build_object(
      'itemName', item_name, 'merchant', merchant, 'description', description
    )
    FROM public.transactions
   WHERE id = '0d100002-0000-4000-8000-000000000002'),
  jsonb_build_object(
    'itemName', repeat('i', 200), 'merchant', repeat('m', 120),
    'description', repeat('d', 500)
  ),
  'direct RPC stores normalized parent text within the Zod UTF-16 length limits'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100002-0000-4000-8000-000000000002',
      now(),
      jsonb_build_object('itemName', repeat('i', 201))
    )$$,
  'P0001', 'invalid_patch_text',
  'direct RPC rejects itemName one code unit above its Zod maximum'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100002-0000-4000-8000-000000000002',
      now(),
      jsonb_build_object('merchant', repeat('m', 121))
    )$$,
  'P0001', 'invalid_patch_text',
  'direct RPC rejects merchant one code unit above its Zod maximum'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100002-0000-4000-8000-000000000002',
      now(),
      jsonb_build_object('description', repeat('d', 501))
    )$$,
  'P0001', 'invalid_patch_text',
  'direct RPC rejects description one code unit above its Zod maximum'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100002-0000-4000-8000-000000000002',
      now(),
      jsonb_build_object('merchant', E' \t\n ')
    )$$,
  'P0001', 'invalid_patch_text',
  'direct RPC rejects whitespace-only text after JavaScript-compatible trim'
);
SELECT lives_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100002-0000-4000-8000-000000000002',
      now(),
      jsonb_build_object('description', U&'\00A0Unicode\00A0')
    )$$,
  'direct RPC trims ECMAScript non-breaking-space boundaries'
);
SELECT is(
  (SELECT description FROM public.transactions
    WHERE id = '0d100002-0000-4000-8000-000000000002'),
  'Unicode',
  'direct RPC persists the Zod-trimmed Unicode string'
);
SELECT lives_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100002-0000-4000-8000-000000000002',
      now(),
      jsonb_build_object('merchant', repeat('😀', 60))
    )$$,
  'direct RPC accepts 60 supplementary characters at 120 UTF-16 units'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100002-0000-4000-8000-000000000002',
      now(),
      jsonb_build_object('merchant', repeat('😀', 61))
    )$$,
  'P0001', 'invalid_patch_text',
  'direct RPC counts supplementary characters as JavaScript UTF-16 code units'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.claims('{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}');
SELECT lives_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      now(),
      '{"description":"Owner-authenticated edit"}'::jsonb,
      'mcp'::public.audit_actor
    )$$,
  'authenticated owner can patch their own transaction'
);
RESET ROLE;
SELECT is(
  (SELECT count(*)::integer FROM public.audit_log
    WHERE entity_id = '0d100001-0000-4000-8000-000000000001'
      AND action = 'update_transaction'
      AND actor = 'web'::public.audit_actor),
  3,
  'authenticated single-patch p_actor spoof is forced to web'
);
SELECT is(
  (SELECT description FROM public.transactions
    WHERE id = '0d100001-0000-4000-8000-000000000001'),
  'Owner-authenticated edit',
  'owner patch persists through the authenticated role path'
);

-- A stale parent version must reject without changing transaction, balance, or audit.
SET LOCAL ROLE service_role;
SELECT pg_temp.claims('{"role":"service_role"}');
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      '2026-12-28T12:00:00Z',
      '{"amountMinor":14000,"description":"stale"}'::jsonb
    )$$,
  'P0001', 'stale_transaction',
  'stale single transaction version is rejected'
);
SELECT is(
  (SELECT jsonb_build_object('amount', amount_minor, 'account', account_id, 'description', description)
    FROM public.transactions WHERE id = '0d100001-0000-4000-8000-000000000001'),
  jsonb_build_object(
    'amount', 12000, 'account', 'ac000002-0000-4000-8000-000000000002',
    'description', 'Owner-authenticated edit'
  ),
  'stale single patch leaves transaction fields unchanged'
);
SELECT is(
  (SELECT balance_minor FROM public.accounts
    WHERE id = 'ac000002-0000-4000-8000-000000000002'),
  488000::bigint,
  'stale single patch leaves balances unchanged'
);
SELECT is(
  (SELECT count(*)::integer FROM public.audit_log
    WHERE entity_id = '0d100001-0000-4000-8000-000000000001'
      AND action = 'update_transaction'),
  4,
  'stale single patch emits no audit entry'
);

SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100007-0000-4000-8000-000000000007',
      now(),
      '{"description":"not allowed"}'::jsonb
    )$$,
  'P0001', 'transaction_has_refunds',
  'single update refuses a transaction with a refund status'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100005-0000-4000-8000-000000000005',
      '2026-12-28T12:00:00Z',
      '{"description":"foreign"}'::jsonb
    )$$,
  'P0001', 'transaction_not_found',
  'owner-scoped lookup hides another user transaction'
);
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100006-0000-4000-8000-000000000006',
      '2026-12-28T12:00:00Z',
      '{"description":"deleted"}'::jsonb
    )$$,
  'P0001', 'transaction_not_found',
  'soft-deleted transaction is not patchable'
);
RESET ROLE;

-- ── Authorization probes ─────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT pg_temp.claims('{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}');
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      '0d100005-0000-4000-8000-000000000005',
      now(),
      '{"description":"wrong owner"}'::jsonb
    )$$,
  '42501', 'not_authorized',
  'authenticated user cannot probe another p_user_id'
);
SELECT pg_temp.claims('{"role":"authenticated"}');
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'ffffffff-ffff-4fff-8fff-ffffffffffff',
      now(),
      '{"description":"missing subject"}'::jsonb
    )$$,
  '42501', 'not_authorized',
  'authenticated JWT without sub is rejected before row lookup'
);
SELECT pg_temp.claims('{"sub":"not-a-uuid","role":"authenticated"}');
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      now(),
      '{"description":"malformed subject"}'::jsonb
    )$$,
  '42501', 'not_authorized',
  'authenticated JWT with malformed sub is rejected before row lookup'
);
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.claims('{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}');
SELECT throws_ok(
  $$SELECT pg_temp.single_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100001-0000-4000-8000-000000000001',
      now(),
      '{"description":"role mismatch"}'::jsonb
    )$$,
  '42501', 'not_authorized',
  'JWT/database role mismatch is rejected before row lookup'
);
RESET ROLE;

-- ── Itemized metadata, locked canonical amount, and complete replacement ─────
SET LOCAL ROLE authenticated;
SELECT pg_temp.claims('{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}');
SELECT is(
  (SELECT to_jsonb(r) - ARRAY['transaction_id', 'updated_at']
     FROM public.update_itemized_transaction_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
       '0d100003-0000-4000-8000-000000000003',
       'metadata',
       now(),
      '{"merchant":"  Masked grocery edit  "}'::jsonb,
      '[{"id":"0e100001-0000-4000-8000-000000000001",
         "expectedUpdatedAt":"2026-12-28T12:00:00Z",
         "name":"  Pantry item renamed  ","brand":"  Edited House Brand  ",
         "categoryId":"ca000002-0000-4000-8000-000000000002"}]'::jsonb,
      'system'::public.audit_actor
    ) AS r),
  '{}'::jsonb,
  'itemized metadata response exposes only the safe acknowledgement'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      '0d100009-0000-4000-8000-000000000009',
      'metadata',
      now(),
      '{"description":"wrong owner"}'::jsonb,
      '[]'::jsonb
    )$$,
  '42501', 'not_authorized',
  'authenticated user cannot invoke itemized patch for another p_user_id'
);
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.claims('{"role":"service_role"}');
SELECT is(
  (SELECT jsonb_build_object(
     'amount', amount_minor, 'account', account_id, 'itemName', item_name,
     'merchant', merchant, 'description', description, 'occurredAt', occurred_at
   )
   FROM public.transactions WHERE id = '0d100003-0000-4000-8000-000000000003'),
  jsonb_build_object(
    'amount', 9000, 'account', 'ac000001-0000-4000-8000-000000000001',
    'itemName', 'Itemized title', 'merchant', 'Masked grocery edit',
    'description', 'Itemized description', 'occurredAt', '2026-12-22T10:00:00Z'::timestamptz
  ),
  'itemized sparse parent patch preserves omitted parent fields and amount'
);
SELECT is(
  (SELECT jsonb_build_object('name', item_name, 'brand', brand, 'amount', amount_minor, 'category', category_id)
    FROM public.transaction_items WHERE id = '0e100001-0000-4000-8000-000000000001'),
  jsonb_build_object(
    'name', 'Pantry item renamed', 'brand', 'Edited House Brand', 'amount', 4000,
    'category', 'ca000002-0000-4000-8000-000000000002'
  ),
  'item metadata text is trimmed and item amount is preserved'
);
SELECT is(
  (SELECT jsonb_build_object('name', item_name, 'brand', brand, 'amount', amount_minor,
                             'category', category_id, 'updatedAt', updated_at)
    FROM public.transaction_items WHERE id = '0e100002-0000-4000-8000-000000000002'),
  jsonb_build_object(
    'name', 'Snack item', 'brand', 'Snack Brand', 'amount', 5000,
    'category', 'ca000002-0000-4000-8000-000000000002',
    'updatedAt', '2026-12-28T12:00:00Z'::timestamptz
  ),
  'unpatched sibling item remains unchanged'
);
SELECT is(
  (SELECT count(*)::integer FROM public.audit_log
    WHERE entity_id = '0d100003-0000-4000-8000-000000000003'
      AND action = 'update_itemized_transaction_patch'),
  1,
  'itemized sparse patch emits one audit entry'
);
SELECT is(
  (SELECT actor::text FROM public.audit_log
    WHERE entity_id = '0d100003-0000-4000-8000-000000000003'
      AND action = 'update_itemized_transaction_patch'),
  'web',
  'authenticated p_actor spoof is forced to web'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      jsonb_build_object('description', repeat('d', 501)),
      '[]'::jsonb
    )$$,
  'P0001', 'invalid_patch_text',
  'itemized parent text is also checked against the Zod maximum'
);
SELECT lives_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{}'::jsonb,
      jsonb_build_array(jsonb_build_object(
        'id', '0e100001-0000-4000-8000-000000000001'::uuid,
        'expectedUpdatedAt', now(),
        'name', '  ' || repeat('n', 200) || '  ',
        'brand', '  ' || repeat('b', 120) || '  '
      ))
    )$$,
  'direct item RPC accepts trimmed name and brand exactly at Zod maxima'
);
SELECT is(
  (SELECT jsonb_build_object(
      'nameLength', char_length(item_name),
      'brandLength', char_length(brand),
      'amount', amount_minor
    )
    FROM public.transaction_items
   WHERE id = '0e100001-0000-4000-8000-000000000001'),
  jsonb_build_object('nameLength', 200, 'brandLength', 120, 'amount', 4000),
  'itemized direct RPC stores trimmed text within UTF-16 limits and preserves amount'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{}'::jsonb,
      jsonb_build_array(jsonb_build_object(
        'id', '0e100001-0000-4000-8000-000000000001'::uuid,
        'expectedUpdatedAt', now(),
        'name', repeat('n', 201)
      ))
    )$$,
  'P0001', 'invalid_patch_text',
  'itemized direct RPC rejects name one code unit above its Zod maximum'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{}'::jsonb,
      jsonb_build_array(jsonb_build_object(
        'id', '0e100001-0000-4000-8000-000000000001'::uuid,
        'expectedUpdatedAt', now(),
        'brand', repeat('b', 121)
      ))
    )$$,
  'P0001', 'invalid_patch_text',
  'itemized direct RPC rejects brand one code unit above its Zod maximum'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{}'::jsonb,
      jsonb_build_array(jsonb_build_object(
        'id', '0e100001-0000-4000-8000-000000000001'::uuid,
        'expectedUpdatedAt', now(),
        'name', E' \t\n '
      ))
    )$$,
  'P0001', 'invalid_patch_text',
  'itemized direct RPC rejects whitespace-only names after trim'
);

SELECT lives_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{"accountId":"ac000003-0000-4000-8000-000000000003"}'::jsonb,
      '[]'::jsonb
    )$$,
  'itemized account reassignment succeeds with no amount or item list'
);
SELECT is(
  (SELECT balance_minor FROM public.accounts
    WHERE id = 'ac000001-0000-4000-8000-000000000001'),
  992000::bigint,
  'itemized account reassignment restores the locked canonical parent amount'
);
SELECT is(
  (SELECT credit_used_minor FROM public.accounts
    WHERE id = 'ac000003-0000-4000-8000-000000000003'),
  9000::bigint,
  'itemized reassignment to credit card adds canonical amount to credit used'
);
SELECT is(
  (SELECT sum(i.amount_minor)::bigint
    FROM public.transaction_items i
   WHERE i.transaction_id = '0d100003-0000-4000-8000-000000000003'
     AND i.deleted_at IS NULL),
  9000::bigint,
  'itemized metadata/account reassignment preserves the itemized sum'
);

SELECT lives_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'replace',
      now(),
      '{"amountMinor":11000,"itemName":"Replaced title"}'::jsonb,
      '[{"id":"0e100002-0000-4000-8000-000000000002",
         "expectedUpdatedAt":"2026-12-28T12:00:00Z",
         "name":"Snack replacement","brand":null,"amountMinor":5000,
          "categoryId":"ca000001-0000-4000-8000-000000000001"},
          {"name":"Added item","brand":"New Brand","amountMinor":6000,
           "categoryId":"ca000002-0000-4000-8000-000000000002"}]'::jsonb,
      'mcp'::public.audit_actor
    )$$,
  'complete replacement accepts exact integer sum, add, and remove'
);
SELECT is(
  (SELECT jsonb_build_object('amount', amount_minor, 'account', account_id, 'itemName', item_name)
    FROM public.transactions WHERE id = '0d100003-0000-4000-8000-000000000003'),
  jsonb_build_object(
    'amount', 11000, 'account', 'ac000003-0000-4000-8000-000000000003',
    'itemName', 'Replaced title'
  ),
  'replacement updates the explicit parent total while preserving account'
);
SELECT is(
  (SELECT jsonb_build_object('count', count(*)::integer, 'sum', sum(amount_minor)::bigint)
    FROM public.transaction_items
   WHERE transaction_id = '0d100003-0000-4000-8000-000000000003'
     AND deleted_at IS NULL),
  jsonb_build_object('count', 2, 'sum', 11000),
  'replacement leaves exactly the complete desired item set and exact sum'
);
SELECT ok(
  (SELECT deleted_at IS NOT NULL FROM public.transaction_items
    WHERE id = '0e100001-0000-4000-8000-000000000001'),
  'replacement soft-removes the omitted active item'
);
SELECT is(
  (SELECT credit_used_minor FROM public.accounts
    WHERE id = 'ac000003-0000-4000-8000-000000000003'),
  11000::bigint,
  'replacement adjusts credit used by the exact parent amount delta'
);
SELECT is(
  (SELECT count(*)::integer FROM public.audit_log
    WHERE entity_id = '0d100003-0000-4000-8000-000000000003'
      AND action = 'update_itemized_transaction'),
  1,
  'complete replacement reuses the existing atomic itemized audit path'
);
SELECT is(
  (SELECT actor::text FROM public.audit_log
    WHERE entity_id = '0d100003-0000-4000-8000-000000000003'
      AND action = 'update_itemized_transaction'),
  'mcp',
  'validated service-role actor reaches atomic itemized replacement audit'
);

-- ── Stale versions and invalid/foreign item IDs ──────────────────────────────
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      '2026-12-28T12:00:00Z',
      '{"merchant":"stale parent"}'::jsonb,
      '[]'::jsonb
    )$$,
  'P0001', 'stale_transaction',
  'stale itemized parent version is rejected'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{}'::jsonb,
      '[{"id":"0e100002-0000-4000-8000-000000000002",
         "expectedUpdatedAt":"2026-12-28T12:00:00Z","name":"stale item"}]'::jsonb
    )$$,
  'P0001', 'stale_transaction_item',
  'stale item version is rejected'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'replace',
      now(),
      '{"amountMinor":11000}'::jsonb,
      jsonb_build_array(
        jsonb_build_object(
          'id', '0e100002-0000-4000-8000-000000000002'::uuid,
          'expectedUpdatedAt', now(), 'name', 'duplicate A',
          'amountMinor', 5000, 'categoryId', 'ca000001-0000-4000-8000-000000000001'::uuid
        ),
        jsonb_build_object(
          'id', '0e100002-0000-4000-8000-000000000002'::uuid,
          'expectedUpdatedAt', now(), 'name', 'duplicate B',
          'amountMinor', 6000, 'categoryId', 'ca000001-0000-4000-8000-000000000001'::uuid
        )
      )
    )$$,
  'P0001', 'duplicate_item_id',
  'replacement rejects duplicate existing item IDs'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'replace',
      now(),
      '{"amountMinor":7000}'::jsonb,
      '[{"id":"0e100004-0000-4000-8000-000000000004",
         "expectedUpdatedAt":"2026-12-28T12:00:00Z","name":"foreign item",
         "amountMinor":7000,"categoryId":"ca000001-0000-4000-8000-000000000001"}]'::jsonb
    )$$,
  'P0001', 'transaction_item_not_found',
  'replacement cannot attach an existing item owned by another transaction/user'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'replace',
      now(),
      '{"amountMinor":12000}'::jsonb,
      jsonb_build_array(jsonb_build_object(
        'id', '0e100002-0000-4000-8000-000000000002'::uuid,
        'expectedUpdatedAt', now(), 'name', 'sum mismatch',
        'amountMinor', 11000, 'categoryId', 'ca000001-0000-4000-8000-000000000001'::uuid
      ))
    )$$,
  'P0001', 'item_total_mismatch',
  'replacement rejects any parent/item integer sum mismatch'
);
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.claims('{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}');
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{"amountMinor":11000}'::jsonb,
      '[]'::jsonb
    )$$,
  'P0001', 'invalid_patch_field',
  'metadata mode rejects a parent amount field'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{}'::jsonb,
      '[{"id":"0e100002-0000-4000-8000-000000000002",
         "expectedUpdatedAt":"2026-12-29T00:00:00Z","amountMinor":5000}]'::jsonb
    )$$,
  'P0001', 'invalid_item_patch_field',
  'metadata mode rejects item amount fields rather than silently ignoring them'
);
RESET ROLE;
SELECT is(
  (SELECT jsonb_build_object(
      'amount', t.amount_minor,
      'account', t.account_id,
      'bankBalance', bank.balance_minor,
      'creditUsed', card.credit_used_minor,
      'itemTotal', (SELECT sum(i.amount_minor)::bigint
                      FROM public.transaction_items i
                     WHERE i.transaction_id = t.id AND i.deleted_at IS NULL)
    )
    FROM public.transactions t
    JOIN public.accounts bank ON bank.id = 'ac000001-0000-4000-8000-000000000001'
    JOIN public.accounts card ON card.id = 'ac000003-0000-4000-8000-000000000003'
   WHERE t.id = '0d100003-0000-4000-8000-000000000003'),
  jsonb_build_object(
    'amount', 11000, 'account', 'ac000003-0000-4000-8000-000000000003',
    'bankBalance', 992000, 'creditUsed', 11000, 'itemTotal', 11000
  ),
  'forbidden parent/item financial fields leave amount, account, balances, and item sum unchanged'
);
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.claims('{"role":"service_role"}');
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{"description":"no audit attribution"}'::jsonb,
      '[]'::jsonb,
      NULL::public.audit_actor
    )$$,
  'P0001', 'invalid_actor',
  'itemized service-role call rejects a null audit actor'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{}'::jsonb,
      jsonb_build_array(
        jsonb_build_object(
          'id', '0e100002-0000-4000-8000-000000000002'::uuid,
          'expectedUpdatedAt', now(), 'name', 'duplicate A'
        ),
        jsonb_build_object(
          'id', '0e100002-0000-4000-8000-000000000002'::uuid,
          'expectedUpdatedAt', now(), 'brand', 'duplicate B'
        )
      )
    )$$,
  'P0001', 'duplicate_item_id',
  'metadata mode rejects duplicate item IDs'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{}'::jsonb,
      '[{"id":"0e100004-0000-4000-8000-000000000004",
         "expectedUpdatedAt":"2026-12-28T12:00:00Z","name":"foreign item"}]'::jsonb
    )$$,
  'P0001', 'transaction_item_not_found',
  'metadata mode rejects an existing foreign item ID'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{}'::jsonb,
      '[{"id":"0e100002-0000-4000-8000-000000000002",
         "expectedUpdatedAt":"2026-12-28T12:00:00Z","brand":"stale item"}]'::jsonb
    )$$,
  'P0001', 'stale_transaction_item',
  'metadata mode rejects stale item expectedUpdatedAt'
);

UPDATE public.transactions
   SET refund_status = 'refund_partial'
 WHERE id = '0d100003-0000-4000-8000-000000000003';
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100003-0000-4000-8000-000000000003',
      'metadata',
      now(),
      '{"description":"must remain unchanged"}'::jsonb,
      '[]'::jsonb
    )$$,
  'P0001', 'transaction_has_refunds',
  'itemized parent with refund lifecycle status is not patchable'
);
SELECT is(
  (SELECT description FROM public.transactions
    WHERE id = '0d100003-0000-4000-8000-000000000003'),
  'Itemized description',
  'rejected itemized parent refund edit changes no metadata'
);

-- ── Refund locks and all-or-nothing failure ───────────────────────────────────
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100004-0000-4000-8000-000000000004',
      'metadata',
      now(),
      '{}'::jsonb,
      '[{"id":"0e100003-0000-4000-8000-000000000003",
         "expectedUpdatedAt":"2026-12-28T12:00:00Z","name":"refunded item edit"}]'::jsonb
    )$$,
  'P0001', 'item_has_refunds',
  'metadata edit refuses an item with an active refund'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100004-0000-4000-8000-000000000004',
      'replace',
      now(),
      '{"amountMinor":5000}'::jsonb,
      '[{"name":"replacement item","amountMinor":5000,
         "categoryId":"ca000001-0000-4000-8000-000000000001"}]'::jsonb
    )$$,
  'P0001', 'item_has_refunds',
  'replacement cannot remove an item with an active refund'
);
SELECT throws_ok(
  $$SELECT pg_temp.itemized_patch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '0d100004-0000-4000-8000-000000000004',
      'replace',
      now(),
      '{"amountMinor":4000}'::jsonb,
      '[{"id":"0e100003-0000-4000-8000-000000000003",
         "expectedUpdatedAt":"2026-12-28T12:00:00Z","name":"changed refund item",
         "amountMinor":4000,"categoryId":"ca000001-0000-4000-8000-000000000001"}]'::jsonb
    )$$,
  'P0001', 'item_has_refunds',
  'replacement cannot change amount for an item with an active refund'
);
SELECT is(
  (SELECT jsonb_build_object(
     'parentAmount', t.amount_minor, 'parentAccount', t.account_id,
     'itemAmount', i.amount_minor, 'itemName', i.item_name,
     'refundCount', (SELECT count(*)::integer FROM public.transactions r
       WHERE r.refund_of_item_id = i.id AND r.deleted_at IS NULL)
   )
   FROM public.transactions t
   JOIN public.transaction_items i ON i.transaction_id = t.id AND i.id = '0e100003-0000-4000-8000-000000000003'
   WHERE t.id = '0d100004-0000-4000-8000-000000000004'),
  jsonb_build_object(
    'parentAmount', 5000, 'parentAccount', 'ac000001-0000-4000-8000-000000000001',
    'itemAmount', 5000, 'itemName', 'Refunded item', 'refundCount', 1
  ),
  'failed refund-locked replacements leave parent, item, and refund link unchanged'
);
SELECT is(
  (SELECT count(*)::integer FROM public.audit_log
    WHERE entity_id = '0d100004-0000-4000-8000-000000000004'
      AND action IN ('update_itemized_transaction_patch', 'update_itemized_transaction')),
  0,
  'refund-locked failures create no audit entries'
);
SELECT is(
  (SELECT jsonb_build_object('creditUsed', credit_used_minor)
    FROM public.accounts
    WHERE id = 'ac000003-0000-4000-8000-000000000003'),
  jsonb_build_object('creditUsed', 11000),
  'stale, malformed, foreign, and refund-locked failures leave account balances unchanged'
);
SELECT is(
  (SELECT count(*)::integer FROM public.audit_log
    WHERE entity_id = '0d100003-0000-4000-8000-000000000003'
      AND action IN ('update_itemized_transaction_patch', 'update_itemized_transaction')),
  4,
  'the three successful metadata patches and replacement were audited exactly once'
);

RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT * FROM finish();
ROLLBACK;
