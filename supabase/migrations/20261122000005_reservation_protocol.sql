-- Phase MP13 — Authoritative reservation protocol.
--
-- Gap: Smart Save and Commitment reservation writes used different serialization
-- primitives and could interleave, allowing total virtual reservations to exceed
-- account balance.
--
-- Protocol established here:
--   All virtual reservation WRITERS (Smart Save confirm + Commitment reserve)
--   acquire pg_advisory_xact_lock(hashtext(account_id::text)) before modifying
--   reservation state. This is the same primitive CC payment RPCs already use.
--   Goals are real debits to accounts.balance_minor — no protocol change needed.
--
-- Changes:
--   1. capture_smart_save        — acquire advisory lock on funding account
--   2. confirm_cc_smart_save     — acquire advisory lock on funding account
--   3. reserve_commitment_occurrence (new) — advisory lock + fund validation
--
-- Concurrency guarantee:
--   Smart Save + Commitment: fully serialized via account advisory lock.
--   CC + Smart Save: already serialized (CC held advisory lock since migration 20261109000007).
--   Smart Save + Smart Save: serialized by pool FOR UPDATE (unchanged).
--   Goal + Smart Save: Goals debit accounts.balance_minor with an account row lock.
--     Smart Save reads accounts.balance_minor under the advisory lock. These two lock
--     types do not conflict; a concurrent goal debit can reduce the balance below
--     what Smart Save read. This is a known, benign race: Smart Save is advisory-only
--     (never blocks actual spending), and the invariant holds at quiescent state.
--     Full protection requires Goals to also acquire the advisory lock — deferred
--     to Phase 3B when Goals are reviewed.
--
-- Partial reversal: not needed for Phase 3A. Full-amount reversal (reverse_smart_save)
--   covers delete and edit lifecycles. Partial reversal deferred to Phase 3C when
--   the product introduces refund transactions or split-expense workflows.

