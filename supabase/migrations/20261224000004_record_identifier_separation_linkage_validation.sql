-- DE08-B-4: record_identifier_separation v2 — key-candidate linkage validation.
--
-- Adds Step 4b to the existing RPC: verifies that at least one of the two
-- candidates has a reference_ids entry whose type, value, and namespace match
-- the canonical identifier represented by p_key_id. An unrelated key is now
-- rejected with 'identifier_not_associated' before any row is inserted.
--
-- All other steps, error codes, authorization model, ordering, idempotency,
-- grants, and search_path are unchanged from the B-3 version
-- (20261224000002_record_identifier_separation.sql).
--
-- Error codes added:
--   identifier_not_associated — p_key_id does not correspond to any identifier
--                               present in either candidate's reference_ids.
--
-- Rollback: DROP FUNCTION public.record_identifier_separation(uuid,uuid,uuid,uuid);
--           then re-apply 20261224000002 to restore B-3 version.
-- DO NOT APPLY to production without explicit owner authorization.

CREATE OR REPLACE FUNCTION public.record_identifier_separation(
  p_user_id     uuid,
  p_key_id      uuid,
  p_candidate_a uuid,
  p_candidate_b uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_jwt_role     text := auth.role();
  v_db_role      text := current_setting('role', true);
  v_caller       uuid;

  v_key_user     uuid;
  v_key_type     text;
  v_key_value    text;
  v_key_ns       text;
  v_cand_count   int;
  v_linked       boolean;
  v_a            uuid;
  v_b            uuid;
BEGIN

  -- ── Step 1: Fail-closed caller authorization ──────────────────────────────
  IF v_jwt_role = 'service_role' AND v_db_role = 'service_role' THEN
    NULL; -- intended server-side path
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

  -- ── Step 2: Same-candidate guard ─────────────────────────────────────────
  IF p_candidate_a = p_candidate_b THEN
    RAISE EXCEPTION 'invalid_pair'
      USING DETAIL = 'candidate_a and candidate_b must be different candidates';
  END IF;

  -- ── Step 3: Verify key belongs to the user; capture identifier attributes ─
  SELECT user_id, identifier_type, identifier_value, identifier_namespace
    INTO v_key_user, v_key_type, v_key_value, v_key_ns
    FROM public.canonical_identifier_keys
   WHERE id = p_key_id;

  IF NOT FOUND OR v_key_user IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'key_not_found';
  END IF;

  -- ── Step 4: Verify both candidates belong to the user ────────────────────
  SELECT count(*)::int INTO v_cand_count
    FROM public.gmail_financial_candidates
   WHERE id IN (p_candidate_a, p_candidate_b)
     AND user_id = p_user_id;

  IF v_cand_count < 2 THEN
    RAISE EXCEPTION 'candidate_not_found';
  END IF;

  -- ── Step 4b: Verify at least one candidate carries the identifier ─────────
  --
  -- The reference_ids column stores JSONB arrays whose elements have the shape
  --   {"type": <str>, "value": <str>, "namespace": <str|null>}
  -- matching the canonical_identifier_keys (type, value, namespace) tuple.
  -- NULL namespace is stored as either the JSON null literal or the key may be
  -- absent; NULLIF(ref->>'namespace', '') normalises both to SQL NULL so the
  -- IS NOT DISTINCT FROM comparison handles all representations uniformly.
  --
  -- We require at least one candidate to pass this check; both passing is fine.
  SELECT EXISTS (
    SELECT 1
      FROM public.gmail_financial_candidates c,
           jsonb_array_elements(c.reference_ids) AS ref
     WHERE c.id IN (p_candidate_a, p_candidate_b)
       AND c.user_id = p_user_id
       AND ref->>'type'  = v_key_type
       AND ref->>'value' = v_key_value
       AND NULLIF(ref->>'namespace', '') IS NOT DISTINCT FROM v_key_ns
  ) INTO v_linked;

  IF NOT v_linked THEN
    RAISE EXCEPTION 'identifier_not_associated'
      USING DETAIL = 'Neither candidate contains an identifier matching p_key_id';
  END IF;

  -- ── Step 5: Normalize pair ordering (a < b required by constraint) ────────
  v_a := LEAST(p_candidate_a, p_candidate_b);
  v_b := GREATEST(p_candidate_a, p_candidate_b);

  -- ── Step 6: Insert separation (idempotent) ────────────────────────────────
  INSERT INTO public.canonical_identifier_separations
    (user_id, key_id, candidate_a_id, candidate_b_id)
  VALUES
    (p_user_id, p_key_id, v_a, v_b)
  ON CONFLICT ON CONSTRAINT canonical_identifier_separations_pair_unique
    DO NOTHING;

END;
$$;

-- ── Grants (unchanged from B-3) ───────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.record_identifier_separation(uuid, uuid, uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_identifier_separation(uuid, uuid, uuid, uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.record_identifier_separation(uuid, uuid, uuid, uuid) IS
  'DE08-B-4: Records an explicit pairwise separation between two of a user''s Gmail '
  'candidates that share a canonical identifier. '
  'v2 adds Step 4b: verifies at least one candidate''s reference_ids contains the '
  'identifier represented by p_key_id. '
  'Idempotent. Callable by service_role (server path) or authenticated (self-only).';
