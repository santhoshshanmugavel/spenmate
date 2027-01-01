-- confirm_mcp_command_service: MCP in-chat proposal execution.
--
-- CONTEXT
-- -------
-- The MCP server runs as service_role and cannot satisfy the auth.uid()
-- ownership check in confirm_command_pre_refund / confirm_itemized_transaction
-- / confirm_refund_transaction_delete.  The web approval page worked around
-- this by using the user's own authenticated Supabase session (auth.uid() set
-- from the user JWT).  This function provides a parallel, narrow path:
-- service_role may confirm an MCP-originated proposal by supplying the
-- MCP session ID (binding the call to an authenticated, non-revoked session)
-- and having ownership validated against the mcp_sessions table.
--
-- SECURITY MODEL
-- --------------
-- 1. GRANT EXECUTE TO service_role ONLY -- anon, authenticated, public are
--    all revoked.  No user-facing surface can call this function.
-- 2. The MCP session is validated: session must exist, belong to p_user_id,
--    not be revoked, and not be expired.  This ties the call to a real,
--    authenticated MCP connection.
-- 3. The pending confirmation must have source='mcp' and user_id=p_user_id.
--    A web- or Spensa-originated proposal cannot be confirmed here.
-- 4. auth.uid() is injected via set_config for the duration of the
--    transaction so the downstream SECURITY DEFINER execution functions
--    (confirm_command_pre_refund, confirm_itemized_transaction,
--    confirm_refund_transaction_delete) pass their own ownership checks.
--    The injected value is p_user_id, which was validated against
--    mcp_sessions above -- not a caller-supplied claim.
-- 5. All existing command-type restrictions in the downstream functions are
--    preserved: MCP-source transfers require the dedicated transfer approval
--    path; updatePrivacyMode/updateProfile source=mcp is blocked.
-- 6. Budget mutations are blocked at the application layer (TypeScript) via
--    confirmMcpPendingCommand -- not duplicated here, because that block is
--    already enforced before this function is ever called.
--
-- ROUTING
-- -------
-- Mirrors callConfirmCommand's routing in packages/domain/infra:
--   createItemizedTransaction            → confirm_itemized_transaction
--   deleteTransaction (refund_event_id)  → confirm_refund_transaction_delete
--   deleteTransaction (is_itemized)      → confirm_itemized_transaction
--   updateTransaction (items in payload) → confirm_itemized_transaction
--   everything else                      → confirm_command_pre_refund
--
-- ROLLBACK
-- --------
-- DROP FUNCTION IF EXISTS public.confirm_mcp_command_service(uuid, uuid, uuid, audit_actor);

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

  -- 2. Validate confirmation is MCP-source and belongs to this user.
  SELECT * INTO v_confirmation FROM public.pending_confirmations
    WHERE id      = p_confirmation_id
      AND user_id = p_user_id
      AND source  = 'mcp';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'confirmation_not_found';
  END IF;

  -- 3. Inject auth.uid() for downstream functions (transaction-local).
  --    auth.uid() reads request.jwt.claim.sub; this mirrors how Supabase
  --    populates it from a real user JWT.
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

-- Restrict to service_role only.
REVOKE ALL ON FUNCTION public.confirm_mcp_command_service(uuid, uuid, uuid, audit_actor)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_mcp_command_service(uuid, uuid, uuid, audit_actor)
  TO service_role;
