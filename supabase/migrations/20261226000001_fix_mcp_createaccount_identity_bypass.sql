-- Fix: MCP/Spensa-proposed account creation bypasses the mandatory
-- institution/last4 identity contract for bank and credit_card accounts.
--
-- Root cause: confirm_command_pre_refund()'s 'createAccount' branch never
-- read v_payload->>'institution' / v_payload->>'last4' and never inserted
-- them, so every account created through confirm_command (the shared path
-- for the stdio MCP server and the remote /api/mcp HTTP endpoint) silently
-- got institution=NULL, last4=NULL regardless of what was proposed. This
-- bypassed the TS-layer validation in createBankAccountSchema /
-- createCreditCardAccountSchema (packages/validation/src/accounts.ts),
-- which only runs on the web/PWA path (direct authenticated-client insert
-- in packages/domain/infra/src/accountsRepo.ts) — that path is unaffected.
--
-- This migration:
--   1. CREATE OR REPLACE FUNCTION public.confirm_command_pre_refund — every
--      branch is byte-for-byte identical to the current production body
--      (pulled live via pg_get_functiondef) EXCEPT the 'createAccount'
--      branch, which now validates institution/last4 for bank and
--      credit_card types (mirroring the TS schema at HEAD) before
--      inserting, and stores both columns.
--   2. Adds a BEFORE INSERT OR UPDATE trigger on accounts as a second,
--      independent enforcement layer (defense-in-depth against any future
--      write path, including direct PostgREST, that forgets this rule).
--      A plain CHECK constraint was considered and rejected: Postgres
--      CHECK constraints re-validate the full row on every INSERT or
--      UPDATE regardless of which columns changed, so a CHECK here would
--      make the ~25 existing legacy bank/credit_card rows (NULL
--      institution/last4) permanently un-updatable the moment anyone
--      edited them for an unrelated reason (name, due date, etc.) — the
--      edit would re-trigger the same NULL-identity failure. The trigger
--      function instead only blocks an INSERT with missing/malformed
--      identity, or an UPDATE that would make a previously-complete
--      identity incomplete; it never blocks an update to an
--      already-incomplete (grandfathered) row. See the function body
--      below for the exact rule.
--
-- IMPORTANT — do not apply this migration to any shared environment
-- (including local dev) yet. As of this writing, the working tree has a
-- separate, unrelated, uncommitted change to the web Add Account form and
-- packages/validation/src/accounts.ts that makes institution/last4
-- optional for bank/credit_card — a documented apply-order dependency, not
-- something this migration should work around. Until that regression is
-- resolved and institution/last4 are mandatory again on the web path, the
-- INSERT side of the trigger below would reject ordinary website bank/
-- credit_card account creation. Apply only after that's fixed (see the
-- Code Reviewer finding referenced in this task's engagement log).
--
-- Rollback:
--   -- restore the prior confirm_command_pre_refund body from
--   -- supabase/migrations/20261215000007_confirm_command_authenticated_only.sql's
--   -- lineage (or re-apply the pre-image captured by this migration's own
--   -- CREATE OR REPLACE — Postgres does not version function bodies, so the
--   -- previous definition must be restored from this comment / source control).
--   DROP TRIGGER IF EXISTS enforce_account_identity_contract_on_account ON public.accounts;
--   DROP FUNCTION IF EXISTS public.enforce_account_identity_contract();
--
-- No backfill is performed and none should ever be added here — do not
-- fabricate institution/last4 values for legacy rows.

CREATE OR REPLACE FUNCTION public.confirm_command_pre_refund(p_user_id uuid, p_confirmation_id uuid, p_actor audit_actor DEFAULT 'spensa'::audit_actor)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_confirmation pending_confirmations;
  v_payload jsonb;
  v_txn transactions;
  v_budget budgets;
  v_goal goals;
  v_account accounts;
  v_candidate gmail_financial_candidates;
  v_commitment planned_commitments;
  v_occ planned_commitment_occurrences;
  v_loan loans;
  v_result jsonb;
  -- budget loop vars
  v_period_start date;
  v_period_end date;
  v_months_ahead int;
  v_i int;
  v_cur_start date;
  v_cur_end date;
  v_existing_id uuid;
  v_existing_recurring boolean;
