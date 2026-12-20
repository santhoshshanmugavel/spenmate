-- Phase 2: Shared credit limit groups
-- Multiple physical card accounts share one issuer credit limit (e.g. IDFC 3015 + 2168).
-- Membership is EXPLICIT. No auto-detection from issuer name or matching limits.
-- Each card keeps its own transactions, obligations, payment history, and billing config.
-- Group accounting: group_used = sum(card_debt_minor); group_available = max(0, limit - used).

create table public.cc_credit_relationships (
  id                 uuid        primary key default gen_random_uuid(),
  user_id            uuid        not null references auth.users(id) on delete cascade,
  name               text        not null check (char_length(name) >= 1 and char_length(name) <= 100),
  credit_limit_minor bigint      not null check (credit_limit_minor > 0),
  currency           text        not null default 'INR' check (char_length(currency) = 3),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table public.cc_credit_relationship_members (
  relationship_id uuid        not null references public.cc_credit_relationships(id) on delete cascade,
  account_id      uuid        not null references public.accounts(id) on delete cascade,
  user_id         uuid        not null references auth.users(id) on delete cascade,
  joined_at       timestamptz not null default now(),
  constraint cc_credit_relationship_members_pkey primary key (relationship_id, account_id),
  -- One account can belong to at most one relationship.
  constraint cc_credit_relationship_members_account_unique unique (account_id)
);

create index cc_credit_relationship_members_account_idx
  on public.cc_credit_relationship_members (account_id);

-- ── RLS ──────────────────────────────────────────────────────────────────────

alter table public.cc_credit_relationships          enable row level security;
alter table public.cc_credit_relationship_members   enable row level security;

create policy "users own their credit relationships"
  on public.cc_credit_relationships
  for all using (auth.uid() = user_id);

create policy "users own their credit relationship memberships"
  on public.cc_credit_relationship_members
  for all using (auth.uid() = user_id);

-- ── RPC: get_cc_relationship_accounting ──────────────────────────────────────
-- Returns one row with group-level aggregates for a named relationship.
-- card_debt_minor = greatest(0, credit_used_minor) per the existing accounting convention.
-- Caller must pass the authenticated user's id; the ownership check is inside.

create or replace function public.get_cc_relationship_accounting(
  p_user_id         uuid,
  p_relationship_id uuid
)
returns table(
  relationship_id           uuid,
  credit_limit_minor        bigint,
  group_used_minor          bigint,
  group_available_minor     bigint,
  group_utilization_percent numeric,
  member_count              int
)
language sql stable security definer set search_path = public, pg_temp as $$
  with rel as (
    select r.id, r.credit_limit_minor
      from cc_credit_relationships r
     where r.id = p_relationship_id
       and r.user_id = p_user_id
       and (auth.uid() = p_user_id or auth.role() = 'service_role')
  ),
  members as (
    select m.account_id
      from cc_credit_relationship_members m
     where m.relationship_id = p_relationship_id
       and m.user_id = p_user_id
  ),
  debts as (
    select
      coalesce(sum(greatest(0::bigint, coalesce(a.credit_used_minor, 0))), 0)::bigint as total_used,
      count(*)::int as cnt
    from accounts a
    join members m on a.id = m.account_id
   where a.user_id = p_user_id
     and a.type = 'credit_card'
  )
  select
    rel.id,
    rel.credit_limit_minor,
    d.total_used,
    greatest(0::bigint, rel.credit_limit_minor - d.total_used),
    case
      when rel.credit_limit_minor <= 0 then 0::numeric
      else least(100::numeric, greatest(0::numeric,
             100::numeric * d.total_used / rel.credit_limit_minor))
    end,
    d.cnt
  from rel cross join debts d
$$;

revoke all on function public.get_cc_relationship_accounting(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_cc_relationship_accounting(uuid, uuid)
  to authenticated, service_role;
