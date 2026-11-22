-- MP13 Phase 3C.6 — Complete Smart Save Outbox Recovery Lifecycle.
--
-- Closes L1 (outbox lifecycle disconnected) and L2 (no lease recovery)
-- from the Phase 3C.5 verification report.
--
-- Changes:
--   1. Add lease/backoff columns to smart_save_outbox.
--   2. Rewrite claim_capture_retries — lease, claim_token, expired-row
--      reclaim, and cleanup of exhausted orphaned rows before claiming.
--   3. Rewrite mark_outbox_done — claim ownership verification.
--   4. Rewrite mark_outbox_dead_letter — claim ownership + store error.
--   5. New release_outbox_claim — returns a processing row to 'failed' with
--      exponential backoff; for temporary capture failures that should retry.
--   6. Migrate existing rows: orphaned 'processing' rows → 'failed';
--      set next_retry_after = now() so all existing rows are immediately claimable.
--
-- Existing auto_done_on_capture trigger (000012) is unchanged.

-- ===================================================================
-- 1. Add lease / backoff / error columns
-- ===================================================================
ALTER TABLE public.smart_save_outbox
  ADD COLUMN IF NOT EXISTS claimed_at       timestamptz,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS claim_token      uuid,
  ADD COLUMN IF NOT EXISTS last_error       text,
  ADD COLUMN IF NOT EXISTS next_retry_after timestamptz DEFAULT now();

-- All pre-existing rows have NULL next_retry_after; make them immediately claimable.
UPDATE public.smart_save_outbox
SET next_retry_after = now()
WHERE next_retry_after IS NULL;

-- Pre-existing 'processing' rows were never properly claimed (no lease).
-- Return them to 'failed' so the worker can reclaim them.
UPDATE public.smart_save_outbox
SET status           = 'failed',
    claim_token      = NULL,
    claimed_at       = NULL,
    lease_expires_at = NULL
WHERE status = 'processing'
  AND claimed_at IS NULL;

-- ===================================================================
-- 2. Update index to cover expired-lease recovery path
-- ===================================================================
DROP INDEX IF EXISTS smart_save_outbox_claimable_idx;
CREATE INDEX smart_save_outbox_claimable_idx
  ON public.smart_save_outbox (status, attempts, next_retry_after)
  WHERE status IN ('pending', 'failed', 'processing');

-- ===================================================================
-- 3. Drop old 1-arg function signatures from migration 000012
--    (no TypeScript code calls them; the auto_done trigger uses SQL UPDATE)
-- ===================================================================
DROP FUNCTION IF EXISTS public.claim_capture_retries(int);
DROP FUNCTION IF EXISTS public.mark_outbox_done(uuid);
DROP FUNCTION IF EXISTS public.mark_outbox_dead_letter(uuid);

-- ===================================================================
-- 4. claim_capture_retries(batch_size, lease_seconds)
--
-- Atomically claims up to p_batch_size retryable outbox rows:
--   • 'failed' / 'pending' rows where next_retry_after <= now()
--   • 'processing' rows whose lease has expired (crashed worker recovery)
--
-- Before claiming, marks exhausted orphaned rows as dead_letter so they
-- don't silently accumulate forever.
--
-- Returns the claimed rows with their new claim_token.
-- Only callable by service_role.
-- ===================================================================
CREATE OR REPLACE FUNCTION public.claim_capture_retries(
  p_batch_size    int DEFAULT 10,
  p_lease_seconds int DEFAULT 600
)
RETURNS SETOF public.smart_save_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
  v_max_attempts CONSTANT int := 5;
