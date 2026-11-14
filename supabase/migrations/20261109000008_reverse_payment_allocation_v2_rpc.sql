-- Phase 7D.6: reverse_payment_allocation_v2
--
-- Full cascade reversal:
--   1. Reverse all active cc_payment_links for the transaction (set reversed_at).
--   2. Decrement each obligation's paid_minor by the reversed amount.
--   3. For pool-funded links (pool_id IS NOT NULL), restore cc_advance_pool.remaining_minor.
--   4. If the pool entry is fully restored, set status back to 'available'.
--   5. Update cc_transfer_state.status = 'reversed'.
--   6. Recalculate obligation status for each affected obligation.
--
-- Idempotent: calling again on an already-reversed transaction returns
-- 'already_reversed' without touching any rows.

create or replace function reverse_payment_allocation_v2(
  p_user_id        uuid,
  p_transaction_id uuid
) returns json
language plpgsql security definer
set search_path = public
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
  if p_user_id <> auth.uid() then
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
    -- No active links — mark reversed anyway if state exists
    if v_state_found then   -- R-2: array_agg always sets FOUND=true; use captured sentinel
      update cc_transfer_state
         set status     = 'reversed',
             updated_at = now()
       where transaction_id = p_transaction_id;
    end if;
    return json_build_object('outcome', 'no_active_links', 'total_reversed', 0);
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
      when v_new_paid <= 0 then 'unpaid'
      when v_new_paid >= v_obl.statement_balance_minor then 'paid'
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

grant execute on function reverse_payment_allocation_v2(uuid, uuid) to authenticated;
