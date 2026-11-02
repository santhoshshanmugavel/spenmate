-- Snapshot of expense transactions captured at statement generation time.
-- Each row is one transaction as it existed when the statement was generated.
-- Later edits or soft-deletions of source transactions never affect these rows,
-- making statement history historically stable.
--
-- Design notes:
--   * transaction_id is nullable so a row survives if the source transaction is
--     hard-deleted (normal workflow uses soft-delete only, so this rarely fires).
--   * All monetary amounts and metadata are stored as snapshots (columns here),
--     not derived live from the transactions table.
--   * The unique index prevents the same transaction from appearing twice in the
--     same statement. The WHERE clause handles the nullable transaction_id case.

create table if not exists public.credit_card_statement_line_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  obligation_id uuid not null references public.credit_card_payment_obligations(id) on delete cascade,
  -- Nullable: set to NULL if the source transaction is ever hard-deleted.
  -- In normal usage (soft-delete only) this is always non-null.
  transaction_id uuid references public.transactions(id) on delete set null,
  -- Snapshot values as of statement generation.
  amount_minor bigint not null,
  merchant text,
  item_name text,
  occurred_at date not null,
  category_id uuid references public.categories(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint credit_card_statement_line_items_amount_positive check (amount_minor > 0)
);

-- A transaction can appear at most once per statement.
create unique index if not exists credit_card_statement_line_items_obligation_txn
  on public.credit_card_statement_line_items(obligation_id, transaction_id)
  where transaction_id is not null;

create index if not exists credit_card_statement_line_items_obligation_id
  on public.credit_card_statement_line_items(obligation_id);

create index if not exists credit_card_statement_line_items_user_id
  on public.credit_card_statement_line_items(user_id);

alter table public.credit_card_statement_line_items enable row level security;

create policy "Users manage own statement line items"
  on public.credit_card_statement_line_items
  for all
  using (user_id = auth.uid());
