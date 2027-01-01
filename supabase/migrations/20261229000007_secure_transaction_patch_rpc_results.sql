-- Append-only corrective migration for 20261229000006: narrow the public RPC
-- results before the wrappers are approved for other databases.
--
-- The authenticated mutation contract returns only transaction_id and
-- updated_at. Full transaction rows remain inside revoked owner-only helpers.
-- Authenticated audit actors are always recorded as web. Service-role actor
-- values are explicitly allowlisted.
--
-- Text input is normalized using ECMAScript String.trim() whitespace and
-- measured in UTF-16 code units, matching the Zod .trim().min().max() schemas.
--
-- Rollback (only if the corrective migration is unapplied/reverted in a
-- controlled environment):
--   DROP FUNCTION IF EXISTS public.update_transaction_patch(uuid, uuid, timestamptz, jsonb, public.audit_actor);
--   DROP FUNCTION IF EXISTS public.update_itemized_transaction_patch(uuid, uuid, text, timestamptz, jsonb, jsonb, public.audit_actor);
--   ALTER FUNCTION public.update_transaction_patch_internal(uuid, uuid, timestamptz, jsonb, public.audit_actor)
--     RENAME TO update_transaction_patch;
--   ALTER FUNCTION public.update_itemized_transaction_patch_internal(uuid, uuid, text, timestamptz, jsonb, jsonb, public.audit_actor)
--     RENAME TO update_itemized_transaction_patch;
--   GRANT EXECUTE ON FUNCTION public.update_transaction_patch(uuid, uuid, timestamptz, jsonb, public.audit_actor)
--     TO authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION public.update_itemized_transaction_patch(uuid, uuid, text, timestamptz, jsonb, jsonb, public.audit_actor)
--     TO authenticated, service_role;
--   DROP FUNCTION IF EXISTS public.transaction_patch_normalize_text(text, integer, integer);
--   DROP FUNCTION IF EXISTS public.transaction_patch_text_utf16_length(text);
--   DROP FUNCTION IF EXISTS public.transaction_patch_trim_text(text);

-- The previous full-row functions are now private implementation helpers.
ALTER FUNCTION public.update_transaction_patch(
  uuid, uuid, timestamptz, jsonb, public.audit_actor
) RENAME TO update_transaction_patch_internal;
ALTER FUNCTION public.update_itemized_transaction_patch(
  uuid, uuid, text, timestamptz, jsonb, jsonb, public.audit_actor
) RENAME TO update_itemized_transaction_patch_internal;

REVOKE ALL ON FUNCTION public.update_transaction_patch_internal(
  uuid, uuid, timestamptz, jsonb, public.audit_actor
) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.update_itemized_transaction_patch_internal(
  uuid, uuid, text, timestamptz, jsonb, jsonb, public.audit_actor
) FROM PUBLIC, anon, authenticated, service_role;

-- The disposable stack had applied 0006 before this supporting index was
-- added to its source, so ensure the corrected migration chain has it here.
CREATE INDEX IF NOT EXISTS idx_transactions_active_refund_of_item
  ON public.transactions (refund_of_item_id, user_id)
  WHERE refund_of_item_id IS NOT NULL AND deleted_at IS NULL;

