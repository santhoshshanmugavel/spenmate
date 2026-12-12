-- Minimal baseline for an isolated, disposable PostgreSQL instance ONLY.
-- This is not a substitute for applying the entire Supabase migration history.
create type public.audit_actor as enum ('web', 'spensa', 'mcp', 'system');
create table public.accounts (
  id uuid primary key, user_id uuid not null references auth.users(id), type text not null,
  name text not null, currency text not null, balance_minor bigint not null default 0,
  credit_used_minor bigint, is_archived boolean not null default false,
  updated_at timestamptz not null default now()
);
create table public.categories (
  id uuid primary key, user_id uuid references auth.users(id), name text not null, archived_at timestamptz
);
create table public.financial_plans (id uuid primary key, user_id uuid not null);
create table public.financial_plan_items (id uuid primary key, user_id uuid not null);
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  account_id uuid not null references public.accounts(id),
  type text not null, amount_minor bigint not null check (amount_minor > 0),
  currency text not null, category_id uuid references public.categories(id),
  item_name text, merchant text, description text, occurred_at timestamptz not null,
  status text not null default 'posted', transfer_pair_id uuid, plan_id uuid, plan_item_id uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint transactions_category_required_for_income_expense
    check (type not in ('income', 'expense') or category_id is not null)
);
create table public.pending_confirmations (
  id uuid primary key, user_id uuid not null, status text not null,
  expires_at timestamptz not null, payload jsonb not null,
  command_type text not null, source text not null, preview jsonb not null, confirmed_at timestamptz
);
create table public.audit_log (
  id uuid primary key default gen_random_uuid(), user_id uuid not null, actor audit_actor not null,
  action text not null, entity_type text not null, entity_id uuid not null, before jsonb, after jsonb
);
alter table public.transactions enable row level security;
create policy "select own transactions" on public.transactions for select using (user_id = auth.uid());
create policy "insert own transactions" on public.transactions for insert with check (user_id = auth.uid());
create policy "update own transactions" on public.transactions for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "delete own transactions" on public.transactions for delete using (user_id = auth.uid());
grant select, insert, update, delete on public.transactions to authenticated;
grant select on public.categories, public.financial_plans, public.financial_plan_items to authenticated;
-- Minimal legacy RPC stand-ins allow testing wrapper authorization/dispatch;
-- full legacy RPC behavior must also be tested against the real schema.
create function public.update_transaction(
  p_user_id uuid, p_transaction_id uuid, p_account_id uuid, p_amount_minor bigint,
  p_category_id uuid, p_occurred_at timestamptz, p_item_name text default null,
  p_merchant text default null, p_description text default null,
  p_actor audit_actor default 'web'
) returns public.transactions language plpgsql security definer as $$
declare v_row public.transactions;
begin
  update public.transactions set description = p_description where id = p_transaction_id returning * into v_row;
  return v_row;
end;
$$;
create function public.delete_transaction(p_user_id uuid, p_transaction_id uuid, p_actor audit_actor default 'web')
returns void language plpgsql security definer as $$
begin update public.transactions set deleted_at = now() where id = p_transaction_id; end;
$$;
