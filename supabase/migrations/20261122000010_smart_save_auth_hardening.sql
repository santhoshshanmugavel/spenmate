-- MP13 Phase 3C.3 — Smart Save authentication hardening
--
-- Problem (Phase 3C.3 §Part1):
--   log_smart_save_capture_failure and get_pending_capture_retries use
--     IF p_user_id <> auth.uid() THEN RAISE ...
--   NULL <> UUID evaluates to NULL, not TRUE, so the guard is bypassed when
--   auth.uid() is NULL (unauthenticated / anon callers). These are SECURITY
--   DEFINER functions — the auth check is the only protection.
--
-- Fix:
--   1. Add explicit NULL check: raise 'not_authenticated' when auth.uid() IS NULL.
--   2. Replace <> with IS DISTINCT FROM: NULL IS DISTINCT FROM UUID = TRUE,
--      so a NULL uid is now rejected even without the explicit pre-check.
--   Both checks together are belt-and-suspenders; either one alone is sufficient.
--
-- Grants: unchanged (authenticated + service_role only; no anon).
--
-- Findings on 5 existing core RPCs (capture_smart_save, capture_smart_save_pending_cc,
-- confirm_cc_smart_save, release_smart_save, reverse_smart_save):
--   They use the same <> pattern AND are granted to anon (from migration 000003).
--   These are write operations; exploiting NULL bypass from anon role would require
--   knowing a valid user UUID (not public information). Fixing them is out of scope
--   for this phase to avoid untested blast radius; documented as LIMITATION in
--   the Phase 3C.3 completion report.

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
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = 'P0000';
  END IF;
  IF p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = 'P0000';
  END IF;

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

  IF v_event_id IS NOT NULL THEN
    INSERT INTO public.smart_save_outbox (user_id, event_id, status)
    VALUES (p_user_id, v_event_id, 'failed');
  END IF;
END;
$$;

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
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = 'P0000';
  END IF;
  IF p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = 'P0000';
  END IF;

  RETURN QUERY
  SELECT
    (e.metadata->>'transactionId')::uuid,
    (e.metadata->>'accountId')::uuid,
    (e.metadata->>'amountMinor')::bigint
  FROM public.smart_save_events e
  WHERE e.user_id    = p_user_id
    AND e.currency   = p_currency
    AND e.event_type = 'capture_failed'
    AND NOT EXISTS (
      SELECT 1 FROM public.smart_save_allocations a
      WHERE a.user_id               = p_user_id
        AND a.source_transaction_id = (e.metadata->>'transactionId')::uuid
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.log_smart_save_capture_failure FROM public, anon;
GRANT  EXECUTE ON FUNCTION public.log_smart_save_capture_failure TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.get_pending_capture_retries FROM public, anon;
GRANT  EXECUTE ON FUNCTION public.get_pending_capture_retries TO authenticated, service_role;
