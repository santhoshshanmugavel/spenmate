-- MP13 Phase 3C.2 — Smart Save capture reliability
--
-- Problem (Phase 3C.1 audit §4.2):
--   captureExpenseSmartSave fires capture_smart_save with .catch(() => {}).
--   Any transient failure (network, DB timeout) is silently lost. The pool
--   ends up under-counted with no way to detect or recover.
--
-- Fix:
--   Add capture_failed event type to the event ledger.
--   Add log_smart_save_capture_failure RPC — called from TypeScript catch —
--     which records the failure in smart_save_events and enqueues a retry
--     row in smart_save_outbox.
--   Add get_pending_capture_retries RPC — returns failed events where no
--     allocation exists yet, so the TypeScript layer can retry lazily.
--   captureExpenseSmartSave processes retries before each new capture.

-- ============================================================
-- 1. Extend event_type check to include capture_failed
-- ============================================================

ALTER TABLE public.smart_save_events
  DROP CONSTRAINT smart_save_events_event_type_check;

ALTER TABLE public.smart_save_events
  ADD CONSTRAINT smart_save_events_event_type_check
  CHECK (event_type IN (
    'captured', 'capture_pending_cc', 'capture_confirmed',
    'released', 'reversed',
    'config_created', 'config_updated',
    'capture_failed'
  ));

-- ============================================================
-- 2. log_smart_save_capture_failure — persist failure + enqueue retry
-- ============================================================

CREATE OR REPLACE FUNCTION public.log_smart_save_capture_failure(
  p_user_id        uuid,
  p_transaction_id uuid,
  p_amount_minor   bigint,
  p_currency       char(3),
  p_account_id     uuid,
  p_error_msg      text
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  v_idempotency_key text := 'capture_failed:' || p_transaction_id::text;
  v_event_id        uuid;
BEGIN
  IF p_user_id <> auth.uid() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = 'P0000';
  END IF;

  -- Insert failure event (idempotent: skip if already logged for this transaction)
  INSERT INTO public.smart_save_events (
    user_id, currency, event_type, amount_minor, metadata, idempotency_key
  )
  VALUES (
    p_user_id,
    p_currency,
    'capture_failed',
    p_amount_minor,
    jsonb_build_object(
      'transactionId', p_transaction_id::text,
      'accountId',     p_account_id::text,
      'amountMinor',   p_amount_minor,
      'errorMsg',      left(coalesce(p_error_msg, ''), 500)
    ),
    v_idempotency_key
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_event_id;

  -- Enqueue for retry in outbox (only when event was freshly inserted)
  IF v_event_id IS NOT NULL THEN
    INSERT INTO public.smart_save_outbox (user_id, event_id, status)
    VALUES (p_user_id, v_event_id, 'failed');
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.log_smart_save_capture_failure FROM public, anon;
GRANT  EXECUTE ON FUNCTION public.log_smart_save_capture_failure TO authenticated, service_role;

-- ============================================================
-- 3. get_pending_capture_retries — returns failures not yet captured
-- ============================================================

CREATE OR REPLACE FUNCTION public.get_pending_capture_retries(
  p_user_id  uuid,
  p_currency char(3)
) RETURNS TABLE (
  transaction_id uuid,
  account_id     uuid,
  amount_minor   bigint
)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
AS $$
BEGIN
  IF p_user_id <> auth.uid() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = 'P0000';
  END IF;

  RETURN QUERY
  SELECT
    (e.metadata->>'transactionId')::uuid,
    (e.metadata->>'accountId')::uuid,
    (e.metadata->>'amountMinor')::bigint
  FROM public.smart_save_events e
  WHERE e.user_id   = p_user_id
    AND e.currency  = p_currency
    AND e.event_type = 'capture_failed'
    -- Only retry if no allocation exists yet (transaction not yet captured)
    AND NOT EXISTS (
      SELECT 1 FROM public.smart_save_allocations a
      WHERE a.user_id              = p_user_id
        AND a.source_transaction_id = (e.metadata->>'transactionId')::uuid
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_pending_capture_retries FROM public, anon;
GRANT  EXECUTE ON FUNCTION public.get_pending_capture_retries TO authenticated, service_role;
