-- Phase MP13 — Smart Save RPCs.
--
-- Five SECURITY DEFINER functions that serialize all pool writes:
--   capture_smart_save           — bank/cash expense → confirmed allocation
--   capture_smart_save_pending_cc — CC expense → pending_cc allocation
--   confirm_cc_smart_save        — pending_cc → confirmed (user confirms CC payment)
--   release_smart_save           — user releases virtual reservation
--   reverse_smart_save           — refund compensating event (reverses confirmed allocation)
--
-- Serialization mechanism:
--   Each function acquires SELECT ... FOR UPDATE on the smart_save_pools row
--   BEFORE any pool write. This is the single serialization point.
--   No advisory lock is used — Smart Save never modifies accounts.balance_minor,
--   so no cross-service coordination with Goals or CC is needed.
--
-- Over-reservation check (advisory, not hard):
--   Before capture, confirmed_reservation + new_contribution is compared to the
--   source account balance. The account is read without a lock (we do not debit it).
--   This check is best-effort: the balance may change between our read and commit,
--   which is acceptable for a virtual reservation model.

-- ============================================================
-- capture_smart_save
-- Called when user records a bank or cash expense.
-- The allocation is immediately 'confirmed'.
-- ============================================================
create or replace function public.capture_smart_save(
  p_user_id          uuid,
  p_transaction_id   uuid,
  p_contribution_minor bigint,
  p_config_snapshot  jsonb,
  p_currency         char(3),
  p_account_id       uuid,
  p_idempotency_key  text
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
begin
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

  -- Validate inputs.
  if p_contribution_minor <= 0 then
    raise exception 'contribution_minor must be positive' using errcode = 'P0001';
  end if;

  -- Validate transaction: belongs to p_user_id, not soft-deleted, type expense.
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

  -- Advisory over-reservation check (no lock on account — Smart Save never debits it).
  select a.balance_minor into v_account_balance
    from public.accounts a
   where a.id = p_account_id and a.user_id = p_user_id and a.deleted_at is null;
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
-- capture_smart_save_pending_cc
-- Called when user records a credit-card expense.
-- Allocation is 'pending_cc' — does NOT reduce confirmed reservation.
-- ============================================================
create or replace function public.capture_smart_save_pending_cc(
  p_user_id          uuid,
  p_transaction_id   uuid,
  p_contribution_minor bigint,
  p_config_snapshot  jsonb,
  p_currency         char(3),
  p_idempotency_key  text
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
-- confirm_cc_smart_save
-- Called when user confirms the CC payment has been made.
-- Moves pending_cc → confirmed in both allocation and pool.
-- ============================================================
create or replace function public.confirm_cc_smart_save(
  p_user_id        uuid,
  p_allocation_id  uuid,
  p_account_id     uuid,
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
  v_captured_total     bigint;
  v_released_total     bigint;
  v_reversed_total     bigint;
  v_confirmed          bigint;
  v_account_balance    bigint;
  v_event_id           uuid;
begin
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

  -- Read allocation (no lock yet — we validate before locking the pool).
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
  if v_alloc_status <> 'pending_cc' then
    raise exception 'allocation is not in pending_cc state (current: %)', v_alloc_status
      using errcode = 'P0008';
  end if;

  -- Lock pool.
  select sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    into v_pool_id, v_captured_total, v_released_total, v_reversed_total
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = v_currency
     for update;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  -- Advisory balance check.
  select a.balance_minor into v_account_balance
    from public.accounts a
   where a.id = p_account_id and a.user_id = p_user_id and a.deleted_at is null;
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
-- release_smart_save
-- User releases (withdraws from) the virtual savings pool.
-- Increases total_released_minor; reduces confirmed reservation.
-- ============================================================
create or replace function public.release_smart_save(
  p_user_id        uuid,
  p_amount_minor   bigint,
  p_currency       char(3),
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
-- reverse_smart_save
-- Compensating event when a captured expense is refunded.
-- Marks allocation 'reversed', increases total_reversed_minor.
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
  v_captured_total     bigint;
  v_released_total     bigint;
  v_reversed_total     bigint;
  v_confirmed          bigint;
  v_event_id           uuid;
begin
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
  if v_alloc_status <> 'confirmed' then
    raise exception 'only confirmed allocations can be reversed (current: %)', v_alloc_status
      using errcode = 'P0011';
  end if;

  -- Lock pool.
  select sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    into v_pool_id, v_captured_total, v_released_total, v_reversed_total
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = v_currency
     for update;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  -- The DB constraint pool_reversed_le_net enforces this, but check early for a clear error.
  if v_contribution_minor > v_confirmed then
    raise exception 'reversal amount (%) exceeds confirmed reservation (%)',
      v_contribution_minor, v_confirmed
      using errcode = 'P0010';
  end if;

  -- Reverse the allocation.
  update public.smart_save_allocations
     set status = 'reversed'
   where id = p_allocation_id;

  update public.smart_save_pools
     set total_reversed_minor = total_reversed_minor + v_contribution_minor
   where id = v_pool_id;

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

-- ============================================================
-- Grant execute to authenticated role.
-- RPC callers are web/spensa/mcp clients authenticated via Supabase Auth.
-- The service role bypasses this — no explicit grant needed for it.
-- ============================================================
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
