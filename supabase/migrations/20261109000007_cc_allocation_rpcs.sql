-- Phase 7D.6: Credit card allocation RPCs.
--
-- allocate_cc_transfer(p_user_id, p_transaction_id)
--   Automatic, oldest-first allocation. Called when a transfer to a CC account
--   is created. Overpayment after all obligations → cc_advance_pool.
--
-- pay_specific_obligation(p_user_id, p_transaction_id, p_obligation_id)
--   User-directed. Applies one payment to one named obligation. Overpayment
--   on the named obligation → cc_advance_pool.
--
-- drain_advance_pool_to_obligation(p_user_id, p_account_id, p_obligation_id)
--   Internal helper. Drains available cc_advance_pool balance to an obligation.
--   Called inline from obligation-creation RPC.
--
-- upsert_cc_obligation(p_user_id, p_account_id, p_statement_date, ...)
--   Atomic obligation upsert + pool drain. Replaces the TypeScript multi-step
--   path so the drain is in the same transaction as obligation creation.
--
-- All RPCs acquire pg_advisory_xact_lock(hashtext(account_id::text)) at start.

-- ── Helper: drain_advance_pool_to_obligation ──────────────────────────────────

create or replace function drain_advance_pool_to_obligation(
  p_user_id      uuid,
  p_account_id   uuid,
  p_obligation_id uuid
) returns bigint  -- returns total amount drained (0 if nothing to drain)
language plpgsql security definer
set search_path = public
as $$
declare
  v_pool        record;
  v_obligation  credit_card_payment_obligations;
  v_drain       bigint;
  v_total_drained bigint := 0;
  v_new_paid    bigint;
  v_new_remaining bigint;
  v_new_status  text;
  v_link_id     uuid;
begin
  -- Lock obligation row
  select * into v_obligation
    from credit_card_payment_obligations
   where id      = p_obligation_id
     and user_id = p_user_id
   for update;

  if not found then
    return 0;
  end if;

  -- Drain available pool entries oldest-first
  for v_pool in
    select * from cc_advance_pool
     where account_id     = p_account_id
       and user_id        = p_user_id
       and status         = 'available'
       and remaining_minor > 0
     order by created_at
     for update
  loop
    -- How much remaining on this obligation?
    v_new_remaining := greatest(0, v_obligation.statement_balance_minor - v_obligation.paid_minor - v_total_drained);
    if v_new_remaining <= 0 then
      exit;
    end if;

    v_drain := least(v_pool.remaining_minor, v_new_remaining);
    if v_drain <= 0 then
      continue;
    end if;

    -- Insert link row (pool-funded)
    insert into credit_card_payment_links
      (user_id, obligation_id, transaction_id, amount_applied_minor, pool_id, source)
    values
      (p_user_id, p_obligation_id, v_pool.transaction_id, v_drain, v_pool.id, 'advance_pool')
    returning id into v_link_id;

    -- Decrement pool remaining
    update cc_advance_pool
       set remaining_minor = remaining_minor - v_drain,
           status = case when remaining_minor - v_drain = 0 then 'fully_allocated' else 'available' end,
           updated_at = now()
     where id = v_pool.id;

    v_total_drained := v_total_drained + v_drain;
  end loop;

  if v_total_drained > 0 then
    v_new_paid      := v_obligation.paid_minor + v_total_drained;
    v_new_remaining := greatest(0, v_obligation.statement_balance_minor - v_new_paid);
    v_new_status    := case
      when v_new_remaining = 0 then 'paid'
      when v_new_paid > 0 then 'partial'
      else 'unpaid'
    end;

    update credit_card_payment_obligations
       set paid_minor  = v_new_paid,
           status      = v_new_status,
           updated_at  = now()
     where id = p_obligation_id;
  end if;

  return v_total_drained;
end;
$$;

grant execute on function drain_advance_pool_to_obligation(uuid, uuid, uuid) to authenticated;


