-- Phase MP13 — Smart Save RPC security fixes.
--
-- Corrections applied by this migration (all create or replace function):
--
--   1. AUTH CHECK: All 5 RPCs now check p_user_id = auth.uid() at entry.
--      Pattern matches existing CC RPCs (allocate_cc_transfer, upsert_cc_obligation).
--
--   2. ACCOUNT ATTRIBUTION (capture_smart_save): The advisory balance check now
--      uses account_id DERIVED from the transaction row, not the caller-supplied
--      p_account_id. p_account_id is kept in the signature for backward compat
--      but validated to match the transaction's account when both are present.
--
--   3. ACCOUNT ATTRIBUTION (confirm_cc_smart_save): Same fix — traverses
--      allocation → source_transaction → account_id. p_account_id validated.
--
--   4. PENDING_CC CANCELLATION (reverse_smart_save): Now accepts pending_cc
--      allocations and cancels them (reduces total_pending_cc_minor instead of
--      total_reversed_minor). Useful when a CC expense is voided before the
--      CC is paid.
--
-- Known limitation NOT addressed here (Phase 3):
--   The advisory balance check in capture_smart_save and confirm_cc_smart_save
--   compares Smart Save confirmed + new_contribution against accounts.balance_minor
--   without subtracting other virtual reservations (commitment reserved_minor).
--   This is intentional: Smart Save never debits the account, and querying all
--   reservation systems would create cross-service coupling. Phase 3 integrates
--   Smart Save into Safe-to-Spend which provides the full picture at display time.
--
-- Known limitation NOT addressed here:
--   reverse_smart_save reverses the full allocation amount only (no partial reversal).
--   Partial reversal requires a p_amount_minor parameter and a new 'partially_reversed'
--   status; deferred to a future migration when the product requires it.

