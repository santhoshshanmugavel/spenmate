-- Preserve existing payment/advance mechanics, capping cash allocations at net payable.
create or replace function drain_advance_pool_to_obligation(
  p_user_id      uuid,
  p_account_id   uuid,
  p_obligation_id uuid
) returns bigint  -- returns total amount drained (0 if nothing to drain)
language plpgsql security definer
set search_path = public, pg_temp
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
  if auth.uid() is null or p_user_id is distinct from auth.uid() then raise exception 'not_authorized'; end if;
  select * into v_obligation
    from credit_card_payment_obligations
   where id      = p_obligation_id
     and user_id = p_user_id
     and account_id = p_account_id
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
    v_new_remaining := greatest(0, statement_remaining_payable_minor(v_obligation.id) - v_total_drained);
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
    v_new_remaining := statement_remaining_payable_minor(v_obligation.id, v_new_paid);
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

create or replace function public.allocate_cc_transfer_internal(
  p_user_id        uuid,
  p_transaction_id uuid
) returns json
language plpgsql security definer
set search_path = public, pg_temp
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
  -- Internal allocation only (owner-executable); public callers use the
  -- guarded transfer wrapper. Authenticated sessions must match the owner.
  if p_user_id is null
     or (auth.uid() is not null and p_user_id is distinct from auth.uid()) then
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
      statement_remaining_payable_minor(v_obl.id)
    );

    if v_apply <= 0 then continue; end if;

    insert into credit_card_payment_links
      (user_id, obligation_id, transaction_id, amount_applied_minor, source)
    values
      (p_user_id, v_obl.id, p_transaction_id, v_apply, 'direct')
    returning id into v_link_id;

    update credit_card_payment_obligations
       set paid_minor  = v_obl.paid_minor + v_apply,
           status      = case when statement_remaining_payable_minor(v_obl.id, v_obl.paid_minor + v_apply) = 0 then 'paid' else 'partial' end,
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

create or replace function pay_specific_obligation(
  p_user_id        uuid,
  p_transaction_id uuid,
  p_obligation_id  uuid
) returns json
language plpgsql security definer
set search_path = public, pg_temp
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
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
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
    statement_remaining_payable_minor(v_obligation.id)
  );

  if v_apply > 0 then
    insert into credit_card_payment_links
      (user_id, obligation_id, transaction_id, amount_applied_minor, source)
    values
      (p_user_id, p_obligation_id, p_transaction_id, v_apply, 'direct')
    returning id into v_link_id;

    v_new_paid   := v_obligation.paid_minor + v_apply;
    v_new_status := case when statement_remaining_payable_minor(v_obligation.id, v_new_paid) = 0 then 'paid' else 'partial' end;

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
set search_path = public, pg_temp
as $$
declare
  v_obligation_id uuid;
  v_existing      credit_card_payment_obligations;
  v_paid          bigint;
  v_remaining     bigint;
  v_balance       bigint;
  v_status        text;
  v_drained       bigint;
  v_is_new        boolean := false;