-- ── allocate_cc_transfer ──────────────────────────────────────────────────────

create or replace function allocate_cc_transfer(
  p_user_id        uuid,
  p_transaction_id uuid
) returns json
language plpgsql security definer
set search_path = public
as $$
declare
  v_txn            transactions;
  v_account_id     uuid;
  v_state          cc_transfer_state;
  v_obligations    credit_card_payment_obligations[];
  v_obl            credit_card_payment_obligations;
  v_remaining      bigint;
  v_apply          bigint;
  v_total_to_links bigint := 0;
  v_total_to_pool  bigint := 0;
  v_link_id        uuid;
  v_pool_id        uuid;
begin
  -- Auth check
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;

  -- Resolve account from transaction (shared lock prevents concurrent delete)
  select * into v_txn
    from transactions
   where id      = p_transaction_id
     and user_id = p_user_id
     and type    = 'transfer'
     and deleted_at is null
   for share;

  if not found then
    return json_build_object('outcome', 'unmatched', 'reason', 'Transfer transaction not found.');
  end if;

  v_account_id := v_txn.account_id;

  -- Acquire card-level advisory lock (serializes all CC operations for this card)
  perform pg_advisory_xact_lock(hashtext(v_account_id::text));

  -- Idempotency check
  select * into v_state
    from cc_transfer_state
   where transaction_id = p_transaction_id;

  if found and v_state.status = 'allocated' then
    return json_build_object(
      'outcome',         'already_allocated',
      'total_to_links',  v_state.total_to_links,
      'total_to_pool',   v_state.total_to_pool
    );
  end if;

  v_remaining := v_txn.amount_minor;

  -- Allocate to unpaid/partial obligations, oldest-first by statement_date
  for v_obl in
    select * from credit_card_payment_obligations
     where account_id = v_account_id
       and user_id    = p_user_id
       and status    != 'paid'
     order by statement_date asc
     for update
  loop
    if v_remaining <= 0 then exit; end if;

    v_apply := least(
      v_remaining,
      greatest(0, v_obl.statement_balance_minor - v_obl.paid_minor)
    );

    if v_apply <= 0 then continue; end if;

    insert into credit_card_payment_links
      (user_id, obligation_id, transaction_id, amount_applied_minor, source)
    values
      (p_user_id, v_obl.id, p_transaction_id, v_apply, 'direct')
    returning id into v_link_id;

    update credit_card_payment_obligations
       set paid_minor  = v_obl.paid_minor + v_apply,
           status      = case when v_obl.paid_minor + v_apply >= v_obl.statement_balance_minor then 'paid' else 'partial' end,
           updated_at  = now()
     where id = v_obl.id;

    v_total_to_links := v_total_to_links + v_apply;
    v_remaining      := v_remaining - v_apply;
  end loop;

  -- Overpayment: remaining goes to cc_advance_pool
  if v_remaining > 0 then
    insert into cc_advance_pool
      (user_id, account_id, transaction_id, amount_minor, remaining_minor, status)
    values
      (p_user_id, v_account_id, p_transaction_id, v_remaining, v_remaining, 'available')
    returning id into v_pool_id;

    v_total_to_pool := v_remaining;
  end if;

  -- Write idempotency state
  insert into cc_transfer_state
    (transaction_id, user_id, status, total_to_links, total_to_pool)
  values
    (p_transaction_id, p_user_id, 'allocated', v_total_to_links, v_total_to_pool)
  on conflict (transaction_id) do update set
    status         = 'allocated',
    total_to_links = excluded.total_to_links,
    total_to_pool  = excluded.total_to_pool,
    updated_at     = now();

  return json_build_object(
    'outcome',         'allocated',
    'total_to_links',  v_total_to_links,
    'total_to_pool',   v_total_to_pool
  );
end;
$$;

grant execute on function allocate_cc_transfer(uuid, uuid) to authenticated;


-- ── pay_specific_obligation ───────────────────────────────────────────────────

