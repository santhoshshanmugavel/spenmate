-- Remove statement generation infrastructure introduced in
-- 20261102000001 and 20261102000002. Statement line items and the
-- finalize_cc_statement function are no longer used; the finalized_at
-- marker column is also dropped as nothing reads or writes it.

DROP TABLE IF EXISTS public.credit_card_statement_line_items CASCADE;

DROP FUNCTION IF EXISTS public.finalize_cc_statement(uuid, uuid, uuid, date, date);

ALTER TABLE public.credit_card_payment_obligations
  DROP COLUMN IF EXISTS finalized_at;