begin
  -- Auth check
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized';
  end if;

  perform 1 from public.accounts
   where id = p_account_id and user_id = p_user_id and type = 'credit_card'
   for share;
  if not found then raise exception 'account_not_eligible'; end if;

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
    v_balance := p_statement_balance_minor;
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
    if v_existing.original_statement_balance_minor is null and v_existing.status <> 'paid' then
      v_balance := p_statement_balance_minor;
      update credit_card_payment_obligations
         set statement_balance_minor = p_statement_balance_minor,
              period_start            = p_period_start,
              period_end              = p_period_end,
              due_date                = p_due_date,
              updated_at              = now()
       where id = v_obligation_id;
    else
      -- Frozen: recalculate status from existing frozen balance
      v_balance := coalesce(v_existing.statement_balance_minor,v_paid);
    end if;
  end if;

  v_remaining := statement_remaining_payable_minor(v_obligation_id);
  select paid_minor into v_paid from credit_card_payment_obligations where id=v_obligation_id;
  v_status := case
    when v_remaining=0 then 'paid'
    when v_paid+statement_non_cash_minor(v_obligation_id)>0 then 'partial'
    else 'unpaid' end;
  update credit_card_payment_obligations set status=v_status,updated_at=now()
   where id=v_obligation_id and status is distinct from v_status;

  -- Drain advance pool to this obligation (new obligations may have pending pool cash)
  if v_is_new then
    v_drained := drain_advance_pool_to_obligation(p_user_id, p_account_id, v_obligation_id);
    -- Re-read status after drain
    select paid_minor, status into v_paid, v_status
      from credit_card_payment_obligations
     where id = v_obligation_id;
  end if;

  v_remaining := statement_remaining_payable_minor(v_obligation_id);
  v_status := case
    when v_remaining=0 then 'paid'
    when v_paid+statement_non_cash_minor(v_obligation_id)>0 then 'partial'
    else 'unpaid' end;
  update credit_card_payment_obligations set status=v_status,updated_at=now()
   where id=v_obligation_id and status is distinct from v_status;

  return json_build_object(
    'id',                       v_obligation_id,
    'account_id',               p_account_id,
    'statement_date',           p_statement_date,
    'period_start',             p_period_start,
    'period_end',               p_period_end,
    'statement_balance_minor',  v_balance,
    'paid_minor',               v_paid,
    'remaining_minor',          v_remaining,
    'status',                   v_status,
    'due_date',                 p_due_date,
    'is_new',                   v_is_new
  );
end;
$$;

create or replace function apply_payment_to_obligation(
  p_user_id        uuid,
  p_obligation_id  uuid,
  p_transaction_id uuid
) returns json
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_obligation  credit_card_payment_obligations;
  v_txn         transactions;
  v_link_id     uuid;
  v_existing_link_id uuid;
  v_amount      bigint;
  v_new_paid    bigint;
  v_new_remaining bigint;
  v_new_status  text;
begin
  -- Auth check: caller must be the owner
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized';
  end if;

  -- Lock the obligation row to serialize concurrent payments
  select * into v_obligation
    from credit_card_payment_obligations
   where id = p_obligation_id
     and user_id = p_user_id
   for update;

  if not found then
    return json_build_object('outcome', 'unmatched', 'reason', 'Obligation not found.');
  end if;

  if v_obligation.status = 'paid' then
    return json_build_object(
      'outcome', 'already_paid',
      'obligation_id', p_obligation_id,
      'remaining_minor', 0
    );
  end if;

  -- Validate the transaction
  select * into v_txn
    from transactions
   where id = p_transaction_id
     and user_id = p_user_id
     and account_id = v_obligation.account_id
     and type = 'transfer'
     and deleted_at is null;

  if not found then
    return json_build_object(
      'outcome', 'unmatched',
      'reason', 'Transaction not found or does not match obligation account.'
    );
  end if;

  -- Idempotency: check for an existing non-reversed link
  select id into v_existing_link_id
    from credit_card_payment_links
   where obligation_id = p_obligation_id
     and transaction_id = p_transaction_id
     and reversed_at is null
   limit 1;

  if found then
    return json_build_object(
      'outcome', 'already_paid',
      'obligation_id', p_obligation_id,
      'reason', 'Transaction already applied to this obligation.'
    );
  end if;

  -- Calculate amount: capped at remaining balance (re-read from locked row)
  v_amount := least(
    v_txn.amount_minor,
    statement_remaining_payable_minor(v_obligation.id)
  );

  if v_amount <= 0 then
    return json_build_object(
      'outcome', 'already_paid',
      'obligation_id', p_obligation_id,
      'remaining_minor', 0
    );
  end if;

  -- Insert payment link
  insert into credit_card_payment_links
    (user_id, obligation_id, transaction_id, amount_applied_minor)
  values
    (p_user_id, p_obligation_id, p_transaction_id, v_amount)
  returning id into v_link_id;

  -- Atomically update paid_minor using the locked row's value
  v_new_paid      := v_obligation.paid_minor + v_amount;
  v_new_remaining := statement_remaining_payable_minor(v_obligation.id, v_new_paid);
  v_new_status    := case
    when v_new_remaining = 0 then 'paid'
    else 'partial'
  end;

  update credit_card_payment_obligations
     set paid_minor  = v_new_paid,
         status      = v_new_status,
         updated_at  = now()
   where id = p_obligation_id;

  return json_build_object(
    'outcome',               'matched',
    'obligation_id',         p_obligation_id,
    'link_id',               v_link_id,
    'amount_applied_minor',  v_amount,
    'new_status',            v_new_status,
    'remaining_minor',       v_new_remaining
  );
