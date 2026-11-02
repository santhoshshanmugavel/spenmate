-- Atomic statement finalization: adds the finalized_at marker column and the
-- stored function that captures line items, computes the canonical balance, and
-- marks the statement closed in one transaction.
--
-- FOR UPDATE serializes concurrent finalizations: only one caller proceeds;
-- others wait, then see finalized_at IS NOT NULL and return the frozen values.

ALTER TABLE public.credit_card_payment_obligations
  ADD COLUMN IF NOT EXISTS finalized_at timestamptz;

CREATE OR REPLACE FUNCTION public.finalize_cc_statement(
  p_obligation_id uuid,
  p_user_id uuid,
  p_account_id uuid,
  p_period_start date,
  p_period_end date
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_balance bigint;
  v_finalized_at timestamptz;
  v_existing_balance bigint;
BEGIN
  SELECT finalized_at, statement_balance_minor
  INTO v_finalized_at, v_existing_balance
  FROM public.credit_card_payment_obligations
  WHERE id = p_obligation_id AND user_id = p_user_id
  FOR UPDATE;

  IF v_finalized_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already_finalized', true, 'balance_minor', v_existing_balance);
  END IF;

  -- Capture eligible expense transactions. ON CONFLICT handles the partial
  -- unique index so a concurrent race is silently de-duplicated.
  INSERT INTO public.credit_card_statement_line_items
    (user_id, obligation_id, transaction_id, amount_minor, merchant, item_name, occurred_at, category_id)
  SELECT
    p_user_id, p_obligation_id, t.id, t.amount_minor, t.merchant, t.item_name, t.occurred_at, t.category_id
  FROM public.transactions t
  WHERE t.user_id = p_user_id
    AND t.account_id = p_account_id
    AND t.type = 'expense'
    AND t.occurred_at >= p_period_start
    AND t.occurred_at <= p_period_end
    AND t.deleted_at IS NULL
  ON CONFLICT (obligation_id, transaction_id) WHERE transaction_id IS NOT NULL DO NOTHING;

  -- Balance is derived from what was actually captured, not a separate query.
  SELECT COALESCE(SUM(amount_minor), 0)
  INTO v_balance
  FROM public.credit_card_statement_line_items
  WHERE obligation_id = p_obligation_id AND user_id = p_user_id;

  UPDATE public.credit_card_payment_obligations
  SET statement_balance_minor = v_balance,
      finalized_at = now(),
      updated_at = now()
  WHERE id = p_obligation_id AND user_id = p_user_id;

  RETURN jsonb_build_object('ok', true, 'already_finalized', false, 'balance_minor', v_balance);
END;
$$;