-- ============================================================
-- capture_smart_save (corrected)
-- ============================================================
create or replace function public.capture_smart_save(
  p_user_id            uuid,
  p_transaction_id     uuid,
  p_contribution_minor bigint,
  p_config_snapshot    jsonb,
  p_currency           char(3),
  p_account_id         uuid,   -- backward compat; validated against transaction
  p_idempotency_key    text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing_event_id  uuid;
  v_allocation_id      uuid;
  v_pool_id            uuid;
  v_captured_total     bigint;
  v_released_total     bigint;
  v_reversed_total     bigint;
  v_confirmed          bigint;
  v_account_balance    bigint;
  v_event_id           uuid;
  v_txn_user_id        uuid;
  v_txn_deleted        timestamptz;
  v_txn_type           text;
  v_txn_account_id     uuid;
begin
  -- Auth: caller must be the user they claim to be.
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;

  -- Idempotency: return existing result if already processed.
  select e.id, e.allocation_id
    into v_existing_event_id, v_allocation_id
    from public.smart_save_events e
   where e.idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object(
      'allocation_id', v_allocation_id,
      'idempotent', true,
      'status', 'confirmed'
    );
  end if;

  if p_contribution_minor <= 0 then
    raise exception 'contribution_minor must be positive' using errcode = 'P0001';
  end if;

  -- Validate transaction: belongs to p_user_id, not soft-deleted, type expense.
  -- Also read account_id to avoid relying on caller-supplied p_account_id.
  select t.user_id, t.deleted_at, t.type, t.account_id
    into v_txn_user_id, v_txn_deleted, v_txn_type, v_txn_account_id
    from public.transactions t
   where t.id = p_transaction_id;
  if not found then
    raise exception 'transaction not found' using errcode = 'P0002';
  end if;
  if v_txn_user_id <> p_user_id then
    raise exception 'transaction does not belong to user' using errcode = 'P0003';
  end if;
  if v_txn_deleted is not null then
    raise exception 'transaction is deleted' using errcode = 'P0004';
  end if;
  if v_txn_type <> 'expense' then
    raise exception 'only expense transactions can be captured' using errcode = 'P0005';
  end if;
  -- Validate p_account_id against the transaction's actual account.
  if p_account_id is not null and p_account_id <> v_txn_account_id then
    raise exception 'p_account_id does not match transaction account' using errcode = 'P0012';
  end if;

  -- Validate no existing allocation for this transaction.
  if exists (
    select 1 from public.smart_save_allocations a
     where a.source_transaction_id = p_transaction_id
  ) then
    raise exception 'allocation already exists for this transaction' using errcode = 'P0006';
  end if;

  -- Ensure pool row exists before we lock it.
  insert into public.smart_save_pools (user_id, currency)
  values (p_user_id, p_currency)
  on conflict (user_id, currency) do nothing;

  -- Serialize: lock the pool row.
  select sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    into v_pool_id, v_captured_total, v_released_total, v_reversed_total
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = p_currency
     for update;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  -- Advisory over-reservation check using DERIVED account_id from transaction.
  select a.balance_minor into v_account_balance
    from public.accounts a
   where a.id = v_txn_account_id and a.user_id = p_user_id and a.deleted_at is null;
  if found and (v_confirmed + p_contribution_minor > v_account_balance) then
    raise exception 'contribution would exceed account balance (over-reservation)'
      using errcode = 'P0007';
  end if;

  -- Insert allocation.
  insert into public.smart_save_allocations
    (user_id, currency, source_transaction_id, contribution_minor, config_snapshot, status)
  values
    (p_user_id, p_currency, p_transaction_id, p_contribution_minor, p_config_snapshot, 'confirmed')
  returning id into v_allocation_id;

  -- Update pool totals (virtual only — no account balance change).
  update public.smart_save_pools
     set total_captured_minor = total_captured_minor + p_contribution_minor
   where id = v_pool_id;

  -- Append event (idempotency_key unique constraint prevents duplicates).
  insert into public.smart_save_events
    (user_id, currency, event_type, allocation_id, amount_minor, idempotency_key)
  values
    (p_user_id, p_currency, 'captured', v_allocation_id, p_contribution_minor, p_idempotency_key)
  returning id into v_event_id;

  -- Queue for async processing.
  insert into public.smart_save_outbox (user_id, event_id)
  values (p_user_id, v_event_id);

  return jsonb_build_object(
    'allocation_id', v_allocation_id,
    'idempotent', false,
    'status', 'confirmed'
  );
end;
$$;

-- ============================================================
-- capture_smart_save_pending_cc (corrected)
-- ============================================================
create or replace function public.capture_smart_save_pending_cc(
  p_user_id            uuid,
  p_transaction_id     uuid,
  p_contribution_minor bigint,
  p_config_snapshot    jsonb,
  p_currency           char(3),
  p_idempotency_key    text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing_event_id uuid;
  v_allocation_id     uuid;
  v_pool_id           uuid;
  v_event_id          uuid;
  v_txn_user_id       uuid;
  v_txn_deleted       timestamptz;
  v_txn_type          text;
begin
  -- Auth: caller must be the user they claim to be.
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;

  -- Idempotency.
  select e.id, e.allocation_id
    into v_existing_event_id, v_allocation_id
    from public.smart_save_events e
   where e.idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object(
      'allocation_id', v_allocation_id,
      'idempotent', true,
      'status', 'pending_cc'
    );
  end if;

  if p_contribution_minor <= 0 then
    raise exception 'contribution_minor must be positive' using errcode = 'P0001';
  end if;

  select t.user_id, t.deleted_at, t.type
    into v_txn_user_id, v_txn_deleted, v_txn_type
    from public.transactions t
   where t.id = p_transaction_id;
  if not found then
    raise exception 'transaction not found' using errcode = 'P0002';
  end if;
  if v_txn_user_id <> p_user_id then
    raise exception 'transaction does not belong to user' using errcode = 'P0003';
  end if;
  if v_txn_deleted is not null then
    raise exception 'transaction is deleted' using errcode = 'P0004';
  end if;
  if v_txn_type <> 'expense' then
    raise exception 'only expense transactions can be captured' using errcode = 'P0005';
  end if;

  if exists (
    select 1 from public.smart_save_allocations a
     where a.source_transaction_id = p_transaction_id
  ) then
    raise exception 'allocation already exists for this transaction' using errcode = 'P0006';
  end if;

  -- Ensure pool exists, then lock.
  insert into public.smart_save_pools (user_id, currency)
  values (p_user_id, p_currency)
  on conflict (user_id, currency) do nothing;

  select sp.id into v_pool_id
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = p_currency
     for update;

  -- Insert pending_cc allocation.
  insert into public.smart_save_allocations
    (user_id, currency, source_transaction_id, contribution_minor, config_snapshot, status)
  values
    (p_user_id, p_currency, p_transaction_id, p_contribution_minor, p_config_snapshot, 'pending_cc')
  returning id into v_allocation_id;

  -- Pending CC tracked separately; does not reduce confirmed reservation.
  update public.smart_save_pools
     set total_pending_cc_minor = total_pending_cc_minor + p_contribution_minor
   where id = v_pool_id;

  insert into public.smart_save_events
    (user_id, currency, event_type, allocation_id, amount_minor, idempotency_key)
  values
    (p_user_id, p_currency, 'capture_pending_cc', v_allocation_id, p_contribution_minor, p_idempotency_key)
  returning id into v_event_id;

  insert into public.smart_save_outbox (user_id, event_id)
  values (p_user_id, v_event_id);

  return jsonb_build_object(
    'allocation_id', v_allocation_id,
    'idempotent', false,
    'status', 'pending_cc'
  );
end;
$$;

-- ============================================================
-- confirm_cc_smart_save (corrected)
-- ============================================================
create or replace function public.confirm_cc_smart_save(
  p_user_id         uuid,
  p_allocation_id   uuid,
  p_account_id      uuid,   -- backward compat; validated against transaction
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing_event_id  uuid;
  v_pool_id            uuid;
  v_contribution_minor bigint;
  v_currency           char(3);
  v_alloc_status       text;
  v_alloc_user_id      uuid;
  v_source_txn_id      uuid;
  v_txn_account_id     uuid;
  v_captured_total     bigint;
  v_released_total     bigint;
  v_reversed_total     bigint;
  v_confirmed          bigint;
  v_account_balance    bigint;
  v_event_id           uuid;
begin
  -- Auth: caller must be the user they claim to be.
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;

  -- Idempotency.
  select e.id into v_existing_event_id
    from public.smart_save_events e
   where e.idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object(
      'allocation_id', p_allocation_id,
      'idempotent', true,
      'status', 'confirmed'
    );
  end if;

  -- Read allocation. Also fetch source_transaction_id for account attribution.
  select a.user_id, a.currency, a.contribution_minor, a.status, a.source_transaction_id
    into v_alloc_user_id, v_currency, v_contribution_minor, v_alloc_status, v_source_txn_id
    from public.smart_save_allocations a
   where a.id = p_allocation_id;
  if not found then
    raise exception 'allocation not found' using errcode = 'P0002';
  end if;
  if v_alloc_user_id <> p_user_id then
    raise exception 'allocation does not belong to user' using errcode = 'P0003';
  end if;
  if v_alloc_status <> 'pending_cc' then
    raise exception 'allocation is not in pending_cc state (current: %)', v_alloc_status
      using errcode = 'P0008';
  end if;

  -- Derive account_id from source transaction (not from caller-supplied p_account_id).
  select t.account_id into v_txn_account_id
    from public.transactions t
   where t.id = v_source_txn_id and t.user_id = p_user_id;
  -- Validate p_account_id if supplied.
  if p_account_id is not null and v_txn_account_id is not null
     and p_account_id <> v_txn_account_id then
    raise exception 'p_account_id does not match transaction account' using errcode = 'P0012';
  end if;

  -- Lock pool.
  select sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    into v_pool_id, v_captured_total, v_released_total, v_reversed_total
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = v_currency
     for update;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  -- Advisory balance check using DERIVED account_id from transaction.
  select a.balance_minor into v_account_balance
    from public.accounts a
   where a.id = coalesce(v_txn_account_id, p_account_id)
     and a.user_id = p_user_id and a.deleted_at is null;
  if found and (v_confirmed + v_contribution_minor > v_account_balance) then
    raise exception 'confirmation would exceed account balance (over-reservation)'
      using errcode = 'P0007';
  end if;

  -- Promote allocation.
  update public.smart_save_allocations
     set status = 'confirmed'
   where id = p_allocation_id;

  -- Move from pending_cc bucket to captured bucket.
  update public.smart_save_pools
     set total_captured_minor   = total_captured_minor   + v_contribution_minor,
         total_pending_cc_minor = total_pending_cc_minor - v_contribution_minor
   where id = v_pool_id;

  insert into public.smart_save_events
    (user_id, currency, event_type, allocation_id, amount_minor, idempotency_key)
  values
    (p_user_id, v_currency, 'capture_confirmed', p_allocation_id, v_contribution_minor, p_idempotency_key)
  returning id into v_event_id;

  insert into public.smart_save_outbox (user_id, event_id)
  values (p_user_id, v_event_id);

  return jsonb_build_object(
    'allocation_id', p_allocation_id,
    'idempotent', false,
    'status', 'confirmed'
  );
end;
$$;

-- ============================================================
-- release_smart_save (corrected)
-- ============================================================
create or replace function public.release_smart_save(
  p_user_id         uuid,
  p_amount_minor    bigint,
  p_currency        char(3),
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing_event_id uuid;
  v_pool_id           uuid;
  v_captured_total    bigint;
  v_released_total    bigint;
  v_reversed_total    bigint;
  v_confirmed         bigint;
  v_event_id          uuid;
begin
  -- Auth: caller must be the user they claim to be.
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;

  -- Idempotency.
  select e.id into v_existing_event_id
    from public.smart_save_events e
   where e.idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object(
      'amount_released_minor', p_amount_minor,
      'idempotent', true
    );
  end if;

  if p_amount_minor <= 0 then
    raise exception 'amount_minor must be positive' using errcode = 'P0001';
  end if;

  -- Lock pool.
  select sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    into v_pool_id, v_captured_total, v_released_total, v_reversed_total
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = p_currency
     for update;
  if not found then
    raise exception 'no Smart Save pool found for this currency' using errcode = 'P0009';
  end if;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  if p_amount_minor > v_confirmed then
    raise exception 'release amount (%) exceeds confirmed reservation (%)',
      p_amount_minor, v_confirmed
      using errcode = 'P0010';
  end if;

  update public.smart_save_pools
     set total_released_minor = total_released_minor + p_amount_minor
   where id = v_pool_id;

  insert into public.smart_save_events
    (user_id, currency, event_type, amount_minor, idempotency_key)
  values
    (p_user_id, p_currency, 'released', p_amount_minor, p_idempotency_key)
  returning id into v_event_id;

  insert into public.smart_save_outbox (user_id, event_id)
  values (p_user_id, v_event_id);

  return jsonb_build_object(
    'amount_released_minor', p_amount_minor,
    'idempotent', false
  );
end;
$$;

-- ============================================================
-- reverse_smart_save (corrected)
-- Now handles both 'confirmed' and 'pending_cc' allocations:
--   confirmed  → reversal (total_reversed_minor++)
--   pending_cc → cancellation (total_pending_cc_minor--)
-- ============================================================
create or replace function public.reverse_smart_save(
  p_user_id         uuid,
  p_allocation_id   uuid,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing_event_id  uuid;
  v_pool_id            uuid;
  v_contribution_minor bigint;
  v_currency           char(3);
  v_alloc_status       text;
  v_alloc_user_id      uuid;
  v_pending_cc_total   bigint;
  v_captured_total     bigint;
  v_released_total     bigint;
  v_reversed_total     bigint;
  v_confirmed          bigint;
  v_event_id           uuid;
begin
  -- Auth: caller must be the user they claim to be.
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized' using errcode = 'P0000';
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

  -- Read allocation.
  select a.user_id, a.currency, a.contribution_minor, a.status
    into v_alloc_user_id, v_currency, v_contribution_minor, v_alloc_status
    from public.smart_save_allocations a
   where a.id = p_allocation_id;
  if not found then
    raise exception 'allocation not found' using errcode = 'P0002';
  end if;
  if v_alloc_user_id <> p_user_id then
    raise exception 'allocation does not belong to user' using errcode = 'P0003';
  end if;
  if v_alloc_status not in ('confirmed', 'pending_cc') then
    raise exception 'only confirmed or pending_cc allocations can be reversed (current: %)', v_alloc_status
      using errcode = 'P0011';
  end if;

  -- Lock pool. Read all counters including pending_cc for cancellation path.
  select sp.id,
         sp.total_captured_minor,
         sp.total_released_minor,
         sp.total_reversed_minor,
         sp.total_pending_cc_minor
    into v_pool_id, v_captured_total, v_released_total, v_reversed_total, v_pending_cc_total
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = v_currency
     for update;

  if v_alloc_status = 'pending_cc' then
    -- Cancellation path: remove from pending_cc bucket.
    if v_contribution_minor > v_pending_cc_total then
      raise exception 'pending_cc cancellation amount (%) exceeds pending_cc pool (%)',
        v_contribution_minor, v_pending_cc_total
        using errcode = 'P0010';
    end if;

    update public.smart_save_allocations
       set status = 'reversed'
     where id = p_allocation_id;

    update public.smart_save_pools
       set total_pending_cc_minor = total_pending_cc_minor - v_contribution_minor
     where id = v_pool_id;

  else
    -- Confirmed reversal path.
    v_confirmed := v_captured_total - v_released_total - v_reversed_total;
    if v_contribution_minor > v_confirmed then
      raise exception 'reversal amount (%) exceeds confirmed reservation (%)',
        v_contribution_minor, v_confirmed
        using errcode = 'P0010';
    end if;

    update public.smart_save_allocations
       set status = 'reversed'
     where id = p_allocation_id;

    update public.smart_save_pools
       set total_reversed_minor = total_reversed_minor + v_contribution_minor
     where id = v_pool_id;
  end if;

  insert into public.smart_save_events
    (user_id, currency, event_type, allocation_id, amount_minor, idempotency_key)
  values
    (p_user_id, v_currency, 'reversed', p_allocation_id, v_contribution_minor, p_idempotency_key)
  returning id into v_event_id;

  insert into public.smart_save_outbox (user_id, event_id)
  values (p_user_id, v_event_id);

  return jsonb_build_object(
    'allocation_id', p_allocation_id,
    'idempotent', false,
    'status', 'reversed'
  );
end;
$$;

-- Grants unchanged — same roles as migration 2.
grant execute on function public.capture_smart_save(uuid, uuid, bigint, jsonb, char, uuid, text)
  to authenticated;
grant execute on function public.capture_smart_save_pending_cc(uuid, uuid, bigint, jsonb, char, text)
  to authenticated;
grant execute on function public.confirm_cc_smart_save(uuid, uuid, uuid, text)
  to authenticated;
grant execute on function public.release_smart_save(uuid, bigint, char, text)
  to authenticated;
grant execute on function public.reverse_smart_save(uuid, uuid, text)
  to authenticated;
