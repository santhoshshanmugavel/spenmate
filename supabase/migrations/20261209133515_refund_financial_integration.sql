-- Stage 2.2: Complete Refund Financial Integration
--
-- Addresses three gaps from Stage 2.1:
--   1. Bank-account refunds: create income transaction + update balance
--   2. CC statement credits: apply to obligations + update fetchAdjustmentsMinor
--   3. Smart Save proportional reversal: new RPC for partial refunds
--   4. Currency validation
--
-- Principles:
--   * Bank refund = income txn on destination account (via create_transaction)
--   * CC refund = cc_statement_credits + cc_statement_credit_applications
--   * Smart Save = proportional reversal based on refund/original ratio
--   * Pending/failed refunds never affect balances
--   * All operations atomic within record_refund

-- Preserve the complete purchase → refund event → posted ledger entry path.
-- This metadata does not alter the existing transaction type/balance delta;
-- reporting must still exclude it from ordinary earned income.
alter table public.transactions
  add column if not exists refund_event_id uuid
    references public.transaction_refunds(id) on delete restrict;

create unique index if not exists transactions_refund_event_unique
  on public.transactions(refund_event_id)
  where refund_event_id is not null and deleted_at is null;

-- ── 1. Proportional Smart Save reversal RPC ─────────────────────────────────
-- Reverses a PROPORTIONAL amount of a Smart Save allocation.
-- For a partial refund of ₹800 on a ₹1,500 purchase where the original
-- Smart Save allocation was ₹X, this reverses ₹X * (800/1500).
-- Idempotent via the same idempotency_key mechanism as reverse_smart_save.

