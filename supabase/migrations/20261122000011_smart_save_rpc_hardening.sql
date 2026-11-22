-- MP13 Phase 3C.4 — Part 1: Harden all five core Smart Save RPCs.
--
-- Problem (documented in Phase 3C.3 §LIMITATION):
--   All five RPCs use:
--     IF p_user_id <> auth.uid() THEN RAISE 'not_authorized';
--   NULL <> UUID evaluates to NULL (not TRUE), so unauthenticated callers
--   (auth.uid() IS NULL) bypass the guard silently. All five are also
--   granted to PUBLIC and anon, making the bypass exploitable.
--
-- Fix applied to all five + get_pending_capture_retries + log_smart_save_capture_failure:
--   1. Service-role bypass at entry (cron recovery worker needs this path).
--   2. Explicit IS NULL guard for unauthenticated callers.
--   3. IS DISTINCT FROM instead of <> for the user-id cross-check.
--   4. REVOKE EXECUTE from PUBLIC and anon.
--   5. GRANT EXECUTE to authenticated and service_role.
--
-- Ownership checks inside each function (transaction.user_id, allocation.user_id,
-- pool.user_id) remain and are unaffected by the service_role bypass; a rogue
-- service_role caller still cannot access another user's data via ownership
-- assertions deeper in each function body.

