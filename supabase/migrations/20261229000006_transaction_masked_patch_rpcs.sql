-- Version-aware transaction patch RPCs for masked editing.
--
-- Omitted JSON fields preserve stored values. A single-transaction patch may
-- change amount only when the amount is explicitly supplied. Itemized metadata
-- patches never accept amounts; they may only update existing, non-refunded
-- items. Itemized replacement is a complete desired item list and must sum
-- exactly to its explicit parent amount.
--
-- Rollback:
--   DROP INDEX IF EXISTS public.idx_transactions_active_refund_of_item;
--   DROP FUNCTION IF EXISTS public.update_transaction_patch(uuid, uuid, timestamptz, jsonb, public.audit_actor);
--   DROP FUNCTION IF EXISTS public.update_itemized_transaction_patch(uuid, uuid, text, timestamptz, jsonb, jsonb, public.audit_actor);

-- Item metadata validation checks for active refunds by item ID. This partial
-- index also supports the existing itemized replacement/refund RPC lookups.
CREATE INDEX IF NOT EXISTS idx_transactions_active_refund_of_item
  ON public.transactions (refund_of_item_id, user_id)
  WHERE refund_of_item_id IS NOT NULL AND deleted_at IS NULL;

CREATE OR REPLACE FUNCTION public.update_transaction_patch(
  p_user_id uuid,
  p_transaction_id uuid,
  p_expected_updated_at timestamptz,
  p_patch jsonb,
  p_actor public.audit_actor DEFAULT 'web'::public.audit_actor
)
RETURNS public.transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_old public.transactions;
  v_updated public.transactions;
  v_key text;
  v_jwt_role text := auth.role();
  v_db_role text := current_setting('role', true);
  v_caller uuid;
  v_account_id uuid;
  v_category_id uuid;
  v_amount_minor bigint;
  v_item_name text;
  v_merchant text;
  v_description text;
  v_occurred_at timestamptz;
