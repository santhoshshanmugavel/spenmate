-- Phase 7D.6: Per-transfer idempotency state for CC allocations.
--
-- Before processing any CC transfer allocation, check this table:
--   status='allocated' → return already_allocated (idempotent no-op)
--   status='reversed'  → allow re-allocation
--   not found          → proceed with allocation
--
-- Written atomically within the same transaction as the allocation.

create table if not exists public.cc_transfer_state (
  transaction_id  uuid primary key references public.transactions(id) on delete cascade,
  user_id         uuid not null references auth.users(id) on delete cascade,
  status          text not null
    check (status in ('allocated', 'reversed', 'pending')),
  total_to_links  bigint not null default 0,
  total_to_pool   bigint not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists cc_transfer_state_user_id on public.cc_transfer_state(user_id);

alter table public.cc_transfer_state enable row level security;

create policy "Users manage own transfer state"
  on public.cc_transfer_state
  for all
  using (user_id = auth.uid());