end;
$$;

create or replace function reverse_payment_allocation(
  p_user_id        uuid,
  p_transaction_id uuid
) returns json
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_link      record;
  v_obligation credit_card_payment_obligations;
  v_new_paid  bigint;
  v_new_remaining bigint;
  v_new_status text;
  v_reversed  json[] := '{}';
begin
  -- Auth check
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized';
  end if;

  -- Process each non-reversed link for this transaction
  for v_link in
    select l.id as link_id,
           l.obligation_id,
           l.amount_applied_minor
      from credit_card_payment_links l
     where l.transaction_id = p_transaction_id
       and l.user_id        = p_user_id
       and l.reversed_at    is null
     order by l.created_at
  loop
    -- Lock the obligation row
    select * into v_obligation
      from credit_card_payment_obligations
     where id      = v_link.obligation_id
       and user_id = p_user_id
     for update;

    if not found then
      continue; -- obligation deleted; skip this link
    end if;

    -- Mark link reversed
    update credit_card_payment_links
       set reversed_at = now(),
           updated_at  = now()
     where id = v_link.link_id;

    -- Decrement paid_minor, floor at 0
    v_new_paid      := greatest(0, v_obligation.paid_minor - v_link.amount_applied_minor);
    v_new_remaining := statement_remaining_payable_minor(v_obligation.id, v_new_paid);
    v_new_status    := case
      when v_new_remaining = 0 then 'paid'
      when v_new_paid + statement_non_cash_minor(v_obligation.id) <= 0 then 'unpaid'
      else 'partial'
    end;

    update credit_card_payment_obligations
       set paid_minor  = v_new_paid,
           status      = v_new_status,
           updated_at  = now()
     where id = v_link.obligation_id;

    v_reversed := v_reversed || json_build_object(
      'link_id',              v_link.link_id,
      'obligation_id',        v_link.obligation_id,
      'amount_reversed_minor', v_link.amount_applied_minor,
      'new_obligation_status', v_new_status
    )::json;
  end loop;

  return json_build_object('reversed', to_json(v_reversed));
end;
$$;

create or replace function reverse_payment_allocation_v2(
  p_user_id        uuid,
  p_transaction_id uuid
) returns json
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_txn            transactions;
  v_state          cc_transfer_state;
  v_state_found    boolean := false;   -- R-2: captured immediately after SELECT INTO v_state
  v_link           record;             -- R-1: record type; fields resolved by name from SELECT
  v_obl            credit_card_payment_obligations;
  v_pool           cc_advance_pool;
  v_total_reversed bigint := 0;
  v_obl_ids        uuid[];
  v_obl_id         uuid;
  v_new_paid       bigint;
  v_new_status     text;
  v_restored_pool_minor bigint;
