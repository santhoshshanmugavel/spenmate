-- Phase 3F: Prevent changing a relationship's currency while it has members.
--
-- If a relationship's currency were changed after cards were added, the existing
-- member accounts would have a currency different from the relationship's new currency,
-- making the shared accounting RPC aggregate heterogeneous minor-unit amounts.
--
-- Safe rule: currency may only be updated when the relationship has zero members.
--
-- Trigger fires BEFORE UPDATE on cc_credit_relationships.
-- If OLD.currency <> NEW.currency AND at least one member row exists, the update
-- is rejected with cc_relationship_currency_locked.
--
-- Rollback hint:
--   DROP TRIGGER IF EXISTS cc_relationship_currency_lock_trigger ON public.cc_credit_relationships;
--   DROP FUNCTION IF EXISTS public.lock_cc_relationship_currency();

create or replace function public.lock_cc_relationship_currency()
  returns trigger
  language plpgsql
  security definer
  set search_path = public, pg_temp
as $$
declare
  v_member_count int;
begin
  if new.currency = old.currency then
    return new;
  end if;

  select count(*) into v_member_count
    from public.cc_credit_relationship_members
   where relationship_id = old.id;

  if v_member_count > 0 then
    raise exception 'cc_relationship_currency_locked'
      using errcode = '23514',
            detail  = 'relationship ' || old.id ||
                      ' has ' || v_member_count || ' member(s); remove all cards before changing currency';
  end if;

  return new;
end;
$$;

revoke execute on function public.lock_cc_relationship_currency() from public;
grant  execute on function public.lock_cc_relationship_currency() to authenticated, service_role;

create trigger cc_relationship_currency_lock_trigger
  before update on public.cc_credit_relationships
  for each row execute function public.lock_cc_relationship_currency();

-- Rollback:
-- DROP TRIGGER IF EXISTS cc_relationship_currency_lock_trigger ON public.cc_credit_relationships;
-- DROP FUNCTION IF EXISTS public.lock_cc_relationship_currency();
