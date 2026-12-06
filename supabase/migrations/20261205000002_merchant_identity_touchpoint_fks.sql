-- SPENMATE Merchant Identity Engine — Phase 1: Touchpoint FKs
-- Adds nullable merchant_identity_id columns to transactions and
-- capture_candidates. All new FKs are nullable; existing rows remain valid.
-- The existing merchant text columns stay in place as fallback through Phase 7.
-- See SPENMATE_MERCHANT_IDENTITY_SPEC.md §12.

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS merchant_identity_id uuid
    REFERENCES public.merchants (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS transactions_merchant_identity_id_idx
  ON public.transactions (merchant_identity_id)
  WHERE merchant_identity_id IS NOT NULL;

ALTER TABLE public.capture_candidates
  ADD COLUMN IF NOT EXISTS merchant_identity_id uuid
    REFERENCES public.merchants (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS capture_candidates_merchant_identity_id_idx
  ON public.capture_candidates (merchant_identity_id)
  WHERE merchant_identity_id IS NOT NULL;

COMMENT ON COLUMN public.transactions.merchant_identity_id IS
  'Nullable FK to the canonical merchant registry. NULL = not yet resolved. '
  'The plain text merchant column remains as fallback through Phase 7 backfill.';

COMMENT ON COLUMN public.capture_candidates.merchant_identity_id IS
  'Nullable FK to the canonical merchant registry. Set by the resolver on acceptance.';
