-- confirm_mcp_command_service hardening.
--
-- F4: Add status='pending' to the confirmation lookup so the function
--     early-exits on already-confirmed/cancelled proposals before doing
--     any additional DB reads (transaction lookup for routing decisions).
--     The downstream FOR UPDATE + status check remains the authoritative
--     single-use gate; this is defense-in-depth that avoids leaking
--     transaction existence for replay attempts.
--
-- Budget mutations (createBudget, updateBudget, deleteBudget,
-- deleteBudgetAndUpcoming) are intentionally NOT blocked here because
-- the application layer (confirmMcpPendingCommand) now allows them after
-- the authorize-then-execute path is verified. The DB-level block from
-- the design notes (F5) would undo that enablement, so it is omitted.
--
-- ROLLBACK
-- --------
-- Re-apply 20270101000003_confirm_mcp_command_service.sql (replaces this).

CREATE OR REPLACE FUNCTION public.confirm_mcp_command_service(
  p_user_id         uuid,
  p_session_id      uuid,
  p_confirmation_id uuid,
  p_actor           audit_actor DEFAULT 'spensa'::audit_actor
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_confirmation public.pending_confirmations;
  v_payload      jsonb;
  v_transaction  public.transactions;
  v_use_itemized boolean := false;
BEGIN
  -- 1. Validate active MCP session ownership.
  PERFORM 1 FROM public.mcp_sessions
    WHERE id          = p_session_id
      AND user_id     = p_user_id
      AND revoked_at  IS NULL
      AND (expires_at IS NULL OR expires_at > now());
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  -- 2. Validate confirmation is MCP-source, pending, and belongs to this user.
  --    F4: added status = 'pending' to avoid unnecessary downstream reads
  --    for already-completed proposals.
  SELECT * INTO v_confirmation FROM public.pending_confirmations
    WHERE id      = p_confirmation_id
      AND user_id = p_user_id
      AND source  = 'mcp'
      AND status  = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'confirmation_not_found';
  END IF;

  -- 3. Inject auth.uid() for downstream functions (transaction-local).
  PERFORM set_config('request.jwt.claim.sub', p_user_id::text, true);

  -- 4. Route to the correct executor, mirroring callConfirmCommand's logic.
  v_payload := v_confirmation.payload;

  IF v_confirmation.command_type = 'createItemizedTransaction' THEN
    v_use_itemized := true;

  ELSIF v_confirmation.command_type = 'updateTransaction'
      AND jsonb_typeof(v_payload->'items') = 'array' THEN
    v_use_itemized := true;

  ELSIF v_confirmation.command_type = 'deleteTransaction'
      AND (v_payload->>'transactionId') IS NOT NULL THEN
    SELECT * INTO v_transaction FROM public.transactions
      WHERE id         = (v_payload->>'transactionId')::uuid
        AND user_id    = p_user_id
        AND deleted_at IS NULL;
    IF FOUND THEN
      IF v_transaction.refund_event_id IS NOT NULL THEN
        RETURN public.confirm_refund_transaction_delete(
          p_user_id, p_confirmation_id, p_actor
        );
      END IF;
      v_use_itemized := v_transaction.is_itemized
                     OR v_transaction.refund_of_item_id IS NOT NULL;
    END IF;
  END IF;

  IF v_use_itemized THEN
    RETURN public.confirm_itemized_transaction(p_user_id, p_confirmation_id, p_actor);
  ELSE
    RETURN public.confirm_command_pre_refund(p_user_id, p_confirmation_id, p_actor);
  END IF;
END;
$$;

-- Preserve service_role-only grant.
REVOKE ALL ON FUNCTION public.confirm_mcp_command_service(uuid, uuid, uuid, audit_actor)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_mcp_command_service(uuid, uuid, uuid, audit_actor)
  TO service_role;
