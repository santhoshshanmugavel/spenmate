-- Atomic wrapper: accept Gmail candidate + mark commitment occurrence paid in one transaction.
-- Eliminates NEW-SEC-01 partial-failure risk where a successful candidate acceptance could
-- leave the commitment occurrence in 'upcoming' state if the subsequent update failed.
--
-- Migration history note: this file is UNTRACKED and was NEVER applied to production
-- (verified: `git ls-files --error-unmatch` reports it is not tracked, `git status` shows
-- it as `??`). Because it is not part of applied migration history, the Step 7 race fix
-- below is applied by editing this file in place rather than by adding a corrective
-- migration -- there is no deployed version to supersede. The Step 1 authorization
-- guard (JWT-role-aware, NULL-safe) and the transaction-id hardening were corrected in
-- place on the same basis. Once this file lands and is applied, it becomes immutable
-- and any further change MUST use a new migration file.

CREATE OR REPLACE FUNCTION public.accept_gmail_candidate_and_pay_occurrence_atomic(
  p_user_id       uuid,
  p_candidate_id  uuid,
  p_account_id    uuid,
  p_category_id   uuid,
  p_amount_minor  bigint,
  p_occurred_at   timestamp with time zone,
  p_occurrence_id uuid,
  p_commitment_id uuid,
  p_merchant      text DEFAULT NULL,
  p_description   text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_candidate  public.gmail_financial_candidates%ROWTYPE;
  v_commitment public.planned_commitments%ROWTYPE;
  v_occurrence public.planned_commitment_occurrences%ROWTYPE;
  v_result     jsonb;
  v_txn_id     uuid;
  v_jwt_role   text := auth.role();
  v_db_role    text := current_setting('role', true);
  v_caller     uuid;
BEGIN
  -- Step 1: Fail-closed caller authorization, run BEFORE any read or FOR UPDATE
  -- lock. Same canonical pattern as the inner accept_gmail_candidate_atomic
  -- (20261228000006): the JWT role AND the DB role must agree.
  --   * service_role/service_role: the intended server-side path. The web action
  --     verifies the session user and passes that id as p_user_id.
  --   * authenticated/authenticated: the caller's auth.uid() must be NON-NULL and
  --     equal p_user_id. A NULL auth.uid() (JWT without `sub`) is rejected, not
  --     waved through.
  --   * anything else (anon, unknown role, mismatched JWT/DB role): rejected.
  -- The previous guard `auth.uid() IS NOT NULL AND ...` treated a NULL uid as the
  -- service path, so an authenticated caller without `sub` reached Steps 2-5 and
  -- their row locks and existence probes before the inner guard rejected them.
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

  -- Step 2: Serialize on the candidate row to prevent concurrent double-acceptance.
  -- The inner accept_gmail_candidate_atomic will re-lock this row; re-locking within
  -- the same transaction is a no-op — the lock is already held.
  SELECT * INTO v_candidate
    FROM public.gmail_financial_candidates
   WHERE id = p_candidate_id AND user_id = p_user_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'candidate_not_found';
  END IF;

  -- Step 3: Validate commitment ownership.
  SELECT * INTO v_commitment
    FROM public.planned_commitments
   WHERE id = p_commitment_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'commitment_not_found';
  END IF;

  -- Step 4: Validate occurrence ownership and eligibility.
  SELECT * INTO v_occurrence
    FROM public.planned_commitment_occurrences
   WHERE id      = p_occurrence_id
     AND user_id = p_user_id
     AND commitment_id = p_commitment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'occurrence_not_found';
  END IF;
  IF v_occurrence.status IS DISTINCT FROM 'upcoming'::public.commitment_occurrence_status THEN
    RAISE EXCEPTION 'occurrence_not_eligible'
      USING DETAIL = v_occurrence.status::text;
  END IF;

  -- Step 5: Pre-check candidate review status for a clearer early error.
  -- accept_gmail_candidate_atomic repeats this check; doing it here avoids acquiring
  -- its internal identifier-key locks before surfacing a user-visible error.
  IF v_candidate.review_status IS DISTINCT FROM 'pending'::public.staged_review_status THEN
    RAISE EXCEPTION 'candidate_already_reviewed'
      USING DETAIL = v_candidate.review_status::text;
  END IF;

  -- Step 6: Delegate to accept_gmail_candidate_atomic for all acceptance logic:
  -- duplicate-identifier detection, claim recording, transaction creation, and
  -- creation_source stamping. No logic is duplicated here.
  -- The inner function's dual-role auth check (jwt_role + GUC role) passes because
  -- both are still 'authenticated'/'service_role' from the PostgREST/server context;
  -- SECURITY DEFINER changes current_user but does not reset the GUC 'role'.
  v_result := public.accept_gmail_candidate_atomic(
    p_user_id,
    p_candidate_id,
    p_account_id,
    p_category_id,
    p_amount_minor,
    p_occurred_at,
    p_merchant,
    p_description
  );

  v_txn_id := (v_result -> 'transaction' ->> 'id')::uuid;
  -- Hardening: the inner function always returns a transaction on success. Fail
  -- closed rather than linking a NULL transaction id (rolls back Step 6 writes).
  IF v_txn_id IS NULL THEN
    RAISE EXCEPTION 'accept_result_invalid';
  END IF;

  -- Step 7: Mark the occurrence paid and link the created transaction.
  -- The `AND status = 'upcoming'` predicate is a compare-and-set guard. Step 4
  -- reads the occurrence status without a row lock, so two concurrent accepts that
  -- target DIFFERENT candidates but the SAME occurrence (each serialized on its own
  -- candidate row via Step 2) can both observe status='upcoming' at Step 4 and then
  -- race here. Without the predicate the second UPDATE would silently overwrite the
  -- first, repointing matched_transaction_id at its own transaction and unlinking the
  -- winner's. With it, the loser's UPDATE matches zero rows (NOT FOUND) and the whole
  -- function -- including the Step 6 transaction/candidate writes -- rolls back
  -- atomically because the function body is a single transaction. This makes the
  -- conditional UPDATE the sole concurrency guard, so no FOR UPDATE is needed on the
  -- Step 4 SELECT: adding one would only move lock acquisition earlier and serialize
  -- on the occurrence without changing the outcome the predicate already enforces.
  UPDATE public.planned_commitment_occurrences
     SET status                 = 'paid',
         matched_transaction_id = v_txn_id,
         paid_at                = now(),
         updated_at             = now()
   WHERE id      = p_occurrence_id
     AND user_id = p_user_id
     AND status  = 'upcoming'::public.commitment_occurrence_status;

  IF NOT FOUND THEN
    -- Row was deleted/never visible (id+user_id mismatch) or a concurrent accept
    -- already transitioned it away from 'upcoming'. Distinguish the two so callers
    -- and logs see `occurrence_not_eligible` for the lost race, matching Step 4's
    -- wording, and `occurrence_update_failed` only for a genuinely missing row.
    IF EXISTS (
      SELECT 1
        FROM public.planned_commitment_occurrences
       WHERE id      = p_occurrence_id
         AND user_id = p_user_id
         AND status <> 'upcoming'::public.commitment_occurrence_status
    ) THEN
      RAISE EXCEPTION 'occurrence_not_eligible'
        USING DETAIL = 'lost race: occurrence left ''upcoming'' during accept';
    END IF;
    RAISE EXCEPTION 'occurrence_update_failed';
  END IF;

  -- Step 8: Return composite confirmation.
  RETURN jsonb_build_object(
    'transaction_id', v_txn_id,
    'candidate_id',   p_candidate_id,
    'occurrence_id',  p_occurrence_id
  );
END;
$function$;

ALTER FUNCTION public.accept_gmail_candidate_and_pay_occurrence_atomic(
  uuid, uuid, uuid, uuid, bigint, timestamp with time zone, uuid, uuid, text, text
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.accept_gmail_candidate_and_pay_occurrence_atomic(
  uuid, uuid, uuid, uuid, bigint, timestamp with time zone, uuid, uuid, text, text
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.accept_gmail_candidate_and_pay_occurrence_atomic(
  uuid, uuid, uuid, uuid, bigint, timestamp with time zone, uuid, uuid, text, text
) TO authenticated, service_role;