begin
  -- Auth check
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized';
  end if;

  -- Resolve transaction (shared lock prevents concurrent delete)
  select * into v_txn
    from transactions
   where id      = p_transaction_id
     and user_id = p_user_id
   for share;

  if not found then
    return json_build_object('outcome', 'unmatched', 'reason', 'Transaction not found.');
  end if;

  -- Acquire card-level advisory lock
  perform pg_advisory_xact_lock(hashtext(v_txn.account_id::text));

  -- Idempotency check
  select * into v_state
    from cc_transfer_state
   where transaction_id = p_transaction_id;

  v_state_found := FOUND;   -- R-2: capture before any other SQL can overwrite FOUND

  if v_state_found and v_state.status = 'reversed' then
    return json_build_object(
      'outcome',         'already_reversed',
      'transaction_id',  p_transaction_id
    );
  end if;

  -- Collect affected obligation IDs (before we mark links reversed)
  select array_agg(distinct obligation_id)
    into v_obl_ids
    from credit_card_payment_links
   where transaction_id = p_transaction_id
     and user_id        = p_user_id
     and reversed_at    is null;

  if v_obl_ids is null then
    -- Pool-only overpayment still has a financial effect: mark its pool source
    -- reversed exactly once even though no obligation links exist.
    update cc_advance_pool set status='reversed',updated_at=now()
     where transaction_id=p_transaction_id and user_id=p_user_id and status <> 'reversed';
    if v_state_found then
      update cc_transfer_state set status='reversed',updated_at=now()
       where transaction_id=p_transaction_id;
    else
      insert into cc_transfer_state(transaction_id,user_id,status,total_to_links,total_to_pool)
      values(p_transaction_id,p_user_id,'reversed',0,0)
      on conflict(transaction_id) do update set status='reversed',updated_at=now();
    end if;
    return json_build_object('outcome','reversed','transaction_id',p_transaction_id,'total_reversed',0,'pool_reversed',true);
  end if;

  -- Reverse each active link, adjust obligations, restore pool
  for v_link in
    select l.*, o.statement_balance_minor, o.paid_minor as obl_paid_minor
      from credit_card_payment_links l
      join credit_card_payment_obligations o on o.id = l.obligation_id
     where l.transaction_id = p_transaction_id
       and l.user_id        = p_user_id
       and l.reversed_at    is null
     order by l.created_at
     for update of l
  loop
    -- Mark link reversed
    update credit_card_payment_links
       set reversed_at = now(),
           updated_at  = now()
     where id = v_link.id;

    v_total_reversed := v_total_reversed + v_link.amount_applied_minor;

    -- Restore pool balance if this link was pool-funded
    if v_link.pool_id is not null then
      select * into v_pool
        from cc_advance_pool
       where id = v_link.pool_id
       for update;

      if found then
        v_restored_pool_minor := v_pool.remaining_minor + v_link.amount_applied_minor;
        update cc_advance_pool
           set remaining_minor = v_restored_pool_minor,
               status = case
                 when v_restored_pool_minor >= v_pool.amount_minor then 'available'
                 when v_restored_pool_minor > 0 then 'available'
                 else 'fully_allocated'
               end,
               updated_at = now()
         where id = v_link.pool_id;
      end if;
    end if;
  end loop;

  -- Recalculate paid_minor and status for each affected obligation
  foreach v_obl_id in array v_obl_ids
  loop
    -- Lock the obligation row
    select * into v_obl
      from credit_card_payment_obligations
     where id      = v_obl_id
       and user_id = p_user_id
     for update;

    if not found then continue; end if;

    -- Recompute paid_minor from active links (source of truth)
    select coalesce(sum(amount_applied_minor), 0)
      into v_new_paid
      from credit_card_payment_links
     where obligation_id  = v_obl_id
       and user_id        = p_user_id
       and reversed_at    is null;

    v_new_status := case
      when statement_remaining_payable_minor(v_obl.id,v_new_paid) = 0 then 'paid'
      when v_new_paid = 0 and statement_non_cash_minor(v_obl.id) = 0 then 'unpaid'
      else 'partial'
    end;

    update credit_card_payment_obligations
       set paid_minor  = v_new_paid,
           status      = v_new_status,
           updated_at  = now()
     where id = v_obl_id;
  end loop;

  -- Also reverse any direct pool entries (overpayment that went to pool)
  -- Mark pool entry reversed if it was funded by this transaction
  update cc_advance_pool
     set status     = 'reversed',
         updated_at = now()
   where transaction_id = p_transaction_id
     and user_id        = p_user_id
     and status        != 'reversed';

  -- Update idempotency state
  if v_state_found then   -- R-2: FOUND after pool UPDATE would be stale; use captured sentinel
    update cc_transfer_state
       set status     = 'reversed',
           updated_at = now()
     where transaction_id = p_transaction_id;
  else
    insert into cc_transfer_state
      (transaction_id, user_id, status, total_to_links, total_to_pool)
    values
      (p_transaction_id, p_user_id, 'reversed', v_total_reversed, 0)
    on conflict (transaction_id) do update set
      status     = 'reversed',
      updated_at = now();
  end if;

  return json_build_object(
    'outcome',         'reversed',
    'transaction_id',  p_transaction_id,
    'total_reversed',  v_total_reversed,
    'obligations_affected', array_length(v_obl_ids, 1)
  );
