-- confirm_command_pre_refund is the executor for MCP and Spensa proposals (web
-- approval and in-chat). Several branches failed on every call, or did less than
-- (or something different from) the application command for the same change.
--
--   createAccount             card_network was dropped; a card with no used
--                             amount failed a check constraint
--   updateAccount             institution, last4 and card_network were dropped
--   archiveAccount            ignored the active-goal guard and Smart Save cleanup
--   updateCategory            always failed: categories has no updated_at
--   deleteCategory            hard-deleted without reassigning transactions
--   createGoal / updateGoal   dropped term and the already-saved amount; accepted
--                             a credit card as the funding account
--   archiveGoal               left archived_at empty
--   createGoalContributionPlan  accepted an archived or completed goal
--   createCommitment          wrong initial reservation, payment day, funding link;
--                             money could be reserved against a credit card
--   updateCommitment          payment day and funding link went stale
--   reserveOccurrence         always failed (read a key nothing sends) and had no
--                             balance guard
--
-- Only those branches are replaced; everything else in the function, including
-- its authorization checks, and its grants stay as they are.
--
-- ROLLBACK: re-create confirm_command_pre_refund from the previous migrations
-- (not recommended: it brings the failures back).

do $migration$
declare
  def   text := pg_get_functiondef('public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure);
  patch record;
  s     int;
  e     int;
begin
  for patch in
    select * from (values
      ('createGoal', 'updateTransaction', 'd8efbb5484068145d1d764247e79b312', $b$when 'createGoal' then
      perform 1 from accounts
        where id = (v_payload->>'fundingAccountId')::uuid
          and user_id = p_user_id
          and deleted_at is null
          and type in ('bank', 'cash', 'investment', 'epfo');
      if not found then
        raise exception 'account_not_eligible';
      end if;
      -- "Already saved" is goal metadata: no account is debited.
      insert into goals (user_id, name, target_amount_minor, target_date, funding_account_id, term,
                         saved_amount_minor, initial_saved_amount_minor)
        values (
          p_user_id,
          v_payload->>'name',
          (v_payload->>'targetAmountMinor')::bigint,
          (v_payload->>'targetDate')::date,
          (v_payload->>'fundingAccountId')::uuid,
          coalesce(v_payload->>'term', 'short')::goal_term,
          least(coalesce((v_payload->>'initialSavedAmountMinor')::bigint, 0), (v_payload->>'targetAmountMinor')::bigint),
          least(coalesce((v_payload->>'initialSavedAmountMinor')::bigint, 0), (v_payload->>'targetAmountMinor')::bigint)
        )
        returning * into v_goal;
      v_result := to_jsonb(v_goal);

    $b$),

      ('createAccount', 'updateAccount', '47b034d450281b77a1bac3aa02cdbe6f', $b$when 'createAccount' then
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

      insert into accounts (user_id, name, type, currency, balance_minor, credit_limit_minor, credit_used_minor, market_value_minor, institution, last4, card_network)
        values (
          p_user_id,
          v_payload->>'name',
          (v_payload->>'type')::account_type,
          coalesce(v_payload->>'currency', 'INR'),
          coalesce((v_payload->>'balanceMinor')::bigint, 0),
          (v_payload->>'creditLimitMinor')::bigint,
          case when v_payload->>'type' = 'credit_card' then coalesce((v_payload->>'creditUsedMinor')::bigint, 0) end,
          (v_payload->>'marketValueMinor')::bigint,
          v_payload->>'institution',
          v_payload->>'last4',
          case when v_payload->>'type' = 'credit_card' then v_payload->>'cardNetwork' end
        )
        returning * into v_account;
      v_result := to_jsonb(v_account);

    $b$),

      ('updateAccount', 'archiveAccount', '613aa58a76a7ed73f545bbae640326b1', $b$when 'updateAccount' then
      if v_payload ?| array['balanceMinor','creditLimitMinor','creditUsedMinor','marketValueMinor'] then
        raise exception 'unsupported_field_in_updateAccount';
      end if;
      if v_payload ?| array['institution','last4'] then
        perform 1 from accounts
          where id = (v_payload->>'accountId')::uuid and user_id = p_user_id and type in ('bank', 'credit_card');
        if not found then raise exception 'account_not_eligible'; end if;
      end if;
      -- A key that is present and null clears the field, as in the app.
      update accounts set
        name                  = coalesce(v_payload->>'name', name),
        institution           = case when v_payload ? 'institution' then v_payload->>'institution' else institution end,
        last4                 = case when v_payload ? 'last4' then v_payload->>'last4' else last4 end,
        card_network          = case when v_payload ? 'cardNetwork' then v_payload->>'cardNetwork' else card_network end,
        statement_close_day   = case when v_payload ? 'statementCloseDay' then (v_payload->>'statementCloseDay')::smallint else statement_close_day end,
        payment_due_day       = case when v_payload ? 'paymentDueDay' then (v_payload->>'paymentDueDay')::smallint else payment_due_day end,
        due_date_relationship = case when v_payload ? 'dueDateRelationship' then v_payload->>'dueDateRelationship' else due_date_relationship end,
        updated_at            = now()
      where id = (v_payload->>'accountId')::uuid and user_id = p_user_id and deleted_at is null
      returning * into v_account;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_account);

    $b$),

      ('archiveAccount', 'createBill', '884f3372182d8ab99a1535de20515cae', $b$when 'archiveAccount' then
      if exists (
        select 1 from goals
          where user_id = p_user_id and funding_account_id = (v_payload->>'accountId')::uuid
            and status = 'active' and deleted_at is null
      ) then
        raise exception 'account_linked_to_goals';
      end if;
      perform public.archive_account(p_user_id, (v_payload->>'accountId')::uuid, p_actor);
      v_result := jsonb_build_object('archived', true);

    $b$),

      ('updateCategory', 'deleteCategory', '4225bbea442336ec43ceb048916484a9', $b$when 'updateCategory' then
      update categories set
        name = coalesce(v_payload->>'name', name),
        icon = coalesce(v_payload->>'icon', icon)
      where id = (v_payload->>'categoryId')::uuid and user_id = p_user_id and not is_system;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('updated', true);

    $b$),

      ('deleteCategory', 'updateGoal', '8347991c76f1c701aa403d552a1620b0', $b$when 'deleteCategory' then
      if (v_payload->>'categoryId') = (v_payload->>'reassignToCategoryId') then
        raise exception 'validation_error';
      end if;
      perform 1 from categories
        where id = (v_payload->>'categoryId')::uuid and user_id = p_user_id and not is_system
        for update;
      if not found then raise exception 'record_not_found'; end if;
      perform 1 from categories
        where id = (v_payload->>'reassignToCategoryId')::uuid
          and (user_id = p_user_id or user_id is null) and archived_at is null;
      if not found then raise exception 'category_not_found'; end if;
      update transactions
        set category_id = (v_payload->>'reassignToCategoryId')::uuid
        where user_id = p_user_id and category_id = (v_payload->>'categoryId')::uuid and deleted_at is null;
      update categories set archived_at = now()
        where id = (v_payload->>'categoryId')::uuid and user_id = p_user_id;
      v_result := jsonb_build_object('deleted', true);

    $b$),

      ('updateGoal', 'archiveGoal', '3e89222ed7bcb6a43b935383573874d4', $b$when 'updateGoal' then
      if v_payload->>'fundingAccountId' is not null then
        perform 1 from accounts
          where id = (v_payload->>'fundingAccountId')::uuid
            and user_id = p_user_id
            and deleted_at is null
            and type in ('bank', 'cash', 'investment', 'epfo');
        if not found then
          raise exception 'account_not_eligible';
        end if;
      end if;
      update goals set
        name                = coalesce(v_payload->>'name',                        name),
        target_amount_minor = coalesce((v_payload->>'targetAmountMinor')::bigint, target_amount_minor),
        target_date         = case when v_payload ? 'targetDate' then (v_payload->>'targetDate')::date else target_date end,
        funding_account_id  = coalesce((v_payload->>'fundingAccountId')::uuid,    funding_account_id),
        term                = coalesce((v_payload->>'term')::goal_term,           term),
        updated_at          = now()
      where id = (v_payload->>'goalId')::uuid and user_id = p_user_id and deleted_at is null
      returning * into v_goal;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_goal);

    $b$),

      ('archiveGoal', 'withdrawContribution', 'bfb6c4b5f912cfeb68576eafe8e9dfff', $b$when 'archiveGoal' then
      update goals
        set status = 'archived', archived_at = coalesce(archived_at, now()), updated_at = now()
        where id = (v_payload->>'goalId')::uuid and user_id = p_user_id and deleted_at is null;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('archived', true);

    $b$),

      ('createGoalContributionPlan', 'updateGoalContributionPlan', '75689dc6c3d20796c7fc332d26ba3c7c', $b$when 'createGoalContributionPlan' then
      perform 1 from goals
        where id = (v_payload->>'goalId')::uuid and user_id = p_user_id and status = 'active' and deleted_at is null;
      if not found then raise exception 'goal_not_eligible'; end if;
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
      ) returning id into v_plan_id;
      v_result := jsonb_build_object('id', v_plan_id, 'created', true);

    $b$),

      ('createCommitment', 'updateCommitment', '584f281fea5dc32ace339c6a985eae93', $b$when 'createCommitment' then
      -- Money is only ever reserved in a bank or cash account.
      if v_payload->>'reserveAccountId' is not null and not exists (
        select 1 from accounts
          where id = (v_payload->>'reserveAccountId')::uuid and user_id = p_user_id and type in ('bank', 'cash')
      ) then
        raise exception 'account_not_eligible';
      end if;
      insert into planned_commitments (
        user_id, name, merchant_identity_id, category_id, amount_minor, amount_is_estimate, currency,
        payment_frequency, next_payment_date, saving_cadence, saving_amount_minor,
        first_saving_date, saving_day_rule, payment_account_id, funding_account_id, reserve_account_id,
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
        (v_payload->>'paymentAccountId')::uuid,
        (v_payload->>'reserveAccountId')::uuid,
        coalesce((v_payload->>'tenureType')::commitment_tenure_type, 'none'),
        (v_payload->>'tenurePayments')::integer,
        (v_payload->>'tenureEndDate')::date,
        v_payload->>'notes',
        coalesce((v_payload->>'autoPayEnabled')::boolean, false),
        coalesce((v_payload->>'autoProtectEnabled')::boolean, false)
          and v_payload->>'savingCadence' is not null and v_payload->>'savingAmountMinor' is not null,
        coalesce((v_payload->>'paymentDayRule')::integer, extract(day from (v_payload->>'nextPaymentDate')::date)::integer)
      ) returning * into v_commitment;
      -- Same initial reservation as createPlannedCommitment in the app.
      insert into planned_commitment_occurrences (
        user_id, commitment_id, due_date, amount_minor, reserved_minor, status
      ) values (
        p_user_id, v_commitment.id,
        (v_payload->>'initialOccurrenceDate')::date,
        (v_payload->>'amountMinor')::bigint,
        case
          when v_payload->>'reserveAccountId' is null then 0
          when coalesce((v_payload->>'alreadyReservedMinor')::bigint, 0) > 0
            then least((v_payload->>'alreadyReservedMinor')::bigint, (v_payload->>'amountMinor')::bigint)
          when v_payload->>'savingAmountMinor' is null then (v_payload->>'amountMinor')::bigint
          else 0
        end,
        'upcoming'
      );
      v_result := to_jsonb(v_commitment);

    $b$),

      ('reserveOccurrence', 'skipOccurrence', '4858f1d108182263ae1b191a87a69d91', $b$when 'reserveOccurrence' then
      if coalesce(v_payload->>'reserveAmountMinor', v_payload->>'additionalMinor') is null then
        raise exception 'invalid_amount';
      end if;
      -- The app's own writer: account lock, currency and balance guard, clamp.
      perform public.reserve_commitment_occurrence(
        p_user_id,
        (v_payload->>'occurrenceId')::uuid,
        coalesce(v_payload->>'reserveAmountMinor', v_payload->>'additionalMinor')::bigint
      );
      v_result := jsonb_build_object('reserved', true);

    $b$)
    ) as t(branch, next_branch, expected, body)
  loop
    s := strpos(def, format('when %L then', patch.branch));
    e := strpos(def, format('when %L then', patch.next_branch));
    -- The text being replaced must be exactly the branch this migration was
    -- written against. Anything else there (an extra branch, a hotfix) stops
    -- the migration instead of being silently overwritten.
    if s = 0 or e <= s
       or md5(regexp_replace(substr(def, s, e - s), '\s+', ' ', 'g')) <> patch.expected then
      raise exception 'confirm_command_pre_refund: branch % is not the expected text', patch.branch;
    end if;
    def := left(def, s - 1) || patch.body || substr(def, e);
  end loop;

  -- updateCommitment keeps its column list; only the two derived columns are added.
  s := strpos(def, 'when ''updateCommitment'' then');
  e := strpos(def, 'when ''deleteCommitment'' then');
  if s = 0 or e <= s
     or md5(regexp_replace(substr(def, s, e - s), '\s+', ' ', 'g')) <> 'f4c4eafdf4c52fb6ee4992d1c20ca0e3' then
    raise exception 'confirm_command_pre_refund: branch updateCommitment is not the expected text';
  end if;
  def := replace(def,
    'payment_day_rule     = coalesce((v_payload->>''paymentDayRule'')::integer,      payment_day_rule),',
    'payment_day_rule     = coalesce((v_payload->>''paymentDayRule'')::integer, extract(day from (v_payload->>''nextPaymentDate'')::date)::integer, payment_day_rule),
        funding_account_id   = coalesce((v_payload->>''paymentAccountId'')::uuid,       funding_account_id),');

  def := replace(def, 'when ''updateCommitment'' then', $b$when 'updateCommitment' then
      if v_payload->>'reserveAccountId' is not null and not exists (
        select 1 from accounts
          where id = (v_payload->>'reserveAccountId')::uuid and user_id = p_user_id and type in ('bank', 'cash')
      ) then
        raise exception 'account_not_eligible';
      end if;$b$);

  execute def;
end
$migration$;

-- reserve_commitment_occurrence (used by the app and by the branch above): with
-- no Smart Save pool row the "confirmed" amount is NULL, so the balance check
-- never fired and any amount up to the commitment's could be reserved. With the
-- check working, it applies only when the reservation goes up, so an account that
-- is already over-reserved can still be left as it is.
do $migration$
declare
  def text := pg_get_functiondef('public.reserve_commitment_occurrence(uuid,uuid,bigint)'::regprocedure);
  old constant text := 'if (v_total_commitment - v_current_reserved + v_new_reserved) + v_smart_save_confirmed > v_account_balance then';
begin
  if strpos(def, old) = 0 then
    raise exception 'reserve_commitment_occurrence: balance check not found';
  end if;
  execute replace(def, old,
    'if v_new_reserved > v_current_reserved and (v_total_commitment - v_current_reserved + v_new_reserved) + coalesce(v_smart_save_confirmed, 0) > v_account_balance then');
end
$migration$;
