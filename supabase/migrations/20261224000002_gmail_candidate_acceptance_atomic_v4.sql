-- DE08-B-2: accept_gmail_candidate_atomic v4 — canonical identifier enforcement.
--
-- Adds Step 5 (identifier enforcement) and Step 8 (claim insertion) to the
-- existing acceptance flow from migration 20261221000006. All prior behavior is
-- preserved exactly. The function signature is unchanged.
--
-- New behavior in brief:
--   Before create_transaction: for each authoritative identifier in the candidate's
--   reference_ids, acquire a serializing SELECT FOR UPDATE on canonical_identifier_keys
--   and check whether any active live-direction claim already exists. If a duplicate
--   is found with no pairwise separation record, raise duplicate_blocked (consistent
--   with all other error paths: not_found, direction_not_acceptable, etc.).
--
--   After create_transaction + candidate update: insert claim rows into
--   canonical_identifier_claims linking the new transaction to each key.
--
-- duplicate_blocked DETAIL context (parsed by mapAcceptError in the application layer):
--   jsonb: { conflicting_candidate_id, conflicting_transaction_id, identifier_type, key_id }
--   conflicting_transaction_id may be null if the conflicting transaction was
--   soft-deleted after the claim was inserted (the claim row is preserved for audit).
--
-- Authoritative identifier types (enforced, not advisory):
--   upi_ref  — always authoritative (globally unique UPI reference)
--   utr      — always authoritative (NPCI UTR number)
--   bank_ref — authoritative only when identifier_namespace is non-empty (D4)
--   card_auth_code, opaque — advisory only; not enforced here
--
-- Serialization mechanism (DB/Security Engineer confirmed correct):
--   INSERT INTO canonical_identifier_keys ON CONFLICT DO NOTHING
--   SELECT id FROM canonical_identifier_keys WHERE ... FOR UPDATE
--   Session B's SELECT FOR UPDATE on the same key row blocks until Session A's
--   outer transaction commits, at which point Session A's claim row is visible.
--
-- Lock ordering: identifiers processed in ORDER BY identifier_type, identifier_value
--   to prevent cross-session deadlocks when two candidates share multiple identifiers.
--
-- Rollback: apply migration 20261221000006 again (CREATE OR REPLACE restores v3).
-- DO NOT APPLY to production without explicit owner authorization.