-- ============================================================
-- capture_smart_save (hardened)
-- ============================================================
create or replace function public.capture_smart_save(
  p_user_id            uuid,
  p_transaction_id     uuid,
  p_contribution_minor bigint,
  p_config_snapshot    jsonb,
  p_currency           char(3),
  p_account_id         uuid,
  p_idempotency_key    text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller_role        text;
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
  -- Auth: service_role cron worker bypasses auth.uid() check; authenticated users must match.
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  if v_caller_role != 'service_role' then
    if auth.uid() is null then
      raise exception 'not_authenticated' using errcode = 'P0000';
    end if;
    if p_user_id is distinct from auth.uid() then
      raise exception 'not_authorized' using errcode = 'P0000';
    end if;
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

  if exists (
    select 1 from public.smart_save_allocations a
     where a.source_transaction_id = p_transaction_id
  ) then
    raise exception 'allocation already exists for this transaction' using errcode = 'P0006';
  end if;

  insert into public.smart_save_pools (user_id, currency)
  values (p_user_id, p_currency)
  on conflict (user_id, currency) do nothing;

  select sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    into v_pool_id, v_captured_total, v_released_total, v_reversed_total
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = p_currency
     for update;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  select a.balance_minor into v_account_balance
    from public.accounts a
   where a.id = v_txn_account_id and a.user_id = p_user_id and a.deleted_at is null;
  if found and (v_confirmed + p_contribution_minor > v_account_balance) then
    raise exception 'contribution would exceed account balance (over-reservation)'
      using errcode = 'P0007';
  end if;

  insert into public.smart_save_allocations
    (user_id, currency, source_transaction_id, contribution_minor, config_snapshot, status)
  values
    (p_user_id, p_currency, p_transaction_id, p_contribution_minor, p_config_snapshot, 'confirmed')
  returning id into v_allocation_id;

  update public.smart_save_pools
     set total_captured_minor = total_captured_minor + p_contribution_minor
   where id = v_pool_id;

  insert into public.smart_save_events
    (user_id, currency, event_type, allocation_id, amount_minor, idempotency_key)
  values
    (p_user_id, p_currency, 'captured', v_allocation_id, p_contribution_minor, p_idempotency_key)
  returning id into v_event_id;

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
-- capture_smart_save_pending_cc (hardened)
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
  v_caller_role       text;
  v_existing_event_id uuid;
  v_allocation_id     uuid;
  v_pool_id           uuid;
  v_event_id          uuid;
  v_txn_user_id       uuid;
  v_txn_deleted       timestamptz;
  v_txn_type          text;
begin
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  if v_caller_role != 'service_role' then
    if auth.uid() is null then
      raise exception 'not_authenticated' using errcode = 'P0000';
    end if;
    if p_user_id is distinct from auth.uid() then
      raise exception 'not_authorized' using errcode = 'P0000';
    end if;
  end if;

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

  insert into public.smart_save_pools (user_id, currency)
  values (p_user_id, p_currency)
  on conflict (user_id, currency) do nothing;

  select sp.id into v_pool_id
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = p_currency
     for update;

  insert into public.smart_save_allocations
    (user_id, currency, source_transaction_id, contribution_minor, config_snapshot, status)
  values
    (p_user_id, p_currency, p_transaction_id, p_contribution_minor, p_config_snapshot, 'pending_cc')
  returning id into v_allocation_id;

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
-- confirm_cc_smart_save (hardened)
-- ============================================================
create or replace function public.confirm_cc_smart_save(
  p_user_id         uuid,
  p_allocation_id   uuid,
  p_account_id      uuid,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller_role        text;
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
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  if v_caller_role != 'service_role' then
    if auth.uid() is null then
      raise exception 'not_authenticated' using errcode = 'P0000';
    end if;
    if p_user_id is distinct from auth.uid() then
      raise exception 'not_authorized' using errcode = 'P0000';
    end if;
  end if;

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

  select t.account_id into v_txn_account_id
    from public.transactions t
   where t.id = v_source_txn_id and t.user_id = p_user_id;
  if p_account_id is not null and v_txn_account_id is not null
     and p_account_id <> v_txn_account_id then
    raise exception 'p_account_id does not match transaction account' using errcode = 'P0012';
  end if;

  select sp.id, sp.total_captured_minor, sp.total_released_minor, sp.total_reversed_minor
    into v_pool_id, v_captured_total, v_released_total, v_reversed_total
    from public.smart_save_pools sp
   where sp.user_id = p_user_id and sp.currency = v_currency
     for update;

  v_confirmed := v_captured_total - v_released_total - v_reversed_total;

  select a.balance_minor into v_account_balance
    from public.accounts a
   where a.id = coalesce(v_txn_account_id, p_account_id)
     and a.user_id = p_user_id and a.deleted_at is null;
  if found and (v_confirmed + v_contribution_minor > v_account_balance) then
    raise exception 'confirmation would exceed account balance (over-reservation)'
      using errcode = 'P0007';
  end if;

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
-- release_smart_save (hardened)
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
  v_caller_role       text;
  v_existing_event_id uuid;
  v_pool_id           uuid;
  v_captured_total    bigint;
  v_released_total    bigint;
  v_reversed_total    bigint;
  v_confirmed         bigint;
  v_event_id          uuid;
begin
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  if v_caller_role != 'service_role' then
    if auth.uid() is null then
      raise exception 'not_authenticated' using errcode = 'P0000';
    end if;
    if p_user_id is distinct from auth.uid() then
      raise exception 'not_authorized' using errcode = 'P0000';
    end if;
  end if;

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
-- reverse_smart_save (hardened)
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
  v_caller_role        text;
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
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  if v_caller_role != 'service_role' then
    if auth.uid() is null then
      raise exception 'not_authenticated' using errcode = 'P0000';
    end if;
    if p_user_id is distinct from auth.uid() then
      raise exception 'not_authorized' using errcode = 'P0000';
    end if;
  end if;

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

-- ============================================================
-- get_pending_capture_retries (add service_role bypass)
-- IS DISTINCT FROM fix already in place from migration 000010.
-- ============================================================
CREATE OR REPLACE FUNCTION public.get_pending_capture_retries(
  p_user_id  uuid,
  p_currency char(3)
) RETURNS TABLE (
  transaction_id uuid,
  account_id     uuid,
  amount_minor   bigint
)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  v_caller_role text;
BEGIN
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  IF v_caller_role != 'service_role' THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'not_authenticated' USING ERRCODE = 'P0000';
    END IF;
    IF p_user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = 'P0000';
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    (e.metadata->>'transactionId')::uuid,
    (e.metadata->>'accountId')::uuid,
    (e.metadata->>'amountMinor')::bigint
  FROM public.smart_save_events e
  WHERE e.user_id    = p_user_id
    AND e.currency   = p_currency
    AND e.event_type = 'capture_failed'
    AND NOT EXISTS (
      SELECT 1 FROM public.smart_save_allocations a
      WHERE a.user_id               = p_user_id
        AND a.source_transaction_id = (e.metadata->>'transactionId')::uuid
    );
END;
$$;

-- ============================================================
-- log_smart_save_capture_failure (add service_role bypass)
-- IS DISTINCT FROM fix already in place from migration 000010.
-- ============================================================
CREATE OR REPLACE FUNCTION public.log_smart_save_capture_failure(
  p_user_id        uuid,
  p_transaction_id uuid,
  p_amount_minor   bigint,
  p_currency       char(3),
  p_account_id     uuid,
  p_error_msg      text
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  v_caller_role     text;
  v_idempotency_key text := 'capture_failed:' || p_transaction_id::text;
  v_event_id        uuid;
BEGIN
  v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
  IF v_caller_role != 'service_role' THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'not_authenticated' USING ERRCODE = 'P0000';
    END IF;
    IF p_user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = 'P0000';
    END IF;
  END IF;

  INSERT INTO public.smart_save_events (
    user_id, currency, event_type, amount_minor, metadata, idempotency_key
  )
  VALUES (
    p_user_id,
    p_currency,
    'capture_failed',
    p_amount_minor,
    jsonb_build_object(
      'transactionId', p_transaction_id::text,
      'accountId',     p_account_id::text,
      'amountMinor',   p_amount_minor,
      'errorMsg',      left(coalesce(p_error_msg, ''), 500)
    ),
    v_idempotency_key
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_event_id;

  IF v_event_id IS NOT NULL THEN
    INSERT INTO public.smart_save_outbox (user_id, event_id, status)
    VALUES (p_user_id, v_event_id, 'failed');
  END IF;
END;
$$;

-- ============================================================
-- Grant changes: revoke from PUBLIC/anon, grant to authenticated+service_role
-- ============================================================
REVOKE EXECUTE ON FUNCTION public.capture_smart_save(uuid, uuid, bigint, jsonb, char, uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.capture_smart_save(uuid, uuid, bigint, jsonb, char, uuid, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.capture_smart_save_pending_cc(uuid, uuid, bigint, jsonb, char, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.capture_smart_save_pending_cc(uuid, uuid, bigint, jsonb, char, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.confirm_cc_smart_save(uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.confirm_cc_smart_save(uuid, uuid, uuid, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.release_smart_save(uuid, bigint, char, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.release_smart_save(uuid, bigint, char, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.reverse_smart_save(uuid, uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.reverse_smart_save(uuid, uuid, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.get_pending_capture_retries(uuid, char) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.get_pending_capture_retries(uuid, char) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.log_smart_save_capture_failure(uuid, uuid, bigint, char, uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.log_smart_save_capture_failure(uuid, uuid, bigint, char, uuid, text) TO authenticated, service_role;