begin
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized';
  end if;

  select * into v_confirmation from pending_confirmations
    where id = p_confirmation_id and user_id = p_user_id
    for update;
  if not found then
    raise exception 'confirmation_not_found';
  end if;

  if v_confirmation.status <> 'pending' then
    raise exception 'confirmation_not_pending';
  end if;

  if now() >= v_confirmation.expires_at then
    update pending_confirmations set status = 'expired' where id = p_confirmation_id;
    return jsonb_build_object('error', 'confirmation_expired');
  end if;

  update pending_confirmations
    set status = 'confirmed', confirmed_at = now()
    where id = p_confirmation_id;

  v_payload := v_confirmation.payload;

  case v_confirmation.command_type

    when 'createTransaction' then
      v_txn := create_transaction(
        p_user_id    => p_user_id,
        p_account_id => (v_payload->>'accountId')::uuid,
        p_type       => (v_payload->>'type')::transaction_type,
        p_amount_minor => (v_payload->>'amountMinor')::bigint,
        p_category_id => (v_payload->>'categoryId')::uuid,
        p_occurred_at => (split_part(v_payload->>'occurredAt', 'T', 1))::date,
        p_item_name  => v_payload->>'itemName',
        p_merchant   => v_payload->>'merchant',
        p_description => v_payload->>'description',
        p_actor      => p_actor
      );
      v_result := to_jsonb(v_txn);

    when 'addContribution' then
      v_txn := add_goal_contribution(
        p_user_id    => p_user_id,
        p_goal_id    => (v_payload->>'goalId')::uuid,
        p_account_id => (v_payload->>'accountId')::uuid,
        p_amount_minor => (v_payload->>'amountMinor')::bigint,
        p_actor      => p_actor
      );
      v_result := to_jsonb(v_txn);

    when 'markBillPaid' then
      v_txn := mark_bill_paid(
        p_user_id      => p_user_id,
        p_prediction_id => (v_payload->>'predictionId')::uuid,
        p_account_id   => (v_payload->>'accountId')::uuid,
        p_category_id  => (v_payload->>'categoryId')::uuid,
        p_amount_minor => (v_payload->>'amountMinor')::bigint,
        p_occurred_at  => (split_part(v_payload->>'occurredAt', 'T', 1))::date,
        p_merchant     => v_payload->>'merchant',
        p_description  => v_payload->>'description',
        p_actor        => p_actor
      );
      v_result := to_jsonb(v_txn);

    when 'createBudget' then
      v_period_start := (v_payload->>'periodStart')::date;
      v_months_ahead := 24;

      if coalesce((v_payload->>'applyToUpcoming')::boolean, false) then
        for v_i in 0..v_months_ahead loop
          v_cur_start := (v_period_start + (v_i || ' months')::interval)::date;
          v_cur_end   := (date_trunc('month', v_cur_start) + interval '1 month' - interval '1 day')::date;

          select id, is_recurring into v_existing_id, v_existing_recurring
            from budgets
            where user_id = p_user_id
              and category_id = (v_payload->>'categoryId')::uuid
              and period_start = v_cur_start
              and deleted_at is null;

          if not found then
            insert into budgets (user_id, category_id, period_start, period_end, amount_minor, is_recurring)
              values (p_user_id, (v_payload->>'categoryId')::uuid, v_cur_start, v_cur_end,
                      (v_payload->>'amountMinor')::bigint, true);
          elsif v_existing_recurring or v_i = 0 then
            update budgets
              set amount_minor = (v_payload->>'amountMinor')::bigint,
                  is_recurring = true,
                  updated_at   = now()
              where id = v_existing_id;
          end if;

          if v_i = 0 then
            select * into v_budget from budgets
              where user_id = p_user_id
                and category_id = (v_payload->>'categoryId')::uuid
                and period_start = v_period_start
                and deleted_at is null;
          end if;
        end loop;
      else
        v_cur_end := (date_trunc('month', v_period_start) + interval '1 month' - interval '1 day')::date;
        insert into budgets (user_id, category_id, period_start, period_end, amount_minor, is_recurring)
          values (p_user_id, (v_payload->>'categoryId')::uuid, v_period_start, v_cur_end,
                  (v_payload->>'amountMinor')::bigint, false)
          returning * into v_budget;
      end if;

      v_result := to_jsonb(v_budget);

    when 'createGoal' then
      insert into goals (user_id, name, target_minor, currency, target_date, icon_emoji, notes)
        values (
          p_user_id,
          v_payload->>'name',
          (v_payload->>'targetMinor')::bigint,
          coalesce(v_payload->>'currency', 'INR'),
          (v_payload->>'targetDate')::date,
          v_payload->>'iconEmoji',
          v_payload->>'notes'
        )
        returning * into v_goal;
      v_result := to_jsonb(v_goal);

    when 'updateTransaction' then
      update transactions
        set
          amount_minor = coalesce((v_payload->>'amountMinor')::bigint, amount_minor),
          category_id  = coalesce((v_payload->>'categoryId')::uuid,    category_id),
          merchant     = coalesce(v_payload->>'merchant',               merchant),
          description  = coalesce(v_payload->>'description',            description),
          occurred_at  = coalesce((split_part(v_payload->>'occurredAt', 'T', 1))::date, occurred_at),
          updated_at   = now()
        where id = (v_payload->>'transactionId')::uuid and user_id = p_user_id
        returning * into v_txn;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_txn);

    when 'deleteTransaction' then
      update transactions
        set deleted_at = now(), updated_at = now()
        where id = (v_payload->>'transactionId')::uuid and user_id = p_user_id and deleted_at is null;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('deleted', true);

    when 'transfer' then
      v_txn := create_transfer(
        p_user_id      => p_user_id,
        p_from_account_id => (v_payload->>'fromAccountId')::uuid,
        p_to_account_id   => (v_payload->>'toAccountId')::uuid,
        p_amount_minor => (v_payload->>'amountMinor')::bigint,
        p_occurred_at  => (split_part(v_payload->>'occurredAt', 'T', 1))::date,
        p_actor        => p_actor
      );
      v_result := to_jsonb(v_txn);

    -- FIXED (Bug 1): removed coalesce(..., 0) from credit_used_minor so it
    -- stays NULL for non-credit-card accounts, satisfying the check constraint.
    -- FIXED (identity bypass): institution/last4 are now read from the
    -- payload, required (type-conditionally) and stored, matching
    -- createBankAccountSchema / createCreditCardAccountSchema.
    when 'createAccount' then
      if (v_payload->>'type')::account_type in ('bank', 'credit_card') then
        if v_payload->>'institution' is null
           or length(btrim(v_payload->>'institution')) = 0
           or length(btrim(v_payload->>'institution')) > 100
           or v_payload->>'last4' is null
           or (v_payload->>'last4') !~ '^[0-9]{4}$'
        then
          raise exception 'invalid_account_identity';
        end if;
      end if;

      insert into accounts (user_id, name, type, currency, balance_minor, credit_limit_minor, credit_used_minor, market_value_minor, institution, last4)
        values (
          p_user_id,
          v_payload->>'name',
          (v_payload->>'type')::account_type,
          coalesce(v_payload->>'currency', 'INR'),
          coalesce((v_payload->>'balanceMinor')::bigint, 0),
          (v_payload->>'creditLimitMinor')::bigint,
          (v_payload->>'creditUsedMinor')::bigint,
          (v_payload->>'marketValueMinor')::bigint,
          v_payload->>'institution',
          v_payload->>'last4'
        )
        returning * into v_account;
      v_result := to_jsonb(v_account);

    when 'updateAccount' then
      if v_payload ?| array['balanceMinor','creditLimitMinor','creditUsedMinor','marketValueMinor'] then
        raise exception 'unsupported_field_in_updateAccount';
      end if;
      update accounts set
        name                  = coalesce(v_payload->>'name',                          name),
        statement_close_day   = coalesce((v_payload->>'statementCloseDay')::smallint, statement_close_day),
        payment_due_day       = coalesce((v_payload->>'paymentDueDay')::smallint,     payment_due_day),
        due_date_relationship = coalesce(v_payload->>'dueDateRelationship',           due_date_relationship),
        updated_at            = now()
      where id = (v_payload->>'accountId')::uuid and user_id = p_user_id
      returning * into v_account;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_account);

    when 'archiveAccount' then
      update accounts
        set is_archived = true, updated_at = now()
        where id = (v_payload->>'accountId')::uuid and user_id = p_user_id;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('archived', true);

    when 'createBill' then
      insert into bill_predictions (user_id, merchant, amount_minor, currency, expected_date, is_estimate, category_id, notes)
        values (
          p_user_id,
          v_payload->>'merchant',
          (v_payload->>'amountMinor')::bigint,
          coalesce(v_payload->>'currency', 'INR'),
          (v_payload->>'expectedDate')::date,
          coalesce((v_payload->>'isEstimate')::boolean, false),
          (v_payload->>'categoryId')::uuid,
          v_payload->>'notes'
        );
      v_result := jsonb_build_object('created', true);

    when 'updateBill' then
      update bill_predictions set
        merchant      = coalesce(v_payload->>'merchant',                    merchant),
        amount_minor  = coalesce((v_payload->>'amountMinor')::bigint,       amount_minor),
        expected_date = coalesce((v_payload->>'expectedDate')::date,        expected_date),
        is_estimate   = coalesce((v_payload->>'isEstimate')::boolean,       is_estimate),
        category_id   = coalesce((v_payload->>'categoryId')::uuid,          category_id),
        notes         = coalesce(v_payload->>'notes',                       notes),
        updated_at    = now()
      where id = (v_payload->>'billId')::uuid and user_id = p_user_id
      returning * into v_txn;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('updated', true);

    -- FIXED (Bug 2): categories has only `icon`, not `icon_emoji` or `color_hex`.
    when 'createCategory' then
      insert into categories (user_id, name, icon)
        values (
          p_user_id,
          v_payload->>'name',
          v_payload->>'icon'
        );
      v_result := jsonb_build_object('created', true);

    -- FIXED (Bug 3): same column fix as createCategory.
    when 'updateCategory' then
      update categories set
        name       = coalesce(v_payload->>'name', name),
        icon       = coalesce(v_payload->>'icon', icon),
        updated_at = now()
      where id = (v_payload->>'categoryId')::uuid and user_id = p_user_id;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('updated', true);

    when 'deleteCategory' then
      delete from categories
        where id = (v_payload->>'categoryId')::uuid and user_id = p_user_id;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('deleted', true);

    when 'updateGoal' then
      update goals set
        name         = coalesce(v_payload->>'name',                    name),
        target_minor = coalesce((v_payload->>'targetMinor')::bigint,   target_minor),
        target_date  = coalesce((v_payload->>'targetDate')::date,      target_date),
        icon_emoji   = coalesce(v_payload->>'iconEmoji',               icon_emoji),
        notes        = coalesce(v_payload->>'notes',                   notes),
        updated_at   = now()
      where id = (v_payload->>'goalId')::uuid and user_id = p_user_id
      returning * into v_goal;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_goal);

    when 'archiveGoal' then
      update goals
        set status = 'archived', updated_at = now()
        where id = (v_payload->>'goalId')::uuid and user_id = p_user_id;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('archived', true);

    when 'withdrawContribution' then
      v_txn := withdraw_goal_contribution(
        p_user_id    => p_user_id,
        p_goal_id    => (v_payload->>'goalId')::uuid,
        p_account_id => (v_payload->>'accountId')::uuid,
        p_amount_minor => (v_payload->>'amountMinor')::bigint,
        p_actor      => p_actor
      );
      v_result := to_jsonb(v_txn);

    when 'updateBudget' then
      select * into v_budget from budgets
        where id = (v_payload->>'budgetId')::uuid and user_id = p_user_id and deleted_at is null;
      if not found then raise exception 'record_not_found'; end if;

      if coalesce((v_payload->>'applyToUpcoming')::boolean, false) then
        v_period_start := v_budget.period_start;
        v_months_ahead := 24;

        for v_i in 0..v_months_ahead loop
          v_cur_start := (v_period_start + (v_i || ' months')::interval)::date;
          v_cur_end   := (date_trunc('month', v_cur_start) + interval '1 month' - interval '1 day')::date;

          select id, is_recurring into v_existing_id, v_existing_recurring
            from budgets
            where user_id = p_user_id
              and category_id = v_budget.category_id
              and period_start = v_cur_start
              and deleted_at is null;

          if not found then
            insert into budgets (user_id, category_id, period_start, period_end, amount_minor, is_recurring)
              values (p_user_id, v_budget.category_id, v_cur_start, v_cur_end,
                      (v_payload->>'amountMinor')::bigint, true);
          elsif v_existing_recurring or v_i = 0 then
            update budgets
              set amount_minor = (v_payload->>'amountMinor')::bigint,
                  is_recurring = true,
                  updated_at   = now()
              where id = v_existing_id;
          end if;
        end loop;

        select * into v_budget from budgets
          where id = (v_payload->>'budgetId')::uuid and user_id = p_user_id;
      else
        update budgets set
          amount_minor = coalesce((v_payload->>'amountMinor')::bigint, amount_minor),
          is_recurring = false,
          updated_at   = now()
        where id = (v_payload->>'budgetId')::uuid and user_id = p_user_id
        returning * into v_budget;
        if not found then raise exception 'record_not_found'; end if;
      end if;

      v_result := to_jsonb(v_budget);

    when 'deleteBudget' then
      update budgets
        set deleted_at = now(), updated_at = now()
        where id = (v_payload->>'budgetId')::uuid and user_id = p_user_id and deleted_at is null;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('deleted', true);

    when 'deleteBudgetAndUpcoming' then
      select * into v_budget from budgets
        where id = (v_payload->>'budgetId')::uuid and user_id = p_user_id and deleted_at is null;
      if not found then raise exception 'record_not_found'; end if;
      update budgets
        set deleted_at = now(), updated_at = now()
        where user_id = p_user_id
          and category_id = v_budget.category_id
          and period_start >= v_budget.period_start
          and deleted_at is null;
      v_result := jsonb_build_object('deleted', true);

    when 'updateProfile' then
      update profiles set
        display_name       = coalesce(v_payload->>'displayName',       display_name),
        preferred_currency = coalesce(v_payload->>'preferredCurrency', preferred_currency),
        timezone           = coalesce(v_payload->>'timezone',          timezone),
        updated_at         = now()
      where user_id = p_user_id;
      v_result := jsonb_build_object('updated', true);

    when 'updatePrivacyMode' then
      update profiles set
        privacy_mode_enabled = (v_payload->>'enabled')::boolean,
        updated_at           = now()
      where user_id = p_user_id;
      v_result := jsonb_build_object('updated', true);

    when 'acceptGmailCandidate' then
      select * into v_candidate from gmail_financial_candidates
        where id = (v_payload->>'candidateId')::uuid and user_id = p_user_id;
      if not found then raise exception 'record_not_found'; end if;
      v_txn := create_transaction(
        p_user_id    => p_user_id,
        p_account_id => (v_payload->>'accountId')::uuid,
        p_type       => (v_candidate.parsed_amount > 0)::int::text::transaction_type,
        p_amount_minor => abs(v_candidate.parsed_amount),
        p_category_id => (v_payload->>'categoryId')::uuid,
        p_occurred_at => v_candidate.email_date,
        p_merchant    => v_candidate.merchant_name,
        p_description => null,
        p_actor       => p_actor
      );
      update gmail_financial_candidates
        set status = 'accepted', reviewed_at = now()
        where id = v_candidate.id;
      v_result := to_jsonb(v_txn);

    when 'rejectGmailCandidate' then
      update gmail_financial_candidates
        set status = 'rejected', reviewed_at = now()
        where id = (v_payload->>'candidateId')::uuid and user_id = p_user_id;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('rejected', true);

    when 'revokeMcpSession' then
      update mcp_sessions
        set revoked_at = now(), updated_at = now()
        where id = (v_payload->>'sessionId')::uuid and user_id = p_user_id and revoked_at is null;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('revoked', true);

    when 'createGoalContributionPlan' then
      insert into goal_contribution_plans (
        user_id, goal_id, frequency, amount_minor, anchor_day, timezone, start_date, next_due_at
      ) values (
        p_user_id,
        (v_payload->>'goalId')::uuid,
        (v_payload->>'frequency')::goal_contribution_frequency,
        (v_payload->>'amountMinor')::bigint,
        (v_payload->>'anchorDay')::integer,
        coalesce(v_payload->>'timezone', 'Asia/Kolkata'),
        coalesce((v_payload->>'startDate')::date, current_date),
        (v_payload->>'nextDueAt')::timestamptz
      ) returning id into v_result;
      v_result := jsonb_build_object('id', v_result->>'id', 'created', true);

    when 'updateGoalContributionPlan' then
      update goal_contribution_plans set
        frequency   = coalesce((v_payload->>'frequency')::goal_contribution_frequency, frequency),
        amount_minor = coalesce((v_payload->>'amountMinor')::bigint,  amount_minor),
        anchor_day  = coalesce((v_payload->>'anchorDay')::integer,    anchor_day),
        timezone    = coalesce(v_payload->>'timezone',                timezone),
        next_due_at = coalesce((v_payload->>'nextDueAt')::timestamptz, next_due_at),
        updated_at  = now()
      where id = (v_payload->>'planId')::uuid and user_id = p_user_id and status != 'completed';
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('updated', true);

    when 'pauseGoalContributionPlan' then
      update goal_contribution_plans
        set status = 'paused', updated_at = now()
        where id = (v_payload->>'planId')::uuid and user_id = p_user_id and status = 'active';
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('paused', true);

    when 'resumeGoalContributionPlan' then
      update goal_contribution_plans
        set status = 'active',
            next_due_at = coalesce((v_payload->>'nextDueAt')::timestamptz, next_due_at),
            updated_at  = now()
        where id = (v_payload->>'planId')::uuid and user_id = p_user_id and status = 'paused';
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('resumed', true);

    when 'deleteGoalContributionPlan' then
      update goal_contribution_plans
        set status = 'completed', updated_at = now()
        where id = (v_payload->>'planId')::uuid and user_id = p_user_id and status != 'completed';
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('deleted', true);

    when 'createCommitment' then
      insert into planned_commitments (
        user_id, name, merchant_identity_id, category_id, amount_minor, amount_is_estimate, currency,
        payment_frequency, next_payment_date, saving_cadence, saving_amount_minor,
        first_saving_date, saving_day_rule, payment_account_id, reserve_account_id,
        tenure_type, tenure_payments, tenure_end_date,
        notes, auto_pay_enabled, auto_protect_enabled, payment_day_rule
      ) values (
        p_user_id,
        v_payload->>'name', public.commitment_merchant_identity(p_user_id, v_payload, null, null),
        (v_payload->>'categoryId')::uuid,
        (v_payload->>'amountMinor')::bigint,
        coalesce((v_payload->>'amountIsEstimate')::boolean, false),
        coalesce(v_payload->>'currency', 'INR'),
        (v_payload->>'paymentFrequency')::recurrence_interval,
        (v_payload->>'nextPaymentDate')::date,
        (v_payload->>'savingCadence')::recurrence_interval,
        (v_payload->>'savingAmountMinor')::bigint,
        (v_payload->>'firstSavingDate')::date,
        (v_payload->>'savingDayRule')::integer,
        (v_payload->>'paymentAccountId')::uuid,
        (v_payload->>'reserveAccountId')::uuid,
        coalesce((v_payload->>'tenureType')::commitment_tenure_type, 'none'),
        (v_payload->>'tenurePayments')::integer,
        (v_payload->>'tenureEndDate')::date,
        v_payload->>'notes',
        coalesce((v_payload->>'autoPayEnabled')::boolean, false),
        coalesce((v_payload->>'autoProtectEnabled')::boolean, false),
        (v_payload->>'paymentDayRule')::integer
      ) returning * into v_commitment;
      insert into planned_commitment_occurrences (
        user_id, commitment_id, due_date, amount_minor, reserved_minor, status
      ) values (
        p_user_id, v_commitment.id,
        (v_payload->>'initialOccurrenceDate')::date,
        (v_payload->>'amountMinor')::bigint,
        coalesce((v_payload->>'alreadyReservedMinor')::bigint, 0),
        'upcoming'
      );
      v_result := to_jsonb(v_commitment);

    when 'updateCommitment' then
      update planned_commitments set
        merchant_identity_id = public.commitment_merchant_identity(p_user_id, v_payload, merchant_identity_id, name),
        name                 = coalesce(v_payload->>'name',                           name),
        category_id          = coalesce((v_payload->>'categoryId')::uuid,             category_id),
        amount_minor         = coalesce((v_payload->>'amountMinor')::bigint,          amount_minor),
        amount_is_estimate   = coalesce((v_payload->>'amountIsEstimate')::boolean,    amount_is_estimate),
        payment_frequency    = coalesce((v_payload->>'paymentFrequency')::recurrence_interval, payment_frequency),
        next_payment_date    = coalesce((v_payload->>'nextPaymentDate')::date,        next_payment_date),
        saving_cadence       = coalesce((v_payload->>'savingCadence')::recurrence_interval, saving_cadence),
        saving_amount_minor  = coalesce((v_payload->>'savingAmountMinor')::bigint,    saving_amount_minor),
        first_saving_date    = coalesce((v_payload->>'firstSavingDate')::date,        first_saving_date),
        saving_day_rule      = coalesce((v_payload->>'savingDayRule')::integer,       saving_day_rule),
        payment_account_id   = coalesce((v_payload->>'paymentAccountId')::uuid,       payment_account_id),
        reserve_account_id   = coalesce((v_payload->>'reserveAccountId')::uuid,       reserve_account_id),
        tenure_type          = coalesce((v_payload->>'tenureType')::commitment_tenure_type,      tenure_type),
        tenure_payments      = coalesce((v_payload->>'tenurePayments')::integer,      tenure_payments),
        tenure_end_date      = coalesce((v_payload->>'tenureEndDate')::date,          tenure_end_date),
        notes                = coalesce(v_payload->>'notes',                          notes),
        auto_pay_enabled     = coalesce((v_payload->>'autoPayEnabled')::boolean,      auto_pay_enabled),
        auto_protect_enabled = coalesce((v_payload->>'autoProtectEnabled')::boolean,  auto_protect_enabled),
        payment_day_rule     = coalesce((v_payload->>'paymentDayRule')::integer,      payment_day_rule),
        updated_at           = now()
      where id = (v_payload->>'commitmentId')::uuid and user_id = p_user_id and deleted_at is null
      returning * into v_commitment;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_commitment);

    when 'deleteCommitment' then
      update planned_commitments
        set deleted_at = now(), updated_at = now()
        where id = (v_payload->>'commitmentId')::uuid and user_id = p_user_id and deleted_at is null;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('deleted', true);

    when 'pauseCommitment' then
      update planned_commitments
        set status = 'paused', updated_at = now()
        where id = (v_payload->>'commitmentId')::uuid and user_id = p_user_id and deleted_at is null;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('paused', true);

    when 'resumeCommitment' then
      update planned_commitments
        set status = 'active', updated_at = now()
        where id = (v_payload->>'commitmentId')::uuid and user_id = p_user_id and deleted_at is null;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('resumed', true);

    when 'reserveOccurrence' then
      update planned_commitment_occurrences
        set
          reserved_minor = reserved_minor + (v_payload->>'additionalMinor')::bigint,
          updated_at     = now()
        where id = (v_payload->>'occurrenceId')::uuid and user_id = p_user_id and status = 'upcoming';
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('reserved', true);

    when 'skipOccurrence' then
      update planned_commitment_occurrences
        set status = 'skipped', updated_at = now()
        where id = (v_payload->>'occurrenceId')::uuid and user_id = p_user_id and status = 'upcoming';
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('skipped', true);

    when 'markOccurrencePaid' then
      update planned_commitment_occurrences
        set status = 'paid', paid_at = now(), updated_at = now()
        where id = (v_payload->>'occurrenceId')::uuid and user_id = p_user_id and status = 'upcoming';
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('paid', true);

    when 'createLoan' then
      insert into loans (
        user_id, name, lender_name, loan_type, principal_minor, interest_rate_pct,
        currency, start_date, end_date, repayment_frequency, installment_amount_minor,
        next_payment_date, payment_account_id, outstanding_minor, notes
      ) values (
        p_user_id,
        v_payload->>'name',
        v_payload->>'lenderName',
        coalesce((v_payload->>'loanType')::loan_type, 'other'),
        (v_payload->>'principalMinor')::bigint,
        (v_payload->>'interestRatePct')::numeric,
        coalesce(v_payload->>'currency', 'INR'),
        (v_payload->>'startDate')::date,
        (v_payload->>'endDate')::date,
        coalesce((v_payload->>'repaymentFrequency')::recurrence_interval, 'monthly'),
        (v_payload->>'installmentAmountMinor')::bigint,
        (v_payload->>'nextPaymentDate')::date,
        (v_payload->>'paymentAccountId')::uuid,
        (v_payload->>'outstandingMinor')::bigint,
        v_payload->>'notes'
      ) returning * into v_loan;
      v_result := to_jsonb(v_loan);

    when 'updateLoan' then
      update loans set
        name                     = coalesce(v_payload->>'name',                            name),
        lender_name              = coalesce(v_payload->>'lenderName',                      lender_name),
        loan_type                = coalesce((v_payload->>'loanType')::loan_type,           loan_type),
        interest_rate_pct        = coalesce((v_payload->>'interestRatePct')::numeric,      interest_rate_pct),
        end_date                 = coalesce((v_payload->>'endDate')::date,                 end_date),
        repayment_frequency      = coalesce((v_payload->>'repaymentFrequency')::recurrence_interval, repayment_frequency),
        installment_amount_minor = coalesce((v_payload->>'installmentAmountMinor')::bigint, installment_amount_minor),
        next_payment_date        = coalesce((v_payload->>'nextPaymentDate')::date,         next_payment_date),
        payment_account_id       = coalesce((v_payload->>'paymentAccountId')::uuid,        payment_account_id),
        outstanding_minor        = coalesce((v_payload->>'outstandingMinor')::bigint,      outstanding_minor),
        notes                    = coalesce(v_payload->>'notes',                           notes),
        updated_at               = now()
      where id = (v_payload->>'loanId')::uuid and user_id = p_user_id and deleted_at is null
      returning * into v_loan;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_loan);

    when 'deleteLoan' then
      update loans
        set deleted_at = now(), updated_at = now()
        where id = (v_payload->>'loanId')::uuid and user_id = p_user_id and deleted_at is null;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('deleted', true);

    when 'markLoanPaid' then
      select * into v_loan from loans
        where id = (v_payload->>'loanId')::uuid and user_id = p_user_id and deleted_at is null;
      if not found then raise exception 'record_not_found'; end if;

      v_txn := create_transaction(
        p_user_id      => p_user_id,
        p_account_id   => (v_payload->>'paymentAccountId')::uuid,
        p_type         => 'expense'::transaction_type,
        p_amount_minor => (v_payload->>'amountMinor')::bigint,
        p_category_id  => (v_payload->>'categoryId')::uuid,
        p_occurred_at  => (v_payload->>'paidDate')::date,
        p_merchant     => v_loan.name,
        p_description  => null,
        p_actor        => p_actor
      );

      update loans set
        next_payment_date = case v_loan.repayment_frequency
          when 'daily'     then v_loan.next_payment_date + interval '1 day'
          when 'weekly'    then v_loan.next_payment_date + interval '7 days'
          when 'biweekly'  then v_loan.next_payment_date + interval '14 days'
          when 'monthly'   then v_loan.next_payment_date + interval '1 month'
          when 'quarterly' then v_loan.next_payment_date + interval '3 months'
          when 'yearly'    then v_loan.next_payment_date + interval '1 year'
          else null
        end,
        outstanding_minor = case
          when v_payload->>'outstandingMinor' is not null
          then (v_payload->>'outstandingMinor')::bigint
          else outstanding_minor
        end,
        updated_at = now()
      where id = v_loan.id and user_id = p_user_id
      returning next_payment_date into v_result;

      v_result := jsonb_build_object(
        'transactionId',   v_txn.id,
        'nextPaymentDate', v_result->>'next_payment_date'
      );

    else
      raise exception 'unsupported_command_type';

  end case;

  insert into audit_log (user_id, actor, action, entity_type, entity_id, after)
    values (p_user_id, p_actor, 'command_confirmed', v_confirmation.command_type,
      p_confirmation_id,
      jsonb_build_object('confirmationId', p_confirmation_id, 'commandType', v_confirmation.command_type));

  return v_result;
