-- MP13 Phase 3C.4 — Part 3: Autonomous capture recovery infrastructure.
--
-- Changes:
--   1. Add 'dead_letter' status to smart_save_outbox (permanent failure after 5 attempts).
--   2. claim_capture_retries() — safe concurrent job claiming via SKIP LOCKED.
--   3. auto_done_on_capture trigger — when a 'captured' event is inserted, mark all
--      'failed' outbox rows for the same user/transaction as 'done' automatically.
--   4. Service-role bypass added to get_pending_capture_retries and
--      log_smart_save_capture_failure (already in 000011 — these are safe to re-apply
--      with CREATE OR REPLACE since they are idempotent).
--
-- Design notes:
--   * claim_capture_retries is SECURITY DEFINER and callable by service_role only.
--     Authenticated users never call it directly (the cron worker does).
--   * dead_letter means attempts >= 5 and the row will not be retried by the worker
--     without manual intervention. A separate ops query can inspect dead_letter rows.
--   * The auto-done trigger is a belt-and-suspenders measure: even if the cron worker
--     misses a row, a successful capture from a different code path will mark it done.

-- 1. Extend status enum to allow 'dead_letter'.
ALTER TABLE public.smart_save_outbox
  DROP CONSTRAINT IF EXISTS smart_save_outbox_status_check;

ALTER TABLE public.smart_save_outbox
  ADD CONSTRAINT smart_save_outbox_status_check
    CHECK (status IN ('pending', 'processing', 'done', 'failed', 'dead_letter'));

-- Index to help the worker find claimable failed rows efficiently.
CREATE INDEX IF NOT EXISTS smart_save_outbox_claimable_idx
  ON public.smart_save_outbox (user_id, created_at)
  WHERE status IN ('pending', 'failed');

-- ============================================================
-- claim_capture_retries(p_batch_size int) → SETOF smart_save_outbox
--
-- Atomically claims up to p_batch_size outbox rows that need retrying:
--   status = 'failed' AND attempts < 5
-- Sets each to status='processing', increments attempts, sets last_attempted_at.
-- Uses SKIP LOCKED so concurrent workers never claim the same row.
-- Returns the claimed rows (caller reads event_id and user_id from them).
-- Only callable by service_role.
-- ============================================================
CREATE OR REPLACE FUNCTION public.claim_capture_retries(
  p_batch_size int DEFAULT 10
)
RETURNS SETOF public.smart_save_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
BEGIN
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  IF v_caller_role != 'service_role' THEN
    RAISE EXCEPTION 'claim_capture_retries is reserved for service_role' USING ERRCODE = 'P0000';
  END IF;

  RETURN QUERY
  UPDATE public.smart_save_outbox o
  SET
    status            = 'processing',
    attempts          = attempts + 1,
    last_attempted_at = now()
  WHERE o.id IN (
    SELECT id
    FROM public.smart_save_outbox
    WHERE status IN ('pending', 'failed')
      AND attempts < 5
    ORDER BY created_at
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  RETURNING o.*;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_capture_retries(int) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.claim_capture_retries(int) TO service_role;

-- ============================================================
-- mark_outbox_done(p_outbox_id uuid) — called after successful capture.
-- ============================================================
CREATE OR REPLACE FUNCTION public.mark_outbox_done(p_outbox_id uuid)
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

  UPDATE public.smart_save_outbox
  SET status = 'done', processed_at = now()
  WHERE id = p_outbox_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mark_outbox_done(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.mark_outbox_done(uuid) TO service_role;

-- ============================================================
-- mark_outbox_dead_letter(p_outbox_id uuid) — called after >= 5 failures.
-- ============================================================
CREATE OR REPLACE FUNCTION public.mark_outbox_dead_letter(p_outbox_id uuid)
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
  SET status = 'dead_letter', processed_at = now()
  WHERE id = p_outbox_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mark_outbox_dead_letter(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.mark_outbox_dead_letter(uuid) TO service_role;

-- ============================================================
-- Auto-done trigger: when a 'captured' event is inserted, mark all
-- 'failed'/'processing' outbox rows for that (user_id, transaction)
-- as 'done'. This covers the case where a direct call to capture_smart_save
-- succeeds, rendering any pending retry rows obsolete.
-- ============================================================
CREATE OR REPLACE FUNCTION public.auto_done_failed_outbox_on_capture()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_transaction_id uuid;
BEGIN
  -- Only trigger for 'captured' events that have an allocation_id.
  IF NEW.event_type != 'captured' OR NEW.allocation_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Look up the source transaction from the allocation.
  SELECT a.source_transaction_id INTO v_transaction_id
  FROM public.smart_save_allocations a
  WHERE a.id = NEW.allocation_id;

  IF v_transaction_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Mark any failed/processing outbox rows for this user+transaction as done.
  -- The 'capture_failed' event carries transactionId in metadata.
  UPDATE public.smart_save_outbox o
  SET status = 'done', processed_at = now()
  WHERE o.user_id = NEW.user_id
    AND o.status IN ('failed', 'processing')
    AND o.event_id IN (
      SELECT e.id
      FROM public.smart_save_events e
      WHERE e.user_id    = NEW.user_id
        AND e.event_type = 'capture_failed'
        AND (e.metadata->>'transactionId')::uuid = v_transaction_id
    );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS auto_done_on_capture ON public.smart_save_events;
CREATE TRIGGER auto_done_on_capture
  AFTER INSERT ON public.smart_save_events
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_done_failed_outbox_on_capture();