create or replace function public.reverse_smart_save_partial(
  p_user_id          uuid,
  p_allocation_id    uuid,
  p_reversal_minor   bigint,
  p_idempotency_key  text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_existing_event_id  uuid;
  v_pool_id            uuid;
  v_contribution_minor bigint;
  v_currency           char(3);
  v_alloc_status       text;
  v_alloc_user_id      uuid;
  v_captured_total     bigint;
  v_released_total     bigint;
  v_reversed_total     bigint;
  v_allocation_reversed bigint;
  v_confirmed          bigint;
  v_event_id           uuid;
begin
  if p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  -- Idempotency.
  select e.id into v_existing_event_id
    from public.smart_save_events e
   where e.idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object(
      'allocation_id', p_allocation_id,
      'idempotent', true,
      'status', 'reversed'
    );
  end if;

  -- Read and serialize updates to this allocation. Multiple partial refunds
  -- must reconcile against one shared cumulative reversal amount.
  select a.user_id, a.currency, a.contribution_minor, a.status
    into v_alloc_user_id, v_currency, v_contribution_minor, v_alloc_status
    from public.smart_save_allocations a
   where a.id = p_allocation_id
   for update;
  if not found then
    raise exception 'allocation not found' using errcode = 'P0002';
  end if;
  if v_alloc_user_id is distinct from p_user_id then
    raise exception 'allocation does not belong to user' using errcode = 'P0003';
  end if;
  if v_alloc_status not in ('confirmed', 'reversed') then
    raise exception 'only confirmed allocations can be reversed (current: %)', v_alloc_status
      using errcode = 'P0011';
  end if;
  if p_reversal_minor <= 0 then
    raise exception 'reversal amount must be positive' using errcode = 'P0010';
  end if;
  if p_reversal_minor > v_contribution_minor then
    raise exception 'reversal amount (%) exceeds allocation amount (%)', p_reversal_minor, v_contribution_minor
      using errcode = 'P0010';
  end if;
  select coalesce(sum(e.amount_minor), 0) into v_allocation_reversed
    from public.smart_save_events e
   where e.allocation_id = p_allocation_id
     and e.event_type = 'reversed';
  if v_allocation_reversed + p_reversal_minor > v_contribution_minor then
    raise exception 'cumulative reversal exceeds allocation amount'
      using errcode = 'P0010';
  end if;

  -- Lock pool.
  select sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    into v_pool_id, v_captured_total, v_released_total, v_reversed_total
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = v_currency
     for update;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  if p_reversal_minor > v_confirmed then
    raise exception 'reversal amount (%) exceeds confirmed reservation (%)',
      p_reversal_minor, v_confirmed
      using errcode = 'P0010';
  end if;

  -- Record the reversal.
  update public.smart_save_pools
     set total_reversed_minor = total_reversed_minor + p_reversal_minor
   where id = v_pool_id;

  insert into public.smart_save_events
    (user_id, currency, event_type, allocation_id, amount_minor, idempotency_key)
  values
    (p_user_id, v_currency, 'reversed', p_allocation_id, p_reversal_minor, p_idempotency_key)
  returning id into v_event_id;

  insert into public.smart_save_outbox (user_id, event_id)
  values (p_user_id, v_event_id);

  -- Mark fully reversed only after the cumulative reversed event total
  -- reaches the original contribution.
  if (select coalesce(sum(e.amount_minor), 0)
        from public.smart_save_events e
       where e.allocation_id = p_allocation_id
         and e.event_type = 'reversed') >= v_contribution_minor then
    update public.smart_save_allocations
       set status = 'reversed'
     where id = p_allocation_id;
  end if;

  return jsonb_build_object(
    'allocation_id', p_allocation_id,
    'idempotent', false,
    'reversed_minor', p_reversal_minor,
    'allocation_remaining', v_contribution_minor - p_reversal_minor
  );
end;
$$;

-- ── 2. Replace record_refund with full financial integration ─────────────────

create or replace function public.record_refund(
  p_user_id                  uuid,
  p_original_transaction_id  uuid,
  p_account_id               uuid,
  p_event_type               refund_event_type,
  p_amount_minor             bigint,
  p_status                   refund_event_status default 'pending',
  p_destination_type         refund_destination_type default 'same_account',
  p_occurred_at              date default current_date,
  p_note                     text default null,
  p_create_statement_credit  boolean default false,
  p_reverse_smart_save       boolean default true
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_original_txn        transactions;
  v_account             accounts;
  v_existing_count      int;
  v_refund_total        bigint;
  v_refund              transaction_refunds;
  v_ss_allocation_id    uuid;
  v_ss_contribution     bigint;
  v_ss_reversal_minor   bigint;
  v_ss_prior_refunded   bigint;
  v_ss_prior_reversed   bigint;
  v_ss_target_reversed  bigint;
  v_statement_credit_id uuid;
  v_most_recent_obl_id  uuid;
  v_result              jsonb;
  v_income_txn          transactions;
begin
  -- Auth check
  if p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized';
  end if;

  -- Serialize on original transaction ID to prevent concurrent over-refund
  perform pg_advisory_xact_lock(hashtext(p_original_transaction_id::text));

  -- Validate original transaction exists, is eligible for refund
  select * into v_original_txn
  from public.transactions
  where id = p_original_transaction_id and user_id = p_user_id and deleted_at is null
  for update;

  if not found then
    raise exception 'transaction_not_found';
  end if;

  if v_original_txn.type not in ('expense', 'income') then
    raise exception 'transaction_type_not_refundable: %', v_original_txn.type;
  end if;

  -- Validate destination account
  select * into v_account
  from public.accounts
  where id = p_account_id and user_id = p_user_id
  for update;

  if not found then
    raise exception 'account_not_found';
  end if;

  -- Currency validation: destination account must match original transaction currency
  if v_account.currency <> v_original_txn.currency then
    raise exception 'currency_mismatch: original transaction currency (%) does not match destination account currency (%)',
      v_original_txn.currency, v_account.currency;
  end if;

  -- Check for terminal states (full refund already done, cancellation no refund)
  select count(*) into v_existing_count
  from public.transaction_refunds
  where original_transaction_id = p_original_transaction_id
    and deleted_at is null
    and (
      (event_type = 'full_refund'::refund_event_type and status = 'completed'::refund_event_status)
      or
      (event_type = 'cancellation_no_refund'::refund_event_type and status = 'completed'::refund_event_status)
    );

  if v_existing_count > 0 then
    raise exception 'refund_not_allowed: transaction already fully refunded or cancelled with no refund';
  end if;

  -- Calculate total existing refunds (completed + pending, excludes cancellation_fee)
  select coalesce(sum(amount_minor), 0) into v_refund_total
  from public.transaction_refunds
  where original_transaction_id = p_original_transaction_id
    and deleted_at is null
    and status in ('pending'::refund_event_status, 'completed'::refund_event_status)
    and event_type in ('full_refund'::refund_event_type, 'partial_refund'::refund_event_type);

  -- For cancellation_no_refund, the amount is 0 — skip the check
  if p_event_type <> 'cancellation_no_refund' then
    if (v_refund_total + p_amount_minor) > v_original_txn.amount_minor then
      raise exception 'refund_exceeds_original';
    end if;
  end if;

  -- Insert the refund event
  insert into public.transaction_refunds (
    user_id, original_transaction_id, account_id, event_type,
    amount_minor, status, destination_type, occurred_at, note
  ) values (
    p_user_id, p_original_transaction_id, p_account_id, p_event_type,
    p_amount_minor, p_status, p_destination_type, p_occurred_at, p_note
  ) returning * into v_refund;

  -- ── Completed refunds: apply financial effects ──────────────────────────

  if p_status = 'completed'::refund_event_status
     and p_event_type in ('full_refund'::refund_event_type, 'partial_refund'::refund_event_type) then

    if v_account.type = 'credit_card' then
      -- ── Credit card refund: create statement credit ────────────────────
      -- This reduces the CC liability through the statement credit pipeline.
      -- Statement credit affects obligation payable. Liability-wide
      -- credit_used_minor still requires a separate authoritative correction;
      -- this legacy behavior is intentionally not represented as complete.

      if p_destination_type = 'statement_credit'::refund_destination_type then
        -- Create the statement credit
        insert into public.cc_statement_credits (
          user_id, account_id, source, amount_minor,
          original_transaction_id, note
        ) values (
          p_user_id, p_account_id, 'refund', p_amount_minor,
          p_original_transaction_id, 'Refund event ' || v_refund.id
        ) returning id into v_statement_credit_id;

        -- Link the refund event to the statement credit
        update public.transaction_refunds
        set statement_credit_id = v_statement_credit_id
        where id = v_refund.id;

        -- Apply the statement credit to the most recent unpaid/partial obligation
        select id into v_most_recent_obl_id
        from public.credit_card_payment_obligations
        where account_id = p_account_id
          and user_id = p_user_id
          and status in ('unpaid', 'partial')
        order by statement_date desc
        limit 1
        for update;

        if found then
          insert into public.cc_statement_credit_applications (
            user_id, credit_id, obligation_id, amount_applied_minor
          ) values (
            p_user_id, v_statement_credit_id, v_most_recent_obl_id, p_amount_minor
          );

          -- Update the obligation's remaining_due will be computed by
          -- the TypeScript layer's fetchAdjustmentsMinor (which we will
          -- update to include statement credit applications).
        end if;
      end if;

    else
      -- ── Bank/cash refund: create income transaction ────────────────────
      -- This reuses the existing create_transaction RPC which:
      --   1. Creates a transactions row with type = 'income'
      --   2. Increments the account's balance_minor
      --   3. Writes to audit_log
      --   4. Uses a category_id lookup for the "Refunds" or original category
      --
      -- We do NOT create a new transaction for statement_credit destinations
      -- (those are non-cash credits, not income).

      v_income_txn := public.create_transaction(
          p_user_id    => p_user_id,
          p_account_id => p_account_id,
          p_type       => 'income',
          p_amount_minor => p_amount_minor,
          p_category_id => v_original_txn.category_id,
          p_occurred_at => p_occurred_at,
          p_merchant   => v_original_txn.merchant,
          p_description => 'Refund: ' || coalesce(v_original_txn.item_name, v_original_txn.merchant, 'Original transaction'),
          p_actor      => 'web'
        );
      update public.transactions
         set refund_event_id = v_refund.id
       where id = v_income_txn.id
         and user_id = p_user_id;
    end if;

    -- ── Smart Save: proportional reversal ──────────────────────────────
    if p_reverse_smart_save
       and v_original_txn.type = 'expense' then

      select id, contribution_minor into v_ss_allocation_id, v_ss_contribution
      from public.smart_save_allocations
      where source_transaction_id = p_original_transaction_id
        and user_id = p_user_id
        and status in ('confirmed', 'reversed')
      for update
      limit 1;

      if found then
        select coalesce(sum(amount_minor), 0) into v_ss_prior_refunded
        from public.transaction_refunds
        where original_transaction_id = p_original_transaction_id
          and id <> v_refund.id
          and deleted_at is null
          and status = 'completed'
          and event_type in ('full_refund', 'partial_refund');

        select coalesce(sum(amount_minor), 0) into v_ss_prior_reversed
        from public.smart_save_events
        where allocation_id = v_ss_allocation_id
          and event_type = 'reversed';

        v_ss_target_reversed := least(
          v_ss_contribution,
          ((v_ss_contribution::numeric
            * least(v_original_txn.amount_minor, v_ss_prior_refunded + p_amount_minor)::numeric)
            / v_original_txn.amount_minor::numeric)::bigint
        );
        v_ss_reversal_minor := greatest(0, v_ss_target_reversed - v_ss_prior_reversed);

        if v_ss_reversal_minor > 0 then
          perform public.reverse_smart_save_partial(
            p_user_id,
            v_ss_allocation_id,
            v_ss_reversal_minor,
            'refund_reversal:' || v_refund.id
          );
        end if;
      end if;
    end if;
  end if;

  -- Build result
  v_result := jsonb_build_object(
    'refund_id', v_refund.id,
    'original_transaction_id', p_original_transaction_id,
    'event_type', p_event_type,
    'amount_minor', p_amount_minor,
    'status', p_status,
    'statement_credit_id', v_statement_credit_id
  );

  -- Audit log
  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, after)
  values (p_user_id, 'web', 'record_refund', 'transaction_refund', v_refund.id, v_result);

  return v_result;