CREATE OR REPLACE FUNCTION public.accept_gmail_candidate_atomic(
  p_user_id      uuid,
  p_candidate_id uuid,
  p_account_id   uuid,
  p_category_id  uuid,
  p_amount_minor bigint,
  p_occurred_at  timestamptz,
  p_merchant     text default null,
  p_description  text default null
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- authorization
  v_jwt_role   text := auth.role();
  v_db_role    text := current_setting('role', true);
  v_caller     uuid;

  -- candidate and transaction
  v_candidate  public.gmail_financial_candidates;
  v_txn        public.transactions;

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

  -- claim accumulator: array of key_ids acquired during Step 5
  -- Each element: {key_id, direction}
  v_key_ids    uuid[] := '{}';
BEGIN

  -- ── Step 1: Fail-closed caller authorization ─────────────────────────────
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
  -- This guard fires BEFORE identifier enforcement: NULL and transfer directions
  -- never reach the claims logic.
  IF v_candidate.direction IS NULL OR v_candidate.direction NOT IN ('expense', 'income') THEN
    RAISE EXCEPTION 'direction_not_acceptable' USING DETAIL =
      CASE
        WHEN v_candidate.direction = 'transfer'
          THEN 'Transfer and repayment candidates must be added manually using the Add Transaction form.'
        ELSE 'The transaction type could not be determined. Review the evidence and add manually if needed.'
      END;
  END IF;

  -- ── Step 5: Canonical identifier enforcement (NEW) ────────────────────────
  --
  -- Iterate over authoritative identifiers in deterministic order to prevent
  -- deadlocks when two sessions process candidates with overlapping identifiers.
  FOR v_ref IN
    SELECT value
      FROM jsonb_array_elements(v_candidate.reference_ids) AS value
     WHERE (value->>'type') IN ('upi_ref', 'utr')
        OR ((value->>'type') = 'bank_ref' AND (value->>'namespace') IS NOT NULL AND (value->>'namespace') <> '')
     ORDER BY value->>'type', value->>'value'
  LOOP
    v_id_type  := v_ref->>'type';
    v_id_value := v_ref->>'value';
    v_id_ns    := NULLIF(v_ref->>'namespace', '');  -- NULL for upi_ref/utr

    -- Step 5i: Ensure key row exists (idempotent, NULLS NOT DISTINCT handles NULL namespace)
    INSERT INTO public.canonical_identifier_keys
      (user_id, identifier_type, identifier_value, identifier_namespace)
    VALUES
      (p_user_id, v_id_type, v_id_value, v_id_ns)
    ON CONFLICT ON CONSTRAINT canonical_identifier_keys_unique DO NOTHING;

    -- Step 5ii: Acquire serializing lock on the key row.
    -- Session B blocks here until Session A commits, then sees Session A's claim.
    SELECT id INTO v_key_id
      FROM public.canonical_identifier_keys
     WHERE user_id              = p_user_id
       AND identifier_type      = v_id_type
       AND identifier_value     = v_id_value
       AND identifier_namespace IS NOT DISTINCT FROM v_id_ns
     FOR UPDATE;

    IF v_key_id IS NULL THEN
      -- Defensive: should never happen (we just inserted or found the row).
      RAISE EXCEPTION 'identifier_key_not_found' USING DETAIL = v_id_type;
    END IF;

    -- Accumulate key_ids for Step 8 claim insertion.
    v_key_ids := array_append(v_key_ids, v_key_id);

    -- Step 5iii: Load all OTHER candidates' claims on this key.
    FOR v_claim IN
      SELECT c.candidate_id,
             c.transaction_id,
             c.direction
        FROM public.canonical_identifier_claims c
       WHERE c.key_id       = v_key_id
         AND c.candidate_id <> p_candidate_id
    LOOP
      -- Skip: orphaned claim (transaction was hard-deleted, ON DELETE SET NULL fired)
      IF v_claim.transaction_id IS NULL THEN
        CONTINUE;
      END IF;

      -- Skip: soft-deleted transaction (D1) — claim row preserved for audit.
      -- This read is intentionally without FOR UPDATE: adding a lock here would
      -- require acquiring it in a consistent order with the identifier key lock
      -- already held, which is non-trivial. The only consequence of a concurrent
      -- soft-delete racing this check is a spurious duplicate_blocked error on
      -- that acceptance attempt; the user can retry and the second attempt skips
      -- the now-soft-deleted claim. No data loss or double-transaction is possible.
      SELECT deleted_at INTO v_claim_del
        FROM public.transactions
       WHERE id = v_claim.transaction_id;
      IF v_claim_del IS NOT NULL THEN
        CONTINUE;
      END IF;

      -- Skip: cross-direction (D3) — expense vs income suggests refund/reversal; advisory
      IF v_claim.direction IS DISTINCT FROM v_candidate.direction::text THEN
        CONTINUE;
      END IF;

      -- Same direction, same identifier: potential duplicate.
      -- Check for explicit pairwise separation before blocking.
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
        -- Duplicate detected and no separation recorded: block the acceptance.
        v_detail := jsonb_build_object(
          'conflicting_candidate_id',  v_claim.candidate_id,
          'conflicting_transaction_id', v_claim.transaction_id,
          'identifier_type',            v_id_type,
          'key_id',                     v_key_id
        );
        RAISE EXCEPTION 'duplicate_blocked' USING DETAIL = v_detail::text;
      END IF;
      -- Separation found: allow this pair, continue checking remaining claims.
    END LOOP;
  END LOOP;

  -- ── Step 6: Create financial transaction ─────────────────────────────────
  -- Unchanged from v3. Validates amount, account eligibility, category ownership,
  -- updates balance and writes audit_log.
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

  -- ── Step 8: Insert identifier claims (NEW) ────────────────────────────────
  -- Insert a claim row for each key acquired in Step 5, linking the new
  -- transaction to this candidate. ON CONFLICT DO NOTHING is safe: idempotent
  -- replay (Step 3) already handled the already-accepted case, so a conflict
  -- here would be a programming error, not a data hazard.
  -- Guard: v_key_ids is '{}' (not NULL) when no authoritative identifiers exist,
  -- so array_length returns NULL. Use cardinality() which returns 0 for empty arrays.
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

-- Grants and comment are unchanged from v3.
REVOKE ALL ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text) IS
  'DE08-B-2: Atomically accepts a pending Gmail candidate with canonical identifier enforcement. '
  'Prevents duplicate transaction creation when two candidates share an authoritative identifier. '
  'Raises duplicate_blocked (DETAIL: jsonb context) when a live same-direction claim exists '
  'and no pairwise separation has been recorded. '
  'Callable by service_role (server path) or by an authenticated user for their own user_id only.';