create or replace function pay_specific_obligation(
  p_user_id        uuid,
  p_transaction_id uuid,
  p_obligation_id  uuid
) returns json
language plpgsql security definer
set search_path = public
as $$
declare
  v_txn        transactions;
  v_obligation credit_card_payment_obligations;
  v_state      cc_transfer_state;
  v_apply      bigint;
  v_remaining  bigint;
  v_link_id    uuid;
  v_pool_id    uuid;
  v_new_paid   bigint;
  v_new_status text;
begin
  -- Auth check
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;

  -- Resolve transaction
  select * into v_txn
    from transactions
   where id      = p_transaction_id
     and user_id = p_user_id
     and type    = 'transfer'
     and deleted_at is null
   for share;

  if not found then
    return json_build_object('outcome', 'unmatched', 'reason', 'Transfer transaction not found.');
  end if;

  -- Acquire card-level advisory lock
  perform pg_advisory_xact_lock(hashtext(v_txn.account_id::text));

  -- Idempotency check
  select * into v_state
    from cc_transfer_state
   where transaction_id = p_transaction_id;

  if found and v_state.status = 'allocated' then
    return json_build_object(
      'outcome',         'already_allocated',
      'total_to_links',  v_state.total_to_links,
      'total_to_pool',   v_state.total_to_pool
    );
  end if;

  -- Lock and validate the named obligation
  select * into v_obligation
    from credit_card_payment_obligations
   where id         = p_obligation_id
     and user_id    = p_user_id
     and account_id = v_txn.account_id
   for update;

  if not found then
    return json_build_object('outcome', 'unmatched', 'reason', 'Obligation not found or does not belong to this card.');
  end if;

  -- Check for existing active link (idempotent for this obligation)
  if exists(
    select 1 from credit_card_payment_links
     where obligation_id  = p_obligation_id
       and transaction_id = p_transaction_id
       and reversed_at    is null
  ) then
    return json_build_object(
      'outcome',      'already_allocated',
      'obligation_id', p_obligation_id,
      'reason',       'Transaction already applied to this obligation.'
    );
  end if;

  -- How much to apply to the named obligation
  v_apply := least(
    v_txn.amount_minor,
    greatest(0, v_obligation.statement_balance_minor - v_obligation.paid_minor)
  );

  if v_apply > 0 then
    insert into credit_card_payment_links
      (user_id, obligation_id, transaction_id, amount_applied_minor, source)
    values
      (p_user_id, p_obligation_id, p_transaction_id, v_apply, 'direct')
    returning id into v_link_id;

    v_new_paid   := v_obligation.paid_minor + v_apply;
    v_new_status := case when v_new_paid >= v_obligation.statement_balance_minor then 'paid' else 'partial' end;

    update credit_card_payment_obligations
       set paid_minor  = v_new_paid,
           status      = v_new_status,
           updated_at  = now()
     where id = p_obligation_id;
  end if;

  -- Remaining (overpayment) → cc_advance_pool
  v_remaining := v_txn.amount_minor - v_apply;
  if v_remaining > 0 then
    insert into cc_advance_pool
      (user_id, account_id, transaction_id, amount_minor, remaining_minor, status)
    values
      (p_user_id, v_txn.account_id, p_transaction_id, v_remaining, v_remaining, 'available')
    returning id into v_pool_id;
  end if;

  -- Write idempotency state
  insert into cc_transfer_state
    (transaction_id, user_id, status, total_to_links, total_to_pool)
  values
    (p_transaction_id, p_user_id, 'allocated', v_apply, v_remaining)
  on conflict (transaction_id) do update set
    status         = 'allocated',
    total_to_links = excluded.total_to_links,
    total_to_pool  = excluded.total_to_pool,
    updated_at     = now();

  return json_build_object(
    'outcome',         'allocated',
    'obligation_id',   p_obligation_id,
    'amount_applied',  v_apply,
    'total_to_pool',   v_remaining
  );
end;
$$;

