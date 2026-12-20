-- Phase A: dedicated, audited authorization path for shared relationship limits.
--
-- Before this migration, cc_credit_relationships.credit_limit_minor could be
-- changed by any RLS-scoped direct UPDATE (ownership-only check, no audit).
-- This migration makes the relationship limit mutable only through
-- update_cc_relationship_limit (SECURITY DEFINER, ownership + amount checks +
-- audit_log), and restricts the authenticated role to non-financial columns.
--
-- Rollback:
--   revoke update on public.cc_credit_relationships from authenticated;
--   grant update on public.cc_credit_relationships to authenticated;
--   drop function public.update_cc_relationship_limit(uuid,uuid,bigint,audit_actor);

create or replace function public.update_cc_relationship_limit(
  p_user_id            uuid,
  p_relationship_id    uuid,
  p_credit_limit_minor bigint,
  p_actor              audit_actor default 'web'::audit_actor
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rel    public.cc_credit_relationships;
  v_before bigint;
begin
  if auth.uid() is distinct from p_user_id
     and current_setting('role', true) is distinct from 'service_role' then
    raise exception 'not_authorized';
  end if;

  if p_credit_limit_minor is null or p_credit_limit_minor <= 0 then
    raise exception 'invalid_shared_limit';
  end if;

  select * into v_rel
    from public.cc_credit_relationships
   where id = p_relationship_id and user_id = p_user_id
   for update;
  if not found then
    raise exception 'relationship_not_found';
  end if;

  v_before := v_rel.credit_limit_minor;
  if v_before = p_credit_limit_minor then
    return to_jsonb(v_rel);
  end if;

  update public.cc_credit_relationships
     set credit_limit_minor = p_credit_limit_minor,
         updated_at         = now()
   where id = p_relationship_id and user_id = p_user_id
  returning * into v_rel;

  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (
    p_user_id,
    p_actor,
    'update_cc_relationship_limit',
    'cc_credit_relationship',
    p_relationship_id,
    jsonb_build_object('credit_limit_minor', v_before),
    jsonb_build_object('credit_limit_minor', p_credit_limit_minor)
  );

  return to_jsonb(v_rel);
end;
$$;

revoke all on function public.update_cc_relationship_limit(uuid, uuid, bigint, audit_actor)
  from public, anon, authenticated, service_role;
grant execute on function public.update_cc_relationship_limit(uuid, uuid, bigint, audit_actor)
  to authenticated, service_role;

-- The shared limit is now owned by the RPC above. Direct authenticated writes
-- are limited to display/identity metadata; the currency-lock trigger still
-- governs currency changes on relationships that have members.
revoke update on public.cc_credit_relationships from authenticated;
grant update (name, currency, updated_at) on public.cc_credit_relationships to authenticated;
revoke update on public.cc_credit_relationships from anon;