end;
$$;

CREATE OR REPLACE FUNCTION mark_obligation_paid_externally(
  p_user_id       uuid,
  p_obligation_id uuid,
  p_note          text DEFAULT 'Marked paid externally by user'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_obl            record;
  v_net_remaining  bigint;
BEGIN
  IF auth.uid() IS NULL OR p_user_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'not_authorized'; END IF;
  -- Lock the obligation row for the duration of this transaction.
  -- Read cash and non-cash settlement under the same obligation lock.
  SELECT id, account_id, statement_balance_minor, paid_minor, status
    INTO v_obl
    FROM credit_card_payment_obligations
   WHERE id = p_obligation_id AND user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'Obligation not found.');
  END IF;

  -- Already fully settled via regular payment links.
  IF v_obl.status = 'paid' THEN
    RETURN jsonb_build_object('ok', true);
  END IF;

  v_net_remaining := statement_remaining_payable_minor(v_obl.id);

  -- Already settled via prior adjustment(s).
  IF v_net_remaining <= 0 THEN
    RETURN jsonb_build_object('ok', true);
  END IF;

  -- Insert idempotently: if the unique index fires (concurrent duplicate),
  -- DO NOTHING ensures we still return ok:true without raising an error.
  INSERT INTO cc_reconciliation_adjustments (
    user_id, account_id, obligation_id,
    amount_minor, adjustment_type, source_evidence, note
  ) VALUES (
    p_user_id, v_obl.account_id, p_obligation_id,
    v_net_remaining, 'balance_correction', 'user_confirmed', p_note
  )
  ON CONFLICT (obligation_id) WHERE source_evidence = 'user_confirmed'
  DO NOTHING;

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- Card-payment transfer and obligation allocation are one database transaction.
-- The original transfer RPC remains the sole balance/ledger writer; the wrapper
-- adds only the idempotent allocation step and rolls the transfer back if it fails.
alter function public.transfer(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor)
  rename to transfer_before_card_allocation;
revoke all on function public.transfer_before_card_allocation(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor)
  from public,anon,authenticated,service_role;
alter function public.transfer_before_card_allocation(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor)
  set search_path = public, pg_temp;

create function public.transfer(
  p_user_id uuid,
  p_from_account_id uuid,
  p_to_account_id uuid,
  p_amount_minor bigint,
  p_occurred_at timestamptz,
  p_description text default null,
  p_actor audit_actor default 'web'
) returns table(from_leg transactions,to_leg transactions)
language plpgsql security definer set search_path=public, pg_temp as $$
declare
  v_result record;
  v_to_type account_type;
begin
  -- Authenticated callers may only transfer for themselves. Trusted
  -- service-role callers reach this body only through the owner-scoped wrappers.
  if p_user_id is null
     or (auth.uid() is not null and p_user_id is distinct from auth.uid()) then
    raise exception 'not_authorized';
  end if;
  select type into v_to_type from accounts where id=p_to_account_id and user_id=p_user_id;
  if not found then raise exception 'account_not_found'; end if;
  select * into strict v_result
    from transfer_before_card_allocation(p_user_id,p_from_account_id,p_to_account_id,
      p_amount_minor,p_occurred_at,p_description,p_actor);
  if v_to_type='credit_card' then
    perform public.allocate_cc_transfer_internal(p_user_id,(v_result.to_leg).id);
  end if;
  return query select v_result.from_leg,v_result.to_leg;
end $$;
revoke all on function public.transfer(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor) from public,anon,service_role;
grant execute on function public.transfer(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor) to authenticated;

-- Payment-link reversal and ledger deletion must commit or roll back together.
alter function public.delete_transaction(uuid,uuid,audit_actor)
  rename to delete_transaction_before_payment_reversal;
