-- Phase MP13 — Smart Save advisory balance check: include commitment reservations.
--
-- Gap confirmed in Financial Integrity Gate investigation:
--   capture_smart_save and confirm_cc_smart_save check:
--     v_confirmed + p_contribution_minor <= accounts.balance_minor
--   without subtracting planned_commitment_occurrences.reserved_minor.
--   This means Smart Save can be over-committed when commitment reservations
--   are present on the same account.
--
-- Correction: query the sum of reserved_minor for active commitment occurrences
-- that point to the same reserve_account_id, and include it in the advisory check.
--
-- Concurrency note (documented limitation, not deferred defect):
--   This correction closes the gap for SEQUENTIAL writes. It does NOT guarantee
--   concurrent safety. planned_commitment_occurrences.reserved_minor is written
--   by updateOccurrenceReserve (application-layer PostgREST, no lock). A commitment
--   reservation write can interleave with Smart Save's pool lock transaction and
--   produce a stale snapshot. Full concurrent safety requires commitment reservation
--   writes to also participate in the account advisory lock (Phase 3 scope).
--
-- Known limitation NOT addressed here:
--   reverse_smart_save is never called by any application code. Transaction
--   deletion (deleteTransaction) does not unwind Smart Save allocations. This
--   lifecycle gap means confirmed pool counters persist after the underlying
--   transaction is soft-deleted. This is a Phase 3 wiring task.
--
-- Known limitation NOT addressed here:
--   Partial reversal: reverse_smart_save only supports full-amount reversal.
--   Partial reversal requires p_amount_minor parameter and partially_reversed status.
--   Deferred to future migration when product requires it.

-- ============================================================
-- capture_smart_save (adds commitment_reserved to advisory check)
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
  v_existing_event_id   uuid;
  v_allocation_id       uuid;
  v_pool_id             uuid;
  v_captured_total      bigint;
  v_released_total      bigint;
  v_reversed_total      bigint;
  v_confirmed           bigint;
  v_account_balance     bigint;
  v_commitment_reserved bigint := 0;
  v_event_id            uuid;
  v_txn_user_id         uuid;
  v_txn_deleted         timestamptz;
  v_txn_type            text;
  v_txn_account_id      uuid;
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
  -- Also reads commitment reservations for this account to tighten the check.
  -- shortcut: commitment reads are a snapshot under pool lock, not serialized
  --   with concurrent commitment writes; full fix requires account advisory lock
  --   across all reservation writers. Acceptable until Phase 3 wires Smart Save.
  select a.balance_minor into v_account_balance
    from public.accounts a
   where a.id = v_txn_account_id and a.user_id = p_user_id and a.deleted_at is null;

  if found then
    select coalesce(sum(pco.reserved_minor), 0)
      into v_commitment_reserved
      from public.planned_commitment_occurrences pco
      join public.planned_commitments pc on pc.id = pco.commitment_id
     where pco.user_id = p_user_id
       and pco.status = 'upcoming'
       and pc.reserve_account_id = v_txn_account_id
       and pc.deleted_at is null;

    if v_confirmed + p_contribution_minor + v_commitment_reserved > v_account_balance then
      raise exception 'contribution would exceed account balance minus commitment reservations (over-reservation)'
        using errcode = 'P0007';
    end if;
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
-- confirm_cc_smart_save (adds commitment_reserved to advisory check)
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
  v_existing_event_id   uuid;
  v_pool_id             uuid;
  v_contribution_minor  bigint;
  v_currency            char(3);
  v_alloc_status        text;
  v_alloc_user_id       uuid;
  v_source_txn_id       uuid;
  v_txn_account_id      uuid;
  v_captured_total      bigint;
  v_released_total      bigint;
  v_reversed_total      bigint;
  v_confirmed           bigint;
  v_account_balance     bigint;
  v_commitment_reserved bigint := 0;
  v_resolved_account_id uuid;
  v_event_id            uuid;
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

  v_resolved_account_id := coalesce(v_txn_account_id, p_account_id);

  -- Lock pool.
  select sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    into v_pool_id, v_captured_total, v_released_total, v_reversed_total
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = v_currency
     for update;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  -- Advisory balance check using DERIVED account_id from transaction.
  -- Also reads commitment reservations for this account to tighten the check.
  select a.balance_minor into v_account_balance
    from public.accounts a
   where a.id = v_resolved_account_id
     and a.user_id = p_user_id and a.deleted_at is null;

  if found then
    select coalesce(sum(pco.reserved_minor), 0)
      into v_commitment_reserved
      from public.planned_commitment_occurrences pco
      join public.planned_commitments pc on pc.id = pco.commitment_id
     where pco.user_id = p_user_id
       and pco.status = 'upcoming'
       and pc.reserve_account_id = v_resolved_account_id
       and pc.deleted_at is null;

    if v_confirmed + v_contribution_minor + v_commitment_reserved > v_account_balance then
      raise exception 'confirmation would exceed account balance minus commitment reservations (over-reservation)'
        using errcode = 'P0007';
    end if;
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

-- Grants unchanged — same roles as migrations 2 and 3.
grant execute on function public.capture_smart_save(uuid, uuid, bigint, jsonb, char, uuid, text)
  to authenticated;
grant execute on function public.confirm_cc_smart_save(uuid, uuid, uuid, text)
  to authenticated;
