-- Gmail candidate acceptance — atomic DB function.
--
-- Root cause of the previous partial-failure window:
--   createTransaction.execute() (creates transaction, commits) and
--   resolvePendingGmailCandidate() (links candidate, commits) were two
--   separate database round-trips from the application. If the process
--   crashed between them the transaction existed but created_transaction_id
--   stayed NULL. After the 90-second lock TTL expired a retry could call
--   createTransaction.execute() again, producing a duplicate.
--
-- Fix: replace the two-phase application write with a single
-- accept_gmail_candidate_atomic SECURITY DEFINER function.  Steps
-- create_transaction + UPDATE gmail_financial_candidates execute in the same
-- PostgreSQL transaction and are atomic — Postgres guarantees either both
-- commit or both roll back.  There is no crash window between them.
--
-- Concurrency: SELECT ... FOR UPDATE on the candidate row serializes
-- concurrent acceptance attempts at the database level.  The second caller
-- blocks until the first transaction commits.  When it resumes it reads
-- review_status = 'accepted' and returns the existing transaction through
-- the idempotency path, without calling create_transaction a second time.
-- No application-level TTL or timer is needed.
--
-- Drop acceptance_locked_at — superseded by SELECT FOR UPDATE.
-- DO NOT APPLY to production without explicit authorization.

-- ── 1. Remove the now-redundant acceptance lock ──────────────────────────────

DROP INDEX IF EXISTS gmail_financial_candidates_acceptance_lock_idx;
ALTER TABLE gmail_financial_candidates DROP COLUMN IF EXISTS acceptance_locked_at;

-- ── 2. Atomic acceptance function ────────────────────────────────────────────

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
SET search_path = public, auth
AS $$
DECLARE
  v_candidate gmail_financial_candidates;
  v_txn       transactions;
BEGIN
  -- Allow the create_transaction auth.uid() ownership check to pass when this
  -- function is invoked via the service-role client (auth.uid() is otherwise
  -- NULL for service-role sessions).
  PERFORM set_config('request.jwt.claim.sub', p_user_id::text, true);

  -- Lock the candidate row for the duration of this transaction.
  -- Two concurrent calls serialize here: the second reads the already-updated
  -- state when it acquires the lock (review_status will be 'accepted') and
  -- returns the existing transaction through the idempotency path.
  SELECT * INTO v_candidate
    FROM gmail_financial_candidates
   WHERE id = p_candidate_id AND user_id = p_user_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  -- Idempotency: a previous successful call already accepted this candidate.
  -- Return the linked transaction without creating another one.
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
    -- Accepted but no linked transaction (deleted externally).
    RAISE EXCEPTION 'already_accepted_no_transaction';
  END IF;

  -- Reject any other terminal state.
  IF v_candidate.review_status != 'pending' THEN
    RAISE EXCEPTION 'already_reviewed' USING DETAIL = v_candidate.review_status;
  END IF;

  -- Only expense and income candidates can be accepted here.
  -- Transfer/repayment candidates require the standard transaction form.
  IF v_candidate.direction NOT IN ('expense', 'income') THEN
    RAISE EXCEPTION 'direction_not_acceptable' USING DETAIL =
      CASE
        WHEN v_candidate.direction = 'transfer'
          THEN 'Transfer and repayment candidates must be added manually using the Add Transaction form.'
        ELSE 'The transaction type could not be determined. Review the evidence and add manually if needed.'
      END;
  END IF;

  -- ── Atomic write boundary ───────────────────────────────────────────────
  -- create_transaction and the candidate update below share one PostgreSQL
  -- transaction.  Postgres guarantees either both commit or both roll back.
  -- There is no state where the transaction exists but the candidate is not
  -- updated, regardless of application-process crashes.

  -- Calling convention matches confirm_command's acceptGmailCandidate branch
  -- (migration 20261024000001_fix_confirm_command_item_name.sql).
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

  -- Update the local struct so the returned candidate reflects the new state.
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