-- ECMAScript WhiteSpace + LineTerminator set used by JavaScript String.trim().
CREATE FUNCTION public.transaction_patch_trim_text(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
AS $function$
  SELECT btrim(
    p_value,
    E' \t\n\r\f\013' ||
      U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'
  )
$function$;

-- PostgreSQL character length counts Unicode code points; Zod's JavaScript
-- string length counts UTF-16 code units. Add one for each supplementary
-- code point (which occupies a surrogate pair in JavaScript).
CREATE FUNCTION public.transaction_patch_text_utf16_length(p_value text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
AS $function$
  SELECT char_length(p_value) +
    (
      SELECT count(*)::integer
        FROM generate_series(1, char_length(p_value)) AS cp(position)
       WHERE ascii(substr(p_value, cp.position, 1)) > 65535
    )
$function$;

CREATE FUNCTION public.transaction_patch_normalize_text(
  p_value text,
  p_min_length integer,
  p_max_length integer
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_trimmed text;
  v_length integer;
BEGIN
  IF p_min_length < 0 OR p_max_length < p_min_length THEN
    RAISE EXCEPTION 'invalid_text_bounds';
  END IF;
  v_trimmed := public.transaction_patch_trim_text(p_value);
  v_length := public.transaction_patch_text_utf16_length(v_trimmed);
  IF v_length < p_min_length OR v_length > p_max_length THEN
    RAISE EXCEPTION 'invalid_patch_text';
  END IF;
  RETURN v_trimmed;
END;
$function$;

REVOKE ALL ON FUNCTION public.transaction_patch_trim_text(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.transaction_patch_text_utf16_length(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.transaction_patch_normalize_text(text, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION public.transaction_patch_trim_text(text) OWNER TO postgres;
ALTER FUNCTION public.transaction_patch_text_utf16_length(text) OWNER TO postgres;
ALTER FUNCTION public.transaction_patch_normalize_text(text, integer, integer) OWNER TO postgres;

CREATE FUNCTION public.update_transaction_patch(
  p_user_id uuid,
  p_transaction_id uuid,
  p_expected_updated_at timestamptz,
  p_patch jsonb,
  p_actor public.audit_actor DEFAULT 'web'::public.audit_actor
)
RETURNS TABLE(transaction_id uuid, updated_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_updated public.transactions;
  v_patch jsonb := p_patch;
  v_key text;
  v_text text;
  v_max_length integer;
  v_jwt_role text := auth.role();
  v_db_role text := current_setting('role', true);
  v_caller uuid;
  v_actor public.audit_actor;
BEGIN
  IF v_jwt_role = 'authenticated' AND v_db_role = 'authenticated' THEN
    BEGIN
      v_caller := auth.uid();
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END;
    IF v_caller IS NULL OR v_caller IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END IF;
    v_actor := 'web'::public.audit_actor;
  ELSIF v_jwt_role = 'service_role' AND v_db_role = 'service_role' THEN
    IF p_actor IS NULL OR p_actor::text NOT IN ('web', 'spensa', 'mcp', 'system') THEN
      RAISE EXCEPTION 'invalid_actor';
    END IF;
    v_actor := p_actor;
  ELSE
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  IF v_patch IS NULL OR jsonb_typeof(v_patch) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'invalid_patch';
  END IF;
  FOR v_key IN SELECT unnest(ARRAY['itemName', 'merchant', 'description'])
  LOOP
    IF v_patch ? v_key AND jsonb_typeof(v_patch->v_key) <> 'null' THEN
      IF jsonb_typeof(v_patch->v_key) IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'invalid_patch';
      END IF;
      v_max_length := CASE v_key
        WHEN 'itemName' THEN 200
        WHEN 'merchant' THEN 120
        WHEN 'description' THEN 500
      END;
      v_text := public.transaction_patch_normalize_text(
        v_patch->>v_key, 1, v_max_length
      );
      v_patch := jsonb_set(v_patch, ARRAY[v_key], to_jsonb(v_text), true);
    END IF;
  END LOOP;

  v_updated := public.update_transaction_patch_internal(
    p_user_id,
    p_transaction_id,
    p_expected_updated_at,
    v_patch,
    v_actor
  );
  RETURN QUERY SELECT v_updated.id, v_updated.updated_at;
END;
$function$;

CREATE FUNCTION public.update_itemized_transaction_patch(
  p_user_id uuid,
  p_transaction_id uuid,
  p_mode text,
  p_expected_transaction_updated_at timestamptz,
  p_patch jsonb,
  p_item_patches jsonb,
  p_actor public.audit_actor DEFAULT 'web'::public.audit_actor
)
RETURNS TABLE(transaction_id uuid, updated_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_parent public.transactions;
  v_updated public.transactions;
  v_patch jsonb := p_patch;
  v_item_patches jsonb := p_item_patches;
  v_item_patch jsonb;
  v_clean_items jsonb := '[]'::jsonb;
  v_key text;
  v_text text;
  v_max_length integer;
  v_jwt_role text := auth.role();
  v_db_role text := current_setting('role', true);
  v_caller uuid;
  v_actor public.audit_actor;
BEGIN
  IF v_jwt_role = 'authenticated' AND v_db_role = 'authenticated' THEN
    BEGIN
      v_caller := auth.uid();
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END;
    IF v_caller IS NULL OR v_caller IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END IF;
    v_actor := 'web'::public.audit_actor;
  ELSIF v_jwt_role = 'service_role' AND v_db_role = 'service_role' THEN
    IF p_actor IS NULL OR p_actor::text NOT IN ('web', 'spensa', 'mcp', 'system') THEN
      RAISE EXCEPTION 'invalid_actor';
    END IF;
    v_actor := p_actor;
  ELSE
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  IF p_mode IS NULL OR p_mode NOT IN ('metadata', 'replace')
     OR v_patch IS NULL OR jsonb_typeof(v_patch) IS DISTINCT FROM 'object'
     OR v_item_patches IS NULL OR jsonb_typeof(v_item_patches) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_patch';
  END IF;
  IF jsonb_array_length(v_item_patches) > 50
     OR (p_mode = 'replace' AND jsonb_array_length(v_item_patches) < 1) THEN
    RAISE EXCEPTION 'invalid_items';
  END IF;

  FOR v_key IN SELECT unnest(ARRAY['itemName', 'merchant', 'description'])
  LOOP
    IF v_patch ? v_key AND jsonb_typeof(v_patch->v_key) <> 'null' THEN
      IF jsonb_typeof(v_patch->v_key) IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'invalid_patch';
      END IF;
      v_max_length := CASE v_key
        WHEN 'itemName' THEN 200
        WHEN 'merchant' THEN 120
        WHEN 'description' THEN 500
      END;
      v_text := public.transaction_patch_normalize_text(
        v_patch->>v_key, 1, v_max_length
      );
      v_patch := jsonb_set(v_patch, ARRAY[v_key], to_jsonb(v_text), true);
    END IF;
  END LOOP;

  FOR v_item_patch IN SELECT value FROM jsonb_array_elements(v_item_patches) AS e(value)
  LOOP
    IF jsonb_typeof(v_item_patch) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'invalid_item_patch';
    END IF;
    IF v_item_patch ? 'name' THEN
      IF jsonb_typeof(v_item_patch->'name') IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'invalid_item_patch';
      END IF;
      v_text := public.transaction_patch_normalize_text(v_item_patch->>'name', 1, 200);
      v_item_patch := jsonb_set(v_item_patch, ARRAY['name'], to_jsonb(v_text), true);
    END IF;
    IF v_item_patch ? 'brand' AND jsonb_typeof(v_item_patch->'brand') <> 'null' THEN
      IF jsonb_typeof(v_item_patch->'brand') IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'invalid_item_patch';
      END IF;
      v_text := public.transaction_patch_normalize_text(v_item_patch->>'brand', 0, 120);
      v_item_patch := jsonb_set(v_item_patch, ARRAY['brand'], to_jsonb(v_text), true);
    END IF;
    v_clean_items := v_clean_items || jsonb_build_array(v_item_patch);
  END LOOP;

  -- Migration 0006 was already recorded on the disposable validation stack
  -- before its itemized refund_status guard was added to the source file.
  -- Re-check under a parent row lock here so both that recorded body and the
  -- corrected clean-install body reject refund-lifecycle transactions.
  SELECT * INTO v_parent
    FROM public.transactions t
   WHERE t.id = p_transaction_id
     AND t.user_id = p_user_id
     AND t.deleted_at IS NULL
   FOR UPDATE;
  IF FOUND
     AND v_parent.type = 'expense'
     AND v_parent.is_itemized
     AND (
       v_parent.refund_status IS NOT NULL
       OR v_parent.refund_of_item_id IS NOT NULL
       OR v_parent.refund_event_id IS NOT NULL
       OR v_parent.refund_effect_type IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'transaction_has_refunds';
  END IF;

  v_updated := public.update_itemized_transaction_patch_internal(
    p_user_id,
    p_transaction_id,
    p_mode,
    p_expected_transaction_updated_at,
    v_patch,
    v_clean_items,
    v_actor
  );
  RETURN QUERY SELECT v_updated.id, v_updated.updated_at;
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