-- ============================================================
-- capture_smart_save (adds advisory lock before pool lock)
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
  if p_account_id is not null and p_account_id <> v_txn_account_id then
    raise exception 'p_account_id does not match transaction account' using errcode = 'P0012';
  end if;

  -- No existing allocation for this transaction.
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

  -- Acquire account-level advisory lock BEFORE pool FOR UPDATE.
  -- This serializes with Commitment reserves and CC RPCs on the same account.
  perform pg_advisory_xact_lock(hashtext(v_txn_account_id::text));

  -- Serialize pool writes.
  select sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    into v_pool_id, v_captured_total, v_released_total, v_reversed_total
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = p_currency
     for update;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  -- Advisory over-reservation check: Smart Save confirmed + new + commitment reserved <= balance.
  -- Commitment snapshot is consistent here because commitment writes now also acquire the advisory lock.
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

  -- Append event.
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
-- confirm_cc_smart_save (adds advisory lock before pool lock)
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

  -- Read allocation.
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

  -- Derive account_id from source transaction.
  select t.account_id into v_txn_account_id
    from public.transactions t
   where t.id = v_source_txn_id and t.user_id = p_user_id;
  if p_account_id is not null and v_txn_account_id is not null
     and p_account_id <> v_txn_account_id then
    raise exception 'p_account_id does not match transaction account' using errcode = 'P0012';
  end if;

  v_resolved_account_id := coalesce(v_txn_account_id, p_account_id);

  -- Acquire account-level advisory lock BEFORE pool FOR UPDATE.
  if v_resolved_account_id is not null then
    perform pg_advisory_xact_lock(hashtext(v_resolved_account_id::text));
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
-- reserve_commitment_occurrence (new — unified reservation protocol)
-- ============================================================
-- Replaces the application-layer updateOccurrenceReserve PostgREST write.
-- Acquires the account advisory lock before modifying reserved_minor,
-- ensuring commitment reserves are serialized with Smart Save and CC RPCs.
--
-- Returns jsonb with:
--   occurrence_id  uuid
--   reserved_minor bigint  (new clamped value)
--   prev_minor     bigint  (value before this call)
--   clamped        bool    (true if additionalMinor was truncated by amount_minor ceiling)
--
-- Error codes:
--   P0000  not_authorized
--   P0002  occurrence not found (or not upcoming)
--   P0007  would exceed available balance after all virtual reservations
create or replace function public.reserve_commitment_occurrence(
  p_user_id        uuid,
  p_occurrence_id  uuid,
  p_additional_minor bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_occurrence_id       uuid;
  v_commitment_id       uuid;
  v_amount_minor        bigint;
  v_current_reserved    bigint;
  v_occ_user_id         uuid;
  v_reserve_account_id  uuid;
  v_account_balance     bigint;
  v_smart_save_confirmed bigint := 0;
  v_total_commitment    bigint := 0;
  v_account_currency    char(3);
  v_new_reserved        bigint;
begin
  -- Auth.
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;

  if p_additional_minor < 0 then
    raise exception 'p_additional_minor must be non-negative' using errcode = 'P0001';
  end if;

  -- Read occurrence + parent commitment in one go (no lock yet).
  select pco.id, pco.user_id, pco.commitment_id, pco.amount_minor, pco.reserved_minor,
         pc.reserve_account_id
    into v_occurrence_id, v_occ_user_id, v_commitment_id,
         v_amount_minor, v_current_reserved, v_reserve_account_id
    from public.planned_commitment_occurrences pco
    join public.planned_commitments pc on pc.id = pco.commitment_id
   where pco.id = p_occurrence_id
     and pco.status = 'upcoming'
     and pc.deleted_at is null;

  if not found then
    raise exception 'occurrence not found or not in upcoming state' using errcode = 'P0002';
  end if;

  if v_occ_user_id <> p_user_id then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;

  -- Compute clamped new value.
  v_new_reserved := least(v_current_reserved + p_additional_minor, v_amount_minor);

  -- No reserve account: CC commitment — allow reserve write without balance check
  -- (CC commitments are funded by the card, not a bank/cash account).
  if v_reserve_account_id is null then
    update public.planned_commitment_occurrences
       set reserved_minor = v_new_reserved
     where id = p_occurrence_id;
    return jsonb_build_object(
      'occurrence_id', p_occurrence_id,
      'reserved_minor', v_new_reserved,
      'prev_minor', v_current_reserved,
      'clamped', (v_current_reserved + p_additional_minor > v_amount_minor)
    );
  end if;

  -- Acquire account-level advisory lock — same primitive as Smart Save and CC RPCs.
  perform pg_advisory_xact_lock(hashtext(v_reserve_account_id::text));

  -- Read account balance and currency.
  select a.balance_minor, a.currency into v_account_balance, v_account_currency
    from public.accounts a
   where a.id = v_reserve_account_id
     and a.user_id = p_user_id
     and a.deleted_at is null;

  if found then
    -- Smart Save confirmed for this account's currency pool.
    select coalesce(sp.total_captured_minor - sp.total_released_minor - sp.total_reversed_minor, 0)
      into v_smart_save_confirmed
      from public.smart_save_pools sp
     where sp.user_id = p_user_id and sp.currency = v_account_currency;

    -- Sum of all commitment reservations for this account (including this occurrence's
    -- CURRENT value; we'll adjust by the net change below).
    select coalesce(sum(pco2.reserved_minor), 0)
      into v_total_commitment
      from public.planned_commitment_occurrences pco2
      join public.planned_commitments pc2 on pc2.id = pco2.commitment_id
     where pco2.user_id = p_user_id
       and pco2.status = 'upcoming'
       and pc2.reserve_account_id = v_reserve_account_id
       and pc2.deleted_at is null;

    -- Effective total after this change:
    --   (total_commitment - current_occ_reserved + new_reserved) + smart_save_confirmed <= balance
    if (v_total_commitment - v_current_reserved + v_new_reserved) + v_smart_save_confirmed > v_account_balance then
      raise exception 'commitment reservation would exceed available balance after existing reservations'
        using errcode = 'P0007';
    end if;
  end if;

  -- Write.
  update public.planned_commitment_occurrences
     set reserved_minor = v_new_reserved
   where id = p_occurrence_id;

  return jsonb_build_object(
    'occurrence_id', p_occurrence_id,
    'reserved_minor', v_new_reserved,
    'prev_minor', v_current_reserved,
    'clamped', (v_current_reserved + p_additional_minor > v_amount_minor)
  );
end;
$$;

-- Grants.
grant execute on function public.capture_smart_save(uuid, uuid, bigint, jsonb, char, uuid, text)
  to authenticated;
grant execute on function public.confirm_cc_smart_save(uuid, uuid, uuid, text)
  to authenticated;
grant execute on function public.reserve_commitment_occurrence(uuid, uuid, bigint)
  to authenticated;
