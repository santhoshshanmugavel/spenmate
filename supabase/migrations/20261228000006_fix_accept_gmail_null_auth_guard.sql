-- v6: restore NULL auth.uid() guard dropped in v5.
--
-- Security regression introduced in v5 (20261228000005):
--   IF v_caller <> p_user_id THEN ...
-- In PostgreSQL, NULL <> <any uuid> evaluates to NULL (falsy).
-- If auth.uid() returns NULL (JWT with no sub claim, direct DB connection
-- without request.jwt.claims, or a misconfigured external auth integration),
-- the guard silently passes and the caller can accept any user's candidate.
--
-- v4 (20261224000002:90) used the correct NULL-safe guard:
--   IF v_caller IS NULL OR v_caller IS DISTINCT FROM p_user_id THEN ...
-- This patch restores that invariant. `IS DISTINCT FROM` treats NULL as a
-- distinct value from any non-NULL uuid, so both paths raise not_authorized.
--
-- Only lines 73-74 change from v5. Everything else is preserved byte-for-byte.

DROP FUNCTION IF EXISTS public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text);

CREATE OR REPLACE FUNCTION public.accept_gmail_candidate_atomic(
  p_user_id      uuid,
  p_candidate_id uuid,
  p_account_id   uuid,
  p_category_id  uuid,
  p_amount_minor bigint,
  p_occurred_at  timestamptz,
  p_merchant     text DEFAULT NULL,
  p_description  text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
-- v6: NULL-safe auth.uid() guard restored (security regression fix from v5).
-- All other logic identical to v5 (20261228000005).
DECLARE
  -- authorization
  v_jwt_role   text := auth.role();
  v_db_role    text := current_setting('role', true);
  v_caller     uuid;

  -- candidate and transaction
  v_candidate  public.gmail_financial_candidates%ROWTYPE;
  v_txn        public.transactions%ROWTYPE;

  -- identifier enforcement (Step 5)
  v_ref        jsonb;
  v_id_type    text;
  v_id_value   text;
  v_id_ns      text;
  v_key_id     uuid;
  v_claim      record;
  v_claim_del  timestamptz;
  v_sep_exists boolean;
  v_detail     jsonb;

  -- claim accumulator
  v_key_ids    uuid[] := '{}';
BEGIN
  -- ── Step 1: Fail-closed caller authorization (restored from v4) ──────────
  -- Both JWT claim and DB role must agree. Any other combination — including
  -- service_role DB + authenticated JWT, or any unsupported role — goes to
  -- the ELSE branch and fails closed. This is the v4 canonical pattern.
  IF v_jwt_role = 'service_role' AND v_db_role = 'service_role' THEN
    NULL; -- intended server-side path; no uid check needed
  ELSIF v_jwt_role = 'authenticated' AND v_db_role = 'authenticated' THEN
    BEGIN
      v_caller := auth.uid();
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END;
    -- NULL-safe: NULL IS DISTINCT FROM any uuid is TRUE, so a NULL
    -- auth.uid() (JWT with no sub claim) is correctly rejected.
    IF v_caller IS NULL OR v_caller IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  -- ── Step 2: Serialize on the candidate row ────────────────────────────────
  SELECT * INTO v_candidate
    FROM public.gmail_financial_candidates
   WHERE id = p_candidate_id AND user_id = p_user_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  -- ── Step 3: Idempotent replay ─────────────────────────────────────────────
  IF v_candidate.review_status = 'accepted' THEN
    IF v_candidate.created_transaction_id IS NOT NULL THEN
      SELECT * INTO v_txn
        FROM public.transactions
       WHERE id = v_candidate.created_transaction_id
         AND user_id = p_user_id
         AND deleted_at IS NULL;
      IF FOUND THEN
        RETURN jsonb_build_object(
          'transaction', to_jsonb(v_txn),
          'candidate',   to_jsonb(v_candidate)
        );
      END IF;
    END IF;
    RAISE EXCEPTION 'already_accepted_no_transaction';
  END IF;

  IF v_candidate.review_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'already_reviewed' USING DETAIL = v_candidate.review_status::text;
  END IF;

  -- ── Step 4: Direction validation ──────────────────────────────────────────
  IF v_candidate.direction IS NULL OR v_candidate.direction NOT IN ('expense', 'income') THEN
    RAISE EXCEPTION 'direction_not_acceptable' USING DETAIL =
      CASE
        WHEN v_candidate.direction = 'transfer'
          THEN 'Transfer and repayment candidates must be added manually using the Add Transaction form.'
        ELSE 'The transaction type could not be determined. Review the evidence and add manually if needed.'
      END;
  END IF;

  -- ── Step 5: Canonical identifier enforcement ──────────────────────────────
  FOR v_ref IN
    SELECT value
      FROM jsonb_array_elements(v_candidate.reference_ids) AS value
     WHERE (value->>'type') IN ('upi_ref', 'utr')
        OR ((value->>'type') = 'bank_ref' AND (value->>'namespace') IS NOT NULL AND (value->>'namespace') <> '')
     ORDER BY value->>'type', value->>'value'
  LOOP
    v_id_type  := v_ref->>'type';
    v_id_value := v_ref->>'value';
    v_id_ns    := NULLIF(v_ref->>'namespace', '');

    INSERT INTO public.canonical_identifier_keys
      (user_id, identifier_type, identifier_value, identifier_namespace)
    VALUES
      (p_user_id, v_id_type, v_id_value, v_id_ns)
    ON CONFLICT ON CONSTRAINT canonical_identifier_keys_unique DO NOTHING;

    SELECT id INTO v_key_id
      FROM public.canonical_identifier_keys
     WHERE user_id              = p_user_id
       AND identifier_type      = v_id_type
       AND identifier_value     = v_id_value
       AND identifier_namespace IS NOT DISTINCT FROM v_id_ns
     FOR UPDATE;

    IF v_key_id IS NULL THEN
      RAISE EXCEPTION 'identifier_key_not_found' USING DETAIL = v_id_type;
    END IF;

    v_key_ids := array_append(v_key_ids, v_key_id);

    FOR v_claim IN
      SELECT c.candidate_id,
             c.transaction_id,
             c.direction
        FROM public.canonical_identifier_claims c
       WHERE c.key_id       = v_key_id
         AND c.candidate_id <> p_candidate_id
    LOOP
      -- Skip: orphaned claim (transaction was hard-deleted, ON DELETE SET NULL fired).
      IF v_claim.transaction_id IS NULL THEN
        CONTINUE;
      END IF;

      -- Skip: soft-deleted transaction — claim row preserved for audit.
      SELECT deleted_at INTO v_claim_del
        FROM public.transactions
       WHERE id = v_claim.transaction_id;
      IF v_claim_del IS NOT NULL THEN
        CONTINUE;
      END IF;

      -- Skip: cross-direction (expense vs income suggests refund/reversal).
      IF v_claim.direction IS DISTINCT FROM v_candidate.direction::text THEN
        CONTINUE;
      END IF;

      -- Same direction, same identifier: potential duplicate.
      SELECT EXISTS (
        SELECT 1
          FROM public.canonical_identifier_separations
         WHERE key_id = v_key_id
           AND (
             (candidate_a_id = LEAST(v_claim.candidate_id, p_candidate_id)
              AND candidate_b_id = GREATEST(v_claim.candidate_id, p_candidate_id))
           )
      ) INTO v_sep_exists;

      IF NOT v_sep_exists THEN
        v_detail := jsonb_build_object(
          'conflicting_candidate_id',  v_claim.candidate_id,
          'conflicting_transaction_id', v_claim.transaction_id,
          'identifier_type',            v_id_type,
          'key_id',                     v_key_id
        );
        RAISE EXCEPTION 'duplicate_blocked' USING DETAIL = v_detail::text;
      END IF;
    END LOOP;
  END LOOP;

  -- ── Step 6: Create financial transaction ─────────────────────────────────
  v_txn := public.create_transaction(
    p_user_id      => p_user_id,
    p_account_id   => p_account_id,
    p_type         => v_candidate.direction,
    p_amount_minor => p_amount_minor,
    p_category_id  => p_category_id,
    p_occurred_at  => p_occurred_at,
    p_merchant     => p_merchant,
    p_description  => p_description,
    p_actor        => 'web'
  );

  -- ── Step 6b: Stamp creation_source = 'gmail' (from v5) ────────────────────
  UPDATE public.transactions
     SET creation_source = 'gmail'
   WHERE id = v_txn.id;

  v_txn.creation_source := 'gmail';

  -- ── Step 7: Mark candidate as accepted ───────────────────────────────────
  UPDATE public.gmail_financial_candidates
     SET review_status          = 'accepted',
         created_transaction_id = v_txn.id
   WHERE id            = p_candidate_id
     AND user_id       = p_user_id
     AND review_status = 'pending'
  RETURNING * INTO v_candidate;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'candidate_update_failed';
  END IF;

  -- ── Step 8: Insert identifier claims ─────────────────────────────────────
  IF cardinality(v_key_ids) > 0 THEN
    FOR i IN 1..cardinality(v_key_ids) LOOP
      INSERT INTO public.canonical_identifier_claims
        (key_id, user_id, candidate_id, transaction_id, direction)
      VALUES
        (v_key_ids[i], p_user_id, p_candidate_id, v_txn.id, v_candidate.direction::text)
      ON CONFLICT ON CONSTRAINT canonical_identifier_claims_key_candidate_unique DO NOTHING;
    END LOOP;
  END IF;

  -- ── Step 9: Return success ────────────────────────────────────────────────
  RETURN jsonb_build_object(
    'transaction', to_jsonb(v_txn),
    'candidate',   to_jsonb(v_candidate)
  );
END;
$$;

-- Preserve existing grants from v4/v5.
REVOKE ALL ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text)
  FROM public, anon;
GRANT EXECUTE ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text) IS
  'v6 — NULL-safe auth.uid() guard restored (security regression from v5). Stamps creation_source=gmail. SECURITY DEFINER; call only from server-side server action.';