grant execute on function pay_specific_obligation(uuid, uuid, uuid) to authenticated;


-- ── upsert_cc_obligation ──────────────────────────────────────────────────────
-- Atomic obligation upsert + pool drain.
-- Replaces the TypeScript multi-step upsertCreditCardObligation path.

create or replace function upsert_cc_obligation(
  p_user_id                uuid,
  p_account_id             uuid,
  p_statement_date         date,
  p_period_start           date,
  p_period_end             date,
  p_statement_balance_minor bigint,
  p_due_date               date
) returns json
language plpgsql security definer
set search_path = public
as $$
declare
  v_obligation_id uuid;
  v_existing      credit_card_payment_obligations;
  v_paid          bigint;
  v_remaining     bigint;
  v_status        text;
  v_drained       bigint;
  v_is_new        boolean := false;
begin
  -- Auth check
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;

  -- Acquire card-level advisory lock
  perform pg_advisory_xact_lock(hashtext(p_account_id::text));

  -- Try INSERT first (optimistic)
  insert into credit_card_payment_obligations
    (user_id, account_id, statement_date, period_start, period_end,
     statement_balance_minor, paid_minor, status, due_date, original_due_date)
  values
    (p_user_id, p_account_id, p_statement_date, p_period_start, p_period_end,
     p_statement_balance_minor, 0, 'unpaid', p_due_date, p_due_date)
  on conflict (account_id, statement_date) do nothing
  returning id into v_obligation_id;

  if v_obligation_id is not null then
    v_is_new := true;
    v_paid   := 0;
    v_status := 'unpaid';
  else
    -- Row already exists
    select * into v_existing
      from credit_card_payment_obligations
     where account_id    = p_account_id
       and statement_date = p_statement_date
       and user_id        = p_user_id
     for update;

    v_obligation_id := v_existing.id;
    v_paid          := v_existing.paid_minor;

    -- Update mutable fields (immutability trigger protects frozen fields)
    -- Only update statement_balance_minor if not yet frozen
    if v_existing.original_statement_balance_minor is null then
      v_remaining := greatest(0, p_statement_balance_minor - v_paid);
      v_status    := case
        when v_remaining = 0 and v_paid > 0 then 'paid'
        when v_paid > 0 then 'partial'
        else 'unpaid'
      end;
      update credit_card_payment_obligations
         set statement_balance_minor = p_statement_balance_minor,
             period_start            = p_period_start,
             period_end              = p_period_end,
             due_date                = p_due_date,
             status                  = v_status,
             updated_at              = now()
       where id = v_obligation_id;
    else
      -- Frozen: recalculate status from existing frozen balance
      v_remaining := greatest(0, v_existing.statement_balance_minor - v_paid);
      v_status    := v_existing.status;
    end if;
  end if;

  -- Drain advance pool to this obligation (new obligations may have pending pool cash)
  if v_is_new then
    v_drained := drain_advance_pool_to_obligation(p_user_id, p_account_id, v_obligation_id);
    -- Re-read status after drain
    select paid_minor, status into v_paid, v_status
      from credit_card_payment_obligations
     where id = v_obligation_id;
  end if;

  v_remaining := greatest(0, p_statement_balance_minor - v_paid);
  if v_existing.original_statement_balance_minor is not null then
    v_remaining := greatest(0, v_existing.statement_balance_minor - v_paid);
  end if;

  return json_build_object(
    'id',                       v_obligation_id,
    'account_id',               p_account_id,
    'statement_date',           p_statement_date,
    'period_start',             p_period_start,
    'period_end',               p_period_end,
    'statement_balance_minor',  p_statement_balance_minor,
    'paid_minor',               v_paid,
    'remaining_minor',          v_remaining,
    'status',                   v_status,
    'due_date',                 p_due_date,
    'is_new',                   v_is_new
  );
end;
$$;

grant execute on function upsert_cc_obligation(uuid, uuid, date, date, date, bigint, date) to authenticated;
