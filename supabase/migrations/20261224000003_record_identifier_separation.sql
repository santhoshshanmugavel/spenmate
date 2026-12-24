-- DE08-B-3: record_identifier_separation SECURITY DEFINER RPC.
--
-- Allows an authenticated user to record an explicit pairwise separation
-- between two of their own Gmail candidates that share a canonical identifier.
-- Once recorded, accept_gmail_candidate_atomic v4 (Step 5iii) recognises the
-- separation and allows both candidates to be independently accepted.
--
-- Triggered from the UI "It is a different payment" action when
-- accept_gmail_candidate_atomic raises duplicate_blocked.
--
-- Authorization model (identical to accept_gmail_candidate_atomic):
--   service_role + {"role":"service_role"} JWT → trusted server-side path
--   authenticated + {"role":"authenticated","sub":"<uid>"} JWT → self-only
--   All other role combinations → not_authorized (42501, fail-closed)
--
-- Idempotency: ON CONFLICT DO NOTHING on the unique index
--   (key_id, candidate_a_id, candidate_b_id). A repeated call returns
--   normally without error.
--
-- Ordering: candidate_a_id is always LEAST(a, b), candidate_b_id GREATEST(a, b).
--   The caller may pass the pair in any order.
--
-- Error strings raised:
--   not_authorized       — caller role or identity check failed
--   invalid_pair         — p_candidate_a = p_candidate_b
--   key_not_found        — key does not exist or belongs to a different user
--   candidate_not_found  — one or both candidates absent or cross-user
--
-- Rollback: DROP FUNCTION public.record_identifier_separation(uuid,uuid,uuid,uuid);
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
  v_jwt_role   text := auth.role();
  v_db_role    text := current_setting('role', true);
  v_caller     uuid;

  v_key_user   uuid;
  v_cand_count int;
  v_a          uuid;
  v_b          uuid;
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

  -- ── Step 3: Verify key belongs to the user ────────────────────────────────
  SELECT user_id INTO v_key_user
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

-- ── Grants ────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.record_identifier_separation(uuid, uuid, uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_identifier_separation(uuid, uuid, uuid, uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.record_identifier_separation(uuid, uuid, uuid, uuid) IS
  'DE08-B-3: Records an explicit pairwise separation between two of a user''s Gmail '
  'candidates that share a canonical identifier. Once recorded, '
  'accept_gmail_candidate_atomic v4 allows both candidates to be independently '
  'accepted without raising duplicate_blocked. Idempotent. '
  'Callable by service_role (server path) or by an authenticated user for their own user_id only.';
