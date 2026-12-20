-- Phase B: relationship payment source + explicit lifecycle.
--
-- A. cc_credit_relationships gains a nullable default payment-source account.
--    It is only a default for FUTURE payment workflows; existing payment rows
--    and allocations keep their actual destination accounts.
-- B. cc_credit_relationships gains closed_at. A relationship may be closed only
--    when it has no members. Closed relationships reject new members and limit
--    changes, but remain readable and keep all history.
--
-- Rollback:
--   drop function public.set_cc_relationship_payment_source(uuid,uuid,uuid,audit_actor);
--   drop function public.close_cc_relationship(uuid,uuid,audit_actor);
--   -- and restore the previous remove_cc_relationship_member from 20261214010000
--   alter table public.cc_credit_relationships drop column closed_at;
--   alter table public.cc_credit_relationships drop column payment_source_account_id;

alter table public.cc_credit_relationships
  add column if not exists payment_source_account_id uuid
    references public.accounts(id) on delete set null;

alter table public.cc_credit_relationships
  add column if not exists closed_at timestamptz;

-- ── Reject membership on a closed relationship ──────────────────────────────
create or replace function public.reject_membership_on_closed_relationship()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (
    select 1 from public.cc_credit_relationships r
     where r.id = new.relationship_id and r.closed_at is not null
  ) then
    raise exception 'relationship_closed';
  end if;
  return new;
end
$$;
revoke all on function public.reject_membership_on_closed_relationship()
  from public, anon, authenticated, service_role;
grant execute on function public.reject_membership_on_closed_relationship() to postgres;

drop trigger if exists reject_membership_on_closed_relationship_trigger
  on public.cc_credit_relationship_members;
create trigger reject_membership_on_closed_relationship_trigger
  before insert on public.cc_credit_relationship_members
  for each row execute function public.reject_membership_on_closed_relationship();

-- ── Reject limit changes on a closed relationship ───────────────────────────
create or replace function public.reject_limit_change_on_closed_relationship()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.closed_at is not null and new.credit_limit_minor is distinct from old.credit_limit_minor then
    raise exception 'relationship_closed';
  end if;
  return new;
end
$$;
revoke all on function public.reject_limit_change_on_closed_relationship()
  from public, anon, authenticated, service_role;
grant execute on function public.reject_limit_change_on_closed_relationship() to postgres;

drop trigger if exists reject_limit_change_on_closed_relationship_trigger
  on public.cc_credit_relationships;
create trigger reject_limit_change_on_closed_relationship_trigger
  before update of credit_limit_minor on public.cc_credit_relationships
  for each row execute function public.reject_limit_change_on_closed_relationship();

-- ── remove_cc_relationship_member: no auto-delete, honour closed state ──────
-- Same body as 20261214010000 with two changes: an empty relationship is kept
-- (so the user can explicitly close it) and a closed relationship is rejected.
create or replace function public.remove_cc_relationship_member(
  p_relationship_id uuid,
  p_account_id uuid,
  p_user_id uuid,
  p_individual_limit_minor bigint
)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_member public.cc_credit_relationship_members%rowtype;
  v_currency text;
  v_account_currency text;
  v_closed_at timestamptz;
begin
  if p_individual_limit_minor <= 0 or p_individual_limit_minor > 9000000000000000 then
    raise exception 'valid_individual_limit_required';
  end if;
  if not (auth.uid() = p_user_id or auth.role() = 'service_role') then
    raise exception 'not_authorized';
  end if;
  select r.currency, r.closed_at into v_currency, v_closed_at from public.cc_credit_relationships r
   where r.id = p_relationship_id and r.user_id = p_user_id for update;
  if not found then raise exception 'relationship_not_found'; end if;
  if v_closed_at is not null then raise exception 'relationship_closed'; end if;
  select * into v_member
    from public.cc_credit_relationship_members
   where relationship_id = p_relationship_id
     and account_id = p_account_id
     and user_id = p_user_id
   for update;
  if not found then return false; end if;

  select currency into v_account_currency from public.accounts
   where id = p_account_id and user_id = p_user_id and type = 'credit_card' for update;
  if not found then raise exception 'account_not_credit_card_or_not_owned'; end if;
  if upper(v_currency) <> upper(v_account_currency) then
    raise exception 'cc_relationship_currency_mismatch';
  end if;
  update public.accounts
     set credit_limit_minor = p_individual_limit_minor, updated_at = now()
   where id = p_account_id and user_id = p_user_id and type = 'credit_card';
  if not found then raise exception 'account_not_credit_card_or_not_owned'; end if;

  insert into public.cc_relationship_limit_history (
    relationship_id, relationship_name, account_id, user_id, prior_credit_limit_minor, currency,
    event_type, provenance, issuer_confirmed
  ) select
    r.id, r.name, p_account_id, p_user_id, p_individual_limit_minor,
    v_account_currency, 'converted_to_standalone', 'user_issuer_confirmed', true
  from public.cc_credit_relationships r where r.id = p_relationship_id;

  delete from public.cc_credit_relationship_members
   where relationship_id = p_relationship_id
     and account_id = p_account_id and user_id = p_user_id;

  -- Do NOT delete the relationship when it becomes empty: the user must
  -- explicitly close it (close_cc_relationship).
  return true;
