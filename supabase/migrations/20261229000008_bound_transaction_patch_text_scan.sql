-- Bound UTF-16 code-point scanning for direct RPC callers.
--
-- PostgreSQL character length counts Unicode code points; a JavaScript string
-- can only be valid here if its code-point count is <= the schema's UTF-16
-- maximum (120, 200, or 500). Reject longer trimmed strings before scanning
-- code points so oversized RPC values cannot trigger quadratic work.
--
-- Rollback: restore the transaction_patch_normalize_text body from
-- 20261229000007_secure_transaction_patch_rpc_results.sql.
CREATE OR REPLACE FUNCTION public.transaction_patch_normalize_text(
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
  IF char_length(v_trimmed) > p_max_length THEN
    RAISE EXCEPTION 'invalid_patch_text';
  END IF;
  v_length := public.transaction_patch_text_utf16_length(v_trimmed);
  IF v_length < p_min_length OR v_length > p_max_length THEN
    RAISE EXCEPTION 'invalid_patch_text';
  END IF;
  RETURN v_trimmed;
END;
$function$;
