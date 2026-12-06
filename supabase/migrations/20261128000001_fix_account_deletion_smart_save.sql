-- Spencare -- Fix account deletion for all tables added after Phase 20.
--
-- ROOT CAUSE (confirmed by FK audit 2026-11-28):
--
--   delete_own_account was written in Phase 20 (2026-09-05).
--   Two subsequent migrations added tables that block it:
--
--   Production-only (20261119164755) added:
--     planned_commitment_occurrences.matched_transaction_id -> transactions(id)   NO ACTION
--     credit_card_payment_sources.payment_account_id       -> accounts(id)        RESTRICT  ← first to fire
--     epfo_*.account_id                                    -> accounts(id)        NO ACTION
--     loans.*.account_id                                   -> accounts(id)        NO ACTION
--     planned_commitments.*.account_id/category_id/...     -> accounts/categories NO ACTION
--     financial_plan_items.category_id                     -> categories(id)      NO ACTION
--     financial_plan_items.commitment_id                   -> planned_commitments NO ACTION
--     (+ many user_id -> auth.users NO ACTION on every new table)
--
--   Local-only (20261122000001) added:
--     smart_save_allocations.source_transaction_id -> transactions(id)            NO ACTION
--     smart_save_exclusions.transaction_id         -> transactions(id)            NO ACTION
--     smart_save_events has an append-only trigger blocking DELETE
--
--   The function tries to delete transactions and accounts while rows in the
--   above tables still reference them -- Postgres raises a FK violation, the
--   EXCEPTION block in deleteAccount.ts catches it, and the user sees
--   "Couldn't delete your account. Try again or contact support."
--
-- FIX:
--
--   Part A -- Extend smart_save_events_immutable so the append-only trigger
--   allows deletion when spencare.account_deletion GUC is set.  Harmless in
--   production where smart_save_events does not yet exist.
--
--   Part B -- Recreate delete_own_account with every table in correct FK
--   dependency order.  Tables that exist only in one environment are wrapped
--   in IF EXISTS (pg_tables) guards so the function works in both local and
--   production without schema changes.
--
--   Deletion order rationale:
--     1. ai_messages                   -- child of ai_conversations
--     2. break circular FKs            -- transactions <-> bill_predictions
--     3. planned_commitment_occurrences -- refs transactions (must precede step 4)
--     4. smart_save_* (guarded)        -- allocations/exclusions ref transactions
--     5. bill_predictions, staged, gmail_financial_candidates, transactions
--     6. epfo_* in FK order (guarded)  -- must follow transactions; precede accounts
--     7. ai_conversations, import_batches
--     8. financial_plan_* (guarded)    -- items ref planned_commitments+categories
--     9. planned_commitments (guarded) -- refs bill_definitions, accounts, categories
--    10. loans (guarded)               -- refs accounts
--    11. oauth_authorization_codes (guarded)
--    12. credit_card_payment_sources RESTRICT (guarded) -- must precede accounts
--    13. Phase 20 remainder: bill_definitions, goals, budgets, ..., accounts,
--        categories, security_settings, profiles
--    14. auth.users                    -- Supabase cascades clean the rest

-- ── Part A: allow smart_save_events deletion during account deletion ─────────

create or replace function smart_save_events_immutable()
  returns trigger language plpgsql
  set search_path = public, pg_temp
as $$
begin
  -- Allow deletion only within delete_own_account (SECURITY DEFINER,
  -- transaction-local GUC set immediately after the ownership check).
  if current_setting('spencare.account_deletion', true) = 'true' then
    return old;
  end if;
  raise exception 'smart_save_events is append-only: no updates or deletes permitted'
    using errcode = 'P0001';
end;
$$;

-- ── Part B: recreate delete_own_account covering all environments ─────────────

create or replace function delete_own_account(p_user_id uuid)
  returns void
  language plpgsql
  security definer
  set search_path = public, pg_temp
