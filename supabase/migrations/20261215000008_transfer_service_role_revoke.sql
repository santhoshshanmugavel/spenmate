-- Phase E4 1B.6: revoke direct service-role EXECUTE on public.transfer(...).
--
-- Why: transfer is SECURITY DEFINER (owner postgres) and its body only rejects a
-- user mismatch when auth.uid() is non-null. A service-role caller (auth.uid() =
-- NULL) could therefore move money for an arbitrary p_user_id, bypassing the
-- mcp_transfer_approvals approval boundary.
--
-- Why the legitimate paths keep working:
--   * Web transfer flow: packages/domain/application/src/commands/transactions.ts
--     calls callTransfer via the user-scoped client -> authenticated role (kept).
--   * confirm_command / confirm_approved_mcp_transfer are SECURITY DEFINER owned by
--     postgres; the nested public.transfer() call runs as the owner and is not
--     affected by revoking a grant from service_role.
--
-- Rollback: grant execute on function public.transfer(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor) to service_role;

revoke execute on function public.transfer(uuid, uuid, uuid, bigint, timestamptz, text, audit_actor)
  from service_role;