BEGIN
  -- Fail closed before reading or locking user data. Authenticated callers
  -- require a non-null auth.uid() matching p_user_id; service role requires
  -- agreement between the JWT role and the active database role.
  IF v_jwt_role = 'service_role' AND v_db_role = 'service_role' THEN
    NULL;
  ELSIF v_jwt_role = 'authenticated' AND v_db_role = 'authenticated' THEN
    BEGIN
      v_caller := auth.uid();
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END;
    IF v_caller IS NULL OR v_caller IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  IF p_patch IS NULL OR jsonb_typeof(p_patch) IS DISTINCT FROM 'object'
     OR p_patch = '{}'::jsonb THEN
    RAISE EXCEPTION 'invalid_patch';
  END IF;
  FOR v_key IN SELECT jsonb_object_keys(p_patch)
  LOOP
    IF v_key NOT IN (
      'accountId', 'categoryId', 'amountMinor', 'itemName',
      'merchant', 'description', 'occurredAt'
    ) THEN
      RAISE EXCEPTION 'invalid_patch_field' USING DETAIL = v_key;
    END IF;
  END LOOP;

  SELECT * INTO v_old
    FROM public.transactions
   WHERE id = p_transaction_id
     AND user_id = p_user_id
     AND deleted_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'transaction_not_found';
  END IF;
  IF p_expected_updated_at IS NULL
     OR v_old.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'stale_transaction';
  END IF;
  IF v_old.type NOT IN ('income', 'expense') OR v_old.transfer_pair_id IS NOT NULL THEN
    RAISE EXCEPTION 'unsupported_transaction_type';
  END IF;
  IF v_old.is_itemized OR v_old.refund_of_item_id IS NOT NULL THEN
    RAISE EXCEPTION 'itemized_transaction_requires_specialized_rpc';
  END IF;
  IF v_old.refund_status IS NOT NULL
     OR v_old.refund_event_id IS NOT NULL
     OR v_old.refund_effect_type IS NOT NULL THEN
    RAISE EXCEPTION 'transaction_has_refunds';
  END IF;

  -- Omitted keys retain the locked canonical values. Text fields may be
  -- explicitly cleared with JSON null; identifiers, amount, and date may not.
  v_account_id := v_old.account_id;
  v_category_id := v_old.category_id;
  v_amount_minor := v_old.amount_minor;
  v_item_name := v_old.item_name;
  v_merchant := v_old.merchant;
  v_description := v_old.description;
  v_occurred_at := v_old.occurred_at;

  IF p_patch ? 'accountId' THEN
    IF jsonb_typeof(p_patch->'accountId') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_patch';
    END IF;
    BEGIN
      v_account_id := (p_patch->>'accountId')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'invalid_patch';
    END;
  END IF;

  IF p_patch ? 'categoryId' THEN
    IF jsonb_typeof(p_patch->'categoryId') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_patch';
    END IF;
    BEGIN
      v_category_id := (p_patch->>'categoryId')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'invalid_patch';
    END;
  END IF;

  IF p_patch ? 'amountMinor' THEN
    IF jsonb_typeof(p_patch->'amountMinor') IS DISTINCT FROM 'number'
       OR (p_patch->>'amountMinor') !~ '^(0|[1-9][0-9]*)$' THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    BEGIN
      v_amount_minor := (p_patch->>'amountMinor')::bigint;
    EXCEPTION WHEN numeric_value_out_of_range THEN
      RAISE EXCEPTION 'invalid_amount';
    END;
    IF v_amount_minor <= 0 OR v_amount_minor > 1000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
  END IF;

  IF p_patch ? 'itemName' THEN
    IF jsonb_typeof(p_patch->'itemName') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_patch';
    END IF;
    v_item_name := p_patch->>'itemName';
  END IF;
  IF p_patch ? 'merchant' THEN
    IF jsonb_typeof(p_patch->'merchant') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_patch';
    END IF;
    v_merchant := p_patch->>'merchant';
  END IF;
  IF p_patch ? 'description' THEN
    IF jsonb_typeof(p_patch->'description') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_patch';
    END IF;
    v_description := p_patch->>'description';
  END IF;
  IF p_patch ? 'occurredAt' THEN
    IF jsonb_typeof(p_patch->'occurredAt') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_patch';
    END IF;
    v_occurred_at := (p_patch->>'occurredAt')::timestamptz;
  END IF;

  -- The existing guarded RPC owns the canonical balance, credit-card, and
  -- audit behavior. Passing v_amount_minor (the locked old value when omitted)
  -- prevents a masked metadata patch from zeroing or changing the amount.
  v_updated := public.update_transaction(
    p_user_id,
    p_transaction_id,
    v_account_id,
    v_amount_minor,
    v_category_id,
    v_occurred_at,
    v_item_name,
    v_merchant,
    v_description,
    p_actor
  );
  RETURN v_updated;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_itemized_transaction_patch(
  p_user_id uuid,
  p_transaction_id uuid,
  p_mode text,
  p_expected_transaction_updated_at timestamptz,
  p_patch jsonb,
  p_item_patches jsonb,
  p_actor public.audit_actor DEFAULT 'web'::public.audit_actor
)
RETURNS public.transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_parent public.transactions;
  v_updated public.transactions;
  v_old_account public.accounts;
  v_new_account public.accounts;
  v_item public.transaction_items;
  v_item_patch jsonb;
  v_clean_item jsonb;
  v_clean_items jsonb := '[]'::jsonb;
  v_key text;
  v_jwt_role text := auth.role();
  v_db_role text := current_setting('role', true);
  v_caller uuid;
  v_target_account_id uuid;
  v_item_name text;
  v_merchant text;
  v_description text;
  v_occurred_at timestamptz;
  v_amount_minor bigint;
  v_replacement_total numeric := 0;
  v_canonical_total bigint;
  v_current_total bigint;
  v_current_item_count integer;
  v_patch_count integer;
  v_item_id uuid;
  v_seen_item_ids uuid[] := ARRAY[]::uuid[];
  v_expected_item_updated_at timestamptz;
  v_name text;
  v_brand text;
  v_category_id uuid;
  v_item_amount_minor bigint;
  v_has_item_changes boolean;