revoke all on function public.delete_transaction_before_payment_reversal(uuid,uuid,audit_actor)
  from public,anon,authenticated,service_role;
alter function public.delete_transaction_before_payment_reversal(uuid,uuid,audit_actor)
  set search_path = public, pg_temp;
create function public.delete_transaction(
  p_user_id uuid,
  p_transaction_id uuid,
  p_actor audit_actor default 'web'
) returns void language plpgsql security definer set search_path=public, pg_temp as $$
declare
  v_txn transactions;
  v_pair transactions;
  v_card_payment boolean := false;
begin
  if auth.uid() is null or p_user_id is distinct from auth.uid() then raise exception 'not_authorized'; end if;
  select * into v_txn from transactions
   where id=p_transaction_id and user_id=p_user_id and deleted_at is null for update;
  if not found then raise exception 'transaction_not_found'; end if;
  if v_txn.type='transfer' and v_txn.transfer_pair_id is not null then
    select * into v_pair from transactions
     where id=v_txn.transfer_pair_id and user_id=p_user_id and deleted_at is null for share;
    if not found then raise exception 'transfer_pair_not_found'; end if;
    select exists(select 1 from accounts where user_id=p_user_id
      and id in (v_txn.account_id,v_pair.account_id) and type='credit_card')
      into v_card_payment;
  end if;
  if v_card_payment then
    perform reverse_payment_allocation_v2(p_user_id,p_transaction_id);
  end if;
  perform delete_transaction_before_payment_reversal(p_user_id,p_transaction_id,p_actor);
end $$;
revoke all on function public.delete_transaction(uuid,uuid,audit_actor) from public,anon;
grant execute on function public.delete_transaction(uuid,uuid,audit_actor) to authenticated,service_role;

-- Keep the older RPC name as a typed compatibility alias without retaining
-- its pre-refund arithmetic implementation.
create or replace function public.reverse_payment_allocation(
  p_user_id uuid,
  p_transaction_id uuid
) returns json language sql security definer set search_path=public, pg_temp as $$
  select public.reverse_payment_allocation_v2(p_user_id,p_transaction_id)
$$;
revoke all on function public.reverse_payment_allocation(uuid,uuid) from public,anon;
grant execute on function public.reverse_payment_allocation(uuid,uuid) to authenticated;

-- SECURITY DEFINER RPCs must not inherit PostgreSQL's default PUBLIC execute
-- grant. Keep internal helpers owner-only and expose only the user-scoped
-- payment commands to authenticated sessions.
revoke all on function public.drain_advance_pool_to_obligation(uuid,uuid,uuid),
  public.allocate_cc_transfer_internal(uuid,uuid),
  public.transfer_before_card_allocation(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor),
  public.delete_transaction_before_payment_reversal(uuid,uuid,audit_actor)
  from public,anon,authenticated,service_role;

revoke all on function public.allocate_cc_transfer(uuid,uuid),
  public.pay_specific_obligation(uuid,uuid,uuid),
  public.upsert_cc_obligation(uuid,uuid,date,date,date,bigint,date),
  public.apply_payment_to_obligation(uuid,uuid,uuid),
  public.reverse_payment_allocation(uuid,uuid),
  public.reverse_payment_allocation_v2(uuid,uuid),
  public.mark_obligation_paid_externally(uuid,uuid,text),
  public.transfer(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor),
  public.delete_transaction(uuid,uuid,audit_actor)
  from public,anon,authenticated,service_role;

grant execute on function public.allocate_cc_transfer_internal(uuid,uuid),
  public.pay_specific_obligation(uuid,uuid,uuid),
  public.upsert_cc_obligation(uuid,uuid,date,date,date,bigint,date),
  public.apply_payment_to_obligation(uuid,uuid,uuid),
  public.reverse_payment_allocation(uuid,uuid),
  public.reverse_payment_allocation_v2(uuid,uuid),
  public.mark_obligation_paid_externally(uuid,uuid,text),
  public.transfer(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor),
  public.delete_transaction(uuid,uuid,audit_actor)
  to authenticated;
