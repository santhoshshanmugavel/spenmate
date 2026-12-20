-- Shared credit relationships own the credit limit for all member cards.
-- Preserve former standalone limits for audit/reversal; never use them as
-- active limits while an account is a relationship member.
alter table public.accounts
  drop constraint if exists accounts_credit_fields_required_for_credit_card;
alter table public.accounts
  add constraint accounts_credit_fields_required_for_credit_card
  check (
    type <> 'credit_card'
    or (credit_used_minor is not null)
  );

-- Ownership-changing writes are performed only through the RPCs below.
-- Ordinary authenticated users retain RLS-scoped SELECT/INSERT/UPDATE access
-- for normal account data, but may not directly mutate ownership tables.
revoke insert, update, delete on public.cc_credit_relationship_members from authenticated;

create table if not exists public.cc_relationship_limit_history (
  id uuid primary key default gen_random_uuid(),
  relationship_id uuid references public.cc_credit_relationships(id) on delete set null,
  relationship_name text not null,
  account_id uuid not null references public.accounts(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete cascade,
  prior_credit_limit_minor bigint,
  currency char(3) not null,
  event_type text not null check (event_type in ('joined_shared_relationship','converted_to_standalone')),
  provenance text not null check (provenance in ('existing_account_configuration','user_issuer_confirmed')),
  issuer_confirmed boolean not null default false,
  captured_at timestamptz not null default now(),
  constraint cc_relationship_limit_history_event_unique
    unique (relationship_id, account_id, event_type, captured_at)
);

-- Backfill existing memberships before enabling active-limit suppression.
insert into public.cc_relationship_limit_history (
  relationship_id, relationship_name, account_id, user_id, prior_credit_limit_minor, currency,
  event_type, provenance, issuer_confirmed
)
select m.relationship_id, r.name, m.account_id, m.user_id, a.credit_limit_minor, a.currency,
       'joined_shared_relationship', 'existing_account_configuration', false
  from public.cc_credit_relationship_members m
  join public.accounts a on a.id = m.account_id and a.user_id = m.user_id
  join public.cc_credit_relationships r on r.id = m.relationship_id
on conflict do nothing;

update public.accounts a
   set credit_limit_minor = null, updated_at = now()
  from public.cc_credit_relationship_members m
 where m.account_id = a.id
   and m.user_id = a.user_id
   and a.type = 'credit_card'
   and a.credit_limit_minor is not null;

create or replace function public.enforce_shared_credit_limit_ownership()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.type <> 'credit_card' and new.credit_limit_minor is not null then
    raise exception 'credit_limit_not_allowed_for_non_card';
  end if;
  return new;
end
$$;

drop trigger if exists enforce_shared_limit_ownership_on_account on public.accounts;
create trigger enforce_shared_limit_ownership_on_account
  before insert or update of type, credit_limit_minor on public.accounts
  for each row execute function public.enforce_shared_credit_limit_ownership();

create or replace function public.require_credit_limit_owner_after_account_write()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.type = 'credit_card' and new.credit_limit_minor is null
     and not exists (
       select 1 from public.cc_credit_relationship_members m
        where m.account_id = new.id and m.user_id = new.user_id
     ) then
    raise exception 'standalone_credit_card_limit_required';
  end if;
  if new.type = 'credit_card' and new.credit_limit_minor is not null
     and exists (
       select 1 from public.cc_credit_relationship_members m
        where m.account_id = new.id and m.user_id = new.user_id
     ) then
    raise exception 'shared_card_limit_must_be_relationship_owned';
  end if;
  return new;
end
$$;
revoke all on function public.require_credit_limit_owner_after_account_write()
  from public, anon, authenticated, service_role;
grant execute on function public.require_credit_limit_owner_after_account_write()
  to postgres;
create constraint trigger require_credit_limit_owner_after_account_write_trigger
  after insert or update of type, credit_limit_minor on public.accounts
  deferrable initially deferred
  for each row execute function public.require_credit_limit_owner_after_account_write();

drop trigger if exists enforce_shared_limit_ownership_on_membership on public.cc_credit_relationship_members;
alter table public.cc_relationship_limit_history enable row level security;
create policy "users own relationship limit history"
  on public.cc_relationship_limit_history
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Membership is the ownership switch. Preserve the previous account limit
-- before clearing it, and clear it in the same transaction as membership.
create or replace function public.capture_shared_card_limit()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_account public.accounts%rowtype;
begin
  select * into v_account
    from public.accounts
   where id = new.account_id and user_id = new.user_id and type = 'credit_card'
   for update;
  if not found then
    raise exception 'account_not_credit_card_or_not_owned';
  end if;
  if not exists (
    select 1 from public.cc_credit_relationships r
     where r.id = new.relationship_id and r.user_id = new.user_id
       and upper(r.currency) = upper(coalesce(v_account.currency, ''))
  ) then
    raise exception 'cc_relationship_currency_mismatch';
  end if;
  if coalesce(v_account.credit_limit_minor, 0) <= 0 then
    raise exception 'standalone_credit_card_limit_required';
  end if;
  update public.accounts set credit_limit_minor = null, updated_at = now()
   where id = new.account_id and user_id = new.user_id;

  -- Retain the previous standalone value as non-active history. Membership
  -- creation runs through an atomic security-definer RPC.
  insert into public.cc_relationship_limit_history (
    relationship_id, relationship_name, account_id, user_id, prior_credit_limit_minor, currency,
    event_type, provenance, issuer_confirmed
  ) select
    r.id, r.name, new.account_id, new.user_id, v_account.credit_limit_minor,
    v_account.currency, 'joined_shared_relationship',
    'existing_account_configuration', false
  from public.cc_credit_relationships r where r.id = new.relationship_id
  on conflict do nothing;
  return new;
end
$$;

drop trigger if exists cc_capture_shared_card_limit on public.cc_credit_relationship_members;
create trigger cc_capture_shared_card_limit
  before insert on public.cc_credit_relationship_members
  for each row execute function public.capture_shared_card_limit();

create or replace function public.clear_limit_after_shared_membership()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return new;
end
$$;
revoke all on function public.clear_limit_after_shared_membership()
  from public, anon, authenticated, service_role;
grant execute on function public.clear_limit_after_shared_membership()
  to postgres;
create trigger clear_limit_after_shared_membership_trigger
  after insert on public.cc_credit_relationship_members
  for each row execute function public.clear_limit_after_shared_membership();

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
begin
  if p_individual_limit_minor <= 0 or p_individual_limit_minor > 9000000000000000 then
    raise exception 'valid_individual_limit_required';
  end if;
  if not (auth.uid() = p_user_id or auth.role() = 'service_role') then
    raise exception 'not_authorized';
  end if;
  select r.currency into v_currency from public.cc_credit_relationships r
   where r.id = p_relationship_id and r.user_id = p_user_id for update;
  if not found then raise exception 'relationship_not_found'; end if;
  select * into v_member
    from public.cc_credit_relationship_members
   where relationship_id = p_relationship_id
     and account_id = p_account_id
     and user_id = p_user_id
   for update;
  if not found then return false; end if;

  -- Refuse an account mutation that bypassed the membership RPC guard.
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
    v_account_currency, 'converted_to_standalone',
    'user_issuer_confirmed', true
  from public.cc_credit_relationships r where r.id = p_relationship_id;

  delete from public.cc_credit_relationship_members
   where relationship_id = p_relationship_id
     and account_id = p_account_id and user_id = p_user_id;

  -- Empty relationships close by deletion; member accounts/history survive.
  if not exists (
    select 1 from public.cc_credit_relationship_members
     where relationship_id = p_relationship_id and user_id = p_user_id
  ) then
    delete from public.cc_credit_relationships
     where id = p_relationship_id and user_id = p_user_id;
  end if;
  return true;
end
$$;

revoke all on function public.remove_cc_relationship_member(uuid, uuid, uuid, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.remove_cc_relationship_member(uuid, uuid, uuid, bigint)
  to authenticated, service_role;

create or replace function public.create_cc_relationship_with_cards(
  p_user_id uuid,
  p_name text,
  p_credit_limit_minor bigint,
  p_currency text,
  p_account_ids uuid[]
)
returns setof public.cc_credit_relationships
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_relationship public.cc_credit_relationships%rowtype;
  v_count int;
begin
  if not (auth.uid() = p_user_id or auth.role() = 'service_role') then
    raise exception 'not_authorized';
  end if;
  if p_name is null or length(trim(p_name)) = 0 or length(trim(p_name)) > 100 then
    raise exception 'invalid_relationship_name';
  end if;
  if p_credit_limit_minor <= 0 then raise exception 'invalid_shared_limit'; end if;
  if p_currency is null or length(trim(p_currency)) <> 3 then raise exception 'invalid_currency'; end if;
  select count(distinct id)::int into v_count
    from unnest(p_account_ids) ids(id);
  if v_count < 2 or v_count <> cardinality(p_account_ids) then
    raise exception 'shared_relationship_requires_two_distinct_cards';
  end if;
  if exists (
    select 1 from unnest(p_account_ids) ids(id)
    left join public.accounts a on a.id = ids.id and a.user_id = p_user_id
    where a.id is null or a.type <> 'credit_card' or a.is_archived
       or upper(a.currency) <> upper(trim(p_currency))
  ) then
    raise exception 'invalid_or_incompatible_credit_card';
  end if;
  if exists (
    select 1 from public.cc_credit_relationship_members m
     where m.account_id = any(p_account_ids)
  ) then
    raise exception 'cc_membership_already_exists';
  end if;
  if exists (
    select 1 from public.accounts a
     where a.id = any(p_account_ids) and a.credit_limit_minor is null
  ) then
    raise exception 'standalone_credit_card_limit_required';
  end if;

  insert into public.cc_credit_relationships(user_id, name, credit_limit_minor, currency)
  values(p_user_id, trim(p_name), p_credit_limit_minor, upper(trim(p_currency)))
  returning * into v_relationship;

  insert into public.cc_credit_relationship_members(relationship_id, account_id, user_id)
  select v_relationship.id, ids.id, p_user_id
    from unnest(p_account_ids) ids(id);

  return next v_relationship;
end
$$;

revoke all on function public.create_cc_relationship_with_cards(uuid, text, bigint, text, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.create_cc_relationship_with_cards(uuid, text, bigint, text, uuid[])
  to authenticated, service_role;

create or replace function public.add_cc_relationship_member(
  p_relationship_id uuid,
  p_account_id uuid,
  p_user_id uuid
)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_currency text;
  v_account public.accounts%rowtype;
begin
  if not (auth.uid() = p_user_id or auth.role() = 'service_role') then
    raise exception 'not_authorized';
  end if;
  select currency into v_currency from public.cc_credit_relationships
   where id = p_relationship_id and user_id = p_user_id for update;
  if not found then raise exception 'relationship_not_found'; end if;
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

-- The single-card accounting projection continues to own card debt and issuer
-- credits, but cannot publish a standalone available limit or utilization for
-- a card whose limit is owned by a shared relationship.
create or replace function public.get_credit_card_accounting(p_user_id uuid, p_account_id uuid)
returns table(
  account_id uuid,
  credit_used_signed_minor bigint,
  credit_limit_minor bigint,
  cash_advance_pool_minor bigint,
  card_debt_minor bigint,
  issuer_credit_balance_minor bigint,
  available_credit_minor bigint,
  utilization_percent numeric
)
language sql stable security definer set search_path = public, pg_temp as $$
  with account_row as (
    select a.id, a.credit_used_minor, a.credit_limit_minor,
           exists (
             select 1 from public.cc_credit_relationship_members m
              where m.account_id = a.id and m.user_id = p_user_id
           ) as is_shared
      from public.accounts a
     where a.id = p_account_id
       and a.user_id = p_user_id
       and (auth.uid() = p_user_id or auth.role() = 'service_role')
       and a.type = 'credit_card'
  ),
  advance as (
    select coalesce(sum(remaining_minor), 0)::bigint as amount
      from public.cc_advance_pool
     where account_id = p_account_id
       and user_id = p_user_id
       and status = 'available'
       and remaining_minor > 0
  )
  select
    a.id,
    coalesce(a.credit_used_minor, 0),
    case when a.is_shared then 0 else coalesce(a.credit_limit_minor, 0) end,
    v.amount,
    greatest(0::bigint, coalesce(a.credit_used_minor, 0)),
    greatest(0::bigint, -coalesce(a.credit_used_minor, 0) - v.amount),
    case when a.is_shared then 0 else greatest(0::bigint,
      coalesce(a.credit_limit_minor, 0) - greatest(0::bigint, coalesce(a.credit_used_minor, 0))) end,
    case
      when a.is_shared or coalesce(a.credit_limit_minor, 0) <= 0 then 0::numeric
      else least(100::numeric, greatest(0::numeric,
        100::numeric * greatest(0::bigint, coalesce(a.credit_used_minor, 0)) / a.credit_limit_minor))
    end
  from account_row a cross join advance v
$$;

revoke all on function public.get_credit_card_accounting(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_credit_card_accounting(uuid, uuid)
  to authenticated, service_role;

-- Group outstanding sums accounts.credit_used_minor once per member card.
-- credit_used_minor is the signed card position (>0 debt, <0 net issuer
-- credit) maintained imperatively by the transaction/payment/refund engine;
-- it is a stored aggregate, not recomputed on read, so it can drift if an
-- engine path fails to update it. Each member is counted exactly once, so
-- this aggregate cannot double-count. It deliberately does not use
-- account.balance_minor.
create or replace function public.get_cc_relationship_accounting(
  p_user_id uuid,
  p_relationship_id uuid
)
returns table(
  relationship_id uuid,
  credit_limit_minor bigint,
  group_used_minor bigint,
  group_available_minor bigint,
  group_utilization_percent numeric,
  member_count int
)
language sql stable security definer set search_path = public, pg_temp as $$
  with rel as (
    select r.id, r.credit_limit_minor
      from public.cc_credit_relationships r
     where r.id = p_relationship_id
       and r.user_id = p_user_id
       and (auth.uid() = p_user_id or auth.role() = 'service_role')
  ),
  members as (
    select a.id, greatest(0::bigint, coalesce(a.credit_used_minor, 0)) as debt
      from public.cc_credit_relationship_members m
      join public.accounts a on a.id = m.account_id and a.user_id = m.user_id
     where m.relationship_id = p_relationship_id
       and m.user_id = p_user_id
       and a.type = 'credit_card'
  ),
  totals as (
    select coalesce(sum(debt), 0)::bigint used, count(*)::int cnt from members
  )
  select rel.id, rel.credit_limit_minor, totals.used,
         greatest(0::bigint, rel.credit_limit_minor - totals.used),
         case when rel.credit_limit_minor <= 0 then 0::numeric else least(100::numeric,
           greatest(0::numeric, 100::numeric * totals.used / rel.credit_limit_minor)) end,
         totals.cnt
    from rel cross join totals
$$;

revoke all on function public.get_cc_relationship_accounting(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_cc_relationship_accounting(uuid, uuid)
  to authenticated, service_role;
