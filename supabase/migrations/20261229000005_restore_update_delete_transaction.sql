-- Restore update_transaction and delete_transaction after itemized_fixture_schema.sql
-- accidentally replaced them with stubs.
--
-- Root cause: itemized_fixture_schema.sql is a fixture file for isolated/standalone
-- test DBs. After migration 20261211000005 made it idempotency-safe (DDL IF NOT EXISTS
-- wrappers), the file now runs fully against the shared dev DB, including its
-- CREATE OR REPLACE FUNCTION stubs which replace the real guarded wrappers.
--
-- This migration restores the correct implementations from 20261211000005:
--   - update_transaction: auth guard + itemized gate + delegates to legacy guarded RPC
--   - delete_transaction: auth guard + itemized gate + delegates to legacy guarded RPC

CREATE OR REPLACE FUNCTION public.update_transaction(
  p_user_id uuid, p_transaction_id uuid, p_account_id uuid, p_amount_minor bigint,
  p_category_id uuid, p_occurred_at timestamptz, p_item_name text DEFAULT NULL,
  p_merchant text DEFAULT NULL, p_description text DEFAULT NULL,
  p_actor audit_actor DEFAULT 'web'
) RETURNS public.transactions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_txn public.transactions;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_user_id
     AND current_setting('role', true) <> 'service_role' THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  SELECT * INTO v_txn FROM public.transactions
    WHERE id = p_transaction_id AND user_id = p_user_id AND deleted_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'transaction_not_found'; END IF;
  IF v_txn.is_itemized OR v_txn.refund_of_item_id IS NOT NULL THEN
    RAISE EXCEPTION 'itemized_transaction_requires_specialized_rpc';
  END IF;
  RETURN public.update_transaction_legacy_itemized_guarded(
    p_user_id, p_transaction_id, p_account_id, p_amount_minor, p_category_id,
    p_occurred_at, p_item_name, p_merchant, p_description, p_actor
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_transaction(
  p_user_id uuid, p_transaction_id uuid, p_actor audit_actor DEFAULT 'web'
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_txn public.transactions;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_user_id
     AND current_setting('role', true) <> 'service_role' THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  SELECT * INTO v_txn FROM public.transactions
    WHERE id = p_transaction_id AND user_id = p_user_id AND deleted_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'transaction_not_found'; END IF;
  IF v_txn.is_itemized OR v_txn.refund_of_item_id IS NOT NULL THEN
    RAISE EXCEPTION 'itemized_transaction_requires_specialized_rpc';
  END IF;
  PERFORM public.delete_transaction_legacy_itemized_guarded(p_user_id, p_transaction_id, p_actor);
END;
$$;

-- Grants preserved from 20261211000005.
REVOKE EXECUTE ON FUNCTION public.update_transaction(uuid, uuid, uuid, bigint, uuid, timestamptz, text, text, text, audit_actor) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.update_transaction(uuid, uuid, uuid, bigint, uuid, timestamptz, text, text, text, audit_actor) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.delete_transaction(uuid, uuid, audit_actor) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.delete_transaction(uuid, uuid, audit_actor) TO authenticated, service_role;

-- Rollback:
--   DROP FUNCTION IF EXISTS public.update_transaction(uuid, uuid, uuid, bigint, uuid, timestamptz, text, text, text, audit_actor);
--   DROP FUNCTION IF EXISTS public.delete_transaction(uuid, uuid, audit_actor);
--   (Then re-apply 20261211000005 to restore originals.)