end;
$function$;

-- Defense-in-depth: the application/RPC validation above is the primary
-- enforcement point. This trigger mirrors it at the data layer so no future
-- write path (including direct SQL/PostgREST or a forgotten validation
-- branch) can silently create or corrupt an identity-less bank/credit_card
-- row — without ever blocking an edit to an already-incomplete legacy row.
--
-- Rule (see inline comments in the function body for the exact cases):
--   INSERT: bank/credit_card rows must have a valid institution/last4.
--   UPDATE: only rejected if the row's OLD identity was already valid (or
--     OLD.type didn't require one) and the NEW row would make it invalid —
--     i.e. this never re-validates a row that was already grandfathered
--     incomplete. ~25 existing legacy bank/credit_card accounts (OD-2) have
--     NULL institution/last4 today; they stay editable for every column
--     this trigger does not govern, and institution/last4 themselves can
--     still be left untouched or completed, just never corrupted once valid.
--
-- No backfill is performed and none should ever be added to satisfy this
-- trigger — completing a legacy row's identity is a separate, explicit
-- user action, never something this migration fabricates.
CREATE OR REPLACE FUNCTION public.enforce_account_identity_contract()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
declare
  v_new_valid boolean;
  v_old_requires_identity boolean;
  v_old_valid boolean;
