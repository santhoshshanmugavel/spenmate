-- C: Extend account lifecycle RPCs to handle smart_save_config_accounts.
--
-- archive_account: when an account is archived it can no longer contribute to
--   Smart Save, so remove it from all Smart Save configs. The trigger in
--   Migration B blocks re-adding an archived account.
--
-- delete_own_account: adds smart_save_config_accounts to the Smart Save cleanup
--   block (step 4). ON DELETE CASCADE from smart_save_configs would handle it
--   automatically, but explicit delete is clearer and safer.

-- ── archive_account ───────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.archive_account(
  p_user_id  uuid,
  p_account_id uuid,
  p_actor audit_actor DEFAULT 'web'
)
RETURNS public.accounts
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_account public.accounts;
BEGIN
  IF p_user_id <> auth.uid() THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  SELECT * INTO v_account FROM public.accounts
    WHERE id = p_account_id AND user_id = p_user_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'account_not_found';
  END IF;
  IF v_account.is_archived THEN
    RAISE EXCEPTION 'account_already_archived';
  END IF;

  -- Remove from Smart Save selected accounts before archiving.
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'smart_save_config_accounts'
  ) THEN
    DELETE FROM public.smart_save_config_accounts
     WHERE account_id = p_account_id
       AND config_id IN (
         SELECT id FROM public.smart_save_configs WHERE user_id = p_user_id
       );
  END IF;

  UPDATE public.accounts
     SET is_archived = true
   WHERE id = p_account_id
  RETURNING * INTO v_account;

  INSERT INTO public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  VALUES (
    p_user_id,
    p_actor,
    'archive_account',
    'account',
    p_account_id,
    jsonb_build_object('is_archived', false),
    jsonb_build_object('is_archived', true, 'balance_minor', v_account.balance_minor)
  );

  RETURN v_account;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.archive_account(uuid, uuid, public.audit_actor) FROM public, anon;
GRANT  EXECUTE ON FUNCTION public.archive_account(uuid, uuid, public.audit_actor) TO authenticated, service_role;

-- ── delete_own_account ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.delete_own_account(p_user_id uuid)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_user_id <> auth.uid() THEN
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
$$;

REVOKE EXECUTE ON FUNCTION public.delete_own_account(uuid) FROM public, anon;
GRANT  EXECUTE ON FUNCTION public.delete_own_account(uuid) TO authenticated;
