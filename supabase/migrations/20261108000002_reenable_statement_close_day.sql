-- Re-enable statement_close_day as a first-class column.
--
-- The column has always existed in the accounts table. It was
-- deliberately set to NULL by the application layer during the
-- "simplified single-date billing" period (Nov 2026). The two-date
-- billing engine is now back: when both statement_close_day and
-- payment_due_day are set on a credit card account, the cycle closes on
-- statement_close_day and the payment is due on payment_due_day
-- (resolved by resolvePaymentDueDate: first occurrence of payment_due_day
-- strictly after the statement close date).
--
-- No structural changes needed -- the column type and the existing
-- accounts_billing_days_forbidden_outside_credit_card check constraint
-- (from 20260929000001) already enforce the right invariants.
-- This migration is a no-op DDL marker so the migration history records
-- when the two-date model was re-activated.

-- Document the two-date model semantics on the column.
COMMENT ON COLUMN accounts.statement_close_day IS
  'Day of month the credit card cycle closes and the statement generates (1-32). '
  'When set together with payment_due_day, the two-date billing model is active: '
  'the first occurrence of payment_due_day strictly after the statement close date '
  'is the payment due date (may be the same month or the following month). '
  'When NULL and payment_due_day is set, the single-date model applies '
  '(cycle closes = payment due on the same day).';

COMMENT ON COLUMN accounts.payment_due_day IS
  'Day of month the credit card bill is due (1-32). In the single-date model '
  '(statement_close_day = NULL) this is also the cycle close day. In the two-date '
  'model (statement_close_day IS NOT NULL) this is resolved against the statement '
  'close date to find the actual payment due date.';
