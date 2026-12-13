-- Phase 3E: Extend cc_credit_relationship_members validation to enforce currency consistency.
-- A member account must carry the same ISO-4217 currency code as its parent relationship.
-- This extends the Phase 2D trigger function (20261213010002) with an additional currency check.
--
-- Rules enforced (complete list — supersedes 20261213010002):
--   1. account must exist and be owned by the membership's user_id
--   2. account must be of type 'credit_card'
--   3. relationship must exist and be owned by the membership's user_id
--   4. membership user_id must match both account owner and relationship owner
--   5. account currency must exactly match relationship currency (new in this migration)
--
-- Applied on INSERT and UPDATE so that editing a membership row cannot smuggle in
-- a currency-mismatched account.
--
-- The trigger validate_cc_relationship_member_trigger was created in 20261213010002
-- and continues to reference this function — no trigger DDL changes are required here.

create or replace function public.validate_cc_relationship_member()
  returns trigger
  language plpgsql
  security definer
  set search_path = public, pg_temp
as $$
declare
  v_account_type     text;
  v_account_owner    uuid;
  v_account_currency text;
  v_rel_owner        uuid;
  v_rel_currency     text;
begin
  -- Validate the target account: must exist, be owned by the membership's user_id,
  -- and be of type credit_card.
  select type, user_id, currency
    into v_account_type, v_account_owner, v_account_currency
    from public.accounts
   where id = new.account_id
   for share;

  if not found then
    raise exception 'cc_membership_account_not_found'
      using errcode = '23514',
            detail  = 'account_id ' || new.account_id || ' does not exist';
  end if;

  if v_account_owner <> new.user_id then
    raise exception 'cc_membership_account_not_owned'
      using errcode = '42501',
            detail  = 'account does not belong to user ' || new.user_id;
  end if;

  if v_account_type <> 'credit_card' then
    raise exception 'cc_membership_account_not_credit_card'
      using errcode = '23514',
            detail  = 'account type is ' || v_account_type || ', must be credit_card';
  end if;

  -- Validate the relationship: must exist and be owned by the same user.
  select user_id, currency
    into v_rel_owner, v_rel_currency
    from public.cc_credit_relationships
   where id = new.relationship_id
   for share;

  if not found then
    raise exception 'cc_membership_relationship_not_found'
      using errcode = '23514',
            detail  = 'relationship_id ' || new.relationship_id || ' does not exist';
  end if;

  if v_rel_owner <> new.user_id then
    raise exception 'cc_membership_relationship_not_owned'
      using errcode = '42501',
            detail  = 'relationship does not belong to user ' || new.user_id;
  end if;

  -- Enforce currency consistency: account currency must exactly match relationship currency.
  -- Both values are trimmed before comparison; a blank account currency is always rejected.
  if trim(v_account_currency) = '' or trim(v_account_currency) <> trim(v_rel_currency) then
    raise exception 'cc_membership_currency_mismatch'
      using errcode = '23514',
            detail  = 'account currency (' || coalesce(v_account_currency, 'NULL') ||
                      ') does not match relationship currency (' || coalesce(v_rel_currency, 'NULL') || ')';
  end if;

  return new;
end;
$$;

-- Revoke default PUBLIC execute; grant only to service_role and authenticated.
-- The trigger runs as SECURITY DEFINER (function owner = postgres), so the caller
-- role does not need direct EXECUTE; granting to authenticated enables the
-- planner's privilege checks when the trigger is invoked through RLS-active sessions.
revoke execute on function public.validate_cc_relationship_member() from public;
grant  execute on function public.validate_cc_relationship_member() to authenticated, service_role;

-- Rollback hint:
-- Restore function to 20261213010002 version (without currency check).
-- DROP and recreate the function body without the currency validation block.
-- The trigger and table are unaffected.