BEGIN
  -- Match both JWT and active database roles; an authenticated role without a
  -- subject is never treated as service role.
  IF v_jwt_role = 'service_role' AND v_db_role = 'service_role' THEN
    NULL;
  ELSIF v_jwt_role = 'authenticated' AND v_db_role = 'authenticated' THEN
    BEGIN
      v_caller := auth.uid();
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END;
    IF v_caller IS NULL OR v_caller IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  IF p_mode IS NULL OR p_mode NOT IN ('metadata', 'replace') THEN
    RAISE EXCEPTION 'invalid_patch_mode';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) IS DISTINCT FROM 'object'
     OR p_item_patches IS NULL OR jsonb_typeof(p_item_patches) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_patch';
  END IF;
  v_patch_count := jsonb_array_length(p_item_patches);
  IF v_patch_count > 50
     OR (p_mode = 'replace' AND v_patch_count < 1) THEN
    RAISE EXCEPTION 'invalid_items';
  END IF;
  IF p_mode = 'metadata' AND p_patch = '{}'::jsonb AND v_patch_count = 0 THEN
    RAISE EXCEPTION 'invalid_patch';
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(p_patch)
  LOOP
    IF p_mode = 'metadata' THEN
      IF v_key NOT IN ('accountId', 'itemName', 'merchant', 'description', 'occurredAt') THEN
        RAISE EXCEPTION 'invalid_patch_field' USING DETAIL = v_key;
      END IF;
    ELSE
      IF v_key NOT IN ('accountId', 'amountMinor', 'itemName', 'merchant', 'description', 'occurredAt') THEN
        RAISE EXCEPTION 'invalid_patch_field' USING DETAIL = v_key;
      END IF;
    END IF;
  END LOOP;

  IF p_mode = 'replace' AND NOT (p_patch ? 'amountMinor') THEN
    RAISE EXCEPTION 'replacement_amount_required';
  END IF;

  SELECT * INTO v_parent
    FROM public.transactions
   WHERE id = p_transaction_id
     AND user_id = p_user_id
     AND deleted_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'transaction_not_found';
  END IF;
  IF p_expected_transaction_updated_at IS NULL
     OR v_parent.updated_at IS DISTINCT FROM p_expected_transaction_updated_at THEN
    RAISE EXCEPTION 'stale_transaction';
  END IF;
  IF v_parent.type <> 'expense' OR NOT v_parent.is_itemized THEN
    RAISE EXCEPTION 'not_itemized_transaction';
  END IF;
  IF v_parent.refund_status IS NOT NULL
     OR v_parent.refund_of_item_id IS NOT NULL
     OR v_parent.refund_event_id IS NOT NULL
     OR v_parent.refund_effect_type IS NOT NULL THEN
    RAISE EXCEPTION 'transaction_has_refunds';
  END IF;

  -- Lock every active child in a stable order before taking canonical amounts
  -- or validating item versions/refunds.
  PERFORM i.id
    FROM public.transaction_items i
   WHERE i.transaction_id = p_transaction_id
     AND i.user_id = p_user_id
     AND i.deleted_at IS NULL
   ORDER BY i.id
   FOR UPDATE;
  SELECT count(*)::integer, coalesce(sum(i.amount_minor), 0)::bigint
    INTO v_current_item_count, v_current_total
    FROM public.transaction_items i
   WHERE i.transaction_id = p_transaction_id
     AND i.user_id = p_user_id
     AND i.deleted_at IS NULL;
  IF v_current_item_count < 1 OR v_current_item_count > 50
     OR v_current_total <> v_parent.amount_minor THEN
    RAISE EXCEPTION 'item_total_mismatch';
  END IF;
  v_canonical_total := v_current_total;

  v_target_account_id := v_parent.account_id;
  v_item_name := v_parent.item_name;
  v_merchant := v_parent.merchant;
  v_description := v_parent.description;
  v_occurred_at := v_parent.occurred_at;

  IF p_patch ? 'accountId' THEN
    IF jsonb_typeof(p_patch->'accountId') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_patch';
    END IF;
    BEGIN
      v_target_account_id := (p_patch->>'accountId')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'invalid_patch';
    END;
  END IF;
  IF p_patch ? 'itemName' THEN
    IF jsonb_typeof(p_patch->'itemName') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_patch';
    END IF;
    v_item_name := p_patch->>'itemName';
  END IF;
  IF p_patch ? 'merchant' THEN
    IF jsonb_typeof(p_patch->'merchant') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_patch';
    END IF;
    v_merchant := p_patch->>'merchant';
  END IF;
  IF p_patch ? 'description' THEN
    IF jsonb_typeof(p_patch->'description') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_patch';
    END IF;
    v_description := p_patch->>'description';
  END IF;
  IF p_patch ? 'occurredAt' THEN
    IF jsonb_typeof(p_patch->'occurredAt') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_patch';
    END IF;
    v_occurred_at := (p_patch->>'occurredAt')::timestamptz;
  END IF;

  IF p_mode = 'metadata' THEN
    -- A metadata patch is not a hidden replacement. It accepts only sparse
    -- updates to existing, non-refunded item metadata; an empty array means
    -- that no child rows are changed.
    FOR v_item_patch IN SELECT value FROM jsonb_array_elements(p_item_patches) AS e(value)
    LOOP
      IF jsonb_typeof(v_item_patch) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'invalid_item_patch';
      END IF;
      FOR v_key IN SELECT jsonb_object_keys(v_item_patch)
      LOOP
        IF v_key NOT IN ('id', 'expectedUpdatedAt', 'name', 'brand', 'categoryId') THEN
          RAISE EXCEPTION 'invalid_item_patch_field' USING DETAIL = v_key;
        END IF;
      END LOOP;
      IF NOT (v_item_patch ? 'id')
         OR jsonb_typeof(v_item_patch->'id') IS DISTINCT FROM 'string'
         OR NOT (v_item_patch ? 'expectedUpdatedAt')
         OR jsonb_typeof(v_item_patch->'expectedUpdatedAt') IS DISTINCT FROM 'string'
         OR (v_item_patch - ARRAY['id', 'expectedUpdatedAt']) = '{}'::jsonb THEN
        RAISE EXCEPTION 'invalid_item_patch';
      END IF;
      BEGIN
        v_item_id := (v_item_patch->>'id')::uuid;
        v_expected_item_updated_at := (v_item_patch->>'expectedUpdatedAt')::timestamptz;
      EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
        RAISE EXCEPTION 'invalid_item_patch';
      END;
      IF v_item_id = ANY(v_seen_item_ids) THEN
        RAISE EXCEPTION 'duplicate_item_id';
      END IF;
      v_seen_item_ids := array_append(v_seen_item_ids, v_item_id);

      SELECT * INTO v_item
        FROM public.transaction_items i
       WHERE i.id = v_item_id
         AND i.transaction_id = p_transaction_id
         AND i.user_id = p_user_id
         AND i.deleted_at IS NULL
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'transaction_item_not_found';
      END IF;
      IF v_item.updated_at IS DISTINCT FROM v_expected_item_updated_at THEN
        RAISE EXCEPTION 'stale_transaction_item';
      END IF;
      IF EXISTS (
        SELECT 1
          FROM public.transactions r
         WHERE r.user_id = p_user_id
           AND r.refund_of_item_id = v_item.id
           AND r.type = 'income'
           AND r.deleted_at IS NULL
      ) THEN
        RAISE EXCEPTION 'item_has_refunds';
      END IF;

      v_name := v_item.item_name;
      v_brand := v_item.brand;
      v_category_id := v_item.category_id;
      IF v_item_patch ? 'name' THEN
        IF jsonb_typeof(v_item_patch->'name') IS DISTINCT FROM 'string' THEN
          RAISE EXCEPTION 'invalid_item_patch';
        END IF;
        v_name := btrim(v_item_patch->>'name');
        IF char_length(v_name) < 1 OR char_length(v_name) > 200 THEN
          RAISE EXCEPTION 'invalid_item_patch';
        END IF;
      END IF;
      IF v_item_patch ? 'brand' THEN
        IF jsonb_typeof(v_item_patch->'brand') NOT IN ('string', 'null') THEN
          RAISE EXCEPTION 'invalid_item_patch';
        END IF;
        v_brand := nullif(btrim(v_item_patch->>'brand'), '');
        IF v_brand IS NOT NULL AND char_length(v_brand) > 120 THEN
          RAISE EXCEPTION 'invalid_item_patch';
        END IF;
      END IF;
      IF v_item_patch ? 'categoryId' THEN
        IF jsonb_typeof(v_item_patch->'categoryId') IS DISTINCT FROM 'string' THEN
          RAISE EXCEPTION 'invalid_item_patch';
        END IF;
        BEGIN
          v_category_id := (v_item_patch->>'categoryId')::uuid;
        EXCEPTION WHEN invalid_text_representation THEN
          RAISE EXCEPTION 'invalid_item_patch';
        END;
        PERFORM 1
          FROM public.categories c
         WHERE c.id = v_category_id
           AND (c.user_id IS NULL OR c.user_id = p_user_id)
           AND c.archived_at IS NULL;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'category_not_found';
        END IF;
      END IF;

      UPDATE public.transaction_items
         SET item_name = v_name,
             brand = v_brand,
             category_id = v_category_id,
             updated_at = now()
       WHERE id = v_item.id
         AND transaction_id = p_transaction_id
         AND user_id = p_user_id
         AND deleted_at IS NULL;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'transaction_item_not_found';
      END IF;
    END LOOP;

    -- Even when the UI omits the amount, parent/account writes use the sum of
    -- locked canonical child amounts; no client amount can enter this path.
    PERFORM a.id
      FROM public.accounts a
     WHERE a.id IN (v_parent.account_id, v_target_account_id)
       AND a.user_id = p_user_id
     ORDER BY a.id
     FOR UPDATE;
    SELECT * INTO v_old_account
      FROM public.accounts a
     WHERE a.id = v_parent.account_id
       AND a.user_id = p_user_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'account_not_eligible';
    END IF;
    SELECT * INTO v_new_account
      FROM public.accounts a
     WHERE a.id = v_target_account_id
       AND a.user_id = p_user_id
       AND a.is_archived = false
       AND a.type IN ('bank', 'cash', 'credit_card');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'account_not_eligible';
    END IF;
    IF v_old_account.currency <> v_new_account.currency THEN
      RAISE EXCEPTION 'currency_mismatch';
    END IF;

    IF v_target_account_id IS DISTINCT FROM v_parent.account_id THEN
      IF v_old_account.type = 'credit_card' THEN
        UPDATE public.accounts
           SET credit_used_minor = coalesce(credit_used_minor, 0) - v_canonical_total,
               updated_at = now()
         WHERE id = v_parent.account_id
           AND user_id = p_user_id;
      ELSE
        UPDATE public.accounts
           SET balance_minor = balance_minor + v_canonical_total,
               updated_at = now()
         WHERE id = v_parent.account_id
           AND user_id = p_user_id;
      END IF;
      IF v_new_account.type = 'credit_card' THEN
        UPDATE public.accounts
           SET credit_used_minor = coalesce(credit_used_minor, 0) + v_canonical_total,
               updated_at = now()
         WHERE id = v_target_account_id
           AND user_id = p_user_id;
      ELSE
        UPDATE public.accounts
           SET balance_minor = balance_minor - v_canonical_total,
               updated_at = now()
         WHERE id = v_target_account_id
           AND user_id = p_user_id;
      END IF;
    END IF;

    UPDATE public.transactions
       SET account_id = v_target_account_id,
           amount_minor = v_canonical_total,
           currency = v_new_account.currency,
           item_name = v_item_name,
           merchant = v_merchant,
           description = v_description,
           occurred_at = v_occurred_at,
           updated_at = now()
     WHERE id = p_transaction_id
       AND user_id = p_user_id
       AND deleted_at IS NULL
     RETURNING * INTO v_updated;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'transaction_not_found';
    END IF;

    INSERT INTO public.audit_log
      (user_id, actor, action, entity_type, entity_id, before, after)
    VALUES
      (p_user_id, p_actor, 'update_itemized_transaction_patch', 'transaction', p_transaction_id,
       jsonb_build_object(
         'amount_minor', v_parent.amount_minor,
         'account_id', v_parent.account_id,
         'item_count', v_current_item_count
       ),
       jsonb_build_object(
         'amount_minor', v_canonical_total,
         'account_id', v_target_account_id,
         'item_count', v_current_item_count
       ));
    RETURN v_updated;
  END IF;

  -- Complete replacement: every desired item is validated and version-checked
  -- before the existing itemized RPC applies balance, credit-card, refund,
  -- deferred-constraint, and audit rules atomically.
  IF jsonb_typeof(p_patch->'amountMinor') IS DISTINCT FROM 'number'
     OR (p_patch->>'amountMinor') !~ '^(0|[1-9][0-9]*)$' THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  BEGIN
    v_amount_minor := (p_patch->>'amountMinor')::bigint;
  EXCEPTION WHEN numeric_value_out_of_range THEN
    RAISE EXCEPTION 'invalid_amount';
  END;
  IF v_amount_minor <= 0 OR v_amount_minor > 1000000000000 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;

  FOR v_item_patch IN SELECT value FROM jsonb_array_elements(p_item_patches) AS e(value)
  LOOP
    IF jsonb_typeof(v_item_patch) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'invalid_item_patch';
    END IF;
    FOR v_key IN SELECT jsonb_object_keys(v_item_patch)
    LOOP
      IF v_key NOT IN ('id', 'expectedUpdatedAt', 'name', 'brand', 'amountMinor', 'categoryId') THEN
        RAISE EXCEPTION 'invalid_item_patch_field' USING DETAIL = v_key;
      END IF;
    END LOOP;
    IF NOT (v_item_patch ? 'name')
       OR NOT (v_item_patch ? 'amountMinor')
       OR NOT (v_item_patch ? 'categoryId')
       OR jsonb_typeof(v_item_patch->'name') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_item_patch->'amountMinor') IS DISTINCT FROM 'number'
       OR (v_item_patch->>'amountMinor') !~ '^(0|[1-9][0-9]*)$'
       OR jsonb_typeof(v_item_patch->'categoryId') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_item_patch';
    END IF;

    v_item_id := NULL;
    v_expected_item_updated_at := NULL;
    IF v_item_patch ? 'id' THEN
      IF jsonb_typeof(v_item_patch->'id') IS DISTINCT FROM 'string'
         OR NOT (v_item_patch ? 'expectedUpdatedAt')
         OR jsonb_typeof(v_item_patch->'expectedUpdatedAt') IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'invalid_item_patch';
      END IF;
      BEGIN
        v_item_id := (v_item_patch->>'id')::uuid;
        v_expected_item_updated_at := (v_item_patch->>'expectedUpdatedAt')::timestamptz;
      EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
        RAISE EXCEPTION 'invalid_item_patch';
      END;
      IF v_item_id = ANY(v_seen_item_ids) THEN
        RAISE EXCEPTION 'duplicate_item_id';
      END IF;
      v_seen_item_ids := array_append(v_seen_item_ids, v_item_id);
      SELECT * INTO v_item
        FROM public.transaction_items i
       WHERE i.id = v_item_id
         AND i.transaction_id = p_transaction_id
         AND i.user_id = p_user_id
         AND i.deleted_at IS NULL
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'transaction_item_not_found';
      END IF;
      IF v_item.updated_at IS DISTINCT FROM v_expected_item_updated_at THEN
        RAISE EXCEPTION 'stale_transaction_item';
      END IF;
    ELSIF v_item_patch ? 'expectedUpdatedAt' THEN
      -- New items have neither an existing row identity nor a version.
      RAISE EXCEPTION 'invalid_item_patch';
    END IF;

    v_name := btrim(v_item_patch->>'name');
    IF char_length(v_name) < 1 OR char_length(v_name) > 200 THEN
      RAISE EXCEPTION 'invalid_item_patch';
    END IF;
    IF jsonb_typeof(v_item_patch->'brand') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_item_patch';
    END IF;
    v_brand := nullif(btrim(v_item_patch->>'brand'), '');
    IF v_brand IS NOT NULL AND char_length(v_brand) > 120 THEN
      RAISE EXCEPTION 'invalid_item_patch';
    END IF;
    BEGIN
      v_item_amount_minor := (v_item_patch->>'amountMinor')::bigint;
      v_category_id := (v_item_patch->>'categoryId')::uuid;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'invalid_item_patch';
    END;
    IF v_item_amount_minor <= 0 OR v_item_amount_minor > 1000000000000 THEN
      RAISE EXCEPTION 'invalid_item_patch';
    END IF;
    PERFORM 1
      FROM public.categories c
     WHERE c.id = v_category_id
       AND (c.user_id IS NULL OR c.user_id = p_user_id)
       AND c.archived_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'category_not_found';
    END IF;

    v_replacement_total := v_replacement_total + v_item_amount_minor;
    v_clean_item := jsonb_build_object(
      'name', v_name,
      'brand', v_brand,
      'amountMinor', v_item_amount_minor,
      'categoryId', v_category_id
    );
    IF v_item_id IS NOT NULL THEN
      v_clean_item := v_clean_item || jsonb_build_object('id', v_item_id);
    END IF;
    v_clean_items := v_clean_items || jsonb_build_array(v_clean_item);
  END LOOP;
  IF v_replacement_total <> v_amount_minor THEN
    RAISE EXCEPTION 'item_total_mismatch';
  END IF;

  RETURN public.update_itemized_transaction(
    p_user_id,
    p_transaction_id,
    v_target_account_id,
    v_amount_minor,
    v_merchant,
    v_item_name,
    v_description,
    v_occurred_at,
    v_clean_items,
    p_actor
  );
END;
$function$;

ALTER FUNCTION public.update_transaction_patch(
  uuid, uuid, timestamptz, jsonb, public.audit_actor
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.update_transaction_patch(
  uuid, uuid, timestamptz, jsonb, public.audit_actor
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_transaction_patch(
  uuid, uuid, timestamptz, jsonb, public.audit_actor
) TO authenticated, service_role;

ALTER FUNCTION public.update_itemized_transaction_patch(
  uuid, uuid, text, timestamptz, jsonb, jsonb, public.audit_actor
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.update_itemized_transaction_patch(
  uuid, uuid, text, timestamptz, jsonb, jsonb, public.audit_actor
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_itemized_transaction_patch(
  uuid, uuid, text, timestamptz, jsonb, jsonb, public.audit_actor
) TO authenticated, service_role;
