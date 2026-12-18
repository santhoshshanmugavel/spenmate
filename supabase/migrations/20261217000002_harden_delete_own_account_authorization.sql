-- Account deletion authorization hardening.
--
-- delete_own_account(uuid) compared p_user_id <> auth.uid(). When auth.uid()
-- is NULL (for example an MCP/service-role session with no user JWT) that
-- comparison evaluates to NULL, so the guard did not raise and an arbitrary
-- user id could be deleted. The guard is now explicitly NULL-safe and
-- ownership is compared with IS DISTINCT FROM.
--
-- EXECUTE is revoked from service_role: the only legitimate caller is the
-- authenticated user deleting their own account (packages/domain/application/
-- src/commands/deleteAccount.ts uses the user RLS client). No background or
-- MCP caller exists in the repository.
--
-- Function owner (postgres), SECURITY DEFINER and
-- search_path = public, pg_temp are preserved; the body is unchanged apart
-- from the guard.
--
-- Rollback (REQUIRES AUTHORIZATION -- it reopens the vulnerability):
--   recreate the function from 20261130000004_smart_save_account_lifecycle.sql
--   and: grant execute on function public.delete_own_account(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.delete_own_account(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Fail closed: a NULL identity (for example service_role without a user
  -- JWT) never authorizes deletion, and a caller may only delete their own
  -- account.
  IF auth.uid() IS NULL OR p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  -- Activate account-deletion gate so smart_save_events_immutable allows DELETE.
  PERFORM set_config('spencare.account_deletion', 'true', true);

  -- 1. ai_messages must precede ai_conversations
  DELETE FROM ai_messages
    WHERE conversation_id IN (
      SELECT id FROM ai_conversations WHERE user_id = p_user_id
    );

  -- 2. Break the circular FK pair so both sides can be deleted independently
  UPDATE transactions     SET bill_prediction_id      = null WHERE user_id = p_user_id;
  UPDATE bill_predictions SET matched_transaction_id  = null WHERE user_id = p_user_id;

  -- 3. planned_commitment_occurrences refs transactions.id (NO ACTION)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'planned_commitment_occurrences'
  ) THEN
    DELETE FROM planned_commitment_occurrences WHERE user_id = p_user_id;
  END IF;

  -- 4. Smart Save tables -- local-only; guarded for production
  --    Order: config_accounts (explicit, before CASCADE fires) → outbox → events
  --           → allocations/exclusions → configs → pools
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'smart_save_outbox'
  ) THEN
    -- smart_save_config_accounts: explicit delete before configs CASCADE fires.
    IF EXISTS (
      SELECT FROM pg_tables
      WHERE schemaname = 'public' AND tablename = 'smart_save_config_accounts'
    ) THEN
      DELETE FROM smart_save_config_accounts
       WHERE config_id IN (
         SELECT id FROM smart_save_configs WHERE user_id = p_user_id
       );
    END IF;

    DELETE FROM smart_save_outbox      WHERE user_id = p_user_id;
    DELETE FROM smart_save_events      WHERE user_id = p_user_id;
    DELETE FROM smart_save_allocations WHERE user_id = p_user_id;
    DELETE FROM smart_save_exclusions  WHERE user_id = p_user_id;
    DELETE FROM smart_save_configs     WHERE user_id = p_user_id;
    DELETE FROM smart_save_pools       WHERE user_id = p_user_id;
  END IF;

  -- 5. Standard Phase 20 tables
  DELETE FROM bill_predictions           WHERE user_id = p_user_id;
  DELETE FROM import_staged_transactions WHERE user_id = p_user_id;
  DELETE FROM gmail_financial_candidates WHERE user_id = p_user_id;
  DELETE FROM transactions               WHERE user_id = p_user_id;

  -- 6. EPFO tables (production-only)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'epfo_reconciliation_matches'
  ) THEN
    DELETE FROM epfo_reconciliation_matches WHERE user_id = p_user_id;
    DELETE FROM epfo_withdrawal_plans       WHERE user_id = p_user_id;
    DELETE FROM epfo_ledger_entries         WHERE user_id = p_user_id;
    DELETE FROM epfo_employments            WHERE user_id = p_user_id;
    DELETE FROM epfo_contribution_profiles  WHERE user_id = p_user_id;
  END IF;

  -- 7. ai_conversations, import_batches
  DELETE FROM ai_conversations WHERE user_id = p_user_id;
  DELETE FROM import_batches   WHERE user_id = p_user_id;

  -- 8. financial_plan_* (production-only)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'financial_plan_items'
  ) THEN
    DELETE FROM financial_plan_items       WHERE user_id = p_user_id;
    DELETE FROM financial_plan_goals       WHERE user_id = p_user_id;
    DELETE FROM financial_plan_commitments WHERE user_id = p_user_id;
    DELETE FROM financial_plan_accounts    WHERE user_id = p_user_id;
    DELETE FROM financial_plans            WHERE user_id = p_user_id;
  END IF;

  -- 9. planned_commitments (production-only)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'planned_commitments'
  ) THEN
    DELETE FROM planned_commitments WHERE user_id = p_user_id;
  END IF;

  -- 10. loans (production-only)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'loans'
  ) THEN
    DELETE FROM loans WHERE user_id = p_user_id;
  END IF;

  -- 11. oauth_authorization_codes (production-only)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'oauth_authorization_codes'
  ) THEN
    DELETE FROM oauth_authorization_codes WHERE user_id = p_user_id;
  END IF;

  -- 12. credit_card_payment_sources (production-only) -- RESTRICT on accounts(id)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'credit_card_payment_sources'
  ) THEN
    DELETE FROM credit_card_payment_sources
      WHERE payment_account_id IN (
        SELECT id FROM accounts WHERE user_id = p_user_id
      );
  END IF;

  -- 13. Phase 20 remainder
  DELETE FROM bill_definitions           WHERE user_id = p_user_id;
  DELETE FROM goals                      WHERE user_id = p_user_id;
  DELETE FROM budgets                    WHERE user_id = p_user_id;
  DELETE FROM mcp_sessions               WHERE user_id = p_user_id;
  DELETE FROM pending_confirmations      WHERE user_id = p_user_id;
  DELETE FROM ai_provider_credentials   WHERE user_id = p_user_id;
  DELETE FROM gmail_connections          WHERE user_id = p_user_id;
  DELETE FROM notifications              WHERE user_id = p_user_id;
  DELETE FROM audit_log                  WHERE user_id = p_user_id;
  DELETE FROM accounts                   WHERE user_id = p_user_id;
  DELETE FROM categories                 WHERE user_id = p_user_id;
  DELETE FROM security_settings          WHERE user_id = p_user_id;
  DELETE FROM profiles                   WHERE user_id = p_user_id;

  -- 14. Cascade-delete auth.users row (invalidates sessions; CASCADE tables auto-cleaned).
  DELETE FROM auth.users WHERE id = p_user_id;
END;
$function$;

revoke execute on function public.delete_own_account(uuid) from public, anon, service_role;
grant execute on function public.delete_own_account(uuid) to authenticated;
