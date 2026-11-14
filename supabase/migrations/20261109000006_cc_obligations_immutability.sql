-- Phase 7D.6: Statement balance immutability for closed CC obligations.
--
-- original_statement_balance_minor:
--   null  = obligation is still open/mutable
--   non-null = obligation is frozen; trigger blocks further writes to key fields
--
-- original_due_date: write-once shadow of due_date to preserve the original
--   payment deadline even if due_date is later extended.
--
-- Immutability trigger fires when original_statement_balance_minor IS NOT NULL
-- and blocks updates to: statement_balance_minor, original_statement_balance_minor,
-- period_start, period_end, statement_date.

alter table public.credit_card_payment_obligations
  add column if not exists original_statement_balance_minor bigint;

alter table public.credit_card_payment_obligations
  add column if not exists original_due_date date;

-- Backfill original_due_date for rows that already have a due_date.
-- original_statement_balance_minor remains null (all existing obligations
-- are not yet frozen; they freeze when the cycle is closed and the trigger fires).
update public.credit_card_payment_obligations
   set original_due_date = due_date
 where original_due_date is null
   and due_date is not null;

-- Index for quick lookup of frozen obligations
create index if not exists cc_obligations_frozen
  on public.credit_card_payment_obligations(account_id)
  where original_statement_balance_minor is not null;

-- ── Immutability trigger ──────────────────────────────────────────────────────

create or replace function cc_obligation_immutability_check()
returns trigger
language plpgsql
set search_path = public   -- R-3: fixed search_path prevents object-resolution injection
as $$
begin
  -- Only enforce when the obligation is frozen
  if old.original_statement_balance_minor is null then
    return new;
  end if;

  -- Block writes to frozen fields (R-4: IS DISTINCT FROM is NULL-safe; <> returns NULL when either side is NULL)
  if new.statement_balance_minor is distinct from old.statement_balance_minor then
    raise exception 'statement_balance_frozen: statement_balance_minor is immutable after original_statement_balance_minor is set';
  end if;

  if new.original_statement_balance_minor is distinct from old.original_statement_balance_minor then
    raise exception 'statement_balance_frozen: original_statement_balance_minor is write-once';
  end if;

  if new.period_start is distinct from old.period_start then
    raise exception 'statement_balance_frozen: period_start is immutable after statement is closed';
  end if;

  if new.period_end is distinct from old.period_end then
    raise exception 'statement_balance_frozen: period_end is immutable after statement is closed';
  end if;

  if new.statement_date is distinct from old.statement_date then
    raise exception 'statement_balance_frozen: statement_date is immutable after statement is closed';
  end if;

  -- original_due_date is write-once: once set, block further updates
  if old.original_due_date is not null
     and new.original_due_date is distinct from old.original_due_date then
    raise exception 'statement_balance_frozen: original_due_date is write-once';
  end if;

  return new;
end;
$$;

create or replace trigger cc_obligation_immutability
  before update on public.credit_card_payment_obligations
  for each row
  execute function cc_obligation_immutability_check();
