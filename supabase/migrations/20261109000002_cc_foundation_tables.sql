-- Phase 7D.5 + 7D.6: Credit card three-path settlement foundation tables.
--
-- Three settlement paths:
--   Path 1: cc_payment_links → paid_minor (direct cash, already exists)
--   Path 2: cc_advance_pool → cc_payment_links → paid_minor (advance/overpayment cash)
--   Path 3: cc_statement_credits → cc_statement_credit_applications → remaining_due (non-cash)
--
-- This migration adds Path 2 and Path 3 tables.

-- ── cc_advance_pool ───────────────────────────────────────────────────────────
-- Holds unallocated cash from CC transfers that arrived before an obligation
-- existed, or as overpayment after all obligations were covered.

create table if not exists public.cc_advance_pool (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  account_id      uuid not null references public.accounts(id) on delete cascade,
  transaction_id  uuid not null references public.transactions(id) on delete cascade,
  amount_minor    bigint not null,
  remaining_minor bigint not null,
  status          text not null default 'available'
    check (status in ('available', 'fully_allocated', 'reversed')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint cc_advance_pool_amounts_valid
    check (remaining_minor >= 0 and remaining_minor <= amount_minor),
  constraint cc_advance_pool_amount_positive
    check (amount_minor > 0)
);

create index if not exists cc_advance_pool_user_id on public.cc_advance_pool(user_id);
create index if not exists cc_advance_pool_account_id on public.cc_advance_pool(account_id);
create index if not exists cc_advance_pool_transaction_id on public.cc_advance_pool(transaction_id);
create index if not exists cc_advance_pool_available
  on public.cc_advance_pool(account_id)
  where status = 'available' and remaining_minor > 0;

alter table public.cc_advance_pool enable row level security;

create policy "Users manage own advance pool"
  on public.cc_advance_pool
  for all
  using (user_id = auth.uid());


-- ── cc_statement_credits ─────────────────────────────────────────────────────
-- Non-cash credits that reduce remaining_due (refunds, cashback, issuer credits).
-- These are NOT cash payments; they do not go through cc_advance_pool.

create table if not exists public.cc_statement_credits (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 uuid not null references auth.users(id) on delete cascade,
  account_id              uuid not null references public.accounts(id) on delete cascade,
  source                  text not null
    check (source in ('refund', 'cashback', 'issuer_credit', 'adjustment')),
  amount_minor            bigint not null,
  original_transaction_id uuid references public.transactions(id) on delete set null,
  reversed_at             timestamptz,
  note                    text,
  created_at              timestamptz not null default now(),
  constraint cc_statement_credits_amount_positive check (amount_minor > 0)
);

create index if not exists cc_statement_credits_user_id on public.cc_statement_credits(user_id);
create index if not exists cc_statement_credits_account_id on public.cc_statement_credits(account_id);
create index if not exists cc_statement_credits_original_txn
  on public.cc_statement_credits(original_transaction_id)
  where original_transaction_id is not null;
create index if not exists cc_statement_credits_active
  on public.cc_statement_credits(account_id)
  where reversed_at is null;

alter table public.cc_statement_credits enable row level security;

create policy "Users manage own statement credits"
  on public.cc_statement_credits
  for all
  using (user_id = auth.uid());


-- ── cc_statement_credit_applications ─────────────────────────────────────────
-- Applies a portion of a statement credit to a specific obligation.

create table if not exists public.cc_statement_credit_applications (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users(id) on delete cascade,
  credit_id            uuid not null references public.cc_statement_credits(id) on delete cascade,
  obligation_id        uuid not null references public.credit_card_payment_obligations(id) on delete cascade,
  amount_applied_minor bigint not null,
  reversed_at          timestamptz,
  created_at           timestamptz not null default now(),
  constraint cc_credit_applications_amount_positive check (amount_applied_minor > 0)
);

create index if not exists cc_credit_applications_user_id
  on public.cc_statement_credit_applications(user_id);
create index if not exists cc_credit_applications_credit_id
  on public.cc_statement_credit_applications(credit_id);
create index if not exists cc_credit_applications_obligation_id
  on public.cc_statement_credit_applications(obligation_id);
create index if not exists cc_credit_applications_active
  on public.cc_statement_credit_applications(obligation_id)
  where reversed_at is null;

-- Prevent applying the same credit to the same obligation twice (active only)
create unique index if not exists cc_credit_applications_unique_active
  on public.cc_statement_credit_applications(credit_id, obligation_id)
  where reversed_at is null;

alter table public.cc_statement_credit_applications enable row level security;

create policy "Users manage own credit applications"
  on public.cc_statement_credit_applications
  for all
  using (user_id = auth.uid());