begin
  v_new_valid := (
    new.institution is not null
    and length(btrim(new.institution)) > 0
    and length(btrim(new.institution)) <= 100
    and new.last4 is not null
    and new.last4 ~ '^[0-9]{4}$'
  );

  if tg_op = 'INSERT' then
    if new.type in ('bank', 'credit_card') and not v_new_valid then
      raise exception 'invalid_account_identity';
    end if;
    return new;
  end if;

  -- TG_OP = 'UPDATE' from here. Non bank/credit_card rows never require
  -- identity, regardless of what the row previously was.
  if new.type not in ('bank', 'credit_card') then
    return new;
  end if;

  v_old_requires_identity := old.type in ('bank', 'credit_card');
  v_old_valid := (
    v_old_requires_identity
    and old.institution is not null
    and length(btrim(old.institution)) > 0
    and old.last4 is not null
    and old.last4 ~ '^[0-9]{4}$'
  );

  -- Grandfather exemption: a row that was already bank/credit_card with no
  -- valid identity is never required to complete institution/last4 (no
  -- retroactive fabrication) and can leave either or both fields NULL.
  -- This is permissive about completeness, not about well-formedness: if a
  -- value IS actively supplied for institution or last4, it still has to
  -- pass the same format rule as everywhere else. Otherwise this backstop
  -- could be defeated by writing malformed garbage into an already-
  -- incomplete row instead of just leaving it untouched.
  if v_old_requires_identity and not v_old_valid then
    if new.institution is not null
       and (length(btrim(new.institution)) = 0 or length(btrim(new.institution)) > 100) then
      raise exception 'invalid_account_identity';
    end if;
    if new.last4 is not null and new.last4 !~ '^[0-9]{4}$' then
      raise exception 'invalid_account_identity';
    end if;
    return new;
  end if;

  -- Every other case is held to the INSERT bar: a previously-complete row
  -- edited down to incomplete, or a type change INTO bank/credit_card from
  -- a type that never required identity (treated like a fresh creation).
  -- No code path changes accounts.type today (confirmed: neither
  -- confirm_command_pre_refund's updateAccount branch nor
  -- accountsRepo.updateAccount submit a type column), so this branch is
  -- currently unreachable in practice — it exists so it is still correct
  -- if that ever changes.
  if not v_new_valid then
    raise exception 'invalid_account_identity';
  end if;

  return new;
end
$$;

DROP TRIGGER IF EXISTS enforce_account_identity_contract_on_account ON public.accounts;
CREATE TRIGGER enforce_account_identity_contract_on_account
  BEFORE INSERT OR UPDATE OF type, institution, last4 ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_account_identity_contract();
