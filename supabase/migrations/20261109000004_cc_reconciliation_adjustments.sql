-- Phase 7D.6: Reconciliation adjustments for historical CC data discrepancies.
--
-- Separate from cc_statement_credits. Used when a difference between
-- imported statement balance and computed balance cannot be explained by
-- a known transaction. Must never be auto-posted; requires user confirmation
-- or formal audit.
--
-- amount_minor is signed: positive reduces remaining_due, negative increases.
-- Only 'user_confirmed' adjustments count toward remaining_due.

create table if not exists public.cc_reconciliation_adjustments (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users(id) on delete cascade,
  account_id       uuid not null references public.accounts(id) on delete cascade,
  obligation_id    uuid references public.credit_card_payment_obligations(id) on delete set null,
  amount_minor     bigint not null,
  adjustment_type  text not null
    check (adjustment_type in ('balance_correction', 'opening_balance', 'audit_offset')),
  source_evidence  text not null
    check (source_evidence in ('user_confirmed', 'system_audit', 'import')),
  note             text,
  created_at       timestamptz not null default now()
);

create index if not exists cc_reconciliation_adjustments_user_id
  on public.cc_reconciliation_adjustments(user_id);
create index if not exists cc_reconciliation_adjustments_account_id
  on public.cc_reconciliation_adjustments(account_id);
create index if not exists cc_reconciliation_adjustments_obligation_id
  on public.cc_reconciliation_adjustments(obligation_id)
  where obligation_id is not null;
create index if not exists cc_reconciliation_adjustments_confirmed
  on public.cc_reconciliation_adjustments(obligation_id)
  where source_evidence = 'user_confirmed';

alter table public.cc_reconciliation_adjustments enable row level security;

create policy "Users manage own reconciliation adjustments"
  on public.cc_reconciliation_adjustments
  for all
  using (user_id = auth.uid());
