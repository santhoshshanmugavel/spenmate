-- Workstream C: MCP transaction provenance fix (Part 2 of 2).
--
-- Problem: MCP-confirmed createTransaction and markLoanPaid commands always
-- produce transactions with creation_source = 'manual' (the default) because
-- confirm_command_pre_refund never forwarded the confirmation source to
-- create_transaction.
--
-- Fix: Pass p_creation_source to create_transaction in the two branches that
-- call it and are reachable from an MCP confirmation:
--   Change A: 'createTransaction' CASE branch
--   Change B: 'markLoanPaid' CASE branch
--
-- The source is derived from v_confirmation.source (type: confirmation_source
-- enum), cast to text for safe string comparison.  Non-MCP sources receive
-- 'manual' (the default), preserving all existing behaviour.
--
-- Depends on: 20261229000001 (adds p_creation_source to create_transaction).
--
-- Rollback:
--   Re-run this migration without the two p_creation_source lines to restore
--   the previous behaviour (transactions will record 'manual' again regardless
--   of MCP source).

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
  v_bill_def bill_definitions;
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

  if v_confirmation.command_type = 'transfer' and v_confirmation.source = 'mcp' then
    raise exception 'mcp_confirmation_requires_dedicated_approval';
  end if;

  if v_confirmation.command_type in ('updateProfile', 'updatePrivacyMode') and v_confirmation.source = 'mcp' then
    raise exception 'mcp_confirmation_not_allowed';
  end if;

  update pending_confirmations
    set status = 'confirmed', confirmed_at = now()
    where id = p_confirmation_id;

  v_payload := v_confirmation.payload;

  case v_confirmation.command_type

    -- Change A: pass p_creation_source so MCP-confirmed transactions are tagged 'mcp'.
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
        p_actor      => p_actor,
        p_creation_source => case
          when v_confirmation.source::text = 'mcp' then 'mcp'
          else 'manual'
        end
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
      perform 1 from accounts
        where id = (v_payload->>'fundingAccountId')::uuid
          and user_id = p_user_id
          and deleted_at is null;
      if not found then
        raise exception 'account_not_eligible';
      end if;
      insert into goals (user_id, name, target_amount_minor, target_date, funding_account_id)
        values (
          p_user_id,
          v_payload->>'name',
          (v_payload->>'targetAmountMinor')::bigint,
          (v_payload->>'targetDate')::date,
          (v_payload->>'fundingAccountId')::uuid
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
      v_bill_def := create_bill(
        p_user_id               => p_user_id,
        p_merchant_pattern      => v_payload->>'merchantPattern',
        p_recurrence_interval   => (v_payload->>'recurrenceInterval')::recurrence_interval,
        p_expected_amount_minor => (v_payload->>'expectedAmountMinor')::bigint,
        p_category_id           => (v_payload->>'categoryId')::uuid,
        p_initial_expected_date => (v_payload->>'initialExpectedDate')::date,
        p_actor                 => p_actor,
        p_merchant_identity_id  => (v_payload->>'merchantIdentityId')::uuid
      );
      v_result := to_jsonb(v_bill_def);

    when 'updateBill' then
      update bill_definitions set
        merchant_pattern      = coalesce(v_payload->>'merchantPattern',                           merchant_pattern),
        merchant_identity_id  = coalesce((v_payload->>'merchantIdentityId')::uuid,                merchant_identity_id),
        expected_amount_minor = coalesce((v_payload->>'expectedAmountMinor')::bigint,             expected_amount_minor),
        recurrence_interval   = coalesce((v_payload->>'recurrenceInterval')::recurrence_interval, recurrence_interval),
        category_id           = coalesce((v_payload->>'categoryId')::uuid,                        category_id),
        updated_at            = now()
      where id = (v_payload->>'billId')::uuid and user_id = p_user_id and deleted_at is null
      returning * into v_bill_def;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_bill_def);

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
      if v_payload->>'fundingAccountId' is not null then
        perform 1 from accounts
          where id = (v_payload->>'fundingAccountId')::uuid
            and user_id = p_user_id
            and deleted_at is null;
        if not found then
          raise exception 'account_not_eligible';
        end if;
      end if;
      update goals set
        name                = coalesce(v_payload->>'name',                        name),
        target_amount_minor = coalesce((v_payload->>'targetAmountMinor')::bigint, target_amount_minor),
        target_date         = coalesce((v_payload->>'targetDate')::date,          target_date),
        funding_account_id  = coalesce((v_payload->>'fundingAccountId')::uuid,    funding_account_id),
        updated_at          = now()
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
        set revoked_at = now()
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

    -- Change B: pass p_creation_source so MCP-confirmed loan payments are tagged 'mcp'.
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
        p_actor        => p_actor,
        p_creation_source => case
          when v_confirmation.source::text = 'mcp' then 'mcp'
          else 'manual'
        end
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
