-- Migration: 20261109000010_external_settlement_idempotency_rpc.sql
--
-- Fixes the TOCTOU race in markObligationPaidExternally:
--   1. Unique index prevents two concurrent concurrent user_confirmed adjustments
--      for the same obligation from both inserting (the second gets a conflict).
--   2. SECURITY DEFINER RPC serialises concurrent calls via FOR UPDATE row lock,
--      reads adjustments within the locked transaction, and inserts with
--      ON CONFLICT DO NOTHING so the second call returns ok:true safely.
--
-- Together these make external settlement fully idempotent and race-free.

-- 1. Unique index: at most one user_confirmed adjustment per obligation.
--    ON CONFLICT (obligation_id) WHERE source_evidence = 'user_confirmed'
--    is used by the RPC's INSERT to silently swallow duplicate attempts.
CREATE UNIQUE INDEX IF NOT EXISTS cc_reconciliation_adjustments_one_user_confirmed
  ON cc_reconciliation_adjustments (obligation_id)
  WHERE source_evidence = 'user_confirmed';

-- 2. Atomic RPC replacing the TypeScript read-compute-insert pattern.
CREATE OR REPLACE FUNCTION mark_obligation_paid_externally(
  p_user_id       uuid,
  p_obligation_id uuid,
  p_note          text DEFAULT 'Marked paid externally by user'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_obl            record;
  v_existing_total bigint := 0;
  v_net_remaining  bigint;
BEGIN
  -- Lock the obligation row for the duration of this transaction.
  -- Two concurrent calls will serialize here; whichever wins second
  -- will re-read v_existing_total after the first has committed.
  SELECT id, account_id, statement_balance_minor, paid_minor, status
    INTO v_obl
    FROM credit_card_payment_obligations
   WHERE id = p_obligation_id AND user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'Obligation not found.');
  END IF;

  -- Already fully settled via regular payment links.
  IF v_obl.status = 'paid' THEN
    RETURN jsonb_build_object('ok', true);
  END IF;

  -- Sum any existing user_confirmed adjustments (read inside the lock).
  SELECT COALESCE(SUM(amount_minor), 0)
    INTO v_existing_total
    FROM cc_reconciliation_adjustments
   WHERE obligation_id = p_obligation_id
     AND user_id       = p_user_id
     AND source_evidence = 'user_confirmed';

  v_net_remaining := v_obl.statement_balance_minor - v_obl.paid_minor - v_existing_total;

  -- Already settled via prior adjustment(s).
  IF v_net_remaining <= 0 THEN
    RETURN jsonb_build_object('ok', true);
  END IF;

  -- Insert idempotently: if the unique index fires (concurrent duplicate),
  -- DO NOTHING ensures we still return ok:true without raising an error.
  INSERT INTO cc_reconciliation_adjustments (
    user_id, account_id, obligation_id,
    amount_minor, adjustment_type, source_evidence, note
  ) VALUES (
    p_user_id, v_obl.account_id, p_obligation_id,
    v_net_remaining, 'balance_correction', 'user_confirmed', p_note
  )
  ON CONFLICT (obligation_id) WHERE source_evidence = 'user_confirmed'
  DO NOTHING;

  RETURN jsonb_build_object('ok', true);
END;
$$;

GRANT EXECUTE ON FUNCTION mark_obligation_paid_externally(uuid, uuid, text) TO authenticated;
