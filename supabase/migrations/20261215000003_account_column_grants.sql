-- Phase H Security Baseline:
-- Restrict authenticated role to metadata-only columns on the accounts table.
-- Financial fields (balance_minor, credit_limit_minor, credit_used_minor, market_value_minor,
-- market_value_as_of) are blocked for direct UPDATE by authenticated clients.
-- They must be mutated exclusively through the SECURITY DEFINER RPCs created in
-- migration 20261215000002.
--
-- This migration MUST run AFTER 20261215000001 (confirm_command updateAccount restriction)
-- and AFTER 20261215000002 (financial mutation RPCs) are applied. The column grants
-- are only safe once every legitimate writer has an authorized path.
--
-- Rollback: GRANT UPDATE ON public.accounts TO authenticated;

-- -------------------------------------------------------------------------
-- A. Revoke broad table-level UPDATE; grant only approved metadata columns
-- -------------------------------------------------------------------------
REVOKE UPDATE ON public.accounts FROM authenticated;

GRANT UPDATE(
  name,
  statement_close_day,
  payment_due_day,
  due_date_relationship
) ON public.accounts TO authenticated;

-- anon should never UPDATE accounts at all (belt-and-suspenders; RLS already blocks it)
REVOKE UPDATE ON public.accounts FROM anon;

-- -------------------------------------------------------------------------
-- B. Grant EXECUTE on the financial mutation RPCs
-- -------------------------------------------------------------------------
GRANT EXECUTE ON FUNCTION public.correct_account_balance(uuid, uuid, bigint, audit_actor)
  TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.update_credit_used(uuid, uuid, bigint, audit_actor)
  TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.update_standalone_credit_limit(uuid, uuid, bigint, audit_actor)
  TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.update_investment_market_value(uuid, uuid, bigint, audit_actor)
  TO authenticated, service_role;
