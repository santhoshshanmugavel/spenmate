-- Add an explicit per-card relationship between statement close and payment due.
-- Existing two-date accounts retain the historic strict-after interpretation.
-- Single-date accounts leave this NULL and continue to use one day for both.
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS due_date_relationship text;

UPDATE public.accounts
SET due_date_relationship = CASE
  WHEN payment_due_day IS NULL OR statement_close_day IS NULL THEN NULL
  WHEN payment_due_day <= statement_close_day THEN 'following_month'
  -- Avoid an equal close/due date in short months where both literal rules
  -- resolve to month-end (29/30/31 are month-end when absent).
  WHEN payment_due_day >= 29 AND statement_close_day >= 28 THEN 'following_month'
  ELSE 'same_month'
END
WHERE due_date_relationship IS NULL;

ALTER TABLE public.accounts
  ADD CONSTRAINT accounts_due_date_relationship_check
  CHECK (
    (statement_close_day IS NULL AND due_date_relationship IS NULL)
    OR (payment_due_day IS NULL AND due_date_relationship IS NULL)
    OR (
      statement_close_day IS NOT NULL
      AND payment_due_day IS NOT NULL
      AND due_date_relationship IN ('same_month', 'following_month')
      AND (
        due_date_relationship <> 'same_month'
        OR (statement_close_day <= 27 AND payment_due_day > statement_close_day)
      )
    )
  );

COMMENT ON COLUMN public.accounts.due_date_relationship IS
  'For two-date credit-card billing, whether payment is due in the statement-close calendar month or the following month.';