end
$$;
revoke all on function public.remove_cc_relationship_member(uuid, uuid, uuid, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.remove_cc_relationship_member(uuid, uuid, uuid, bigint)
  to authenticated, service_role;

-- ── Payment source RPC ──────────────────────────────────────────────────────
create or replace function public.set_cc_relationship_payment_source(
  p_user_id         uuid,
  p_relationship_id uuid,
  p_account_id      uuid,
  p_actor           audit_actor default 'web'::audit_actor
)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_rel      public.cc_credit_relationships;
  v_before   uuid;
  v_currency text;
  v_acc      public.accounts;
begin
  if auth.uid() is distinct from p_user_id
     and current_setting('role', true) is distinct from 'service_role' then
    raise exception 'not_authorized';
  end if;

  select * into v_rel from public.cc_credit_relationships
   where id = p_relationship_id and user_id = p_user_id for update;
  if not found then raise exception 'relationship_not_found'; end if;
  if v_rel.closed_at is not null then raise exception 'relationship_closed'; end if;

  if p_account_id is not null then
    select * into v_acc from public.accounts
     where id = p_account_id and user_id = p_user_id;
    if not found then raise exception 'payment_source_not_found_or_not_owned'; end if;
    if v_acc.type not in ('bank', 'cash') then
      raise exception 'payment_source_type_not_eligible';
    end if;
    if upper(v_acc.currency) <> upper(v_rel.currency) then
      raise exception 'cc_relationship_currency_mismatch';
    end if;
  end if;

  v_before := v_rel.payment_source_account_id;

  update public.cc_credit_relationships
     set payment_source_account_id = p_account_id, updated_at = now()
   where id = p_relationship_id and user_id = p_user_id
  returning * into v_rel;

  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (
    p_user_id, p_actor, 'set_cc_relationship_payment_source', 'cc_credit_relationship', p_relationship_id,
    jsonb_build_object('payment_source_account_id', v_before),
    jsonb_build_object('payment_source_account_id', p_account_id)
  );

  return to_jsonb(v_rel);
end
$$;
revoke all on function public.set_cc_relationship_payment_source(uuid, uuid, uuid, audit_actor)
  from public, anon, authenticated, service_role;
grant execute on function public.set_cc_relationship_payment_source(uuid, uuid, uuid, audit_actor)
  to authenticated, service_role;

-- ── Explicit close RPC ─────────────────────────────────────────────────────
create or replace function public.close_cc_relationship(
  p_user_id         uuid,
  p_relationship_id uuid,
  p_actor           audit_actor default 'web'::audit_actor
)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_rel public.cc_credit_relationships;
  v_members int;
begin
  if auth.uid() is distinct from p_user_id
     and current_setting('role', true) is distinct from 'service_role' then
    raise exception 'not_authorized';
  end if;

  select * into v_rel from public.cc_credit_relationships
   where id = p_relationship_id and user_id = p_user_id for update;
  if not found then raise exception 'relationship_not_found'; end if;
  if v_rel.closed_at is not null then return to_jsonb(v_rel); end if;

  select count(*) into v_members from public.cc_credit_relationship_members
   where relationship_id = p_relationship_id and user_id = p_user_id;
  if v_members > 0 then
    raise exception 'relationship_has_members';
  end if;

  update public.cc_credit_relationships
     set closed_at = now(), payment_source_account_id = null, updated_at = now()
   where id = p_relationship_id and user_id = p_user_id
  returning * into v_rel;

  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (
    p_user_id, p_actor, 'close_cc_relationship', 'cc_credit_relationship', p_relationship_id,
    jsonb_build_object('closed_at', null), jsonb_build_object('closed_at', v_rel.closed_at)
  );

  return to_jsonb(v_rel);
end
$$;
revoke all on function public.close_cc_relationship(uuid, uuid, audit_actor)
  from public, anon, authenticated, service_role;
grant execute on function public.close_cc_relationship(uuid, uuid, audit_actor)
  to authenticated, service_role;

-- ── Follow-up fixes discovered while testing ────────────────────────────────
-- 1. History rows within one transaction shared now(), colliding on the
--    (relationship_id, account_id, event_type, captured_at) unique key. Use
--    clock_timestamp() so distinct events never collide.
alter table public.cc_relationship_limit_history
  alter column captured_at set default clock_timestamp();

-- 2. add_cc_relationship_member inserted history before the membership trigger
--    could reject a closed relationship. Check closed state up front.
create or replace function public.add_cc_relationship_member(
  p_relationship_id uuid,
  p_account_id uuid,
  p_user_id uuid
)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_currency text;
  v_closed_at timestamptz;
  v_account public.accounts%rowtype;
begin
  if not (auth.uid() = p_user_id or auth.role() = 'service_role') then
    raise exception 'not_authorized';
  end if;
  select currency, closed_at into v_currency, v_closed_at from public.cc_credit_relationships
   where id = p_relationship_id and user_id = p_user_id for update;
  if not found then raise exception 'relationship_not_found'; end if;
  if v_closed_at is not null then raise exception 'relationship_closed'; end if;
  select * into v_account from public.accounts
   where id = p_account_id and user_id = p_user_id and type = 'credit_card'
     and not is_archived for update;
  if not found then raise exception 'account_not_credit_card_or_not_owned'; end if;
  if v_account.credit_limit_minor is null then
    raise exception 'standalone_credit_card_limit_required';
  end if;
  if upper(v_account.currency) <> upper(v_currency) then
    raise exception 'cc_relationship_currency_mismatch';
  end if;
  insert into public.cc_relationship_limit_history (
    relationship_id, relationship_name, account_id, user_id,
    prior_credit_limit_minor, currency, event_type, provenance, issuer_confirmed
  )
  select r.id, r.name, v_account.id, p_user_id, v_account.credit_limit_minor,
         v_account.currency, 'joined_shared_relationship',
         'existing_account_configuration', false
    from public.cc_credit_relationships r where r.id = p_relationship_id;
  insert into public.cc_credit_relationship_members(relationship_id, account_id, user_id)
  values (p_relationship_id, p_account_id, p_user_id);
  return true;
end
$$;
revoke all on function public.add_cc_relationship_member(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.add_cc_relationship_member(uuid, uuid, uuid)
  to authenticated, service_role;
