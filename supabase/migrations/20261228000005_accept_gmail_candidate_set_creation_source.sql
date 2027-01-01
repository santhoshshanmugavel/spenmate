-- Row 12 (part 2) — set creation_source = 'gmail' in accept_gmail_candidate_atomic.
--
-- v5 adds a creation_source = 'gmail' stamp on the created transaction.
-- All logic is identical to v4 (20261224000002) with one addition only:
--   Step 6b: UPDATE creation_source = 'gmail' after create_transaction().
--
-- v4→v5 diff (complete):
--   + Step 6b: UPDATE transactions SET creation_source = 'gmail' WHERE id = v_txn.id
--   + v_txn.creation_source := 'gmail' (manual RETURNING patch)
-- Everything else — parameter order, DECLARE variables, authorization, identifier
-- enforcement (including orphaned-claim skip, soft-delete skip, cross-direction skip),
-- Step 7-9 candidate update and claim insertion — is preserved byte-for-byte.
--
-- Parameter order is UNCHANGED from v4: (p_user_id, p_candidate_id, ...).
-- The positional callers in supabase/tests/ depend on this order.
--
-- Requires migration 20261228000004 to have been applied first.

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
-- v5: adds creation_source = 'gmail' stamp on the created transaction.
-- All logic identical to v4 (20261224000002) except Step 6b (new).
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
  -- ── Step 1: Role authorization ────────────────────────────────────────────
  IF v_db_role NOT IN ('authenticated', 'service_role') THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  IF v_db_role = 'authenticated' THEN
    BEGIN
      v_caller := auth.uid();
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END;
    IF v_caller <> p_user_id THEN
      RAISE EXCEPTION 'not_authorized';
    END IF;
    IF v_jwt_role <> 'authenticated' THEN
      RAISE EXCEPTION 'not_authorized';
    END IF;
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

  -- ── Step 6b: Stamp creation_source = 'gmail' (new in v5) ─────────────────
  -- The SECURITY DEFINER context already owns the row; this UPDATE is not
  -- subject to RLS. Balance and audit_log were written by create_transaction
  -- above and are not affected by this metadata-only UPDATE.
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

-- Preserve existing grants from v4.
REVOKE ALL ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text)
  FROM public, anon;
GRANT EXECUTE ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text) IS
  'v5 — accept a pending Gmail candidate, create a stamped transaction (creation_source=gmail), enforce canonical identifier deduplication. SECURITY DEFINER; call only from server-side server action.';
