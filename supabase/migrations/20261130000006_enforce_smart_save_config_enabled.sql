-- Add is_enabled enforcement to capture_smart_save (P0014) and
-- recapture_smart_save (P0016). Prior migration 20261130000005 added
-- account-selection enforcement; this closes the remaining gap where a
-- service_role caller could pass a disabled config and still create an
-- allocation. The TypeScript check (configRow.is_enabled → return null)
-- is a fast-fail only; the DB is now the authoritative gate.

-- ============================================================
-- capture_smart_save — add is_enabled guard (P0014)
-- ============================================================
CREATE OR REPLACE FUNCTION public.capture_smart_save(
  p_user_id            uuid,
  p_transaction_id     uuid,
  p_contribution_minor bigint,
  p_config_snapshot    jsonb,
  p_currency           char(3),
  p_account_id         uuid,
  p_idempotency_key    text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role        text;
  v_existing_event_id  uuid;
  v_allocation_id      uuid;
  v_pool_id            uuid;
  v_captured_total     bigint;
  v_released_total     bigint;
  v_reversed_total     bigint;
  v_confirmed          bigint;
  v_account_balance    bigint;
  v_event_id           uuid;
  v_txn_user_id        uuid;
  v_txn_deleted        timestamptz;
  v_txn_type           text;
  v_txn_account_id     uuid;
BEGIN
  -- Auth: service_role cron worker bypasses auth.uid() check; authenticated users must match.
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  IF v_caller_role != 'service_role' THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'not_authenticated' USING ERRCODE = 'P0000';
    END IF;
    IF p_user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = 'P0000';
    END IF;
  END IF;

  -- Idempotency: return existing result if already processed.
  SELECT e.id, e.allocation_id
    INTO v_existing_event_id, v_allocation_id
    FROM public.smart_save_events e
   WHERE e.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'allocation_id', v_allocation_id,
      'idempotent', true,
      'status', 'confirmed'
    );
  END IF;

  IF p_contribution_minor <= 0 THEN
    RAISE EXCEPTION 'contribution_minor must be positive' USING ERRCODE = 'P0001';
  END IF;

  -- Validate transaction: belongs to p_user_id, not soft-deleted, type expense.
  SELECT t.user_id, t.deleted_at, t.type, t.account_id
    INTO v_txn_user_id, v_txn_deleted, v_txn_type, v_txn_account_id
    FROM public.transactions t
   WHERE t.id = p_transaction_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'transaction not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_txn_user_id <> p_user_id THEN
    RAISE EXCEPTION 'transaction does not belong to user' USING ERRCODE = 'P0003';
  END IF;
  IF v_txn_deleted IS NOT NULL THEN
    RAISE EXCEPTION 'transaction is deleted' USING ERRCODE = 'P0004';
  END IF;
  IF v_txn_type <> 'expense' THEN
    RAISE EXCEPTION 'only expense transactions can be captured' USING ERRCODE = 'P0005';
  END IF;
  IF p_account_id IS NOT NULL AND p_account_id <> v_txn_account_id THEN
    RAISE EXCEPTION 'p_account_id does not match transaction account' USING ERRCODE = 'P0012';
  END IF;

  -- Account-selection enforcement: account must be in smart_save_config_accounts.
  -- This is the DB-level gate; the TypeScript check is a fast-fail optimisation only.
  IF NOT EXISTS (
    SELECT 1 FROM public.smart_save_config_accounts ca
     WHERE ca.account_id = v_txn_account_id
       AND ca.config_id  = (p_config_snapshot->>'id')::uuid
  ) THEN
    RAISE EXCEPTION 'account is not selected for smart save' USING ERRCODE = 'P0013';
  END IF;

  -- Config-enabled enforcement: reject if the config is currently disabled.
  -- Prevents service_role callers from bypassing the TypeScript is_enabled check.
  IF NOT EXISTS (
    SELECT 1 FROM public.smart_save_configs sc
     WHERE sc.id       = (p_config_snapshot->>'id')::uuid
       AND sc.user_id  = p_user_id
       AND sc.is_enabled = true
  ) THEN
    RAISE EXCEPTION 'smart save config is disabled' USING ERRCODE = 'P0014';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.smart_save_allocations a
     WHERE a.source_transaction_id = p_transaction_id
  ) THEN
    RAISE EXCEPTION 'allocation already exists for this transaction' USING ERRCODE = 'P0006';
  END IF;

  INSERT INTO public.smart_save_pools (user_id, currency)
  VALUES (p_user_id, p_currency)
  ON CONFLICT (user_id, currency) DO NOTHING;

  SELECT sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    INTO v_pool_id, v_captured_total, v_released_total, v_reversed_total
    FROM public.smart_save_pools sp
   WHERE sp.user_id = p_user_id AND sp.currency = p_currency
     FOR UPDATE;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  SELECT a.balance_minor INTO v_account_balance
    FROM public.accounts a
   WHERE a.id = v_txn_account_id AND a.user_id = p_user_id AND a.deleted_at IS NULL;
  IF FOUND AND (v_confirmed + p_contribution_minor > v_account_balance) THEN
    RAISE EXCEPTION 'contribution would exceed account balance (over-reservation)'
      USING ERRCODE = 'P0007';
  END IF;

  INSERT INTO public.smart_save_allocations
    (user_id, currency, source_transaction_id, contribution_minor, config_snapshot, status)
  VALUES
    (p_user_id, p_currency, p_transaction_id, p_contribution_minor, p_config_snapshot, 'confirmed')
  RETURNING id INTO v_allocation_id;

  UPDATE public.smart_save_pools
     SET total_captured_minor = total_captured_minor + p_contribution_minor
   WHERE id = v_pool_id;

  INSERT INTO public.smart_save_events
    (user_id, currency, event_type, allocation_id, amount_minor, idempotency_key)
  VALUES
    (p_user_id, p_currency, 'captured', v_allocation_id, p_contribution_minor, p_idempotency_key)
  RETURNING id INTO v_event_id;

  INSERT INTO public.smart_save_outbox (user_id, event_id)
  VALUES (p_user_id, v_event_id);

  RETURN jsonb_build_object(
    'allocation_id', v_allocation_id,
    'idempotent', false,
    'status', 'confirmed'
  );
