-- Phase 7H.2: Extend obligation immutability to protect due_date.
--
-- Finding F3 from the Phase 7H.1 independent audit:
--   due_date was absent from the trigger's freeze block, leaving it
--   vulnerable to direct-DB updates on frozen obligations (those with
--   original_statement_balance_minor IS NOT NULL).
--
-- This migration replaces the trigger function (additive: the trigger
-- binding on credit_card_payment_obligations is unchanged) to add:
--   due_date → RAISE EXCEPTION when frozen
--
-- Rollback: To revert, replace the function body with the version from
-- migration 20261109000006. No schema changes are made here (no ALTER TABLE,
-- no index changes) so rollback is a pure function swap.
--
-- Mutable fields intentionally NOT added to the freeze block (settlement
-- fields that must continue to change after a payment is applied):
--   paid_minor, status, updated_at, reversed_at,
--   original_due_date (write-once guard already present in 20261109000006),
--   any columns not listed in the IF checks below.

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

  -- Block writes to frozen fields (R-4: IS DISTINCT FROM is NULL-safe)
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

  -- F3: due_date is now frozen alongside the statement balance.
  -- The payment due date of a closed statement must not change even if the
  -- account's payment_due_day configuration is later modified.
  if new.due_date is distinct from old.due_date then
    raise exception 'statement_balance_frozen: due_date is immutable after original_statement_balance_minor is set';
  end if;

  return new;
end;
$$;
