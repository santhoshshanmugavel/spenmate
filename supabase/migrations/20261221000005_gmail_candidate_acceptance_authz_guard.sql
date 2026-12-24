-- Security fix: accept_gmail_candidate_atomic — caller authorization guard.
--
-- Defect in migration 20261221000004:
--   PERFORM set_config('request.jwt.claim.sub', p_user_id::text, true)
--   ran BEFORE any check of the caller's actual identity.
--
-- Attack path with an authenticated caller (user A calling with p_user_id=user B):
--   1. set_config sets auth.uid() = p_user_id = 'user-B-UUID' for this transaction.
--   2. SELECT … WHERE user_id = 'user-B-UUID' succeeds (SECURITY DEFINER bypasses RLS).
--   3. create_transaction checks: auth.uid() is not null AND p_user_id <> auth.uid()
--      = 'user-B' IS NOT NULL AND 'user-B' <> 'user-B' = FALSE → check passes.
--   4. Financial transaction created for user B using user B's data.
--
-- The root issue is that set_config executes before ownership verification,
-- allowing an authenticated caller to spoof auth.uid() for the rest of the
-- database transaction.
--
-- Fix: add the caller authorization guard from the established codebase pattern
-- (confirm_command migration 20261024000001, line 43) BEFORE set_config:
--
--   IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN
--     RAISE EXCEPTION 'not_authorized';
--   END IF;
--
-- Caller matrix after fix:
--   anon             → DENY   (no EXECUTE grant; unchanged)
--   authenticated, self  → ALLOW  (auth.uid() = p_user_id; guard passes)
--   authenticated, other → DENY   (auth.uid() present and mismatched; guard fires)
--   service_role         → ALLOW  (auth.uid() IS NULL; guard skipped; set_config runs)
--
-- Also corrects search_path from 'public, auth' to 'public, pg_temp',
-- matching the pinned convention from migration 20260928000005.
-- auth.uid() is fully qualified and does not require 'auth' in search_path.
--
-- Grants unchanged: authenticated and service_role.
-- DO NOT APPLY to production without explicit authorization.

CREATE OR REPLACE FUNCTION accept_gmail_candidate_atomic(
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
  v_candidate gmail_financial_candidates;
  v_txn       transactions;
BEGIN
  -- Restrict authenticated callers to their own identity.
  -- Service-role callers have auth.uid() IS NULL; this check is skipped for them.
  -- This guard MUST precede set_config — running set_config first would overwrite
  -- auth.uid() with the caller-supplied p_user_id, defeating the check.
  IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  -- For service-role callers, auth.uid() is NULL.
  -- set_config enables create_transaction's ownership check
  -- (auth.uid() is not null and p_user_id <> auth.uid()) to pass correctly.
  PERFORM set_config('request.jwt.claim.sub', p_user_id::text, true);

  -- Lock the candidate row for the duration of this transaction.
  SELECT * INTO v_candidate
    FROM gmail_financial_candidates
   WHERE id = p_candidate_id AND user_id = p_user_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_candidate.review_status = 'accepted' THEN
    IF v_candidate.created_transaction_id IS NOT NULL THEN
      SELECT * INTO v_txn
        FROM transactions
       WHERE id = v_candidate.created_transaction_id
         AND user_id = p_user_id;
      IF FOUND THEN
        RETURN jsonb_build_object(
          'transaction', row_to_json(v_txn)::jsonb,
          'candidate',   row_to_json(v_candidate)::jsonb
        );
      END IF;
    END IF;
    RAISE EXCEPTION 'already_accepted_no_transaction';
  END IF;

  IF v_candidate.review_status != 'pending' THEN
    RAISE EXCEPTION 'already_reviewed' USING DETAIL = v_candidate.review_status;
  END IF;

  IF v_candidate.direction NOT IN ('expense', 'income') THEN
    RAISE EXCEPTION 'direction_not_acceptable' USING DETAIL =
      CASE
        WHEN v_candidate.direction = 'transfer'
          THEN 'Transfer and repayment candidates must be added manually using the Add Transaction form.'
        ELSE 'The transaction type could not be determined. Review the evidence and add manually if needed.'
      END;
  END IF;

  v_txn := create_transaction(
    p_user_id      => p_user_id,
    p_account_id   => p_account_id,
    p_type         => v_candidate.direction,
    p_amount_minor => p_amount_minor,
    p_category_id  => p_category_id,
    p_occurred_at  => p_occurred_at::date,
    p_merchant     => p_merchant,
    p_description  => p_description,
    p_actor        => 'web'
  );

  UPDATE gmail_financial_candidates
     SET review_status          = 'accepted',
         created_transaction_id = v_txn.id,
         updated_at             = now()
   WHERE id      = p_candidate_id
     AND user_id = p_user_id;

  v_candidate.review_status          := 'accepted';
  v_candidate.created_transaction_id := v_txn.id;

  RETURN jsonb_build_object(
    'transaction', row_to_json(v_txn)::jsonb,
    'candidate',   row_to_json(v_candidate)::jsonb
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION accept_gmail_candidate_atomic FROM public, anon;
GRANT  EXECUTE ON FUNCTION accept_gmail_candidate_atomic TO   authenticated, service_role;