END;
$$;

-- ============================================================
-- recapture_smart_save — add is_enabled guard (P0016)
-- ============================================================
CREATE OR REPLACE FUNCTION public.recapture_smart_save(
  p_user_id            uuid,
  p_transaction_id     uuid,
  p_contribution_minor bigint,
  p_config_snapshot    jsonb,
  p_currency           char(3),
  p_idempotency_key    text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_allocation_id    uuid;
  v_old_contribution bigint;
  v_alloc_currency   char(3);
  v_pool_id          uuid;
  v_captured_total   bigint;
  v_released_total   bigint;
  v_reversed_total   bigint;
  v_confirmed        bigint;
  v_account_balance  bigint;
  v_event_id         uuid;
  v_txn_user_id      uuid;
  v_txn_deleted      timestamptz;
  v_txn_type         text;
  v_txn_account_id   uuid;
BEGIN
  -- Auth: RLS is bypassed (SECURITY DEFINER), so check explicitly.
  IF auth.uid() IS NOT NULL AND p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = 'P0000';
  END IF;

  -- Idempotency: same key → same result without duplicate work.
  IF EXISTS (SELECT 1 FROM public.smart_save_events WHERE idempotency_key = p_idempotency_key) THEN
    SELECT e.allocation_id INTO v_allocation_id
      FROM public.smart_save_events e
     WHERE e.idempotency_key = p_idempotency_key;
    RETURN jsonb_build_object('allocation_id', v_allocation_id, 'idempotent', true, 'status', 'confirmed');
  END IF;

  IF p_contribution_minor <= 0 THEN
    RAISE EXCEPTION 'contribution_minor must be positive' USING ERRCODE = 'P0001';
  END IF;

  -- Validate the transaction belongs to this user, is not deleted, and is an expense.
  SELECT t.user_id, t.deleted_at, t.type, t.account_id
    INTO v_txn_user_id, v_txn_deleted, v_txn_type, v_txn_account_id
    FROM public.transactions t
   WHERE t.id = p_transaction_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'transaction not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_txn_user_id <> p_user_id THEN
    RAISE EXCEPTION 'transaction does not belong to user' USING ERRCODE = 'P0003';
  END IF;
  IF v_txn_deleted IS NOT NULL THEN
    RAISE EXCEPTION 'transaction is deleted' USING ERRCODE = 'P0004';
  END IF;
  IF v_txn_type <> 'expense' THEN
    RAISE EXCEPTION 'only expense transactions can be (re)captured' USING ERRCODE = 'P0005';
  END IF;

  -- Account-selection enforcement: account must still be in smart_save_config_accounts.
  -- Prevents recapture when the account was deselected after the original capture.
  IF NOT EXISTS (
    SELECT 1 FROM public.smart_save_config_accounts ca
     WHERE ca.account_id = v_txn_account_id
       AND ca.config_id  = (p_config_snapshot->>'id')::uuid
  ) THEN
    RAISE EXCEPTION 'account is not selected for smart save' USING ERRCODE = 'P0015';
  END IF;

  -- Config-enabled enforcement: reject if the config is currently disabled.
  -- Prevents service_role callers from bypassing the TypeScript is_enabled check.
  IF NOT EXISTS (
    SELECT 1 FROM public.smart_save_configs sc
     WHERE sc.id       = (p_config_snapshot->>'id')::uuid
       AND sc.user_id  = p_user_id
       AND sc.is_enabled = true
  ) THEN
    RAISE EXCEPTION 'smart save config is disabled' USING ERRCODE = 'P0016';
  END IF;

  -- Require a reversed allocation (this is RECAPTURE, not first capture).
  SELECT a.id, a.contribution_minor, a.currency
    INTO v_allocation_id, v_old_contribution, v_alloc_currency
    FROM public.smart_save_allocations a
   WHERE a.source_transaction_id = p_transaction_id
     AND a.user_id = p_user_id
     AND a.status = 'reversed';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no reversed allocation found; use capture_smart_save for the first capture'
      USING ERRCODE = 'P0013';
  END IF;

  IF v_alloc_currency <> p_currency THEN
    RAISE EXCEPTION 'currency mismatch: allocation currency is %, requested %',
      v_alloc_currency, p_currency USING ERRCODE = 'P0014';
  END IF;

  -- Serialise on the pool row to prevent race conditions.
  SELECT sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    INTO v_pool_id, v_captured_total, v_released_total, v_reversed_total
    FROM public.smart_save_pools sp
   WHERE sp.user_id = p_user_id AND sp.currency = p_currency
     FOR UPDATE;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  -- Advisory balance check (non-fatal if account not found).
  SELECT a.balance_minor INTO v_account_balance
    FROM public.accounts a
   WHERE a.id = v_txn_account_id AND a.user_id = p_user_id AND a.deleted_at IS NULL;
  IF FOUND AND (v_confirmed + p_contribution_minor > v_account_balance) THEN
    RAISE EXCEPTION 'contribution would exceed account balance (over-reservation)'
      USING ERRCODE = 'P0007';
  END IF;

  -- Restore the allocation to confirmed with the (possibly updated) amount.
  UPDATE public.smart_save_allocations
     SET status             = 'confirmed',
         contribution_minor = p_contribution_minor,
         config_snapshot    = p_config_snapshot
   WHERE id = v_allocation_id;

  -- Pool: add the new contribution to the captured bucket only.
  UPDATE public.smart_save_pools
     SET total_captured_minor = total_captured_minor + p_contribution_minor
   WHERE id = v_pool_id;

  -- Append event.
  INSERT INTO public.smart_save_events
    (user_id, currency, event_type, allocation_id, amount_minor, metadata, idempotency_key)
  VALUES
    (p_user_id, p_currency, 'recaptured', v_allocation_id, p_contribution_minor,
     jsonb_build_object(
       'transactionId',       p_transaction_id::text,
       'accountId',           v_txn_account_id::text,
       'amountMinor',         p_contribution_minor,
       'previousAmountMinor', v_old_contribution
     ),
     p_idempotency_key)
  RETURNING id INTO v_event_id;

  RETURN jsonb_build_object('allocation_id', v_allocation_id, 'idempotent', false, 'status', 'confirmed');
END;
$$;

REVOKE EXECUTE ON FUNCTION public.capture_smart_save(uuid, uuid, bigint, jsonb, char, uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.capture_smart_save(uuid, uuid, bigint, jsonb, char, uuid, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.recapture_smart_save(uuid, uuid, bigint, jsonb, char, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.recapture_smart_save(uuid, uuid, bigint, jsonb, char, text)
  TO authenticated, service_role;