end;
$$;

-- ── 3. Update creditCardPayment service's fetchAdjustmentsMinor to include
--     statement credit applications.
--     This is done in TypeScript, but we add a helper RPC for batch queries.

create or replace function public.get_statement_credit_applied_for_obligations(
  p_user_id        uuid,
  p_obligation_ids uuid[]
) returns table (
  obligation_id  uuid,
  total_minor    bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  return query
  select sca.obligation_id, coalesce(sum(sca.amount_applied_minor), 0)::bigint as total_minor
  from public.cc_statement_credit_applications sca
  where sca.user_id = p_user_id
    and sca.obligation_id = any(p_obligation_ids)
    and sca.reversed_at is null
  group by sca.obligation_id;
end;
$$;

revoke all on function public.get_statement_credit_applied_for_obligations(uuid, uuid[]) from public, anon;
grant execute on function public.get_statement_credit_applied_for_obligations(uuid, uuid[]) to authenticated;

-- Keep the Smart Save mutation private; the refund RPC is the only supported
-- caller. Expose the owner-checked refund RPC only to authenticated sessions.
revoke all on function public.reverse_smart_save_partial(uuid, uuid, bigint, text)
  from public, anon, authenticated, service_role;
revoke all on function public.record_refund(
  uuid, uuid, uuid, refund_event_type, bigint, refund_event_status,
  refund_destination_type, date, text, boolean, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.record_refund(
  uuid, uuid, uuid, refund_event_type, bigint, refund_event_status,
  refund_destination_type, date, text, boolean, boolean
) to authenticated;

-- Keep the legacy p_create_statement_credit argument in record_refund because
-- confirm_command calls it by name. Destination type controls creation.

-- ── 5. Validation: ensure audit_actor 'refund' type exists for audit clarity ─
do $$ begin
  alter type audit_actor add value if not exists 'refund';
exception
  when duplicate_object then null;
end $$;
