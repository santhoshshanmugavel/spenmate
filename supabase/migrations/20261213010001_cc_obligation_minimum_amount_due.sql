-- Phase 2: Issuer-sourced minimum amount due on statement obligations.
-- MAD is NEVER auto-calculated from TAD, payment history, or any formula.
-- Null means the issuer did not report it — not zero.
-- The original issuer value is preserved regardless of payments or reversals.

alter table public.credit_card_payment_obligations
  add column minimum_amount_due_minor bigint
    check (minimum_amount_due_minor is null or minimum_amount_due_minor >= 0);

comment on column public.credit_card_payment_obligations.minimum_amount_due_minor is
  'Issuer-reported minimum amount due in minor units. NULL = not provided by issuer. NEVER auto-calculated.';
