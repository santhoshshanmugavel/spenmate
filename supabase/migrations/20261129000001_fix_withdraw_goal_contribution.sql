-- CORRECTED MIGRATION CANDIDATE — do not apply without review
-- File: supabase/migrations/20261129000001_fix_withdraw_goal_contribution.sql
--
-- BLOCKER B1: withdraw_goal_contribution rejects goals with status = 'completed',
-- preventing users from releasing funds after marking a goal complete.
--
-- ROOT CAUSE (confirmed at line 165 of
-- 20260830000001_goal_contribution_idor_fix_and_withdrawal.sql):
--
--   select saved_amount_minor into v_saved_amount_minor
--     from goals
--     where id = p_goal_id and user_id = p_user_id and status = 'active'
--     for update;
--
-- A completed goal returns NOT FOUND → raises 'goal_not_found_or_inactive'
-- → maps to "That goal is no longer available." in the TypeScript error mapper.
--
-- FIX: Change 'active' to 'active' OR 'completed' in the goal lookup.
-- All other logic (advisory lock, lock order, account credit, goal debit,
-- audit_log, goals_saved_amount_nonnegative guard) is correct and preserved verbatim.
--
-- NOT CHANGED: add_goal_contribution keeps status = 'active' only.
-- Contributing to a completed goal must remain blocked.
--
-- CORRECTION vs ORIGINAL CANDIDATE:
-- The original B1 candidate was drafted against
-- 20260830000001_goal_contribution_idor_fix_and_withdrawal.sql and did not
-- include the advisory lock added by 20261122000006_goal_advisory_lock.sql.
-- This corrected candidate restores that lock (see line below marked [RESTORED]).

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

  -- [RESTORED from 20261122000006] Acquire advisory lock before row locks.
  -- Unifies goal RPCs with Smart Save, CC, and Commitment serialization boundary.
  perform pg_advisory_xact_lock(hashtext(p_account_id::text));

  -- Row lock order: accounts before goals, same as add_goal_contribution.
  select currency into v_account_currency
    from accounts
    where id = p_account_id and user_id = p_user_id
      and type in ('bank','cash') and is_archived = false
    for update;
  if not found then
    raise exception 'account_not_eligible';
  end if;

  -- CHANGED: was status = 'active' — completed goals must also be withdrawable
  -- so the user can release all saved funds after marking a goal complete.
  select saved_amount_minor into v_saved_amount_minor
    from goals
    where id = p_goal_id and user_id = p_user_id
      and status in ('active', 'completed')
    for update;
  if not found then
    raise exception 'goal_not_found_or_inactive';
  end if;

  -- Friendly pre-check backed by the already-existing
  -- goals_saved_amount_nonnegative check constraint.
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