as $$
begin
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;

  -- Activate account-deletion gate so smart_save_events_immutable allows DELETE.
  -- set_config third arg = true → local to this transaction, never leaks.
  perform set_config('spencare.account_deletion', 'true', true);

  -- 1. ai_messages must precede ai_conversations
  delete from ai_messages
    where conversation_id in (
      select id from ai_conversations where user_id = p_user_id
    );

  -- 2. Break the circular FK pair so both sides can be deleted independently
  update transactions     set bill_prediction_id      = null where user_id = p_user_id;
  update bill_predictions set matched_transaction_id  = null where user_id = p_user_id;

  -- 3. planned_commitment_occurrences refs transactions.id (NO ACTION)
  --    Guard: table is production-only; not yet in local schema
  if exists (
    select from pg_tables
    where schemaname = 'public' and tablename = 'planned_commitment_occurrences'
  ) then
    delete from planned_commitment_occurrences where user_id = p_user_id;
  end if;

  -- 4. Smart Save tables (Phase MP13) -- local-only; guarded for production
  --    Order: outbox → events (gate opened above) → allocations/exclusions
  --           (the FK blockers on transactions) → configs/pools
  if exists (
    select from pg_tables
    where schemaname = 'public' and tablename = 'smart_save_outbox'
  ) then
    delete from smart_save_outbox      where user_id = p_user_id;
    delete from smart_save_events      where user_id = p_user_id;
    delete from smart_save_allocations where user_id = p_user_id;
    delete from smart_save_exclusions  where user_id = p_user_id;
    delete from smart_save_configs     where user_id = p_user_id;
    delete from smart_save_pools       where user_id = p_user_id;
  end if;

  -- 5. Standard Phase 20 tables that must precede or accompany transactions
  delete from bill_predictions           where user_id = p_user_id;
  delete from import_staged_transactions where user_id = p_user_id;
  delete from gmail_financial_candidates where user_id = p_user_id;
  delete from transactions               where user_id = p_user_id;

  -- 6. EPFO tables (production-only) -- must follow transactions delete
  --    (transactions.epfo_ledger_entry_id refs epfo_ledger_entries);
  --    internal order: matches/plans → ledger_entries → employments → profiles
  --    all must precede accounts delete
  if exists (
    select from pg_tables
    where schemaname = 'public' and tablename = 'epfo_reconciliation_matches'
  ) then
    delete from epfo_reconciliation_matches where user_id = p_user_id;
    delete from epfo_withdrawal_plans       where user_id = p_user_id;
    delete from epfo_ledger_entries         where user_id = p_user_id;
    delete from epfo_employments            where user_id = p_user_id;
    delete from epfo_contribution_profiles  where user_id = p_user_id;
  end if;

  -- 7. ai_conversations safe now; import_batches safe after epfo_ledger_entries cleared
  delete from ai_conversations where user_id = p_user_id;
  delete from import_batches   where user_id = p_user_id;

  -- 8. financial_plan_* (production-only) -- items refs planned_commitments and
  --    categories, so all must precede steps 9 and the Phase 20 category delete
  if exists (
    select from pg_tables
    where schemaname = 'public' and tablename = 'financial_plan_items'
  ) then
    delete from financial_plan_items       where user_id = p_user_id;
    delete from financial_plan_goals       where user_id = p_user_id;
    delete from financial_plan_commitments where user_id = p_user_id;
    delete from financial_plan_accounts    where user_id = p_user_id;
    delete from financial_plans            where user_id = p_user_id;
  end if;

  -- 9. planned_commitments (production-only) -- refs bill_definitions, accounts,
  --    categories; must precede all three
  if exists (
    select from pg_tables
    where schemaname = 'public' and tablename = 'planned_commitments'
  ) then
    delete from planned_commitments where user_id = p_user_id;
  end if;

  -- 10. loans (production-only) -- refs accounts; must precede accounts delete
  if exists (
    select from pg_tables
    where schemaname = 'public' and tablename = 'loans'
  ) then
    delete from loans where user_id = p_user_id;
  end if;

  -- 11. oauth_authorization_codes (production-only) -- refs auth.users NO ACTION
  if exists (
    select from pg_tables
    where schemaname = 'public' and tablename = 'oauth_authorization_codes'
  ) then
    delete from oauth_authorization_codes where user_id = p_user_id;
  end if;

  -- 12. credit_card_payment_sources (production-only) -- RESTRICT on accounts(id);
  --    no direct user_id column so join through accounts
  if exists (
    select from pg_tables
    where schemaname = 'public' and tablename = 'credit_card_payment_sources'
  ) then
    delete from credit_card_payment_sources
      where payment_account_id in (
        select id from accounts where user_id = p_user_id
      );
  end if;

  -- 13. Phase 20 remainder (unchanged from original)
  delete from bill_definitions           where user_id = p_user_id;
  delete from goals                      where user_id = p_user_id;
  delete from budgets                    where user_id = p_user_id;
  delete from mcp_sessions               where user_id = p_user_id;
  delete from pending_confirmations      where user_id = p_user_id;
  delete from ai_provider_credentials   where user_id = p_user_id;
  delete from gmail_connections          where user_id = p_user_id;
  delete from notifications              where user_id = p_user_id;
  delete from audit_log                  where user_id = p_user_id;
  delete from accounts                   where user_id = p_user_id;
  delete from categories                 where user_id = p_user_id;
  delete from security_settings          where user_id = p_user_id;
  delete from profiles                   where user_id = p_user_id;

  -- 14. Deleting the auth.users row invalidates every session and refresh token.
  --    Tables with ON DELETE CASCADE (goal_contribution_plans, capture_events,
  --    capture_candidates, spensa_attachments, device_registrations,
  --    mobile_mfa_challenges, mobile_idempotency_keys, vehicles, vehicle_*,
  --    notification_preferences, channel_connections, telegram_link_tokens,
  --    notification_alert_state, cc_* billing tables, and any future CASCADE
  --    table) are cleaned up automatically by Postgres at this point.
  delete from auth.users where id = p_user_id;
end;
$$;

-- Re-apply the same grants the original Phase 20 migration set.
revoke execute on function delete_own_account(uuid) from public, anon;
grant  execute on function delete_own_account(uuid) to authenticated;
