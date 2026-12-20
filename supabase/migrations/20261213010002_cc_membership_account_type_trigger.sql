-- Phase 2D: Database-enforced account-type validation for cc_credit_relationship_members.
-- The application layer already validates account type, but the DB must also enforce
-- this invariant so raw SQL cannot create malformed memberships.
--
-- Rules enforced:
--   1. account must exist and be owned by the membership's user_id
--   2. account must be of type 'credit_card'
--   3. relationship must exist and be owned by the membership's user_id
--   4. membership user_id must match both account owner and relationship owner
--
-- Applied on INSERT and UPDATE so that editing a membership row cannot smuggle in
-- a non-credit-card account.

create or replace function public.validate_cc_relationship_member()
  returns trigger
  language plpgsql
  security definer
  set search_path = public, pg_temp
as $$
declare
  v_account_type text;
  v_account_owner uuid;
  v_rel_owner uuid;
begin
  -- Validate the target account: must exist, be owned by the membership's user_id,
  -- and be of type credit_card.
  select type, user_id
    into v_account_type, v_account_owner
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
  select user_id
    into v_rel_owner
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

  return new;
end;
$$;

-- Revoke default PUBLIC execute; grant only to service_role and authenticated.
-- The trigger runs as SECURITY DEFINER (function owner = postgres), so the caller
-- role does not need direct EXECUTE; granting to authenticated enables the
-- planner's privilege checks when the trigger is invoked through RLS-active sessions.
revoke execute on function public.validate_cc_relationship_member() from public;
grant  execute on function public.validate_cc_relationship_member() to authenticated, service_role;

-- Create the trigger on INSERT and UPDATE (so row edits cannot bypass validation).
drop trigger if exists validate_cc_relationship_member_trigger
  on public.cc_credit_relationship_members;

create trigger validate_cc_relationship_member_trigger
  before insert or update
  on public.cc_credit_relationship_members
  for each row
  execute function public.validate_cc_relationship_member();

-- Rollback hint:
-- DROP TRIGGER validate_cc_relationship_member_trigger ON public.cc_credit_relationship_members;
-- DROP FUNCTION public.validate_cc_relationship_member();