BEGIN
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  IF v_caller_role != 'service_role' THEN
    RAISE EXCEPTION 'claim_capture_retries is reserved for service_role' USING ERRCODE = 'P0000';
  END IF;

  -- Step 1: Dead-letter exhausted rows with expired or absent leases.
  -- This cleans up rows where the worker crashed on the final attempt.
  UPDATE public.smart_save_outbox
  SET status       = 'dead_letter',
      processed_at = now(),
      last_error   = coalesce(last_error, 'max_attempts_exceeded')
  WHERE status IN ('pending', 'failed', 'processing')
    AND attempts >= v_max_attempts
    AND (lease_expires_at IS NULL OR lease_expires_at < now());

  -- Step 2: Claim eligible rows atomically with SKIP LOCKED.
  -- Includes expired-lease 'processing' rows (crashed worker recovery).
  RETURN QUERY
  UPDATE public.smart_save_outbox o
  SET
    status            = 'processing',
    attempts          = attempts + 1,
    last_attempted_at = now(),
    claimed_at        = now(),
    lease_expires_at  = now() + (p_lease_seconds || ' seconds')::interval,
    claim_token       = gen_random_uuid()
  WHERE o.id IN (
    SELECT id
    FROM   public.smart_save_outbox
    WHERE  (
             (status IN ('pending', 'failed') AND next_retry_after <= now())
             OR
             (status = 'processing' AND lease_expires_at < now())
           )
      AND  attempts < v_max_attempts
    ORDER  BY created_at
    LIMIT  p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  RETURNING o.*;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_capture_retries(int, int) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.claim_capture_retries(int, int) TO service_role;

-- ===================================================================
-- 5. mark_outbox_done(outbox_id, claim_token)
--
-- Marks a job done.  Requires the caller to present the exact claim_token
-- from when it claimed the row — prevents a stale worker from completing
-- a job that was already reclaimed by another worker.
-- Idempotent: if the row is already 'done', no-op.
-- Only callable by service_role.
-- ===================================================================
CREATE OR REPLACE FUNCTION public.mark_outbox_done(
  p_outbox_id   uuid,
  p_claim_token uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
BEGIN
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  IF v_caller_role != 'service_role' THEN
    RAISE EXCEPTION 'mark_outbox_done is reserved for service_role' USING ERRCODE = 'P0000';
  END IF;

  -- Ownership check: claim_token must match.  If the row was reclaimed by another
  -- worker (new claim_token) or is already done/dead_letter, this is a no-op.
  UPDATE public.smart_save_outbox
  SET status       = 'done',
      processed_at = now(),
      claim_token  = NULL
  WHERE id          = p_outbox_id
    AND claim_token = p_claim_token
    AND status      = 'processing';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mark_outbox_done(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.mark_outbox_done(uuid, uuid) TO service_role;

-- ===================================================================
-- 6. mark_outbox_dead_letter(outbox_id, claim_token, error)
--
-- Permanently fails a job after exhausting retries.  Ownership check
-- prevents a stale worker from dead-lettering a reclaimed job.
-- p_error (optional) is stored for ops inspection.
-- Only callable by service_role.
-- ===================================================================
CREATE OR REPLACE FUNCTION public.mark_outbox_dead_letter(
  p_outbox_id   uuid,
  p_claim_token uuid,
  p_error       text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
BEGIN
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  IF v_caller_role != 'service_role' THEN
    RAISE EXCEPTION 'mark_outbox_dead_letter is reserved for service_role' USING ERRCODE = 'P0000';
  END IF;

  UPDATE public.smart_save_outbox
  SET status       = 'dead_letter',
      processed_at = now(),
      last_error   = p_error,
      claim_token  = NULL
  WHERE id          = p_outbox_id
    AND claim_token = p_claim_token
    AND status      = 'processing';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mark_outbox_dead_letter(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.mark_outbox_dead_letter(uuid, uuid, text) TO service_role;

-- ===================================================================
-- 7. release_outbox_claim(outbox_id, claim_token, error)
--
-- Returns a processing row to 'failed' with exponential backoff.
-- Used when a capture fails temporarily (DB error) and should be retried.
-- Ownership check: no-op if the row was already reclaimed or completed.
-- Backoff: min(2^(attempts-1) minutes, 30 minutes).
-- Only callable by service_role.
-- ===================================================================
CREATE OR REPLACE FUNCTION public.release_outbox_claim(
  p_outbox_id   uuid,
  p_claim_token uuid,
  p_error       text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
  v_attempts    int;
BEGIN
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  IF v_caller_role != 'service_role' THEN
    RAISE EXCEPTION 'release_outbox_claim is reserved for service_role' USING ERRCODE = 'P0000';
  END IF;

  SELECT attempts INTO v_attempts
  FROM   public.smart_save_outbox
  WHERE  id          = p_outbox_id
    AND  claim_token = p_claim_token
    AND  status      = 'processing';

  IF NOT FOUND THEN
    -- Idempotent: already released, completed, or reclaimed by another worker.
    RETURN;
  END IF;

  UPDATE public.smart_save_outbox
  SET
    status           = 'failed',
    claim_token      = NULL,
    claimed_at       = NULL,
    lease_expires_at = NULL,
    -- Exponential backoff: 1 min, 2 min, 4 min, 8 min, capped at 30 min.
    next_retry_after = now() + least(
                         power(2, v_attempts - 1) * interval '1 minute',
                         interval '30 minutes'
                       ),
    last_error       = p_error
  WHERE id          = p_outbox_id
    AND claim_token = p_claim_token
    AND status      = 'processing';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.release_outbox_claim(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.release_outbox_claim(uuid, uuid, text) TO service_role;
