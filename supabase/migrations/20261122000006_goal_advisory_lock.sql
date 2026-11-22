-- Phase 3B: Bring goal contribution and withdrawal into the unified advisory lock
-- protocol established by migration 20261122000005_reservation_protocol.sql.
--
-- RACE IDENTIFIED: add_goal_contribution and withdraw_goal_contribution acquire
-- SELECT ... FOR UPDATE on the accounts row to serialize goal writers against each
-- other and against transfers (which also use accounts FOR UPDATE). However, Smart
-- Save, CC, and Commitment RPCs use pg_advisory_xact_lock(hashtext(account_id::text))
-- as their serialization boundary. These two lock primitives do NOT conflict with
-- each other, so a concurrent goal contribution can debit accounts.balance_minor
-- while capture_smart_save is reading that balance under the advisory lock --
-- producing a stale (too-high) balance read and a potential over-reservation.
--
-- FIX: Acquire pg_advisory_xact_lock before the accounts SELECT ... FOR UPDATE in
-- both functions. Lock order after this change:
--   1. pg_advisory_xact_lock(hashtext(p_account_id::text))
--   2. accounts FOR UPDATE
--   3. goals FOR UPDATE
--
-- This matches the lock ordering in capture_smart_save (advisory first, then pool
-- FOR UPDATE) and prevents deadlock with the Smart Save / CC / Commitment RPCs, none
-- of which acquire an accounts row lock.
--
-- NO DOUBLE-COUNTING: Goal contributions are real balance debits -- they immediately
-- reduce accounts.balance_minor. Smart Save reads accounts.balance_minor to determine
-- the reservation budget. Goals are NOT tracked separately in the reservation total;
-- they are automatically reflected in the balance that Smart Save reads. The advisory
-- lock does not change what is counted, only when the lock is acquired.

create or replace function add_goal_contribution(
  p_user_id uuid,
  p_goal_id uuid,
  p_account_id uuid,
  p_amount_minor bigint,
  p_actor audit_actor default 'web'
) returns transactions
language plpgsql security definer as $$
declare
  v_txn transactions;
  v_account_currency char(3);
begin
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;

  if p_amount_minor <= 0 then
    raise exception 'invalid_amount';
  end if;

  -- Acquire advisory lock before the row lock (same primitive as capture_smart_save,
  -- confirm_cc_smart_save, reserve_commitment_occurrence) to serialize all balance
  -- readers and writers on this account.
  perform pg_advisory_xact_lock(hashtext(p_account_id::text));

  -- Lock order: accounts before goals (api-architecture.md §5.2).
  select currency into v_account_currency
    from accounts
    where id = p_account_id and user_id = p_user_id
      and type in ('bank','cash') and is_archived = false
    for update;
  if not found then
    raise exception 'account_not_eligible';
  end if;

  perform 1 from goals
    where id = p_goal_id and user_id = p_user_id and status = 'active'
    for update;
  if not found then
    raise exception 'goal_not_found_or_inactive';
  end if;

  insert into transactions (user_id, account_id, type, amount_minor, currency, goal_id, occurred_at)
  values (p_user_id, p_account_id, 'goal_contribution', p_amount_minor, v_account_currency, p_goal_id, now())
  returning * into v_txn;

  update accounts
    set balance_minor = balance_minor - p_amount_minor, updated_at = now()
    where id = p_account_id;

  update goals
    set saved_amount_minor = saved_amount_minor + p_amount_minor, updated_at = now()
    where id = p_goal_id;

  insert into audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (
    p_user_id,
    p_actor,
    'add_goal_contribution',
    'goal',
    p_goal_id,
    jsonb_build_object('transaction_id', null),
    jsonb_build_object('transaction_id', v_txn.id, 'amount_minor', p_amount_minor)
  );

  return v_txn;
end;
$$;

revoke execute on function add_goal_contribution from public, anon;
grant execute on function add_goal_contribution to authenticated, service_role;

-- ============================================================
-- withdraw_goal_contribution -- same fix applied symmetrically.
-- ============================================================
create or replace function withdraw_goal_contribution(
  p_user_id uuid,
  p_goal_id uuid,
  p_account_id uuid,
  p_amount_minor bigint,
  p_actor audit_actor default 'web'
) returns transactions
language plpgsql security definer as $$
declare
  v_txn transactions;
  v_account_currency char(3);
  v_saved_amount_minor bigint;
begin
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;

  if p_amount_minor <= 0 then
    raise exception 'invalid_amount';
  end if;

  -- Acquire advisory lock before row lock (same protocol as add_goal_contribution).
  perform pg_advisory_xact_lock(hashtext(p_account_id::text));

  -- Lock order: accounts before goals.
  select currency into v_account_currency
    from accounts
    where id = p_account_id and user_id = p_user_id
      and type in ('bank','cash') and is_archived = false
    for update;
  if not found then
    raise exception 'account_not_eligible';
  end if;

  select saved_amount_minor into v_saved_amount_minor
    from goals
    where id = p_goal_id and user_id = p_user_id and status = 'active'
    for update;
  if not found then
    raise exception 'goal_not_found_or_inactive';
  end if;

  if p_amount_minor > v_saved_amount_minor then
    raise exception 'insufficient_saved_amount';
  end if;

  insert into transactions (user_id, account_id, type, amount_minor, currency, goal_id, occurred_at)
  values (p_user_id, p_account_id, 'goal_withdrawal', p_amount_minor, v_account_currency, p_goal_id, now())
  returning * into v_txn;

  update accounts
    set balance_minor = balance_minor + p_amount_minor, updated_at = now()
    where id = p_account_id;

  update goals
    set saved_amount_minor = saved_amount_minor - p_amount_minor, updated_at = now()
    where id = p_goal_id;

  insert into audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (
    p_user_id,
    p_actor,
    'withdraw_goal_contribution',
    'goal',
    p_goal_id,
    jsonb_build_object('saved_amount_minor', v_saved_amount_minor),
    jsonb_build_object('saved_amount_minor', v_saved_amount_minor - p_amount_minor, 'transaction_id', v_txn.id)
  );

  return v_txn;
end;
$$;

revoke execute on function withdraw_goal_contribution from public, anon;
grant execute on function withdraw_goal_contribution to authenticated, service_role;
